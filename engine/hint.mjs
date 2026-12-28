// Slither Link: the hint. SPEC.md §7 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock. Imports the
// engine, the solver and the pattern catalogue (§9), and nothing else.
//
// The thing to hold on to: **a hint is an argument, not an answer.** Every
// sentence in §7.4 claims something about the board in front of her, and the
// module has to have earned it before it says it — the tier-1 rules by a scan
// that fires the same rules `solve` does, a named pattern by a template that
// test/patterns.test.js proves exhaustively, the tier-2 hint by actually running
// the refuting trial rather than trusting the tier that found it. The one
// place we do not argue is the reveal, and there the sentence says so.
//
// A branch (SPEC §3.3) adds one question to that and no new machinery: the
// hint still finds the oldest wrong mark, and then asks which side of the
// snapshot it is on. A wrong mark inside the branch condemns the hypothesis
// rather than itself, because everything drawn since rests on it; a wrong mark
// older than the snapshot is an ordinary mistake that abandoning would not
// cure. That is the whole of §7.6, and it lives in `findMistake`.
//
// Mistakes come first and everything else waits, because a deduction from a
// board with a wrong mark on it is a lie told confidently: the rules are all
// still valid, they are just reasoning from a premise that is not in the
// answer. `errors` cannot see a rule-abiding wrong guess; only `puzzle.loop`
// can, which is why this module is the only one in the repo that reads it.

import {
  UNKNOWN, LINE, CROSS,
  NONE, INSIDE, OUTSIDE,
  effectiveEdges, isSolved, autoCrosses, AUTO_OFF, branchMarks,
} from './engine.mjs';
import { solve } from './solver.mjs';
import { PATTERNS, patternById, findPatterns } from './patterns.mjs';

/** Difficulty label → solver tier, for the reveal's `tier` (SPEC §4). */
const TIER_OF_LABEL = Object.freeze({ easy: 1, medium: 2, hard: 3, expert: 4 });

/** The tier-1 rules of SPEC §7.3, for reference and for the text table. */
const RULES = Object.freeze([
  'zero', 'clue-full', 'clue-needs-all',
  'corner-two', 'corner-one', 'corner-dead', 'loop-close',
]);

// ---------------------------------------------------------------------------
// The entry point
// ---------------------------------------------------------------------------

/**
 * The next thing worth saying about this board (SPEC §7).
 *
 * Mistakes first, then the cheapest deduction that fires, then one verified
 * trial, then — only when no short rule reaches it — one edge of the answer.
 * Returns null when the board is solved. Never mutates anything it is given.
 *
 * @param {object} grid
 * @param {{clues: ArrayLike<number>, loop: number[], gradedAs?: string,
 *          difficulty?: string}} puzzle
 * @param {{edges: Uint8Array, paint: Uint8Array}} state
 * @param {{edges: Uint8Array, paint: Uint8Array}[]} [history] the undo stack's
 *        states, oldest first, so a wrong mark can be dated
 * @param {{autoX?: string, branch?: object|null}} [opts] `autoX` is the *Fill
 *        in the X's* level (§3.2); `branch` is the branch snapshot (§7.6), the
 *        board as it was when the branch was opened, or null for no branch
 * @returns {object|null} a Hint (SPEC §7.1)
 */
export function hint(grid, puzzle, state, history = [], opts = {}) {
  const clues = puzzle && puzzle.clues;
  if (!clues) throw new Error('hint: the puzzle has no clues');
  if (!puzzle.loop) throw new Error('hint: the puzzle has no loop — a hint needs the answer (SPEC §7.2)');
  if (isSolved(grid, puzzle, state)) return null;

  const past = history || [];
  const eff = effectiveEdges(grid, state);
  const centre = lastMoveCentre(grid, state, past);

  const wrong = findMistake(grid, puzzle, state, eff, past, opts.branch ?? null);
  if (wrong) return wrong;
  const stage1 = ruleHint(grid, puzzle, eff, centre, opts.autoX ?? AUTO_OFF);
  return stage1.hint
    ?? patternHint(grid, puzzle, stage1.marks, centre)
    ?? trialHint(grid, puzzle, eff, centre)
    ?? revealHint(grid, puzzle, eff, centre);
}

/**
 * The Check button's question (SPEC §7.7): the oldest mark on the board that
 * is not in the answer, as the same mistake hint `hint` would give, or null
 * when every mark so far is right. Only the mistake half of `hint`, so it
 * never pays for a trial or a reveal. Same arguments, same purity.
 *
 * @returns {object|null} a `kind: 'mistake'` Hint (SPEC §7.1), or null
 */
export function mistake(grid, puzzle, state, history = [], opts = {}) {
  if (!(puzzle && puzzle.clues)) throw new Error('mistake: the puzzle has no clues');
  if (!puzzle.loop) throw new Error('mistake: the puzzle has no loop — Check needs the answer (SPEC §7.7)');
  const eff = effectiveEdges(grid, state);
  return findMistake(grid, puzzle, state, eff, history || [], opts.branch ?? null);
}

// ---------------------------------------------------------------------------
// Geometry: where her attention is
// ---------------------------------------------------------------------------

function edgeCentre(grid, e) {
  const { a, b } = grid.edges[e];
  return { x: (grid.vertices[a].x + grid.vertices[b].x) / 2, y: (grid.vertices[a].y + grid.vertices[b].y) / 2 };
}

function anchorCentre(grid, anchor) {
  if (anchor.face !== undefined) return { x: grid.faces[anchor.face].cx, y: grid.faces[anchor.face].cy };
  if (anchor.vertex !== undefined) return grid.vertices[anchor.vertex];
  return edgeCentre(grid, anchor.edge);
}

/** The id inside an anchor, for the last tie-break. */
function anchorId(anchor) {
  if (anchor.face !== undefined) return anchor.face;
  if (anchor.vertex !== undefined) return anchor.vertex;
  return anchor.edge;
}

function dist2(p, q) {
  const dx = p.x - q.x;
  const dy = p.y - q.y;
  return dx * dx + dy * dy;
}

/**
 * Where her last move was: the centroid of everything that differs between
 * the top of the undo stack and now (SPEC §7.3). One move is usually one
 * edge, but *Start over* and a coalesced drag are several, and the centroid
 * is the honest answer for both. With no history — a freshly loaded board —
 * the middle of the board, so the first hint is not stuck in a corner.
 */
function lastMoveCentre(grid, state, history) {
  const prev = history.length ? history[history.length - 1] : null;
  let sx = 0;
  let sy = 0;
  let n = 0;
  if (prev && prev.edges && prev.paint) {
    for (let e = 0; e < state.edges.length; e++) {
      if (prev.edges[e] === state.edges[e]) continue;
      const c = edgeCentre(grid, e);
      sx += c.x;
      sy += c.y;
      n++;
    }
    for (let f = 0; f < state.paint.length; f++) {
      if (prev.paint[f] === state.paint[f]) continue;
      sx += grid.faces[f].cx;
      sy += grid.faces[f].cy;
      n++;
    }
  }
  if (n === 0) return { x: grid.bounds.w / 2, y: grid.bounds.h / 2 };
  return { x: sx / n, y: sy / n };
}

// ---------------------------------------------------------------------------
// Counting: the shared first half of every rule
// ---------------------------------------------------------------------------

/**
 * Lines and open edges per face and per vertex, from a set of marks. The same
 * counters `solver.js` keeps incrementally; here it is one pass, because a
 * hint is computed once per press and not thousands of times per puzzle.
 */
function tally(grid, marks) {
  const fLine = new Int32Array(grid.faces.length);
  const fUnk = new Int32Array(grid.faces.length);
  const vLine = new Int32Array(grid.vertices.length);
  const vUnk = new Int32Array(grid.vertices.length);
  let lines = 0;
  for (let e = 0; e < marks.length; e++) {
    const { a, b, faces } = grid.edges[e];
    const m = marks[e];
    if (m === UNKNOWN) {
      for (const f of faces) fUnk[f]++;
      vUnk[a]++;
      vUnk[b]++;
    } else if (m === LINE) {
      lines++;
      for (const f of faces) fLine[f]++;
      vLine[a]++;
      vLine[b]++;
    }
  }
  return { fLine, fUnk, vLine, vUnk, lines };
}

/**
 * The connected runs of lines, as a component id per vertex (−1 for a vertex
 * with no line) and the number of lines in each component. `solver.js` gets
 * this from its union–find; a hint can afford the flood fill.
 */
function lineComponents(grid, marks, vLine) {
  const comp = new Int32Array(grid.vertices.length).fill(-1);
  const compLines = [];
  const stack = [];
  for (let v = 0; v < comp.length; v++) {
    if (comp[v] >= 0 || vLine[v] === 0) continue;
    const id = compLines.length;
    compLines.push(0);
    comp[v] = id;
    stack.length = 0;
    stack.push(v);
    while (stack.length) {
      const x = stack.pop();
      for (const e of grid.vertexEdges[x]) {
        if (marks[e] !== LINE) continue;
        const { a, b } = grid.edges[e];
        const y = a === x ? b : a;
        if (comp[y] >= 0) continue;
        comp[y] = id;
        stack.push(y);
      }
    }
  }
  for (let e = 0; e < marks.length; e++) {
    if (marks[e] !== LINE) continue;
    compLines[comp[grid.edges[e].a]]++;
  }
  return { comp, compLines };
}

/** The UNKNOWN edges of a list, each with the mark a rule would give it. */
function openEdges(edges, marks, mark) {
  const out = [];
  for (const e of edges) if (marks[e] === UNKNOWN) out.push({ e, mark });
  return out;
}

// ---------------------------------------------------------------------------
// Stage 1 — tier 1, one step (SPEC §7.3)
// ---------------------------------------------------------------------------

/**
 * Every tier-1 rule that fires on these marks *right now*, as candidates.
 *
 * These are `solver.js`'s `faceRule`, `vertexRule` and `loopSweep`, split by
 * the rule names of §7.3 and reported rather than applied. A rule is a
 * candidate only when it has at least one mark to place, which is what makes
 * "no candidate" mean "the tier-1 fixpoint would make no progress either".
 *
 * @returns {{rule: string, anchor: object, edges: {e: number, mark: number}[]}[]}
 */
function scanTier1(grid, clues, marks) {
  const t = tally(grid, marks);
  const out = [];

  for (let f = 0; f < grid.faces.length; f++) {
    const want = clues[f];
    if (want < 0 || t.fUnk[f] === 0) continue;
    const face = grid.faces[f];
    if (t.fLine[f] === want) {
      out.push({
        rule: want === 0 ? 'zero' : 'clue-full',
        anchor: { face: f },
        edges: openEdges(face.edges, marks, CROSS),
      });
    } else if (t.fLine[f] + t.fUnk[f] === want) {
      out.push({ rule: 'clue-needs-all', anchor: { face: f }, edges: openEdges(face.edges, marks, LINE) });
    }
  }

  for (let v = 0; v < grid.vertices.length; v++) {
    const unk = t.vUnk[v];
    if (unk === 0) continue;
    const line = t.vLine[v];
    const adj = grid.vertexEdges[v];
    if (line === 2) {
      out.push({ rule: 'corner-two', anchor: { vertex: v }, edges: openEdges(adj, marks, CROSS) });
    } else if (line === 1 && unk === 1) {
      out.push({ rule: 'corner-one', anchor: { vertex: v }, edges: openEdges(adj, marks, LINE) });
    } else if (line === 0 && unk === 1) {
      out.push({ rule: 'corner-dead', anchor: { vertex: v }, edges: openEdges(adj, marks, CROSS) });
    }
  }

  // The premature-loop rule. An open edge whose two ends are the two ends of
  // one open path would close a loop; if that loop cannot be the whole answer
  // — some clue still unmet after it, or a line stranded outside it — the edge
  // is a cross. `unmet` counts clues above 0 that are not yet reached, exactly
  // as the solver's does, and the edge's own two faces count towards meeting
  // one: the edge that closes the loop can be the edge that satisfies the last
  // clue.
  const { comp, compLines } = lineComponents(grid, marks, t.vLine);
  let unmet = 0;
  for (let f = 0; f < clues.length; f++) if (clues[f] > 0 && t.fLine[f] !== clues[f]) unmet++;
  for (let e = 0; e < marks.length; e++) {
    if (marks[e] !== UNKNOWN) continue;
    const { a, b, faces } = grid.edges[e];
    if (t.vLine[a] !== 1 || t.vLine[b] !== 1) continue;
    if (comp[a] < 0 || comp[a] !== comp[b]) continue;
    let after = unmet;
    for (const f of faces) if (clues[f] > 0 && t.fLine[f] + 1 === clues[f]) after--;
    if (after > 0 || compLines[comp[a]] !== t.lines) {
      out.push({ rule: 'loop-close', anchor: { edge: e }, edges: [{ e, mark: CROSS }] });
    }
  }

  return out;
}

/** Are all of this candidate's marks already drawn on screen by the helper? */
function allShown(cand, shown) {
  for (const { e } of cand.edges) if (!shown[e]) return false;
  return true;
}

/**
 * The best of the rules that fire (SPEC §7.3): a rule that draws a line beats
 * one that only crosses, then the nearest to her last move, then the lowest
 * anchor id. The last two tie-breaks are there so that the same board always
 * gives the same hint — pressing Hint twice must not wander.
 */
function bestRule(grid, cands, centre) {
  let best = null;
  let bestKey = null;
  for (const cand of cands) {
    const key = [
      cand.edges.some((m) => m.mark === LINE) ? 0 : 1,
      dist2(anchorCentre(grid, cand.anchor), centre),
      anchorId(cand.anchor),
      RULES.indexOf(cand.rule),
    ];
    if (!bestKey || lexLess(key, bestKey)) {
      best = cand;
      bestKey = key;
    }
  }
  return best;
}

function lexLess(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/**
 * Stage 1 (SPEC §7.3).
 *
 * The one wrinkle is the helper. A rule whose marks are all already on screen
 * at `autoX` is dropped, because telling her to draw an X she can already see
 * is not a hint. When *every* rule that fires is on screen, dropping them all
 * would leave stage 2 explaining that "no single rule settles this" about an
 * edge a single rule settles — so instead we take the crosses she can see as
 * read and look again, which is the same tier-1 scan one step further on. The
 * marks it then offers are marks the board does not show her yet, and the
 * sentence is true of the board as she sees it.
 *
 * Returns the hint, or — when no rule has anything new — the marks the scan
 * ended on (the effective edges plus any helper crosses it took as read),
 * which is what stage 1a looks for patterns on.
 *
 * @returns {{hint: object|null, marks: Uint8Array}}
 */
function ruleHint(grid, puzzle, eff, centre, autoX) {
  let marks = eff;
  for (;;) {
    const cands = scanTier1(grid, puzzle.clues, marks);
    if (cands.length === 0) return { hint: null, marks };
    const shown = autoCrosses(grid, puzzle, marks, autoX);
    const fresh = cands.filter((c) => !allShown(c, shown));
    if (fresh.length > 0) return { hint: finishRule(grid, puzzle, bestRule(grid, fresh, centre)), marks };
    marks = marks === eff ? Uint8Array.from(eff) : marks;
    for (const cand of cands) for (const { e, mark } of cand.edges) marks[e] = mark;
  }
}

function finishRule(grid, puzzle, cand) {
  const h = {
    kind: 'rule',
    rule: cand.rule,
    tier: 1,
    scope: 'board',
    abandon: false,
    anchor: cand.anchor,
    edges: cand.edges,
    paint: [],
    movesAgo: null,
    text: '',
  };
  h.text = hintText(h, puzzle);
  return h;
}

// ---------------------------------------------------------------------------
// Stage 1a — a named pattern (SPEC §7.3, §9)
// ---------------------------------------------------------------------------

/** Catalogue position of each pattern, for the tie-break. */
const PATTERN_ORDER = new Map(PATTERNS.map((p, i) => [p.id, i]));

/**
 * Stage 1a: tier 1 has nothing new, so look for a pattern from the field
 * guide with at least one mark still open on `marks` — the board as she sees
 * it, helper crosses included. Nearest her last move first (the anchor is the
 * instance's first face), then catalogue order, then anchor id. The hint
 * places only the instance's marks not on the board yet.
 *
 * A pattern is a trial somebody already ran and named, so it goes before the
 * anonymous one. Every template is proved by exhaustive local enumeration,
 * with one degenerate exception — a puzzle whose whole answer is a loop inside
 * the pattern (SPEC §9.2) — and an instance that disagrees with `puzzle.loop`
 * is dropped for that reason alone. That is a guard, not a peek: the board is
 * clean by now, so on any other puzzle the instance agrees anyway.
 */
function patternHint(grid, puzzle, marks, centre) {
  const instances = findPatterns(grid, puzzle.clues, marks);
  if (instances.length === 0) return null;
  const onLoop = new Uint8Array(grid.edges.length);
  for (const e of puzzle.loop) onLoop[e] = 1;

  let best = null;
  let bestKey = null;
  for (const inst of instances) {
    const fresh = inst.edges.filter((m) => marks[m.e] === UNKNOWN);
    if (fresh.length === 0) continue;
    if (inst.edges.some((m) => m.mark !== (onLoop[m.e] ? LINE : CROSS))) continue;
    const f = inst.faces[0];
    const key = [dist2({ x: grid.faces[f].cx, y: grid.faces[f].cy }, centre), PATTERN_ORDER.get(inst.id), f];
    if (!bestKey || lexLess(key, bestKey)) {
      best = { inst, fresh };
      bestKey = key;
    }
  }
  if (!best) return null;

  const h = {
    kind: 'pattern',
    rule: best.inst.id,
    tier: 2,
    scope: 'board',
    abandon: false,
    anchor: { face: best.inst.faces[0] },
    edges: best.fresh.map(({ e, mark }) => ({ e, mark })),
    paint: [],
    movesAgo: null,
    text: '',
  };
  h.text = hintText(h, puzzle);
  return h;
}

// ---------------------------------------------------------------------------
// Stage 2 — one trial, found by tier 2 and then proved on its own (SPEC §7.3)
// ---------------------------------------------------------------------------

/**
 * Stage 2: no tier-1 rule fires, so run the solver at tier 2 from what is on
 * the board, and take the edges it settles as *candidates* — not as the hint.
 *
 * The difference matters. Tier 2 settles its later edges from a board that
 * already carries its earlier deductions, so "tier 2 settled it" does not mean
 * "one trial from here refutes the other mark", and the §7.4 sentence claims
 * exactly the latter. So each candidate, nearest her last move first, is
 * checked by running that single trial; the first that survives the check is
 * the hint. One always does: tier 2's own first deduction is such a trial.
 *
 * Candidates the tier-1 fixpoint already reaches are dropped — with the
 * helper turned up, stage 1 can hand us a board whose fixpoint has moved on,
 * and those edges are tier-1 news, not tier-2 news.
 */
function trialHint(grid, puzzle, eff, centre) {
  const clues = puzzle.clues;
  const fix = solve(grid, clues, { maxTier: 1, edges: eff });
  if (fix.status === 'contradiction') return null;
  const two = solve(grid, clues, { maxTier: 2, edges: eff });
  if (two.status === 'contradiction') return null;

  const cands = [];
  for (let e = 0; e < eff.length; e++) {
    if (fix.edges[e] !== UNKNOWN || two.edges[e] === UNKNOWN) continue;
    cands.push({ e, mark: two.edges[e], d: dist2(edgeCentre(grid, e), centre) });
  }
  cands.sort((p, q) => (p.d - q.d) || (p.e - q.e));

  for (const cand of cands) {
    const probe = Uint8Array.from(eff);
    probe[cand.e] = cand.mark === LINE ? CROSS : LINE;
    if (solve(grid, clues, { maxTier: 1, edges: probe }).status !== 'contradiction') continue;
    const h = {
      kind: 'trial',
      rule: null,
      tier: 2,
      scope: 'board',
      abandon: false,
      anchor: { edge: cand.e },
      edges: [{ e: cand.e, mark: cand.mark }],
      paint: [],
      movesAgo: null,
      text: '',
    };
    h.text = hintText(h, puzzle);
    return h;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Stage 3 — the reveal (SPEC §7.3)
// ---------------------------------------------------------------------------

/**
 * When no short rule reaches it, one edge of the answer: the open loop edge
 * nearest her last move, preferring one that belongs to a clue still unmet,
 * since that is where the board is still saying something.
 *
 * The sentence admits what this is. The `tier` is the puzzle's own, so the
 * UI can say "this is an Expert board" rather than implying the hint failed.
 */
function revealHint(grid, puzzle, eff, centre) {
  const t = tally(grid, eff);
  const clues = puzzle.clues;
  const unmetEdge = (e) => {
    for (const f of grid.edges[e].faces) if (clues[f] >= 0 && t.fLine[f] !== clues[f]) return 0;
    return 1;
  };

  let pool = puzzle.loop.filter((e) => eff[e] === UNKNOWN).map((e) => ({ e, mark: LINE }));
  if (pool.length === 0) {
    // Unreachable on a sound puzzle: every loop edge drawn is a solved board,
    // and `hint` returned null long before here. Kept so that the function is
    // total — a Hint button that throws is worse than one that says the dull
    // truth.
    for (let e = 0; e < eff.length; e++) if (eff[e] === UNKNOWN) pool.push({ e, mark: CROSS });
  }
  if (pool.length === 0) return null;

  let best = null;
  let bestKey = null;
  for (const cand of pool) {
    const key = [unmetEdge(cand.e), dist2(edgeCentre(grid, cand.e), centre), cand.e];
    if (!bestKey || lexLess(key, bestKey)) {
      best = cand;
      bestKey = key;
    }
  }

  const h = {
    kind: 'reveal',
    rule: null,
    tier: TIER_OF_LABEL[puzzle.gradedAs] ?? TIER_OF_LABEL[puzzle.difficulty] ?? 4,
    scope: 'board',
    abandon: false,
    anchor: { edge: best.e },
    edges: [best],
    paint: [],
    movesAgo: null,
    text: '',
  };
  h.text = hintText(h, puzzle);
  return h;
}

// ---------------------------------------------------------------------------
// Mistakes (SPEC §7.2)
// ---------------------------------------------------------------------------

/**
 * The faces inside the answer's loop: flood the board from its border with
 * the loop as a wall, and whatever the flood did not reach is inside. This is
 * what turns a wrong *edge* into a wrong *paint* — the paint she made is only
 * a mistake against the answer's own inside/outside, never against a
 * neighbour.
 */
function insideOfLoop(grid, onLoop) {
  const outside = new Uint8Array(grid.faces.length);
  const stack = [];
  for (let f = 0; f < grid.faces.length; f++) {
    const face = grid.faces[f];
    for (let k = 0; k < face.edges.length; k++) {
      if (face.neighbours[k] === null && !onLoop[face.edges[k]] && !outside[f]) {
        outside[f] = 1;
        stack.push(f);
      }
    }
  }
  while (stack.length) {
    const f = stack.pop();
    const face = grid.faces[f];
    for (let k = 0; k < face.edges.length; k++) {
      const nb = face.neighbours[k];
      if (nb === null || outside[nb] || onLoop[face.edges[k]]) continue;
      outside[nb] = 1;
      stack.push(nb);
    }
  }
  const inside = new Uint8Array(grid.faces.length);
  for (let f = 0; f < inside.length; f++) inside[f] = outside[f] ? 0 : 1;
  return inside;
}

/**
 * When the mark now on the board was put there: the last state in the undo
 * stack that disagreed with it, plus one, or 0 if none did — which means it
 * was already there when the history began. `movesAgo` counts back from now,
 * so a mark set by the move that produced this very state is 0.
 *
 * Dating it by its *last* setting, not its first, is what makes a mark that
 * was rubbed out and drawn again the youngest rather than the oldest.
 *
 * @param {object[]} history
 * @param {(s: object) => number} read the mark out of a state
 * @param {number} now its value now
 */
function setAtOf(history, read, now) {
  let at = 0;
  for (let i = 0; i < history.length; i++) if (read(history[i]) !== now) at = i + 1;
  return at;
}

/**
 * Oldest first (SPEC §7.2): by when the mark was set, then an explicit edge
 * before a paint, then the lower id. The last two only matter for marks that
 * were already down when the history began, which all date from move 0.
 */
function byAge(a, b) {
  return (a.setAt - b.setAt) || (a.source - b.source) || (a.id - b.id);
}

/**
 * The oldest mark on the board that is not in the answer (SPEC §7.2), or null
 * when every mark agrees with it.
 *
 * Oldest wins because a mark deduced from a wrong mark is always younger than
 * the mark it came from, so the oldest is the one she actually got wrong and
 * the rest may well disappear once it is fixed. Ties — which only happen for
 * marks already in place when the history began — go to an explicit mark
 * before a paint, then to the lower id.
 *
 * With a branch open the answer is the same mark, but it need not be the same
 * *unit*: see the tail of this function and SPEC §7.6.
 */
function findMistake(grid, puzzle, state, eff, history, branch) {
  const onLoop = new Uint8Array(grid.edges.length);
  for (const e of puzzle.loop) onLoop[e] = 1;

  let inside = null;
  const cands = [];
  const seenEdge = new Set();
  const seenFace = new Set();

  for (let e = 0; e < eff.length; e++) {
    const mark = eff[e];
    if (mark === UNKNOWN) continue;
    const want = onLoop[e] ? LINE : CROSS;
    if (mark === want) continue;

    if (state.edges[e] !== UNKNOWN) {
      // Her own mark, and it is not in the answer.
      if (seenEdge.has(e)) continue;
      seenEdge.add(e);
      cands.push({
        source: 0,
        id: e,
        setAt: setAtOf(history, (s) => s.edges[e], state.edges[e]),
        anchor: { edge: e },
        edges: [{ e, mark: want }],
        paint: [],
      });
      continue;
    }

    // It came from her paint, so the mistake is the paint, not the edge — and
    // it is the side whose paint disagrees with the answer's own inside and
    // outside. Exactly one side can be: the implied mark reads the *difference*
    // between the two paints, so flipping both would imply the same mark and
    // the edge would not be wrong at all. A paint she has over-ridden never
    // gets here either, because an over-ridden edge keeps her explicit mark
    // and so is judged as one.
    if (!inside) inside = insideOfLoop(grid, onLoop);
    for (const f of grid.edges[e].faces) {
      const p = state.paint[f];
      if (p === NONE) continue;
      const right = inside[f] ? INSIDE : OUTSIDE;
      if (p === right || seenFace.has(f)) continue;
      seenFace.add(f);
      cands.push({
        source: 1,
        id: f,
        setAt: setAtOf(history, (s) => s.paint[f], p),
        anchor: { face: f },
        edges: [],
        paint: [{ f, paint: right }],
      });
    }
  }

  if (cands.length === 0) return null;
  cands.sort(byAge);
  const pick = cands[0];

  // SPEC §7.6. The oldest wrong mark is the same one either way; the branch
  // only decides which unit is at fault. If `branchMarks` flags that mark it
  // went down after the snapshot, so what has failed is the hypothesis and not
  // one stroke of it — every branch mark rests on the first one — so the whole
  // branch goes and the anchor is that first mark. If the flag is off, the mark
  // is wrong in the snapshot too: an ordinary §7.2 mistake, and abandoning the
  // branch would not cure it.
  if (branch) {
    const marks = branchMarks(grid, branch, state);
    const flagged = pick.source === 0 ? marks.edges[pick.id] : marks.paint[pick.id];
    const first = flagged ? firstBranchMark(state, history, marks) : null;
    if (first) return mistakeHint(puzzle, history, first, 'branch');
  }
  return mistakeHint(puzzle, history, pick, 'board');
}

/**
 * The branch's first mark: the oldest of the marks `branchMarks` flags, dated
 * and tie-broken exactly as §7.2 dates a wrong one.
 *
 * Never empty where it is called from: a wrong branch mark is itself either a
 * marked edge or a painted face, so it is among `branchCandidates`.
 */
function firstBranchMark(state, history, marks) {
  const cands = branchCandidates(state, history, marks);
  cands.sort(byAge);
  return cands[0] ?? null;
}

/**
 * Every branch mark she can actually see, dated as §7.2 dates a wrong one.
 *
 * Only an explicit edge that is marked now and a face that is painted now are
 * candidates. A flagged *effective* edge with no explicit mark on it is implied
 * by paint, and its explicit origin is that paint, so it is the face that gets
 * the blame and the halo, exactly as §7.2 does with a wrong implied mark. A
 * flag left by a mark she rubbed out inside the branch is not a mark either,
 * and there would be nothing to anchor on.
 */
function branchCandidates(state, history, marks) {
  const cands = [];
  for (let e = 0; e < marks.edges.length; e++) {
    if (!marks.edges[e] || state.edges[e] === UNKNOWN) continue;
    const mark = state.edges[e];
    cands.push({
      source: 0, id: e, anchor: { edge: e }, edges: [], paint: [],
      setAt: setAtOf(history, (s) => s.edges[e], mark),
    });
  }
  for (let f = 0; f < marks.paint.length; f++) {
    if (!marks.paint[f] || state.paint[f] === NONE) continue;
    const p = state.paint[f];
    cands.push({
      source: 1, id: f, anchor: { face: f }, edges: [], paint: [],
      setAt: setAtOf(history, (s) => s.paint[f], p),
    });
  }
  return cands;
}

/**
 * The branch's first move, for the board to set apart (SPEC §3.3): every
 * visible branch mark that went down at the oldest date, so a stroke that drew
 * several edges at once is one move here as it is on the undo stack. It is the
 * hypothesis — the mark to come back and flip when the branch runs into a
 * contradiction. The hint's §7.6 anchor is always one of these.
 *
 * Derived, never stored, like the branch flags themselves: rub the first mark
 * out and the next-oldest becomes the first.
 *
 * @returns {{edges: number[], faces: number[]}} empty with no branch, or a
 *          branch with nothing in it yet
 */
export function branchFirst(grid, branch, state, history = []) {
  const out = { edges: [], faces: [] };
  if (!branch) return out;
  const cands = branchCandidates(state, history, branchMarks(grid, branch, state));
  if (cands.length === 0) return out;
  let at = Infinity;
  for (const c of cands) if (c.setAt < at) at = c.setAt;
  for (const c of cands) {
    if (c.setAt !== at) continue;
    if (c.source === 0) out.edges.push(c.id);
    else out.faces.push(c.id);
  }
  return out;
}

/**
 * One mistake hint (SPEC §7.1). A `'branch'` one names no mark to change —
 * the cure is to abandon the branch — which is why the candidate it is built
 * from brings empty `edges` and `paint` of its own.
 */
function mistakeHint(puzzle, history, pick, scope) {
  const h = {
    kind: 'mistake',
    rule: null,
    tier: 0,
    scope,
    abandon: scope === 'branch',
    anchor: pick.anchor,
    edges: pick.edges,
    paint: pick.paint,
    movesAgo: history.length - pick.setAt,
    text: '',
  };
  h.text = hintText(h, puzzle);
  return h;
}

// ---------------------------------------------------------------------------
// The sentence (SPEC §7.4)
// ---------------------------------------------------------------------------

const MARK_NAME = { [LINE]: 'line', [CROSS]: 'cross' };

function plural(n, one, many) {
  return n === 1 ? one : many;
}

/**
 * "3 moves ago", or "your last move" for a mark that has just gone down. The
 * subject is named because the branch row talks about a mark other than the
 * one its sentence started with (SPEC §7.4); at 0 moves every row says the
 * same short thing.
 */
function whenClause(movesAgo, verb, subject = 'It') {
  if (!movesAgo) return 'It was your last move.';
  return `${subject} ${verb} ${movesAgo} ${plural(movesAgo, 'move', 'moves')} ago.`;
}

/**
 * The clue-needs-all sentence. `k` sides are open and all of them are wanted:
 * that is every line the clue has when `k` equals it, and otherwise the rest,
 * which the sentence has to say or "this 3 has only 2 sides" reads as a
 * mistake.
 */
function needsAllText(n, k) {
  const wants = k === n
    ? `needs ${n} ${plural(n, 'line', 'lines')}`
    : `needs ${k} more ${plural(k, 'line', 'lines')}`;
  const so = k === 1 ? 'it is a line' : k === 2 ? 'both are lines' : 'they are all lines';
  return `This ${n} ${wants} and has only ${k} ${plural(k, 'side', 'sides')} open, so ${so}.`;
}

/**
 * The one sentence a hint shows (SPEC §7.4). Exported so the tests can hold
 * the table to its word, and so the UI never has to build a sentence itself.
 *
 * @param {object} h a Hint
 * @param {{clues: ArrayLike<number>}} puzzle
 * @returns {string}
 */
export function hintText(h, puzzle) {
  if (!h) return '';
  const edges = h.edges || [];
  const paint = h.paint || [];
  const clues = (puzzle && puzzle.clues) || [];

  if (h.kind === 'mistake') {
    if (h.scope === 'branch') {
      // The branch row (§7.6) names no mark to change: the unit at fault is
      // the hypothesis, and the date is its first mark's, not this hint's own.
      return `This what-if cannot be the answer. ${whenClause(h.movesAgo, 'went down', 'Its first mark')}`;
    }
    if (paint.length) {
      // The paint in the hint is the one she should have; the one she has is
      // the other, since a cell with no paint can never disagree with the loop.
      const right = paint[0].paint === INSIDE ? 'inside' : 'outside';
      const wrong = paint[0].paint === INSIDE ? 'outside' : 'inside';
      return `This cell is painted ${wrong}, but in the answer it is ${right}. ${whenClause(h.movesAgo, 'was painted')}`;
    }
    const wrong = edges[0].mark === LINE ? 'cross' : 'line';
    return `This ${wrong} is the oldest mark that is not in the answer. ${whenClause(h.movesAgo, 'went down')}`;
  }

  if (h.kind === 'trial') {
    // The mark named is the one that fails, not the one we place: the
    // argument is "suppose the other thing, and watch it break".
    const supposed = MARK_NAME[edges[0].mark === LINE ? CROSS : LINE];
    return `No single rule settles this. Suppose this edge is a ${supposed} and follow it: it runs into a contradiction, so it is a ${MARK_NAME[edges[0].mark]}.`;
  }

  if (h.kind === 'reveal') {
    return `No short rule reaches this. In the answer this edge is a ${MARK_NAME[edges[0].mark]}.`;
  }

  if (h.kind === 'pattern') {
    // The card's title, then its own sentence (SPEC §7.4, §9.1).
    const p = patternById(h.rule);
    if (!p) throw new Error(`hintText: unknown pattern ${JSON.stringify(h.rule)}`);
    return `${p.name}. ${p.text}`;
  }

  const n = h.anchor && h.anchor.face !== undefined ? clues[h.anchor.face] : -1;
  switch (h.rule) {
    case 'zero':
      return 'A 0 has no lines, so every side of it is a cross.';
    case 'clue-full':
      return `This ${n} already has its ${n === 1 ? 'line' : `${n} lines`}, so its other sides are crosses.`;
    case 'clue-needs-all':
      // The number of sides still open, which is how many lines are wanted —
      // never the clue itself, which is only the same when the cell is empty.
      return needsAllText(n, edges.length);
    case 'corner-two':
      return 'This dot already has two lines, so its other edges are crosses.';
    case 'corner-one':
      return 'A line cannot stop at a dot, and from this dot there is only one way on.';
    case 'corner-dead':
      return 'Only one open edge meets this dot, and a line cannot end here, so it is a cross.';
    case 'loop-close':
      return 'Joining these two ends would close the loop too soon, so this edge is a cross.';
    default:
      throw new Error(`hintText: unknown hint ${JSON.stringify(h.kind)}/${JSON.stringify(h.rule)}`);
  }
}
