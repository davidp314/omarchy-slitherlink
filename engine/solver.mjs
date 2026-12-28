// Slither Link: the tiered solver. SPEC.md §4 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock. The solver takes
// no randomness at all: edges are visited in id order, so two runs on the
// same clues do the same work in the same order and reach the same answer.
//
// This file is the one place in the repo where speed matters more than
// elegance. The generator runs it thousands of times per puzzle — once per
// candidate clue deletion, plus a uniqueness search — so everything below
// works on flat typed arrays, keeps vertex and clue counters up to date
// incrementally, and allocates nothing per deduction. The shape to hold in
// mind:
//
//   compile(grid)     → CSR adjacency, cached per grid object, built once
//   workspace(c)      → the mutable arrays, pooled per grid and reused
//   assign(w, e, m)   → one edge mark, O(1) counter updates, recorded on a
//                       trail so any trial can be undone exactly
//   fixpoint(w)       → tier 1 to exhaustion, worklist driven
//   tier2 / tier3     → trials built out of assign + fixpoint + undo
//   search            → tier 4, the same machinery plus branching
//
// Soundness is the thing to be careful about, not completeness. Every rule
// here deduces only marks that hold in *every* solution consistent with the
// current state, which is what lets `grade` say "solved at tier 3, therefore
// unique" without running the search. test/solver.test.js checks that claim
// against a brute-force count that shares none of this code.

import { UNKNOWN, LINE, CROSS } from './engine.mjs';

/** The tier names of SPEC §4, in order; tier n is TIERS[n−1]. */
export const TIERS = Object.freeze(['basic', 'trial', 'either', 'search']);

/** Tier 4's default node ceiling — high enough never to bite in practice. */
export const DEFAULT_MAX_NODES = 4_000_000;

/** How many nested trials tier 3 may run per solve, per edge of the board. */
const TIER3_BUDGET_PER_EDGE = 8;

// ---------------------------------------------------------------------------
// The compiled grid: CSR adjacency in typed arrays, cached on the grid object
// ---------------------------------------------------------------------------

// One slot, not a WeakMap: weak collections crash Qt's JavaScript engine
// (tests/engine-rules.test.mjs), and a game has one grid at a time.
let compiledGrid = null;
let compiledOut = null;

function compile(grid) {
  if (compiledGrid === grid) return compiledOut;

  const V = grid.vertices.length;
  const E = grid.edges.length;
  const F = grid.faces.length;

  const edgeA = new Int32Array(E);
  const edgeB = new Int32Array(E);
  const edgeF0 = new Int32Array(E);
  const edgeF1 = new Int32Array(E);
  for (let e = 0; e < E; e++) {
    const edge = grid.edges[e];
    edgeA[e] = edge.a;
    edgeB[e] = edge.b;
    edgeF0[e] = edge.faces[0];
    edgeF1[e] = edge.faces.length > 1 ? edge.faces[1] : -1;
  }

  const vOff = new Int32Array(V + 1);
  for (let v = 0; v < V; v++) vOff[v + 1] = vOff[v] + grid.vertexEdges[v].length;
  const vAdj = new Int32Array(vOff[V]);
  for (let v = 0; v < V; v++) {
    let k = vOff[v];
    for (const e of grid.vertexEdges[v]) vAdj[k++] = e;
  }

  const fOff = new Int32Array(F + 1);
  for (let f = 0; f < F; f++) fOff[f + 1] = fOff[f] + grid.faces[f].edges.length;
  const fAdj = new Int32Array(fOff[F]);
  for (let f = 0; f < F; f++) {
    let k = fOff[f];
    for (const e of grid.faces[f].edges) fAdj[k++] = e;
  }

  const out = {
    V, E, F, edgeA, edgeB, edgeF0, edgeF1, vOff, vAdj, fOff, fAdj, pool: [],
  };
  compiledGrid = grid;
  compiledOut = out;
  return out;
}

// ---------------------------------------------------------------------------
// The workspace
// ---------------------------------------------------------------------------

function workspace(c) {
  const spare = c.pool.pop();
  if (spare) return spare;
  return {
    c,
    clues: null,
    mark: new Uint8Array(c.E),
    // per-vertex: lines drawn, edges still unknown
    vLine: new Int8Array(c.V),
    vUnk: new Int8Array(c.V),
    // per-face: the same
    fLine: new Int8Array(c.F),
    fUnk: new Int8Array(c.F),
    // union–find over vertices, by size, undoable, no path compression
    parent: new Int32Array(c.V),
    size: new Int32Array(c.V),
    compLines: new Int32Array(c.V),
    dsuTrail: new Int32Array(2 * c.E + 4),
    dsuLen: 0,
    // the worklist: 0…V−1 are vertices, V…V+F−1 are faces
    queue: new Int32Array(c.V + c.F + 1),
    inQueue: new Uint8Array(c.V + c.F),
    qHead: 0,
    qTail: 0,
    // every edge this solve has decided, in order, so a trial can be undone
    trail: new Int32Array(c.E),
    trailLen: 0,
    // vertices carrying exactly one line, for the premature-loop rule
    oddList: [],
    onOdd: new Uint8Array(c.V),
    oddCount: 0,
    totalLines: 0,
    unmet: 0,
    lineRep: -1,
    // tier 3's two-branch comparison
    scratch: new Uint8Array(c.E),
    scratchList: new Int32Array(c.E),
    scratchLen: 0,
    agreeEdge: new Int32Array(c.E),
    agreeMark: new Uint8Array(c.E),
    agreeLen: 0,
    cand: new Int32Array(c.E),
    cand2: new Int32Array(c.E),
    candSeen: new Uint8Array(c.E),
    budget: 0,
    // tier 4's running answer
    count: 0,
    solution: null,
    found: null,
    // metrics
    steps: 0,
    work: 0,
    nodes: 0,
    capped: false,
  };
}

function release(w) {
  w.clues = null;
  w.c.pool.push(w);
}

function reset(w, clues) {
  const c = w.c;
  w.clues = clues;
  w.mark.fill(UNKNOWN);
  w.vLine.fill(0);
  w.fLine.fill(0);
  for (let v = 0; v < c.V; v++) {
    w.vUnk[v] = c.vOff[v + 1] - c.vOff[v];
    w.parent[v] = v;
    w.size[v] = 1;
    w.compLines[v] = 0;
  }
  for (let f = 0; f < c.F; f++) w.fUnk[f] = c.fOff[f + 1] - c.fOff[f];
  w.dsuLen = 0;
  w.trailLen = 0;
  w.inQueue.fill(0);
  w.qHead = 0;
  w.qTail = 0;
  w.oddList.length = 0;
  w.onOdd.fill(0);
  w.oddCount = 0;
  w.totalLines = 0;
  w.lineRep = -1;
  w.scratch.fill(0);
  w.scratchLen = 0;
  w.agreeLen = 0;
  w.steps = 0;
  w.work = 0;
  w.nodes = 0;
  w.capped = false;

  w.unmet = 0;
  for (let f = 0; f < c.F; f++) if (clues[f] > 0) w.unmet++;

  // Prime the worklist: every vertex and every clued face wants one look, so
  // that a clue of 0 crosses its edges before anything else happens.
  for (let v = 0; v < c.V; v++) pushV(w, v);
  for (let f = 0; f < c.F; f++) if (clues[f] >= 0) pushF(w, f);
}

// ---------------------------------------------------------------------------
// Worklist
// ---------------------------------------------------------------------------

function pushV(w, v) {
  if (w.inQueue[v]) return;
  w.inQueue[v] = 1;
  w.queue[w.qTail] = v;
  w.qTail = w.qTail + 1 === w.queue.length ? 0 : w.qTail + 1;
}

function pushF(w, f) {
  const i = w.c.V + f;
  if (w.inQueue[i]) return;
  w.inQueue[i] = 1;
  w.queue[w.qTail] = i;
  w.qTail = w.qTail + 1 === w.queue.length ? 0 : w.qTail + 1;
}

function clearQueue(w) {
  while (w.qHead !== w.qTail) {
    w.inQueue[w.queue[w.qHead]] = 0;
    w.qHead = w.qHead + 1 === w.queue.length ? 0 : w.qHead + 1;
  }
}

// ---------------------------------------------------------------------------
// Union–find over vertices, with an undo log. Tracks how many lines each
// component holds, which is what the premature-loop rule needs.
// ---------------------------------------------------------------------------

function find(w, v) {
  let x = v;
  while (w.parent[x] !== x) x = w.parent[x];
  return x;
}

/** Join the components of a and b for a new line. Returns the root if that
 *  line closed a loop (a and b were already joined), otherwise −1. */
function unite(w, a, b) {
  let ra = find(w, a);
  let rb = find(w, b);
  if (ra === rb) {
    w.compLines[ra]++;
    w.dsuTrail[w.dsuLen++] = -1;
    w.dsuTrail[w.dsuLen++] = ra;
    return ra;
  }
  if (w.size[ra] < w.size[rb]) {
    const t = ra;
    ra = rb;
    rb = t;
  }
  w.parent[rb] = ra;
  w.size[ra] += w.size[rb];
  w.compLines[ra] += w.compLines[rb] + 1;
  w.dsuTrail[w.dsuLen++] = rb;
  w.dsuTrail[w.dsuLen++] = ra;
  return -1;
}

function undoDsu(w, to) {
  while (w.dsuLen > to) {
    const root = w.dsuTrail[--w.dsuLen];
    const child = w.dsuTrail[--w.dsuLen];
    if (child === -1) {
      w.compLines[root]--;
    } else {
      w.parent[child] = child;
      w.size[root] -= w.size[child];
      w.compLines[root] -= w.compLines[child] + 1;
    }
  }
}

// ---------------------------------------------------------------------------
// assign / undo — the only two functions that touch the counters
// ---------------------------------------------------------------------------

/**
 * Mark one edge and update every counter that depends on it. Returns false on
 * a contradiction: the edge already carries the other mark, a vertex has run
 * to three lines, or a loop has closed while the puzzle is unfinished.
 */
function assign(w, e, m) {
  const had = w.mark[e];
  if (had === m) return true;
  if (had !== UNKNOWN) return false;

  const c = w.c;
  const a = c.edgeA[e];
  const b = c.edgeB[e];
  const f0 = c.edgeF0[e];
  const f1 = c.edgeF1[e];

  w.mark[e] = m;
  w.trail[w.trailLen++] = e;
  w.work++;
  w.vUnk[a]--;
  w.vUnk[b]--;
  w.fUnk[f0]--;
  if (f1 >= 0) w.fUnk[f1]--;
  pushV(w, a);
  pushV(w, b);
  pushF(w, f0);
  if (f1 >= 0) pushF(w, f1);

  if (m !== LINE) return true;

  // From here on every counter update must happen even when the assignment
  // turns out to be a contradiction, because the edge is already on the trail
  // and `undoTo` will reverse all of it. Half-applying an assignment and
  // returning early corrupts the state the moment anything undoes it — which
  // is every trial and every search node. So: record the verdict, finish the
  // bookkeeping, and report at the end.
  let ok = true;

  w.totalLines++;
  const la = ++w.vLine[a];
  if (la === 1) {
    w.oddCount++;
    noteOdd(w, a);
  } else if (la === 2) {
    w.oddCount--;
  } else {
    ok = false; // three lines at one vertex
  }
  const lb = ++w.vLine[b];
  if (lb === 1) {
    w.oddCount++;
    noteOdd(w, b);
  } else if (lb === 2) {
    w.oddCount--;
  } else {
    ok = false;
  }

  const clues = w.clues;
  w.fLine[f0]++;
  if (clues[f0] >= 0 && w.fLine[f0] === clues[f0]) w.unmet--;
  if (f1 >= 0) {
    w.fLine[f1]++;
    if (clues[f1] >= 0 && w.fLine[f1] === clues[f1]) w.unmet--;
  }

  if (w.lineRep < 0) w.lineRep = a;

  // The premature-loop rule, as a contradiction rather than a deduction: a
  // solution is one loop and nothing else, so a loop may only close when
  // every clue is met and no line is left stranded outside it.
  const closed = unite(w, a, b);
  if (closed >= 0) {
    if (w.unmet > 0) ok = false;
    else if (w.compLines[closed] !== w.totalLines) ok = false;
  }
  return ok;
}

/**
 * Remember that `v` carries exactly one line, so `loopSweep` can find it.
 * The list may hold vertices that have since stopped being ends — the sweep
 * drops those as it passes — but it must never *miss* one, which is why undo
 * puts a vertex back when it becomes an end again.
 */
function noteOdd(w, v) {
  if (w.onOdd[v]) return;
  w.onOdd[v] = 1;
  w.oddList.push(v);
}

/** Roll the trail back to `trailTo`, exactly reversing every counter. */
function undoTo(w, trailTo, dsuTo, lineRep) {
  undoDsu(w, dsuTo);
  const c = w.c;
  const clues = w.clues;
  while (w.trailLen > trailTo) {
    const e = w.trail[--w.trailLen];
    const m = w.mark[e];
    w.mark[e] = UNKNOWN;
    const a = c.edgeA[e];
    const b = c.edgeB[e];
    const f0 = c.edgeF0[e];
    const f1 = c.edgeF1[e];
    w.vUnk[a]++;
    w.vUnk[b]++;
    w.fUnk[f0]++;
    if (f1 >= 0) w.fUnk[f1]++;
    if (m !== LINE) continue;
    w.totalLines--;
    const la = w.vLine[a]--;
    if (la === 1) w.oddCount--;
    else if (la === 2) {
      w.oddCount++;
      noteOdd(w, a); // it is an end again; the sweep must be able to find it
    }
    const lb = w.vLine[b]--;
    if (lb === 1) w.oddCount--;
    else if (lb === 2) {
      w.oddCount++;
      noteOdd(w, b);
    }
    if (clues[f0] >= 0 && w.fLine[f0] === clues[f0]) w.unmet++;
    w.fLine[f0]--;
    if (f1 >= 0) {
      if (clues[f1] >= 0 && w.fLine[f1] === clues[f1]) w.unmet++;
      w.fLine[f1]--;
    }
  }
  w.lineRep = lineRep;
}

// ---------------------------------------------------------------------------
// Tier 1 — SPEC §4's table, to a fixed point
// ---------------------------------------------------------------------------

function vertexRule(w, v) {
  const line = w.vLine[v];
  const unk = w.vUnk[v];
  if (line > 2) return false;
  if (line === 1 && unk === 0) return false;
  if (unk === 0) return true;
  const c = w.c;
  if (line === 2) {
    for (let k = c.vOff[v]; k < c.vOff[v + 1]; k++) {
      const e = c.vAdj[k];
      if (w.mark[e] === UNKNOWN && !assign(w, e, CROSS)) return false;
    }
    return true;
  }
  if (line === 1 && unk === 1) {
    for (let k = c.vOff[v]; k < c.vOff[v + 1]; k++) {
      const e = c.vAdj[k];
      if (w.mark[e] === UNKNOWN) return assign(w, e, LINE);
    }
  }
  if (line === 0 && unk === 1) {
    for (let k = c.vOff[v]; k < c.vOff[v + 1]; k++) {
      const e = c.vAdj[k];
      if (w.mark[e] === UNKNOWN) return assign(w, e, CROSS);
    }
  }
  return true;
}

function faceRule(w, f) {
  const want = w.clues[f];
  if (want < 0) return true;
  const line = w.fLine[f];
  const unk = w.fUnk[f];
  if (line > want) return false;
  if (line + unk < want) return false;
  if (unk === 0) return true;
  const c = w.c;
  if (line === want) {
    for (let k = c.fOff[f]; k < c.fOff[f + 1]; k++) {
      const e = c.fAdj[k];
      if (w.mark[e] === UNKNOWN && !assign(w, e, CROSS)) return false;
    }
  } else if (line + unk === want) {
    for (let k = c.fOff[f]; k < c.fOff[f + 1]; k++) {
      const e = c.fAdj[k];
      if (w.mark[e] === UNKNOWN && !assign(w, e, LINE)) return false;
    }
  }
  return true;
}

function drain(w) {
  const V = w.c.V;
  while (w.qHead !== w.qTail) {
    const item = w.queue[w.qHead];
    w.qHead = w.qHead + 1 === w.queue.length ? 0 : w.qHead + 1;
    w.inQueue[item] = 0;
    if (item < V) {
      if (!vertexRule(w, item)) return false;
    } else if (!faceRule(w, item - V)) return false;
  }
  return true;
}

/**
 * Would marking `e` as a LINE leave a clue unmet? Counts `e`'s own two faces,
 * which is the whole trick: the edge that closes a loop can be the very edge
 * that satisfies the last clue, and a rule that forgets this crosses out the
 * winning move. (It cost an afternoon: the search came back with 0 solutions
 * on a 2×2 board with a single clue, because closing the loop was refused by
 * the clue that closing it would have met.)
 */
function unmetAfterLine(w, e) {
  const clues = w.clues;
  const f0 = w.c.edgeF0[e];
  const f1 = w.c.edgeF1[e];
  let unmet = w.unmet;
  if (clues[f0] >= 0 && w.fLine[f0] + 1 === clues[f0]) unmet--;
  if (f1 >= 0 && clues[f1] >= 0 && w.fLine[f1] + 1 === clues[f1]) unmet--;
  return unmet;
}

/**
 * The premature-loop rule as a *deduction*: an UNKNOWN edge whose two ends
 * are already the two ends of the same open path would close a loop, and if
 * that loop cannot be the whole answer — some clue still unmet, or lines
 * stranded outside it — the edge must be a cross.
 *
 * Only a vertex carrying exactly one line can be the end of such an edge, so
 * the sweep walks the (short) list of those rather than every edge. Entries
 * that have stopped being ends are dropped as they are passed.
 */
function loopSweep(w) {
  if (w.oddCount === 0) return true;
  const c = w.c;
  const list = w.oddList;
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (w.vLine[v] === 1) list[n++] = v;
    else w.onOdd[v] = 0;
  }
  list.length = n;
  for (let i = 0; i < n; i++) {
    const v = list[i];
    if (w.vLine[v] !== 1) continue;
    const rv = find(w, v);
    for (let k = c.vOff[v]; k < c.vOff[v + 1]; k++) {
      const e = c.vAdj[k];
      if (w.mark[e] !== UNKNOWN) continue;
      const u = c.edgeA[e] === v ? c.edgeB[e] : c.edgeA[e];
      if (w.vLine[u] !== 1) continue;
      if (find(w, u) !== rv) continue;
      if (unmetAfterLine(w, e) > 0 || w.compLines[rv] !== w.totalLines) {
        if (!assign(w, e, CROSS)) return false;
      }
    }
  }
  return true;
}

/** Tier 1 to exhaustion. False on a contradiction. */
function fixpoint(w) {
  for (;;) {
    if (!drain(w)) return false;
    const before = w.trailLen;
    if (!loopSweep(w)) return false;
    if (w.trailLen === before && w.qHead === w.qTail) return true;
  }
}

/**
 * Is the board finished? Only meaningful straight after a successful
 * `fixpoint`, which is what rules out an over-full clue or a three-line
 * vertex: given those, one line at every end, every clue reached and every
 * line in one component *is* a single loop meeting every clue, and whatever
 * edges are still UNKNOWN can only be crosses.
 */
function complete(w) {
  if (w.totalLines === 0) return false;
  if (w.oddCount !== 0) return false;
  if (w.unmet !== 0) return false;
  return w.compLines[find(w, w.lineRep)] === w.totalLines;
}

// ---------------------------------------------------------------------------
// Tier 2 — assume, propagate, and keep the refutations
// ---------------------------------------------------------------------------

/** Try `e = m` at tier 1 and undo it. True if it survived. */
function trial(w, e, m) {
  const t = w.trailLen;
  const d = w.dsuLen;
  const rep = w.lineRep;
  const ok = assign(w, e, m) && fixpoint(w);
  if (!ok) clearQueue(w);
  undoTo(w, t, d, rep);
  return ok;
}

/** Commit a deduction and propagate it. False on a contradiction. */
function commit(w, e, m) {
  if (!assign(w, e, m)) {
    clearQueue(w);
    return false;
  }
  return fixpoint(w);
}

function tier2(w) {
  const E = w.c.E;
  for (let changed = true; changed;) {
    changed = false;
    for (let e = 0; e < E; e++) {
      if (w.mark[e] !== UNKNOWN) continue;
      if (!trial(w, e, LINE)) {
        if (!commit(w, e, CROSS)) return false;
        changed = true;
      } else if (!trial(w, e, CROSS)) {
        if (!commit(w, e, LINE)) return false;
        changed = true;
      }
      if (changed && complete(w)) return true;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Tier 3 — what both branches agree on, plus a budgeted second level
// ---------------------------------------------------------------------------

/** Record the marks a surviving branch produced, for comparison. */
function branchRecord(w, e, m) {
  const t = w.trailLen;
  const d = w.dsuLen;
  const rep = w.lineRep;
  const ok = assign(w, e, m) && fixpoint(w);
  if (ok) {
    w.scratchLen = 0;
    for (let i = t; i < w.trailLen; i++) {
      const g = w.trail[i];
      w.scratch[g] = w.mark[g];
      w.scratchList[w.scratchLen++] = g;
    }
  } else {
    clearQueue(w);
  }
  undoTo(w, t, d, rep);
  return ok;
}

/** Compare the other branch against the record, collecting agreements. */
function branchAgree(w, e, m) {
  const t = w.trailLen;
  const d = w.dsuLen;
  const rep = w.lineRep;
  const ok = assign(w, e, m) && fixpoint(w);
  if (ok) {
    w.agreeLen = 0;
    for (let i = t; i < w.trailLen; i++) {
      const g = w.trail[i];
      if (g === e) continue;
      const other = w.scratch[g];
      if (other !== UNKNOWN && other === w.mark[g]) {
        w.agreeEdge[w.agreeLen] = g;
        w.agreeMark[w.agreeLen] = other;
        w.agreeLen++;
      }
    }
  } else {
    clearQueue(w);
  }
  undoTo(w, t, d, rep);
  return ok;
}

function clearScratch(w) {
  for (let i = 0; i < w.scratchLen; i++) w.scratch[w.scratchList[i]] = UNKNOWN;
  w.scratchLen = 0;
}

/**
 * UNKNOWN edges belonging to a clue that is not yet met, into `into`.
 *
 * Two buffers, not one: tier 3's outer pass walks this list while its inner
 * trials rebuild it, and sharing one array meant the outer loop reading edges
 * the inner pass had just overwritten. Deductions stayed sound — a trial is a
 * trial whichever edge it picks — but which edges tier 3 looked at became
 * anybody's guess.
 */
function candidatesNearUnmetClues(w, into) {
  const c = w.c;
  const seen = w.candSeen;
  let n = 0;
  for (let f = 0; f < c.F; f++) {
    const want = w.clues[f];
    if (want < 0 || w.fUnk[f] === 0 || w.fLine[f] >= want) continue;
    for (let k = c.fOff[f]; k < c.fOff[f + 1]; k++) {
      const e = c.fAdj[k];
      if (w.mark[e] !== UNKNOWN || seen[e]) continue;
      seen[e] = 1;
      into[n++] = e;
    }
  }
  for (let i = 0; i < n; i++) seen[into[i]] = 0;
  return n;
}

/**
 * Tier 2, but only over the edges of unmet clues and only until the budget
 * runs out. Used *inside* a branch, which is what makes tier 3's trial two
 * levels deep. Returns false only for a real contradiction; running out of
 * budget says "could not refute", never "refuted".
 */
function innerTier2(w) {
  for (let changed = true; changed;) {
    changed = false;
    const n = candidatesNearUnmetClues(w, w.cand2);
    for (let i = 0; i < n; i++) {
      const e = w.cand2[i];
      if (w.mark[e] !== UNKNOWN) continue;
      if (w.budget <= 0) return true;
      w.budget -= 2;
      if (!trial(w, e, LINE)) {
        if (!commit(w, e, CROSS)) return false;
        changed = true;
      } else if (!trial(w, e, CROSS)) {
        if (!commit(w, e, LINE)) return false;
        changed = true;
      }
      if (changed) break; // the candidate list is stale now
    }
  }
  return true;
}

/** A depth-2 trial: assume e = m, then try to refute it with inner trials. */
function deepTrial(w, e, m) {
  const t = w.trailLen;
  const d = w.dsuLen;
  const rep = w.lineRep;
  let ok = assign(w, e, m) && fixpoint(w);
  if (ok && !complete(w)) ok = innerTier2(w);
  if (!ok) clearQueue(w);
  undoTo(w, t, d, rep);
  return ok;
}

function tier3(w) {
  const E = w.c.E;
  w.budget = TIER3_BUDGET_PER_EDGE * E;
  for (;;) {
    if (!tier2(w)) return false;
    if (complete(w)) return true;

    // (a) both branches agree — cheap, and often enough.
    let changed = false;
    for (let e = 0; e < E; e++) {
      if (w.mark[e] !== UNKNOWN) continue;
      if (!branchRecord(w, e, LINE)) {
        clearScratch(w);
        if (!commit(w, e, CROSS)) return false;
        changed = true;
        continue;
      }
      const ok = branchAgree(w, e, CROSS);
      clearScratch(w);
      if (!ok) {
        if (!commit(w, e, LINE)) return false;
        changed = true;
        continue;
      }
      if (w.agreeLen > 0) {
        for (let i = 0; i < w.agreeLen; i++) {
          if (!assign(w, w.agreeEdge[i], w.agreeMark[i])) {
            clearQueue(w);
            return false;
          }
        }
        if (!fixpoint(w)) return false;
        changed = true;
        if (complete(w)) return true;
      }
    }
    if (changed) continue;

    // (b) the second level, near the clues that are still open.
    const n = candidatesNearUnmetClues(w, w.cand);
    for (let i = 0; i < n && !changed; i++) {
      const e = w.cand[i];
      if (w.mark[e] !== UNKNOWN || w.budget <= 0) continue;
      if (!deepTrial(w, e, LINE)) {
        if (!commit(w, e, CROSS)) return false;
        changed = true;
      } else if (!deepTrial(w, e, CROSS)) {
        if (!commit(w, e, LINE)) return false;
        changed = true;
      }
    }
    if (!changed) return true; // out of ideas, but nothing is wrong
    if (complete(w)) return true;
  }
}

// ---------------------------------------------------------------------------
// Tier 4 — backtracking search with tier 1 at every node
// ---------------------------------------------------------------------------

const BINOM = (() => {
  const t = [];
  for (let n = 0; n <= 8; n++) {
    t.push([]);
    for (let k = 0; k <= 8; k++) {
      t[n].push(k > n ? 0 : k === 0 || k === n ? 1 : t[n - 1][k - 1] + t[n - 1][k]);
    }
  }
  return t;
})();

/**
 * The branching edge: the most constrained vertex or clue on the board, and
 * its lowest-numbered UNKNOWN edge. A vertex with one line and two unknowns
 * has two ways to go, which is as good as it gets, and extending an existing
 * path propagates further than starting a new one — so ties break towards
 * path ends, then clues, then empty vertices, and within a constraint by edge
 * id, which keeps the search deterministic (SPEC §4).
 */
function pickEdge(w) {
  const c = w.c;
  let best = -1;
  let bestScore = Infinity;
  let bestKind = 9;
  for (let v = 0; v < c.V; v++) {
    const unk = w.vUnk[v];
    if (unk === 0) continue;
    const line = w.vLine[v];
    let score;
    let kind;
    if (line === 1) {
      score = unk;
      kind = 0;
    } else if (line === 0) {
      score = (unk * (unk - 1)) / 2 + 1;
      kind = 2;
    } else continue;
    if (score < bestScore || (score === bestScore && kind < bestKind)) {
      bestScore = score;
      bestKind = kind;
      best = -1;
      for (let k = c.vOff[v]; k < c.vOff[v + 1]; k++) {
        const e = c.vAdj[k];
        if (w.mark[e] === UNKNOWN && (best < 0 || e < best)) best = e;
      }
      if (bestScore === 2 && kind === 0) return best;
    }
  }
  for (let f = 0; f < c.F; f++) {
    const want = w.clues[f];
    if (want < 0) continue;
    const unk = w.fUnk[f];
    if (unk === 0) continue;
    const rem = want - w.fLine[f];
    if (rem <= 0) continue;
    const score = BINOM[unk][rem];
    if (score < bestScore || (score === bestScore && bestKind > 1)) {
      bestScore = score;
      bestKind = 1;
      best = -1;
      for (let k = c.fOff[f]; k < c.fOff[f + 1]; k++) {
        const e = c.fAdj[k];
        if (w.mark[e] === UNKNOWN && (best < 0 || e < best)) best = e;
      }
    }
  }
  return best;
}

/**
 * Count solutions from a propagated, incomplete node. `w.found` collects them
 * if asked. Depth is bounded by the number of edges, so plain recursion is
 * fine — 20×20 is 840 frames in the worst case and nothing like that in
 * practice.
 */
function searchNode(w, limit, maxNodes, collect) {
  if (w.nodes >= maxNodes) {
    w.capped = true;
    return;
  }
  w.nodes++;
  const e = pickEdge(w);
  if (e < 0) return; // fully decided but not a single loop: no solution here
  for (let i = 0; i < 2; i++) {
    const m = i === 0 ? LINE : CROSS;
    const t = w.trailLen;
    const d = w.dsuLen;
    const rep = w.lineRep;
    if (assign(w, e, m) && fixpoint(w)) {
      if (complete(w)) {
        w.count++;
        if (!w.solution || collect) {
          const snap = solutionOf(w);
          if (!w.solution) w.solution = snap;
          if (collect) w.found.push(snap);
        }
      } else {
        searchNode(w, limit, maxNodes, collect);
      }
    } else {
      clearQueue(w);
    }
    undoTo(w, t, d, rep);
    if (w.count >= limit || w.capped) return;
  }
}

/** The current complete board as marks, with every leftover edge crossed. */
function solutionOf(w) {
  const out = Uint8Array.from(w.mark);
  for (let e = 0; e < out.length; e++) if (out[e] === UNKNOWN) out[e] = CROSS;
  return out;
}

// ---------------------------------------------------------------------------
// The public API — SPEC §4
// ---------------------------------------------------------------------------

function resultOf(w, status, tier) {
  const edges = status === 'solved' ? solutionOf(w) : Uint8Array.from(w.mark);
  return {
    status, edges, tier, steps: w.trailLen, work: w.work, nodes: w.nodes,
  };
}

/**
 * Solve as far as the given tiers reach (SPEC §4).
 *
 * @param {object} grid
 * @param {ArrayLike<number>} clues −1 for no clue
 * @param {object} [opts]
 * @param {number} [opts.maxTier] 1…4, default 4
 * @param {number} [opts.maxSolutions] tier 4 stops here, default 2
 * @param {number} [opts.maxNodes] tier 4's node ceiling
 * @param {Uint8Array} [opts.edges] marks to start from — for a hint, or for a
 *        test that wants one rule fired in isolation
 * @returns {{status:'solved'|'unsolved'|'contradiction', edges:Uint8Array,
 *            tier:number, steps:number, work:number, nodes:number}}
 */
export function solve(grid, clues, opts = {}) {
  const maxTier = opts.maxTier ?? 4;
  if (!Number.isInteger(maxTier) || maxTier < 1 || maxTier > 4) {
    throw new Error(`solve: maxTier must be 1…4, got ${maxTier}`);
  }
  const c = compile(grid);
  if (clues.length !== c.F) throw new Error('solve: one clue per face, please');
  const w = workspace(c);
  try {
    reset(w, clues);
    let ok = true;
    if (opts.edges) {
      for (let e = 0; e < c.E; e++) {
        const m = opts.edges[e];
        if (m !== UNKNOWN && !assign(w, e, m)) {
          ok = false;
          break;
        }
      }
    }
    ok = ok && fixpoint(w);
    if (!ok) return resultOf(w, 'contradiction', 1);
    if (complete(w)) return resultOf(w, 'solved', 1);

    if (maxTier >= 2) {
      if (!tier2(w)) return resultOf(w, 'contradiction', 2);
      if (complete(w)) return resultOf(w, 'solved', 2);
    }
    if (maxTier >= 3) {
      if (!tier3(w)) return resultOf(w, 'contradiction', 3);
      if (complete(w)) return resultOf(w, 'solved', 3);
    }
    if (maxTier >= 4) {
      w.count = 0;
      w.solution = null;
      w.found = [];
      searchNode(w, opts.maxSolutions ?? 2, opts.maxNodes ?? DEFAULT_MAX_NODES, false);
      const solution = w.solution;
      const capped = w.capped;
      const count = w.count;
      w.solution = null;
      w.found = null;
      if (solution) {
        return {
          status: 'solved',
          edges: solution,
          tier: 4,
          steps: w.trailLen,
          work: w.work,
          nodes: w.nodes,
          solutions: count,
          capped,
        };
      }
      if (capped) return resultOf(w, 'unsolved', 4);
      return resultOf(w, 'contradiction', 4);
    }
    return resultOf(w, 'unsolved', maxTier);
  } finally {
    release(w);
  }
}

/**
 * Tier 4 on its own — the uniqueness oracle the generator leans on (SPEC §4).
 *
 * @param {object} grid
 * @param {ArrayLike<number>} clues
 * @param {object} [opts]
 * @param {number} [opts.maxSolutions] stop counting here, default 2
 * @param {number} [opts.maxNodes] give up after this many nodes
 * @param {number} [opts.prepare] propagate up to this tier before branching,
 *        1 (the default, SPEC §4's tier 4) to 3. Sound at every value; higher
 *        costs more per call and can shrink the tree enormously
 * @param {boolean} [opts.collect] keep every solution found, not just the first
 * @returns {{count:number, capped:boolean, nodes:number, solution:Uint8Array|null,
 *            solutions:Uint8Array[]}}
 */
export function searchSolutions(grid, clues, opts = {}) {
  const limit = opts.maxSolutions ?? 2;
  const maxNodes = opts.maxNodes ?? DEFAULT_MAX_NODES;
  const collect = opts.collect === true;
  const prepare = opts.prepare ?? 1;
  const c = compile(grid);
  if (clues.length !== c.F) throw new Error('searchSolutions: one clue per face, please');
  const w = workspace(c);
  try {
    reset(w, clues);
    w.count = 0;
    w.solution = null;
    w.found = [];
    // Pre-propagation with the higher tiers before branching. Sound, because
    // tiers 1–3 only ever deduce marks that hold in every solution, so the
    // solution set is untouched — and on a large sparse board it is the
    // difference between a search that ends and one that does not. Measured
    // on a 15×15 with one clue rubbed out: 200 000 nodes and not finished at
    // tier 1, a few hundred nodes at tier 3.
    let ok = fixpoint(w);
    if (ok && prepare >= 2 && !complete(w)) ok = tier2(w);
    if (ok && prepare >= 3 && !complete(w)) ok = tier3(w);
    if (ok) {
      if (complete(w)) {
        w.count = 1;
        w.solution = solutionOf(w);
        if (collect) w.found.push(w.solution);
      } else if (limit > 0) {
        searchNode(w, limit, maxNodes, collect);
      }
    }
    const out = {
      count: w.count,
      capped: w.capped,
      nodes: w.nodes,
      solution: w.solution,
      solutions: w.found,
    };
    w.solution = null;
    w.found = null;
    return out;
  } finally {
    release(w);
  }
}

/**
 * How many solutions, up to `limit` (SPEC §4). The generator's definition of
 * "unique" is `countSolutions(grid, clues, 2) === 1`.
 *
 * @param {object} grid
 * @param {ArrayLike<number>} clues
 * @param {number} [limit]
 * @returns {number}
 */
export function countSolutions(grid, clues, limit = 2) {
  return searchSolutions(grid, clues, { maxSolutions: limit }).count;
}

/**
 * `grade`, plus what the grading cost — the generator emits these as a
 * puzzle's difficulty metrics, so they are measured from the solve rather
 * than guessed at (SPEC §5).
 *
 * `capped` says the tier-4 search ran out of nodes without deciding, in which
 * case `tier` is null because the board's uniqueness is simply not known here
 * — it is not a claim that the board has two answers.
 *
 * @param {object} grid
 * @param {ArrayLike<number>} clues
 * @param {object} [opts] `maxNodes` and `prepare` are passed to the search
 * @returns {{tier:1|2|3|4|null, steps:number, work:number, nodes:number,
 *            solutions:number, capped:boolean}}
 */
export function gradeDetailed(grid, clues, opts = {}) {
  const r = solve(grid, clues, Object.assign({ maxTier: 3 }, opts));
  if (r.status === 'contradiction') {
    return { tier: null, steps: r.steps, work: r.work, nodes: 0, solutions: 0, capped: false };
  }
  if (r.status === 'solved') {
    // Tiers 1–3 only deduce marks that hold in every solution, so a board
    // they finish has exactly one answer; no search is needed to prove it.
    return { tier: r.tier, steps: r.steps, work: r.work, nodes: 0, solutions: 1, capped: false };
  }
  const s = searchSolutions(grid, clues, {
    maxSolutions: 2, maxNodes: opts.maxNodes, prepare: opts.prepare ?? 1,
  });
  return {
    tier: !s.capped && s.count === 1 ? 4 : null,
    steps: r.steps,
    work: r.work,
    nodes: s.nodes,
    solutions: s.count,
    capped: s.capped,
  };
}

/**
 * The lowest tier that solves this board, or null if the answer is not
 * unique (SPEC §4).
 *
 * @param {object} grid
 * @param {ArrayLike<number>} clues
 * @param {object} [opts]
 * @returns {1|2|3|4|null}
 */
export function grade(grid, clues, opts = {}) {
  return gradeDetailed(grid, clues, opts).tier;
}
