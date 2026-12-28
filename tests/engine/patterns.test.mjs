// The field guide's patterns. SPEC.md §9 is the contract, §8's "(Patterns,
// §9:)" bullet the invariant list.
//
// The star of this file is `localProof`, SPEC §9.2's exhaustive local
// enumeration. It is the oracle, and it is written to share nothing with
// src/patterns.js: it reads a pattern's template *pictures* with its own
// small parser, places them on a real board with its own arithmetic, and
// then simply tries every assignment of LINE/CROSS to the edges round the
// pattern that the rules of the game allow. A forced mark is proved when no
// such assignment breaks it. `forcedMarks` asks the same question the other
// way round, for completeness: which marks near the clues are the same in
// every assignment — and the picture must list exactly those.
//
// The matcher is then held to that oracle from both sides: every placement
// the test can make by hand must be reported by `findPatterns`, and every
// instance `findPatterns` reports on a real board must pass the oracle there
// and agree with the puzzle's answer.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { makeGrid } from '../../engine/grid.mjs';
import { newState, setEdge, effectiveEdges, isSolved, UNKNOWN, LINE, CROSS, NO_CLUE } from '../../engine/engine.mjs';
import { generate } from '../../engine/generator.mjs';
import { hint } from '../../engine/hint.mjs';
import {
  PATTERNS, patternById, findPatterns, spotted, lessonFor, lessonDone, lessonStage, lessonVariants, drill,
} from '../../engine/patterns.mjs';

// ---------------------------------------------------------------------------
// The test's own reading of a template picture
// ---------------------------------------------------------------------------
//
// A picture is drawn on the doubled lattice: character (x, y) is a dot when
// both are even, a cell when both are odd, and an edge otherwise. The legend
// (SPEC §9.1 says what a template is; this is how this repo draws one):
//
//   cell:  0–3 a clue   # a cell that must be off the board   space: anything
//   edge:  - | a given LINE   x a given CROSS
//          = ! a forced LINE  X a forced CROSS                 space: anything
//   dot:   + or space

function readPicture(rows) {
  const cells = [];
  const off = [];
  const given = [];
  const forced = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === ' ' || ch === '+') continue;
      const cell = x % 2 === 1 && y % 2 === 1;
      if (cell) {
        if (ch === '#') off.push({ x, y });
        else cells.push({ x, y, n: Number(ch) });
      } else if (ch === '-' || ch === '|') given.push({ x, y, mark: LINE });
      else if (ch === 'x') given.push({ x, y, mark: CROSS });
      else if (ch === '=' || ch === '!') forced.push({ x, y, mark: LINE });
      else if (ch === 'X') forced.push({ x, y, mark: CROSS });
      else throw new Error(`unreadable picture character ${JSON.stringify(ch)}`);
    }
  });
  return { cells, off, given, forced };
}

/** The eight symmetries of the square, as maps of a lattice point. */
const SYMMETRIES = [
  (x, y) => [x, y], (x, y) => [-x, y], (x, y) => [x, -y], (x, y) => [-x, -y],
  (x, y) => [y, x], (x, y) => [-y, x], (x, y) => [y, -x], (x, y) => [-y, -x],
];

/** Doubled-lattice point → what is there on this board, or null off it. */
function cellAt(grid, x, y) {
  const { rows, cols } = grid.spec;
  const c = (x - 1) / 2;
  const r = (y - 1) / 2;
  if (r < 0 || r >= rows || c < 0 || c >= cols) return null;
  return r * cols + c;
}

/** The edge whose midpoint is the doubled point (x, y), found by its two dots. */
function edgeAt(grid, x, y) {
  const { rows, cols } = grid.spec;
  let ax;
  let ay;
  let bx;
  let by;
  if (x % 2 !== 0) { ax = (x - 1) / 2; bx = ax + 1; ay = by = y / 2; } else { ax = bx = x / 2; ay = (y - 1) / 2; by = ay + 1; }
  if ([ax, bx].some((v) => v < 0 || v > cols) || [ay, by].some((v) => v < 0 || v > rows)) return null;
  const a = ay * (cols + 1) + ax;
  const b = by * (cols + 1) + bx;
  for (const e of grid.vertexEdges[a]) {
    const ed = grid.edges[e];
    if ((ed.a === a && ed.b === b) || (ed.a === b && ed.b === a)) return e;
  }
  throw new Error(`no edge between dots ${a} and ${b}`);
}

/**
 * Place a parsed picture on a board under a symmetry and an (even)
 * translation, applying SPEC §9.1's off-board rules. Returns null when the
 * placement is ruled out.
 */
function place(grid, pic, sym, tx, ty) {
  const at = (p) => {
    const [x, y] = SYMMETRIES[sym](p.x, p.y);
    return [x + tx, y + ty];
  };
  const faces = [];
  for (const c of pic.cells) {
    const f = cellAt(grid, ...at(c));
    if (f === null) return null;
    faces.push({ f, n: c.n });
  }
  for (const o of pic.off) if (cellAt(grid, ...at(o)) !== null) return null;
  const given = [];
  let offGiven = 0;
  for (const g of pic.given) {
    const e = edgeAt(grid, ...at(g));
    if (e === null) {
      if (g.mark !== CROSS) return null;
      offGiven++;
    } else given.push({ e, mark: g.mark });
  }
  const forced = [];
  for (const m of pic.forced) {
    const e = edgeAt(grid, ...at(m));
    if (e === null) {
      if (m.mark === LINE) return null;
    } else forced.push({ e, mark: m.mark });
  }
  return { faces, given, forced, offGiven };
}

// ---------------------------------------------------------------------------
// The oracle: SPEC §9.2's exhaustive local enumeration
// ---------------------------------------------------------------------------

/**
 * Every LINE/CROSS assignment to the edges round a pattern, filtered by
 * conditions every solution of every puzzle meets: the givens hold, the
 * pattern's clues are met, no dot has more than two lines, a dot all of whose
 * edges are in the neighbourhood has 0 or 2, and the lines close no loop.
 *
 * Instead of counting the survivors it asks, for each forced mark, whether
 * one survivor has the opposite mark — a depth-first search that stops at the
 * first. Pruning only ever rejects a partial assignment that already breaks
 * one of those conditions, so "no survivor" is exhaustive.
 *
 * `rings` grows the neighbourhood by that many rings of paper (every edge at
 * an end of one of its edges) before enumerating, for a picture whose
 * argument lives a dot further out than its clues' corners (`PROOF_RINGS`).
 * More paper is only more of the same necessary conditions, so a wider proof
 * is as sound as the narrow one; it is just slower, which is why it is per
 * pattern and not for all.
 *
 * @returns {{exists: boolean, broken: {e:number, mark:number}[], size: number}}
 */
function localProof(grid, faces, given, forced, rings = 0) {
  const verts = new Set();
  for (const { f } of faces) for (const v of grid.faces[f].vertices) verts.add(v);
  for (const { e } of [...given, ...forced]) { verts.add(grid.edges[e].a); verts.add(grid.edges[e].b); }
  let hood = new Set();
  for (const v of verts) for (const e of grid.vertexEdges[v]) hood.add(e);
  for (let k = 0; k < rings; k++) hood = ring(grid, hood);
  // Clue cells' edges first, so a clue that cannot be met fails early.
  const order = [];
  for (const { f } of faces) for (const e of grid.faces[f].edges) if (!order.includes(e)) order.push(e);
  for (const e of [...hood].sort((p, q) => p - q)) if (!order.includes(e)) order.push(e);

  const fixed = new Map(given.map(({ e, mark }) => [e, mark]));

  // Constraints, each with the edges it reads.
  const cons = [];
  for (const { f, n } of faces) cons.push({ edges: grid.faces[f].edges, ok: (l, open) => l <= n && l + open >= n });
  const allVerts = new Set();
  for (const e of hood) { allVerts.add(grid.edges[e].a); allVerts.add(grid.edges[e].b); }
  for (const v of allVerts) {
    const es = grid.vertexEdges[v];
    const full = es.every((e) => hood.has(e));
    const inHood = es.filter((e) => hood.has(e));
    cons.push({ edges: inHood, ok: full ? (l, open) => l <= 2 && (open > 0 || l === 0 || l === 2) : (l) => l <= 2 });
  }
  const consOf = new Map(order.map((e) => [e, []]));
  for (const c of cons) for (const e of c.edges) consOf.get(e).push(c);

  const mark = new Map();
  const check = (e) => {
    for (const c of consOf.get(e)) {
      let l = 0;
      let open = 0;
      for (const x of c.edges) {
        const m = mark.get(x);
        if (m === undefined) open++;
        else if (m === LINE) l++;
      }
      if (!c.ok(l, open)) return false;
    }
    return true;
  };
  const closesNoLoop = () => {
    const parent = new Map();
    const find = (v) => {
      while (parent.has(v) && parent.get(v) !== v) v = parent.get(v);
      return v;
    };
    for (const [e, m] of mark) {
      if (m !== LINE) continue;
      const a = find(grid.edges[e].a);
      const b = find(grid.edges[e].b);
      if (a === b) return false;
      parent.set(a, b);
      if (!parent.has(b)) parent.set(b, b);
    }
    return true;
  };
  const search = (i) => {
    if (i === order.length) return closesNoLoop();
    const e = order[i];
    const choices = fixed.has(e) ? [fixed.get(e)] : [LINE, CROSS];
    for (const m of choices) {
      mark.set(e, m);
      if (check(e) && search(i + 1)) return true;
    }
    mark.delete(e);
    return false;
  };
  const run = (extra) => {
    fixed.clear();
    for (const { e, mark: m } of given) fixed.set(e, m);
    if (extra) fixed.set(extra.e, extra.mark);
    mark.clear();
    return search(0);
  };

  const exists = run(null);
  const broken = [];
  for (const m of forced) {
    if (run({ e: m.e, mark: m.mark === LINE ? CROSS : LINE })) broken.push(m);
  }
  return { exists, broken, size: hood.size };
}

/** Every edge at any of these dots. */
function edgesAt(grid, verts) {
  const out = new Set();
  for (const v of verts) for (const e of grid.vertexEdges[v]) out.add(e);
  return out;
}

/** The dots at the ends of these edges. */
function endsOf(grid, edges) {
  const out = new Set();
  for (const e of edges) { out.add(grid.edges[e].a); out.add(grid.edges[e].b); }
  return out;
}

/**
 * SPEC §9.2's completeness neighbourhood: every edge at a corner of a clue
 * cell or at an end of a given. The picture's conclusion must be exactly the
 * edges here that one mark in every assignment.
 */
function completenessHood(grid, faces, given) {
  const verts = new Set();
  for (const { f } of faces) for (const v of grid.faces[f].vertices) verts.add(v);
  for (const v of endsOf(grid, given.map((g) => g.e))) verts.add(v);
  return edgesAt(grid, verts);
}

/** A region grown by one ring: every edge at an end of one of its edges. */
const ring = (grid, region) => edgesAt(grid, endsOf(grid, region));

/**
 * The marks of `target` that are the same in every assignment of LINE/CROSS
 * to `region` that keeps the givens, meets the clues, puts at most two lines
 * at every dot and exactly 0 or 2 at a dot all of whose edges are in the
 * region, and closes no loop — the conditions of `localProof`, asked the
 * other way round. One assignment is found, then each target edge is tried
 * with the other mark; every assignment found on the way rules out the
 * edges it flips, so most edges cost nothing. Givens are not reported.
 *
 * @returns {{exists: boolean, forced: {e:number, mark:number}[]}}
 */
function forcedMarks(grid, faces, given, target, region) {
  // Clue edges first, then outward, so constraints complete early.
  const order = [];
  const queued = new Set();
  const push = (e) => { if (region.has(e) && !queued.has(e)) { queued.add(e); order.push(e); } };
  for (const { f } of faces) for (const e of grid.faces[f].edges) push(e);
  for (let i = 0; queued.size < region.size; i++) {
    if (i === order.length) push([...region].find((e) => !queued.has(e)));
    for (const v of endsOf(grid, [order[i]])) for (const e of grid.vertexEdges[v]) push(e);
  }
  const cons = faces.map(({ f, n }) => ({ edges: grid.faces[f].edges, n }));
  for (const v of endsOf(grid, region)) {
    const es = grid.vertexEdges[v];
    cons.push({ edges: es.filter((e) => region.has(e)), full: es.every((e) => region.has(e)) });
  }
  const consOf = new Map(order.map((e) => [e, []]));
  for (const c of cons) for (const e of c.edges) consOf.get(e).push(c);

  const mark = new Map();
  const ok = (c) => {
    let l = 0;
    let open = 0;
    for (const x of c.edges) {
      const m = mark.get(x);
      if (m === undefined) open++;
      else if (m === LINE) l++;
    }
    if (c.n !== undefined) return l <= c.n && l + open >= c.n;
    return l <= 2 && !(c.full && open === 0 && l === 1);
  };
  // Union-find over dots, undone on backtrack, so a loop is refused the
  // moment its last line goes down.
  const parent = new Map();
  const root = (v) => { while (parent.has(v)) v = parent.get(v); return v; };
  let fixed;
  const search = (i) => {
    if (i === order.length) return true;
    const e = order[i];
    for (const m of fixed.has(e) ? [fixed.get(e)] : [LINE, CROSS]) {
      mark.set(e, m);
      let joined = null;
      let good = consOf.get(e).every(ok);
      if (good && m === LINE) {
        const a = root(grid.edges[e].a);
        const b = root(grid.edges[e].b);
        if (a === b) good = false;
        else { parent.set(a, b); joined = a; }
      }
      if (good && search(i + 1)) return true;
      if (joined !== null) parent.delete(joined);
    }
    mark.delete(e);
    return false;
  };
  const solve = (extra) => {
    fixed = new Map(given.map(({ e, mark: m }) => [e, m]));
    if (extra) fixed.set(extra.e, extra.mark);
    mark.clear();
    parent.clear();
    return search(0) ? new Map(mark) : null;
  };

  const first = solve(null);
  if (!first) return { exists: false, forced: [] };
  const isGiven = new Set(given.map((g) => g.e));
  const flipped = new Set();
  const forced = [];
  for (const e of [...target].sort((p, q) => p - q)) {
    if (isGiven.has(e) || flipped.has(e)) continue;
    const other = solve({ e, mark: first.get(e) === LINE ? CROSS : LINE });
    if (!other) { forced.push({ e, mark: first.get(e) }); continue; }
    for (const x of target) if (other.get(x) !== first.get(x)) flipped.add(x);
  }
  return { exists: true, forced };
}

/**
 * The test's placement of a picture: identity, on a 9×9, flush against the
 * frame on each side its `#` cells anchor to and as far from the frame as it
 * will go on every other side — so a border pattern sits on a plain stretch
 * of border, not in a corner it never asked for.
 */
function centred(pic) {
  const grid = makeGrid({ kind: 'square', rows: 9, cols: 9 });
  const pts = [...pic.cells, ...pic.given, ...pic.forced];
  const xs = pts.map((q) => q.x);
  const ys = pts.map((q) => q.y);
  const anchored = {
    left: pic.off.some((o) => o.x < Math.min(...xs)),
    right: pic.off.some((o) => o.x > Math.max(...xs)),
    top: pic.off.some((o) => o.y < Math.min(...ys)),
    bottom: pic.off.some((o) => o.y > Math.max(...ys)),
  };
  let best = null;
  for (let ty = -20; ty <= 20; ty += 2) {
    for (let tx = -20; tx <= 20; tx += 2) {
      const p = place(grid, pic, 0, tx, ty);
      if (!p) continue;
      // Distance from the unanchored frame to the nearest thing the picture
      // mentions; maximise it.
      let d = Infinity;
      for (const q of pts) {
        const x = q.x + tx;
        const y = q.y + ty;
        if (!anchored.left) d = Math.min(d, x);
        if (!anchored.top) d = Math.min(d, y);
        if (!anchored.right) d = Math.min(d, 18 - x);
        if (!anchored.bottom) d = Math.min(d, 18 - y);
      }
      if (!best || d > best.d) best = { d, p, tx, ty };
    }
  }
  return { grid, placed: best && best.p, tx: best && best.tx, ty: best && best.ty };
}

const pics = (p) => p.pictures.map(readPicture);

// ---------------------------------------------------------------------------
// The catalogue
// ---------------------------------------------------------------------------

describe('SPEC §9.1: the catalogue', () => {
  test('is a frozen array of square patterns with stable, unique ids', () => {
    assert.ok(Object.isFrozen(PATTERNS));
    assert.ok(PATTERNS.length >= 9);
    const ids = PATTERNS.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const p of PATTERNS) {
      assert.ok(Object.isFrozen(p), `${p.id} is not frozen`);
      assert.match(p.id, /^[a-z]+(-[a-z]+)*$/);
      assert.equal(p.grid, 'square');
      assert.ok(['clues', 'arrival'].includes(p.kind));
      assert.equal(typeof p.name, 'string');
      assert.ok(p.name.length > 3 && !p.name.endsWith('.'));
      // One sentence: ends with a full stop and has no other. And short:
      // "under about thirty words" (SPEC §9.1).
      assert.ok(p.text.endsWith('.'), `${p.id}: the text is not a sentence`);
      assert.equal(p.text.slice(0, -1).includes('. '), false, `${p.id}: the text is more than one sentence`);
      assert.ok(p.text.split(/\s+/).length <= 30, `${p.id}: the text runs past thirty words`);
      assert.ok(p.pictures.length >= 1);
    }
  });

  test('clue patterns come before arrival patterns, as the book has them', () => {
    const kinds = PATTERNS.map((p) => p.kind);
    assert.equal(kinds.lastIndexOf('clues') < kinds.indexOf('arrival'), true);
  });

  test('holds the patterns SPEC §9.1 names', () => {
    assert.deepEqual(PATTERNS.map((p) => p.id), [
      'corner-three', 'corner-one', 'corner-two', 'zero-three', 'zero-three-diagonal',
      'adjacent-threes', 'diagonal-threes', 'diagonal-threes-two', 'border-ones',
      'border-one-three', 'border-one-two-three', 'three-two-ones',
      // The second chapter from Para's pattern guide (2026-10-15), appended
      // within each kind so no older card moves within its chapter.
      'ones-between-threes', 'border-two-one-three', 'corner-ones', 'corner-one-three',
      'corner-two-three', 'corner-two-three-two',
      // Three more from the same guide, decided with the user the same day
      // and appended the same way.
      'corner-two-three-beside', 'corner-twos-odd',
      'line-into-three', 'line-into-one', 'three-closed-corner', 'one-closed-corner',
      'one-three-cross', 'two-one-three-cross', 'three-two-closed-corner', 'u-turn-three',
      'line-into-two-three',
    ]);
    assert.equal(patternById('adjacent-threes').name, 'Threes side by side');
    assert.equal(patternById('diagonal-threes-two').pictures.length, 2, '3-2-3 and 3-2-2-3');
    assert.equal(patternById('ones-between-threes').pictures.length, 2, 'the 3s across from each other, and both by one 1');
  });

  test('patternById finds each one and nothing else', () => {
    for (const p of PATTERNS) assert.equal(patternById(p.id), p);
    assert.equal(patternById('no-such-pattern'), null);
    assert.equal(patternById(undefined), null);
  });

  test('every picture reads, has a clue, and forces something', () => {
    for (const p of PATTERNS) {
      for (const pic of pics(p)) {
        assert.ok(pic.cells.length > 0, `${p.id}: no clue`);
        assert.ok(pic.forced.length > 0, `${p.id}: forces nothing`);
        assert.equal(pic.given.length > 0, p.kind === 'arrival', `${p.id}: givens and kind disagree`);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// SPEC §9.2 — the proof
// ---------------------------------------------------------------------------

describe('SPEC §9.2: every template proved by exhaustive local enumeration', () => {
  for (const p of PATTERNS) {
    test(`${p.id}`, () => {
      p.pictures.forEach((rows, k) => {
        const { grid, placed } = centred(readPicture(rows));
        assert.ok(placed, `${p.id} variant ${k}: the picture fits nowhere on a 9×9`);
        const r = localProof(grid, placed.faces, placed.given, placed.forced, PROOF_RINGS[p.id] ?? 0);
        assert.ok(r.exists, `${p.id} variant ${k}: no assignment at all — the premise is impossible`);
        assert.deepEqual(r.broken, [], `${p.id} variant ${k}: these forced marks are not forced`);
        assert.ok(r.size <= 64, `${p.id}: a neighbourhood of ${r.size} edges is not local`);
      });
    });
  }

  test('the oracle is not a rubber stamp: it rejects false patterns', () => {
    const { grid, placed } = centred(readPicture([
      '+ + +',
      '     ',
      '+ + +',
      ' 3!3 ',
      '+ + +',
    ]));
    // True: the shared edge of two 3s is a line.
    assert.deepEqual(localProof(grid, placed.faces, [], placed.forced).broken, []);
    // False: a lone 3's left side is not forced.
    const lone = centred(readPicture(['+ +', '!3 ', '+ +']));
    assert.equal(localProof(lone.grid, lone.placed.faces, [], lone.placed.forced).broken.length, 1);
    // False: two 1s side by side in the open (not on the border) do not
    // cross the edge between them.
    const ones = centred(readPicture(['+ + +', ' 1X1 ', '+ + +']));
    assert.equal(localProof(ones.grid, ones.placed.faces, [], ones.placed.forced).broken.length, 1);
    // Impossible premise: a 0 with a given line on it.
    const zero = centred(readPicture(['+-+', ' 0!', '+ +']));
    assert.equal(localProof(zero.grid, zero.placed.faces, zero.placed.given, zero.placed.forced).exists, false);
  });

  test('a widened neighbourhood is there only where the proof needs it (PROOF_RINGS)', () => {
    assert.ok(Object.keys(PROOF_RINGS).length > 0);
    for (const [id, rings] of Object.entries(PROOF_RINGS)) {
      const p = patternById(id);
      assert.ok(p, `${id} is not in the catalogue`);
      assert.ok(Number.isInteger(rings) && rings > 0, `${id}: ${rings} rings`);
      // One ring fewer and some picture of it no longer proves: the entry is
      // needed, so a stale one fails here.
      const short = p.pictures.some((rows) => {
        const { grid, placed } = centred(readPicture(rows));
        return localProof(grid, placed.faces, placed.given, placed.forced, rings - 1).broken.length > 0;
      });
      assert.ok(short, `${id} proves with ${rings - 1} ring(s): the entry is stale`);
    }
  });

  test('the widened oracle still rejects false patterns', () => {
    const lone = centred(readPicture(['+ +', '!3 ', '+ +']));
    assert.equal(localProof(lone.grid, lone.placed.faces, [], lone.placed.forced, 1).broken.length, 1);
    const ones = centred(readPicture(['+ + +', ' 1X1 ', '+ + +']));
    assert.equal(localProof(ones.grid, ones.placed.faces, [], ones.placed.forced, 2).broken.length, 1);
  });

  test('without the no-loop clause, threes side by side would not prove (§9.2’s one exception)', () => {
    // The domino round two 3s is a whole answer: it is why the clause is there.
    const grid = makeGrid({ kind: 'square', rows: 1, cols: 2 });
    const r = localProof(grid, [{ f: 0, n: 3 }, { f: 1, n: 3 }], [], []);
    assert.equal(r.exists, false, 'on a 1×2 board the only loop is the domino, which the clause excludes');
  });
});

describe('SPEC §9.2: every conclusion complete — no forced mark left out, none put in', () => {
  /** Edge → its place in the picture, for a message she can read. */
  const where = (grid, tx, ty) => ({ e, mark }) => {
    const { cols } = grid.spec;
    const { a, b } = grid.edges[e];
    const x = (a % (cols + 1)) + (b % (cols + 1)) - tx;
    const y = Math.floor(a / (cols + 1)) + Math.floor(b / (cols + 1)) - ty;
    return `(${x}, ${y}) ${mark === LINE ? 'line' : 'cross'}`;
  };

  for (const p of PATTERNS) {
    test(`${p.id}`, () => {
      p.pictures.forEach((rows, k) => {
        const { grid, placed, tx, ty } = centred(readPicture(rows));
        const hood = completenessHood(grid, placed.faces, placed.given);
        const region = ring(grid, hood);
        const { exists, forced } = forcedMarks(grid, placed.faces, placed.given, hood, region);
        assert.ok(exists, `${p.id} variant ${k}: no assignment at all`);
        const listed = sortMarks(placed.forced);
        const show = where(grid, tx, ty);
        const key = (m) => `${m.e}:${m.mark}`;
        const missing = forced.filter((m) => !listed.some((q) => key(q) === key(m))).map(show);
        const extra = listed.filter((m) => !forced.some((q) => key(q) === key(m))).map(show);
        assert.deepEqual(missing, [], `${p.id} variant ${k}: forced but not in the picture`);
        assert.deepEqual(extra, [], `${p.id} variant ${k}: in the picture but not forced in the neighbourhood`);
        // Wide enough: one more ring of paper forces nothing more in the
        // neighbourhood (measured stable to three rings, SPEC §9.2).
        const wider = forcedMarks(grid, placed.faces, placed.given, hood, ring(grid, region));
        assert.deepEqual(wider.forced, forced, `${p.id} variant ${k}: a wider region forces more`);
      });
    });
  }

  test('the odd run of 2s cuts across the corner: run out of the corner cell, it is only corner-two', () => {
    // Para's "odd 2's corner" is the diagonal from one border to the other,
    // which is corner-twos-odd. Three 2s running out of the corner cell along
    // the other diagonal force exactly the 2 in the corner's two lines.
    const { grid, placed } = centred(readPicture([
      '+ + + + + + +',
      '   #         ',
      '+ + +=+ + + +',
      ' # 2         ',
      '+ + + + + + +',
      '  !  2       ',
      '+ + + + + + +',
      '       2     ',
      '+ + + + + + +',
    ]));
    const hood = completenessHood(grid, placed.faces, placed.given);
    const { forced } = forcedMarks(grid, placed.faces, placed.given, hood, ring(grid, hood));
    assert.deepEqual(forced, sortMarks(placed.forced));
    assert.equal(forced.length, readPicture(patternById('corner-two').pictures[0]).forced.length);
  });

  test('the check bites both ways: a short conclusion and an overlong one are refused', () => {
    // A line meets a three, as first drawn: the 3's far corner left open.
    const short = centred(readPicture([
      '+ + +',
      '  |  ',
      '+X+ +',
      '   3!',
      '+ +=+',
    ]));
    const { grid, placed } = short;
    const hood = completenessHood(grid, placed.faces, placed.given);
    const { forced } = forcedMarks(grid, placed.faces, placed.given, hood, ring(grid, hood));
    assert.equal(forced.length, placed.forced.length + 2, 'two crosses at the far corner are owed');
    // Two 3s side by side leave the top edge of each 3 open either way, so
    // a picture that crossed one would list a mark that is not forced.
    const long = centred(readPicture(['+X+ +', ' 3!3 ', '+ + +']));
    const h2 = completenessHood(long.grid, long.placed.faces, []);
    const f2 = forcedMarks(long.grid, long.placed.faces, [], h2, ring(long.grid, h2)).forced;
    const top = long.placed.forced.find((m) => m.mark === CROSS).e;
    assert.ok(h2.has(top));
    assert.equal(f2.some((m) => m.e === top), false);
    assert.equal(f2.length, 5, 'the five marks of adjacent-threes, and no others');
  });
});

// ---------------------------------------------------------------------------
// The matcher, held to the oracle
// ---------------------------------------------------------------------------

/** A board with nothing but these clues and given marks. */
function boardWith(grid, faces, given) {
  const clues = new Int8Array(grid.faces.length).fill(NO_CLUE);
  for (const { f, n } of faces) clues[f] = n;
  const edges = new Uint8Array(grid.edges.length);
  for (const { e, mark } of given) edges[e] = mark;
  return { clues, edges };
}

const sortMarks = (ms) => [...ms].sort((a, b) => a.e - b.e || a.mark - b.mark);

describe('SPEC §9.3: findPatterns', () => {
  test('finds every placement the test can make by hand, under all eight symmetries, border included', () => {
    const grid = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    let placements = 0;
    for (const p of PATTERNS) {
      for (const pic of pics(p)) {
        for (let sym = 0; sym < 8; sym++) {
          for (let ty = -12; ty <= 12; ty += 2) {
            for (let tx = -12; tx <= 12; tx += 2) {
              const pl = place(grid, pic, sym, tx, ty);
              if (!pl) continue;
              if (p.kind === 'arrival' && pl.given.length === 0) continue;
              placements++;
              const { clues, edges } = boardWith(grid, pl.faces, pl.given);
              const found = findPatterns(grid, clues, edges).filter((i) => i.id === p.id);
              const want = JSON.stringify([pl.faces.map((x) => x.f).sort(), sortMarks(pl.given), sortMarks(pl.forced)]);
              const hit = found.find((i) => JSON.stringify([[...i.faces].sort(), sortMarks(i.given), sortMarks(i.edges)]) === want);
              assert.ok(hit, `${p.id} sym ${sym} at (${tx},${ty}) not reported`);
              // The anchor plays the picture's first clue (for a symmetric
              // pattern, either of the cells that can).
              assert.equal(clues[hit.faces[0]], pl.faces[0].n, `${p.id}: the anchor is not the picture's first clue`);
            }
          }
        }
      }
    }
    assert.ok(placements > 500, `only ${placements} placements tried`);
  });

  test('every border and corner placement is itself sound (the off-board rules of §9.1)', () => {
    // Where `place` drops a forced cross or reads a given cross off the
    // board, the oracle runs on the real board, where that edge does not
    // exist at all — so this checks the off-board rule, not just the template.
    const grid = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    let edgy = 0;
    const impossible = {};
    for (const p of PATTERNS) {
      for (const pic of pics(p)) {
        for (let sym = 0; sym < 8; sym++) {
          for (let ty = -12; ty <= 12; ty += 2) {
            for (let tx = -12; tx <= 12; tx += 2) {
              const pl = place(grid, pic, sym, tx, ty);
              if (!pl || (p.kind === 'arrival' && pl.given.length === 0)) continue;
              const dropped = pl.forced.length < pic.forced.length || pl.offGiven > 0;
              if (!dropped && pic.off.length === 0) continue;
              edgy++;
              const r = localProof(grid, pl.faces, pl.given, pl.forced, PROOF_RINGS[p.id] ?? 0);
              if (!r.exists) impossible[p.id] = (impossible[p.id] ?? 0) + 1;
              assert.deepEqual(r.broken, [], `${p.id} sym ${sym} (${tx},${ty}): not forced at the border`);
            }
          }
        }
      }
    }
    assert.ok(edgy > 50, `only ${edgy} border placements`);
    // A placement no puzzle can meet is vacuously sound, but it is allowed
    // only where the table below says so, and only for an arrival pattern,
    // whose givens are her marks and so can be wrong.
    assert.deepEqual(impossible, IMPOSSIBLE_AT_THE_BORDER, 'border placements whose premise is impossible');
    for (const id of Object.keys(IMPOSSIBLE_AT_THE_BORDER)) assert.equal(patternById(id).kind, 'arrival', id);
  });

  test('a card and the card it builds on are both reported, in book order, on one anchor', () => {
    // A 2 in the corner with a 3 beside it is also a 2 in the corner.
    const grid = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    const { clues, edges } = boardWith(grid, [{ f: 0, n: 2 }, { f: 1, n: 3 }], []);
    const found = findPatterns(grid, clues, edges);
    assert.deepEqual(found.map((i) => i.id), ['corner-two', 'corner-two-three-beside']);
    const [small, big] = found;
    assert.deepEqual(small.faces, [0]);
    assert.deepEqual(big.faces, [0, 1], 'both anchor on the 2, so a hint breaks the tie by book order');
    const key = (m) => `${m.e}:${m.mark}`;
    const bigKeys = new Set(big.edges.map(key));
    assert.ok(small.edges.every((m) => bigKeys.has(key(m))), 'the corner’s lines are among the card’s marks');
    assert.equal(big.edges.length, small.edges.length + 2);

    // One move that completes both is both finds, in book order … (the
    // corner's line down the left border: a last mark on the 3 would also
    // finish the three-closed-corner its border cross makes)
    const shared = small.edges.find((m) => !grid.faces[1].edges.includes(m.e));
    const before = Uint8Array.from(edges);
    for (const { e, mark } of big.edges) if (e !== shared.e) before[e] = mark;
    const after = Uint8Array.from(before);
    after[shared.e] = shared.mark;
    assert.deepEqual(spotted(grid, clues, before, after), ['corner-two', 'corner-two-three-beside']);
    // … and with the corner already done, the border cross going down last
    // is the larger card alone.
    const extra = big.edges.find((m) => m.mark === CROSS);
    assert.ok(!small.edges.some((q) => key(q) === key(extra)));
    const before2 = Uint8Array.from(edges);
    for (const { e, mark } of big.edges) if (e !== extra.e) before2[e] = mark;
    const after2 = Uint8Array.from(before2);
    after2[extra.e] = extra.mark;
    assert.deepEqual(spotted(grid, clues, before2, after2), ['corner-two-three-beside']);
  });

  test('and a hint names the smaller card first, then the larger with only its own marks', () => {
    // Both anchor on the 2, so §7.3's nearest-first ties and book order
    // decides: corner-two, then corner-two-three-beside for what is left.
    // The answer is the boundary of the three cells round the 2's inner corner.
    const spec = { kind: 'square', rows: 5, cols: 5 };
    const grid = makeGrid(spec);
    const inside = new Set([1, 5, 6]);
    const loop = [...grid.edges.keys()].filter((e) => grid.edges[e].faces.filter((f) => inside.has(f)).length === 1);
    const { clues } = boardWith(grid, [{ f: 0, n: 2 }, { f: 1, n: 3 }], []);
    const puzzle = { grid: spec, clues, loop, gradedAs: 'medium', difficulty: 'medium' };
    const [small, big] = findPatterns(grid, clues, new Uint8Array(grid.edges.length));
    const blank = newState(grid);
    const first = hint(grid, puzzle, blank, [], { autoX: 'off' });
    assert.equal(first.kind, 'pattern');
    assert.equal(first.rule, 'corner-two');
    assert.deepEqual(sortMarks(first.edges), small.edges);
    let state = blank;
    for (const { e, mark } of first.edges) state = setEdge(state, e, mark);
    const second = hint(grid, puzzle, state, [blank], { autoX: 'off' });
    assert.equal(second.kind, 'pattern');
    assert.equal(second.rule, 'corner-two-three-beside');
    const key = (m) => `${m.e}:${m.mark}`;
    assert.deepEqual(sortMarks(second.edges), big.edges.filter((m) => !small.edges.some((q) => key(q) === key(m))));
  });

  test('a placement reached by two symmetries is reported once', () => {
    const grid = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    const { clues, edges } = boardWith(grid, [{ f: 12, n: 3 }, { f: 13, n: 3 }], []);
    const found = findPatterns(grid, clues, edges).filter((i) => i.id === 'adjacent-threes');
    assert.equal(found.length, 1);
    assert.equal(found[0].faces[0], 12, 'the lower face anchors a symmetric pair');
    assert.equal(found[0].edges.length, 5);
  });

  test('a clue that differs, or a given that is missing, rules the placement out', () => {
    const grid = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    const a = boardWith(grid, [{ f: 12, n: 3 }, { f: 13, n: 2 }], []);
    assert.equal(findPatterns(grid, a.clues, a.edges).some((i) => i.id === 'adjacent-threes'), false);
    // A lone 3 in the middle with nothing on the board: no arrival pattern.
    const b = boardWith(grid, [{ f: 12, n: 3 }], []);
    assert.deepEqual(findPatterns(grid, b.clues, b.edges), []);
  });

  test('an arrival pattern needs a real given: the board’s own corner is not a closed corner', () => {
    const grid = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    const { clues, edges } = boardWith(grid, [{ f: 0, n: 3 }], []);
    const ids = findPatterns(grid, clues, edges).map((i) => i.id);
    assert.deepEqual(ids, ['corner-three']);
  });

  test('instances come in catalogue order, then by anchor face', () => {
    const grid = makeGrid({ kind: 'square', rows: 7, cols: 7 });
    const { clues, edges } = boardWith(grid, [
      { f: 0, n: 1 }, { f: 6, n: 3 }, { f: 30, n: 3 }, { f: 31, n: 3 }, { f: 16, n: 3 }, { f: 17, n: 3 },
    ], []);
    const found = findPatterns(grid, clues, edges);
    const rank = (i) => PATTERNS.findIndex((p) => p.id === i.id) * 1000 + i.faces[0];
    for (let k = 1; k < found.length; k++) assert.ok(rank(found[k - 1]) <= rank(found[k]));
    assert.deepEqual(found.map((i) => i.id), ['corner-three', 'corner-one', 'adjacent-threes', 'adjacent-threes']);
  });

  test('is [] on a grid that is not square', () => {
    for (const spec of [{ kind: 'hex', radius: 2 }, { kind: 'oct', rows: 3, cols: 3 }, { kind: 'cairo', rows: 3, cols: 3 }]) {
      const grid = makeGrid(spec);
      const clues = new Int8Array(grid.faces.length).fill(3);
      assert.deepEqual(findPatterns(grid, clues, new Uint8Array(grid.edges.length)), []);
    }
  });

  test('never mutates its inputs, and instances have the documented shape', () => {
    const grid = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    const { clues, edges } = boardWith(grid, [{ f: 0, n: 3 }, { f: 12, n: 3 }, { f: 13, n: 3 }], []);
    edges[0] = LINE;
    const before = JSON.stringify([[...clues], [...edges]]);
    const found = findPatterns(grid, clues, edges);
    assert.equal(JSON.stringify([[...clues], [...edges]]), before);
    for (const i of found) {
      assert.deepEqual(Object.keys(i).sort(), ['edges', 'faces', 'given', 'id']);
      assert.ok(i.faces.length > 0 && i.edges.length > 0);
      for (const m of [...i.given, ...i.edges]) {
        assert.deepEqual(Object.keys(m).sort(), ['e', 'mark']);
        assert.ok(m.mark === LINE || m.mark === CROSS);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// SPEC §8 — on real puzzles
// ---------------------------------------------------------------------------

/** Every instance reported on these marks agrees with the answer, and passes the oracle. */
function checkInstances(grid, puzzle, marks, where, counts, oracle) {
  const onLoop = new Set(puzzle.loop);
  for (const inst of findPatterns(grid, puzzle.clues, marks)) {
    if (counts) counts[inst.id] = (counts[inst.id] ?? 0) + 1;
    for (const { e, mark } of inst.edges) {
      assert.equal(mark, onLoop.has(e) ? LINE : CROSS, `${inst.id} at face ${inst.faces[0]} disagrees with the answer on ${puzzle.id} (${where})`);
    }
    for (const { e, mark } of inst.given) assert.equal(marks[e], mark, `${inst.id}: a given that is not on the board`);
    if (oracle) {
      const faces = inst.faces.map((f) => ({ f, n: puzzle.clues[f] }));
      const r = localProof(grid, faces, inst.given, inst.edges, PROOF_RINGS[inst.id] ?? 0);
      assert.deepEqual(r.broken, [], `${inst.id} at ${inst.faces[0]} fails the oracle on ${puzzle.id}`);
    }
  }
}

/** Hint, apply, repeat — the board positions a real solve passes through. */
function* hintWalk(grid, puzzle) {
  let state = newState(grid);
  const history = [];
  for (let n = 0; n < grid.edges.length + 8 && !isSolved(grid, puzzle, state); n++) {
    const h = hint(grid, puzzle, state, history);
    history.push(state);
    for (const { e, mark } of h.edges) state = setEdge(state, e, mark);
    yield effectiveEdges(grid, state);
  }
}

const SIZES = [5, 7, 10, 15, 20];
const LEVELS = ['easy', 'medium', 'hard', 'expert'];

describe('SPEC §8: every instance on a generated puzzle agrees with its answer', () => {
  const counts = {};
  test('on the blank board, every square preset and difficulty', () => {
    for (const n of SIZES) {
      for (const difficulty of LEVELS) {
        for (const seed of n <= 10 ? [1, 2] : [1]) {
          const puzzle = generate({ grid: { kind: 'square', rows: n, cols: n }, difficulty, seed });
          const grid = makeGrid(puzzle.grid);
          checkInstances(grid, puzzle, new Uint8Array(grid.edges.length), 'blank', counts, n <= 10);
        }
      }
    }
    // The clue patterns the generator actually makes. A pattern absent here
    // is not wrong, but it would never be found in the wild.
    for (const id of ['corner-two', 'adjacent-threes', 'diagonal-threes']) {
      assert.ok(counts[id] > 0, `${id} never occurs on a generated board`);
    }
  });

  test('three 2s across a corner on a real board agree with the answer, by the widened proof', () => {
    // Rare (SPEC §9.4), and absent from the boards above; this seed has one,
    // in its bottom-right corner. Should the generator change, a scan of
    // seeds finds another.
    const puzzle = generate({ grid: { kind: 'square', rows: 5, cols: 5 }, difficulty: 'easy', seed: 40 });
    const grid = makeGrid(puzzle.grid);
    const blank = new Uint8Array(grid.edges.length);
    const found = findPatterns(grid, puzzle.clues, blank).filter((i) => i.id === 'corner-twos-odd');
    assert.equal(found.length, 1, 'this seed no longer has three 2s across a corner');
    checkInstances(grid, puzzle, blank, 'blank', null, true);
  });

  test('and at every step of a hint-driven solve', () => {
    let positions = 0;
    let arrivals = 0;
    for (const n of SIZES) {
      for (const difficulty of LEVELS) {
        if (n === 20 && difficulty !== 'easy') continue; // measured: minutes of hints, nothing new
        if (n === 15 && (difficulty === 'hard' || difficulty === 'expert')) continue;
        const puzzle = generate({ grid: { kind: 'square', rows: n, cols: n }, difficulty, seed: 3 });
        const grid = makeGrid(puzzle.grid);
        for (const marks of hintWalk(grid, puzzle)) {
          positions++;
          const c = {};
          checkInstances(grid, puzzle, marks, `step ${positions}`, c, false);
          for (const p of PATTERNS) if (p.kind === 'arrival') arrivals += c[p.id] ?? 0;
        }
      }
    }
    assert.ok(positions > 1000, `only ${positions} positions`);
    assert.ok(arrivals > 0, 'no arrival pattern on any real position');
  });
});

// ---------------------------------------------------------------------------
// spotted
// ---------------------------------------------------------------------------

describe('SPEC §9.1: every forced mark is in the conclusion', () => {
  for (const id of ['zero-three', 'zero-three-diagonal']) {
    test(`${id} forces a cross on every side of its 0`, () => {
      const lesson = lessonFor(id);
      const grid = makeGrid(lesson.grid);
      const zero = lesson.faces.find((f) => lesson.clues[f] === 0);
      const crossed = new Set(lesson.targets.filter((t) => t.mark === CROSS).map((t) => t.e));
      for (const e of grid.faces[zero].edges) assert.ok(crossed.has(e), `edge ${e} of the 0`);
    });
  }
});

describe('SPEC §9.3: spotted', () => {
  const grid = makeGrid({ kind: 'square', rows: 5, cols: 5 });
  const { clues } = boardWith(grid, [{ f: 12, n: 3 }, { f: 13, n: 3 }, { f: 0, n: 1 }], []);
  const blank = new Uint8Array(grid.edges.length);
  const inst = findPatterns(grid, clues, blank).find((i) => i.id === 'adjacent-threes');

  test('is empty when before equals after', () => {
    assert.deepEqual(spotted(grid, clues, blank, blank), []);
    const some = Uint8Array.from(blank);
    for (const { e, mark } of inst.edges) some[e] = mark;
    assert.deepEqual(spotted(grid, clues, some, some), []);
  });

  test('names a pattern whose last mark has just gone down', () => {
    const before = Uint8Array.from(blank);
    for (const { e, mark } of inst.edges.slice(1)) before[e] = mark;
    const after = Uint8Array.from(before);
    after[inst.edges[0].e] = inst.edges[0].mark;
    assert.deepEqual(spotted(grid, clues, before, after), ['adjacent-threes']);
  });

  test('every forced mark counts, crosses too: the lines alone are not a find', () => {
    const lines = inst.edges.filter((m) => m.mark === LINE);
    assert.ok(lines.length > 0 && lines.length < inst.edges.length);
    const after = Uint8Array.from(blank);
    for (const { e } of lines) after[e] = LINE;
    assert.deepEqual(spotted(grid, clues, blank, after), []);
    const crossed = Uint8Array.from(after);
    for (const { e, mark } of inst.edges) crossed[e] = mark;
    assert.deepEqual(spotted(grid, clues, after, crossed), ['adjacent-threes']);
  });

  test('not one only partly done, nor one already complete before', () => {
    const before = Uint8Array.from(blank);
    const after = Uint8Array.from(blank);
    after[inst.edges[0].e] = inst.edges[0].mark;
    assert.deepEqual(spotted(grid, clues, before, after), []);
  });

  test('ids are unique and in catalogue order', () => {
    const all = Uint8Array.from(blank);
    for (const i of findPatterns(grid, clues, blank)) for (const { e, mark } of i.edges) all[e] = mark;
    const got = spotted(grid, clues, blank, all);
    assert.deepEqual(got, ['corner-one', 'adjacent-threes']);
  });

  test('is [] on a grid that is not square', () => {
    const hex = makeGrid({ kind: 'hex', radius: 2 });
    const b = new Uint8Array(hex.edges.length);
    assert.deepEqual(spotted(hex, new Int8Array(hex.faces.length).fill(3), b, b), []);
  });
});

// ---------------------------------------------------------------------------
// Lessons
// ---------------------------------------------------------------------------

describe('SPEC §9.3: lessons', () => {
  for (const p of PATTERNS) {
    test(`${p.id}: a small board with exactly one instance of its own pattern`, () => {
      const lesson = lessonFor(p.id);
      assert.deepEqual(Object.keys(lesson).sort(), ['clues', 'edges', 'faces', 'grid', 'id', 'targets', 'variant']);
      assert.equal(lesson.id, p.id);
      assert.equal(lesson.grid.kind, 'square');
      const grid = makeGrid(lesson.grid);
      assert.ok(lesson.clues instanceof Int8Array && lesson.clues.length === grid.faces.length);
      assert.ok(lesson.edges instanceof Uint8Array && lesson.edges.length === grid.edges.length);
      assert.ok(grid.spec.rows <= 7 && grid.spec.cols <= 7, 'a lesson board is small');
      assert.ok(grid.spec.rows >= 3 && grid.spec.cols >= 3);

      // Only the template's clues; only the givens marked.
      const clueFaces = [...lesson.clues.keys()].filter((f) => lesson.clues[f] !== NO_CLUE);
      assert.deepEqual([...clueFaces].sort((a, b) => a - b), [...lesson.faces].sort((a, b) => a - b));

      const own = findPatterns(grid, lesson.clues, lesson.edges).filter((i) => i.id === p.id);
      assert.equal(own.length, 1, `${p.id}: ${own.length} instances on its own lesson`);
      assert.deepEqual(sortMarks(own[0].edges), sortMarks(lesson.targets));
      assert.deepEqual(own[0].faces, lesson.faces);
      const marked = [...lesson.edges.keys()].filter((e) => lesson.edges[e] !== UNKNOWN);
      assert.deepEqual(marked, sortMarks(own[0].given).map((m) => m.e));

      // The pattern sits clear of the frame on every side it does not anchor to.
      if (p.pictures.every((rows) => readPicture(rows).off.length === 0)) {
        const { rows, cols } = grid.spec;
        for (const f of lesson.faces) {
          const r = Math.floor(f / cols);
          const c = f % cols;
          assert.ok(r > 0 && c > 0 && r < rows - 1 && c < cols - 1, `${p.id}: a clue on the frame`);
        }
        for (const { e } of [...lesson.targets, ...own[0].given]) {
          for (const v of [grid.edges[e].a, grid.edges[e].b]) {
            const x = v % (cols + 1);
            const y = Math.floor(v / (cols + 1));
            assert.ok(x > 0 && y > 0 && x < cols && y < rows, `${p.id}: a mark touching the frame`);
          }
        }
      }
    });

    test(`${p.id}: lessonDone is false on the givens and true once the targets are placed`, () => {
      const lesson = lessonFor(p.id);
      assert.equal(lessonDone(lesson, lesson.edges), false);
      const done = Uint8Array.from(lesson.edges);
      for (const { e, mark } of lesson.targets) done[e] = mark;
      assert.equal(lessonDone(lesson, done), true);
      // Exactly the forced marks (SPEC §9.3): one stray mark elsewhere and
      // the lesson is not done — it is 'extra', which the note can say.
      const grid = makeGrid(lesson.grid);
      const targetSet = new Set(lesson.targets.map((t) => t.e));
      for (const stray of [CROSS, LINE]) {
        const extra = Uint8Array.from(done);
        for (let e = 0; e < extra.length; e++) if (!targetSet.has(e) && extra[e] === UNKNOWN) { extra[e] = stray; break; }
        assert.equal(lessonDone(lesson, extra), false);
        assert.equal(lessonStage(lesson, extra), 'extra');
        // A cross only the helper drew is on screen but is not hers: no stray.
        if (stray === CROSS) {
          assert.equal(lessonDone(lesson, extra, done), true);
          assert.equal(lessonStage(lesson, extra, done), 'done');
        }
      }
      // A helper cross on a target counts as on, though she never drew it.
      const cross = lesson.targets.find((t) => t.mark === CROSS);
      if (cross) {
        const own = Uint8Array.from(done);
        own[cross.e] = UNKNOWN;
        assert.equal(lessonDone(lesson, done, own), true);
      }
      const short = Uint8Array.from(done);
      short[lesson.targets[0].e] = UNKNOWN;
      assert.equal(lessonDone(lesson, short), false);
      const wrong = Uint8Array.from(done);
      wrong[lesson.targets[0].e] = lesson.targets[0].mark === LINE ? CROSS : LINE;
      assert.equal(lessonDone(lesson, wrong), false);
      assert.ok(grid.edges.length > 0);
    });

    test(`${p.id}: lessonStage says when only crosses are missing`, () => {
      const lesson = lessonFor(p.id);
      assert.equal(lessonStage(lesson, lesson.edges), 'open');
      const lines = lesson.targets.filter((t) => t.mark === LINE);
      const crosses = lesson.targets.filter((t) => t.mark === CROSS);
      const at = Uint8Array.from(lesson.edges);
      for (const { e } of lines) at[e] = LINE;
      // The lines alone: 'lines' when crosses are still owed, 'done' when
      // there were none; a pattern of crosses only stays 'open'.
      const want = crosses.length === 0 ? 'done' : (lines.length > 0 ? 'lines' : 'open');
      assert.equal(lessonStage(lesson, at), want);
      if (lines.length > 0 && crosses.length > 0) {
        const wrong = Uint8Array.from(at);
        wrong[crosses[0].e] = LINE;
        assert.equal(lessonStage(lesson, wrong), 'open', 'a line on a forced cross is not "the lines are right"');
      }
      for (const { e } of crosses) at[e] = CROSS;
      assert.equal(lessonStage(lesson, at), 'done');
      assert.equal(lessonDone(lesson, at), true);
    });
  }

  test('a lesson is a fresh copy each time', () => {
    const a = lessonFor('corner-three');
    a.edges.fill(LINE);
    a.clues.fill(0);
    const b = lessonFor('corner-three');
    assert.equal(b.edges.includes(LINE), false);
    assert.equal(b.clues.includes(3), true);
  });

  test('an unknown id throws', () => {
    assert.throws(() => lessonFor('no-such-pattern'), /pattern/);
  });

  test('other patterns on a lesson board are kept to the unavoidable', () => {
    // Report rather than forbid: some patterns contain others (a 3 in the
    // corner is also a 3 whose corner is closed by the frame, but the frame
    // is not a real mark, so that one is excluded by §9.1 already).
    for (const p of PATTERNS) {
      const lesson = lessonFor(p.id);
      const grid = makeGrid(lesson.grid);
      const others = findPatterns(grid, lesson.clues, lesson.edges).filter((i) => i.id !== p.id).map((i) => i.id);
      assert.deepEqual(others, BUILDS_ON[p.id] ?? [], `${p.id}'s lesson also shows ${others}`);
    }
  });

  test('a card that builds on another shows it inside itself, on every board (BUILDS_ON)', () => {
    assert.ok(Object.keys(BUILDS_ON).length > 0);
    for (const [id, parts] of Object.entries(BUILDS_ON)) {
      const at = PATTERNS.findIndex((p) => p.id === id);
      assert.ok(at >= 0, `${id} is not in the catalogue`);
      assert.ok(parts.length > 0, `${id}: an empty entry`);
      for (const part of parts) {
        const k = PATTERNS.findIndex((p) => p.id === part);
        assert.ok(k >= 0 && k < at, `${id} builds on ${part}, which is not earlier in the book`);
      }
      for (const v of lessonVariants(id)) {
        const name = `${id} {${v.picture}, ${v.symmetry}}`;
        const lesson = lessonFor(id, v);
        const grid = makeGrid(lesson.grid);
        const others = findPatterns(grid, lesson.clues, lesson.edges).filter((i) => i.id !== id);
        // Present on every board (so the entry is needed), and nothing else.
        assert.deepEqual(others.map((i) => i.id), parts, name);
        // Inside the card: its clues, givens and marks are the card's own.
        const targets = new Set(lesson.targets.map((t) => `${t.e}:${t.mark}`));
        for (const i of others) {
          assert.ok(i.faces.every((f) => lesson.faces.includes(f)), `${name}: ${i.id} reads a clue the card does not`);
          assert.ok(i.given.every(({ e, mark }) => lesson.edges[e] === mark), `${name}: ${i.id} needs a given the card does not`);
          assert.ok(i.edges.every((m) => targets.has(`${m.e}:${m.mark}`)), `${name}: ${i.id} forces a mark the card does not list`);
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Lesson variants (SPEC §9.3, added for the drill of §9.6)
// ---------------------------------------------------------------------------

/**
 * The upright lessons as they stood before variants (v21): size, then faces.
 * `{0, 0}` is the board the cards have always shown, and must stay so.
 */
const UPRIGHT = {
  'corner-three': '3x3 0',
  'corner-one': '3x3 0',
  'corner-two': '3x3 0',
  'zero-three': '5x5 12,13',
  'zero-three-diagonal': '4x4 5,10',
  'adjacent-threes': '5x4 9,10',
  'diagonal-threes': '6x6 14,21',
  'diagonal-threes-two': '7x7 16,24,32',
  'border-ones': '3x4 1,2',
  'border-one-three': '3x4 1,2',
  'border-one-two-three': '3x5 1,2,3',
  'three-two-ones': '4x4 5,6,9',
  'ones-between-threes': '4x5 7,8,11,12',
  'border-two-one-three': '4x6 2,3,9',
  'corner-ones': '3x3 1,3',
  'corner-one-three': '3x3 1,3',
  'corner-two-three': '3x3 1,3',
  'corner-two-three-two': '4x4 1,4,5',
  'corner-two-three-beside': '3x4 0,1',
  'corner-twos-odd': '5x5 2,6,10',
  'line-into-three': '5x5 12',
  'line-into-one': '4x4 10',
  'three-closed-corner': '4x4 10',
  'one-closed-corner': '4x4 10',
  'one-three-cross': '4x4 6,10',
  'two-one-three-cross': '6x5 11,12,17',
  'three-two-closed-corner': '4x6 8,9',
  'u-turn-three': '5x5 11',
  'line-into-two-three': '6x6 14,21',
};

/**
 * Distinct lesson boards per pattern: eight symmetries over the ones the
 * template already has, summed over its pictures (orbit and stabiliser; the
 * test below derives it from the pictures too).
 */
const DISTINCT = {
  'corner-three': 4, // mirror-symmetric about the corner's diagonal: one per corner
  'corner-one': 4,
  'corner-two': 4,
  'zero-three': 4, // mirror-symmetric along the 3–0 axis: one per direction
  'zero-three-diagonal': 4, // mirror-symmetric about the diagonal through both cells
  'adjacent-threes': 2, // symmetric both ways and end for end: lying down and standing up
  'diagonal-threes': 2, // symmetric end for end and about its diagonal: the two diagonals
  'diagonal-threes-two': 4, // the same for each of its two pictures
  'border-ones': 4, // symmetric end for end: one per side of the board
  'border-one-three': 8, // no symmetry: four sides, each read either way
  'border-one-two-three': 8,
  'three-two-ones': 4, // mirror-symmetric about the diagonal through the 3
  'ones-between-threes': 8, // each picture symmetric once: the first turned half round, the second mirrored
  'border-two-one-three': 8,
  'corner-ones': 4, // mirror-symmetric about the corner's diagonal
  'corner-one-three': 8, // a 1 on one side and a 3 on the other: no symmetry
  'corner-two-three': 8,
  'corner-two-three-two': 4, // mirror-symmetric about the corner's diagonal
  'corner-two-three-beside': 8, // the 3 lies along one border, not the other
  'corner-twos-odd': 4, // mirror-symmetric about the corner's diagonal
  'line-into-three': 8, // the line and the crossed edge at the corner are different marks
  'line-into-one': 8,
  'three-closed-corner': 4, // the two crossed edges are alike: symmetric about the diagonal
  'one-closed-corner': 4,
  'one-three-cross': 8, // the cross is on one side of the pair
  'two-one-three-cross': 8,
  'three-two-closed-corner': 8,
  'u-turn-three': 4, // mirror-symmetric about the line through the 3 and the cell beside it
  'line-into-two-three': 8, // the line and the crossed edge at the 2's corner are different marks
};

/** SPEC §9.3's board equality: size, clues, givens and targets coincide. */
function sameBoard(a, b) {
  return a.grid.rows === b.grid.rows && a.grid.cols === b.grid.cols
    && JSON.stringify([[...a.clues], [...a.edges], a.targets]) === JSON.stringify([[...b.clues], [...b.edges], b.targets]);
}

/**
 * Where the test's own `place` puts this picture, under the test's own copy
 * of the eight symmetries, so that it is exactly the lesson board: its clues
 * and nothing else, its givens and nothing else, and the whole conclusion
 * (nothing dropped off the board). Null when no translation does.
 */
function placedAs(lesson, pic, sym) {
  const grid = makeGrid(lesson.grid);
  const clueFaces = [...lesson.clues.keys()].filter((f) => lesson.clues[f] !== NO_CLUE);
  const marked = [...lesson.edges.keys()].filter((e) => lesson.edges[e] !== UNKNOWN);
  const want = JSON.stringify([
    clueFaces.map((f) => [f, lesson.clues[f]]),
    sortMarks(marked.map((e) => ({ e, mark: lesson.edges[e] }))),
    sortMarks(lesson.targets),
  ]);
  for (let ty = -24; ty <= 24; ty += 2) {
    for (let tx = -24; tx <= 24; tx += 2) {
      const pl = place(grid, pic, sym, tx, ty);
      if (!pl || pl.offGiven > 0 || pl.forced.length < pic.forced.length) continue;
      const got = JSON.stringify([
        pl.faces.map(({ f, n }) => [f, n]).sort((a, b) => a[0] - b[0]),
        sortMarks(pl.given),
        sortMarks(pl.forced),
      ]);
      if (got === want) return { grid, tx, ty };
    }
  }
  return null;
}

/**
 * SPEC §9.3's frame, checked on the placed picture: on each side its `#`
 * cells anchor to, they lie just beyond the frame with a clue against it; on
 * every other side, at least one clear cell between the frame and the
 * furthest dot the picture mentions. Returns the complaints.
 */
function frameComplaints(lesson, pic, sym, tx, ty) {
  const { rows, cols } = lesson.grid;
  const at = (q) => {
    const [x, y] = SYMMETRIES[sym](q.x, q.y);
    return { x: x + tx, y: y + ty };
  };
  const pts = [...pic.cells, ...pic.given, ...pic.forced].map(at);
  const cells = pic.cells.map(at);
  const offs = pic.off.map(at);
  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxY = Math.max(...pts.map((p) => p.y));
  const clueAt = (x, y) => cells.some((c) => c.x === x && c.y === y);
  const sides = [
    { side: 'left', beyond: (o) => o.x < minX, flush: (o) => o.x === -1 && clueAt(1, o.y), clear: minX >= 2 },
    { side: 'right', beyond: (o) => o.x > maxX, flush: (o) => o.x === 2 * cols + 1 && clueAt(2 * cols - 1, o.y), clear: maxX <= 2 * cols - 2 },
    { side: 'top', beyond: (o) => o.y < minY, flush: (o) => o.y === -1 && clueAt(o.x, 1), clear: minY >= 2 },
    { side: 'bottom', beyond: (o) => o.y > maxY, flush: (o) => o.y === 2 * rows + 1 && clueAt(o.x, 2 * rows - 1), clear: maxY <= 2 * rows - 2 },
  ];
  const out = [];
  for (const { side, beyond, flush, clear } of sides) {
    const anchors = offs.filter(beyond);
    if (anchors.length > 0) {
      if (!anchors.every(flush)) out.push(`${side}: anchored, but the clue is not against the frame`);
    } else if (!clear) out.push(`${side}: no clear cell beyond the picture`);
  }
  return out;
}

/**
 * A picture under a symmetry, up to translation, as a string: equal strings,
 * equal boards. A `#` cell says only which side is the border (SPEC §9.1), so
 * it counts as the side it lies beyond, not as a place: *Ones along the border*
 * draws its `#` over the left 1, and mirrored it is over the right one, but
 * both say "the top row".
 */
function shapeKey(pic, sym) {
  const items = [
    ...pic.cells.map((q) => ['c', q.n, q]),
    ...pic.given.map((q) => ['g', q.mark, q]),
    ...pic.forced.map((q) => ['f', q.mark, q]),
  ].map(([k, v, q]) => [k, v, ...SYMMETRIES[sym](q.x, q.y)]);
  const xs = items.map((i) => i[2]);
  const ys = items.map((i) => i[3]);
  const offs = pic.off.map((q) => SYMMETRIES[sym](q.x, q.y));
  const sides = [
    offs.some(([x]) => x < Math.min(...xs)), offs.some(([x]) => x > Math.max(...xs)),
    offs.some(([, y]) => y < Math.min(...ys)), offs.some(([, y]) => y > Math.max(...ys)),
  ];
  const mx = Math.min(...xs);
  const my = Math.min(...ys);
  return JSON.stringify([items.map(([k, v, x, y]) => [k, v, x - mx, y - my]).sort(), sides]);
}

describe('SPEC §9.3: lesson variants', () => {
  test('the default is the first picture upright, the board the cards have always shown', () => {
    for (const p of PATTERNS) {
      const lesson = lessonFor(p.id);
      assert.deepEqual(lesson.variant, { picture: 0, symmetry: 0 });
      assert.deepEqual(lesson, lessonFor(p.id, { picture: 0, symmetry: 0 }));
      assert.equal(`${lesson.grid.rows}x${lesson.grid.cols} ${lesson.faces}`, UPRIGHT[p.id], `${p.id} moved`);
    }
  });

  for (const p of PATTERNS) {
    test(`${p.id}: every variant is the picture under its symmetry, framed, with exactly one instance of its own pattern and none of another`, () => {
      // Every (picture, symmetry) pair, not just the distinct ones
      // lessonVariants lists: a lessonFor that ignored the symmetry would
      // list only the upright board, and pass on that alone.
      const variants = [];
      for (let picture = 0; picture < p.pictures.length; picture++) {
        for (let symmetry = 0; symmetry < 8; symmetry++) variants.push({ picture, symmetry });
      }
      for (const v of variants) {
        const name = `${p.id} {${v.picture}, ${v.symmetry}}`;
        const lesson = lessonFor(p.id, v);
        assert.deepEqual(Object.keys(lesson).sort(), ['clues', 'edges', 'faces', 'grid', 'id', 'targets', 'variant']);
        assert.equal(lesson.id, p.id);
        assert.deepEqual(lesson.variant, { picture: v.picture, symmetry: v.symmetry });
        const { rows, cols } = lesson.grid;
        assert.equal(lesson.grid.kind, 'square');
        // 8×8 at most: the 3-2-2-3 of diagonal-threes-two's second picture,
        // whose far-corner crosses reach a ring beyond its lines. The upright
        // boards (the first picture only) still run to 7×7.
        assert.ok(rows >= 3 && cols >= 3 && rows <= 8 && cols <= 8, `${name}: a ${rows}×${cols} board`);
        for (const t of lesson.targets) assert.ok(t.e >= 0, `${name}: a target off the board`);
        for (let k = 1; k < lesson.targets.length; k++) assert.ok(lesson.targets[k - 1].e < lesson.targets[k].e, `${name}: targets not sorted`);
        assert.deepEqual(lesson.faces.slice(1), [...lesson.faces.slice(1)].sort((a, b) => a - b), `${name}: faces after the anchor not ascending`);

        // It is the picture, under the symmetry its index names, and framed as §9.3 says.
        const pic = readPicture(p.pictures[v.picture]);
        const at = placedAs(lesson, pic, v.symmetry);
        assert.ok(at, `${name}: not picture ${v.picture} under symmetry ${v.symmetry}`);
        assert.deepEqual(frameComplaints(lesson, pic, v.symmetry, at.tx, at.ty), [], name);
        assert.equal(lesson.clues[lesson.faces[0]], pic.cells[0].n, `${name}: the anchor is not the picture's first clue`);

        // The matcher sees exactly one of its own pattern, with the lesson's
        // conclusion, on the lesson's clue cells and givens — and nothing else.
        const grid = makeGrid(lesson.grid);
        const found = findPatterns(grid, lesson.clues, lesson.edges);
        const own = found.filter((i) => i.id === p.id);
        assert.equal(own.length, 1, `${name}: ${own.length} instances on its own lesson`);
        assert.deepEqual(sortMarks(own[0].edges), sortMarks(lesson.targets), name);
        assert.deepEqual([...own[0].faces].sort((a, b) => a - b), [...lesson.faces].sort((a, b) => a - b), name);
        assert.equal(lesson.clues[own[0].faces[0]], lesson.clues[lesson.faces[0]], `${name}: anchors on different clues`);
        const marked = [...lesson.edges.keys()].filter((e) => lesson.edges[e] !== UNKNOWN);
        assert.deepEqual(marked, sortMarks(own[0].given).map((m) => m.e), name);
        const others = found.filter((i) => i.id !== p.id).map((i) => i.id);
        assert.deepEqual(others, BUILDS_ON[p.id] ?? [], `${name} also shows ${others}`);
      }
    });
  }

  test('lessonVariants keeps the first (picture, symmetry) of each distinct board, upright first', () => {
    for (const p of PATTERNS) {
      // Brute force: every pair in order, kept when its board is new.
      const want = [];
      const boards = [];
      for (let picture = 0; picture < p.pictures.length; picture++) {
        for (let symmetry = 0; symmetry < 8; symmetry++) {
          const lesson = lessonFor(p.id, { picture, symmetry });
          if (boards.some((b) => sameBoard(b, lesson))) continue;
          boards.push(lesson);
          want.push({ picture, symmetry });
        }
      }
      const got = lessonVariants(p.id);
      assert.deepEqual(got, want, p.id);
      assert.deepEqual(got[0], { picture: 0, symmetry: 0 }, `${p.id}: upright is not first`);
      // Distinct pairwise, by SPEC §9.3's definition.
      const built = got.map((v) => lessonFor(p.id, v));
      for (let i = 0; i < built.length; i++) {
        for (let j = i + 1; j < built.length; j++) assert.equal(sameBoard(built[i], built[j]), false, `${p.id}: variants ${i} and ${j} are one board`);
      }
    }
  });

  test('a pattern has eight boards per picture over the symmetries its template already has', () => {
    for (const p of PATTERNS) {
      // Orbit and stabiliser, from the pictures alone: a picture that some
      // symmetry maps onto itself (up to translation) has that many fewer.
      let expected = 0;
      for (const rows of p.pictures) {
        const pic = readPicture(rows);
        const self = shapeKey(pic, 0);
        let stabiliser = 0;
        for (let s = 0; s < 8; s++) if (shapeKey(pic, s) === self) stabiliser++;
        expected += 8 / stabiliser;
      }
      assert.equal(lessonVariants(p.id).length, expected, p.id);
      assert.equal(lessonVariants(p.id).length, DISTINCT[p.id], p.id);
    }
  });

  test('Three in the corner: one board per corner, the frame following the 3', () => {
    const variants = lessonVariants('corner-three');
    assert.equal(variants.length, 4);
    const corners = variants.map((v) => {
      const lesson = lessonFor('corner-three', v);
      assert.deepEqual([lesson.grid.rows, lesson.grid.cols], [3, 3]);
      return lesson.faces[0];
    });
    assert.deepEqual(corners.sort((a, b) => a - b), [0, 2, 6, 8]);
  });

  test('Threes side by side: two boards, lying down and standing up', () => {
    // The pair is symmetric left-right, top-bottom and end for end, so four of
    // the eight symmetries give back the same board: 8 / 4 = 2, not four.
    const variants = lessonVariants('adjacent-threes');
    assert.equal(variants.length, 2);
    const shapes = variants.map((v) => {
      const { grid, faces } = lessonFor('adjacent-threes', v);
      const [a, b] = [...faces].sort((x, y) => x - y);
      return [grid.rows, grid.cols, b - a === 1 ? 'side by side' : 'one above the other'];
    });
    assert.deepEqual(shapes, [[5, 4, 'side by side'], [4, 5, 'one above the other']]);
  });

  test('a bad picture or symmetry throws', () => {
    assert.throws(() => lessonFor('corner-three', { picture: 1, symmetry: 0 }), /picture/);
    assert.throws(() => lessonFor('corner-three', { picture: -1, symmetry: 0 }), /picture/);
    assert.throws(() => lessonFor('corner-three', { picture: 0.5, symmetry: 0 }), /picture/);
    assert.throws(() => lessonFor('corner-three', { picture: '0', symmetry: 0 }), /picture/);
    assert.throws(() => lessonFor('corner-three', { picture: 0, symmetry: 8 }), /symmetry/);
    assert.throws(() => lessonFor('corner-three', { picture: 0, symmetry: -1 }), /symmetry/);
    assert.throws(() => lessonFor('corner-three', { picture: 0, symmetry: 1.5 }), /symmetry/);
    assert.throws(() => lessonFor('corner-three', { picture: 0 }), /symmetry/);
    assert.throws(() => lessonFor('corner-three', null), /picture/);
    assert.throws(() => lessonFor('diagonal-threes-two', { picture: 2, symmetry: 0 }), /picture/);
    assert.equal(lessonFor('diagonal-threes-two', { picture: 1, symmetry: 7 }).faces.length, 4);
    assert.throws(() => lessonFor('no-such-pattern', { picture: 0, symmetry: 0 }), /pattern/);
    assert.throws(() => lessonVariants('no-such-pattern'), /pattern/);
  });

  test('variants are fresh each call', () => {
    const a = lessonVariants('corner-three');
    a[0].symmetry = 5;
    a.length = 0;
    assert.deepEqual(lessonVariants('corner-three')[0], { picture: 0, symmetry: 0 });
    const l = lessonFor('corner-three', { picture: 0, symmetry: 1 });
    l.variant.symmetry = 2;
    assert.equal(lessonFor('corner-three', { picture: 0, symmetry: 1 }).variant.symmetry, 1);
  });
});

// ---------------------------------------------------------------------------
// The drill (SPEC §9.6)
// ---------------------------------------------------------------------------

describe('SPEC §9.6: drill', () => {
  const all = PATTERNS.map((p) => p.id);
  const key = (v) => `${v.picture}/${v.symmetry}`;

  test('every id once, each with one of its own distinct variants', () => {
    for (const seed of [0, 1, 2, 12345, 0xffffffff]) {
      const d = drill(all, seed);
      assert.equal(d.length, all.length);
      assert.deepEqual(d.map((c) => c.id).sort(), [...all].sort());
      for (const c of d) {
        assert.deepEqual(Object.keys(c).sort(), ['id', 'picture', 'symmetry']);
        assert.ok(lessonVariants(c.id).some((v) => key(v) === key(c)), `${c.id} ${key(c)} is not a listed variant`);
      }
    }
  });

  test('is a function of its arguments: same ids and seed, same drill', () => {
    assert.deepEqual(drill(all, 42), drill(all, 42));
    assert.deepEqual(drill(['corner-three', 'line-into-one'], 7), drill(['corner-three', 'line-into-one'], 7));
  });

  test('different seeds shuffle the catalogue differently', () => {
    const order = (seed) => drill(all, seed).map((c) => c.id);
    assert.notDeepEqual(order(1), order(2));
    assert.notDeepEqual(order(1), all, 'seed 1 left the catalogue in book order');
  });

  test('draws every variant of every pattern, given enough sittings', () => {
    // The variant is drawn, not fixed: over a hundred seeds each of the at
    // most eight boards of a pattern turns up.
    const seen = new Map(all.map((id) => [id, new Set()]));
    for (let seed = 0; seed < 100; seed++) for (const c of drill(all, seed)) seen.get(c.id).add(key(c));
    for (const id of all) assert.equal(seen.get(id).size, lessonVariants(id).length, `${id}: only ${[...seen.get(id)]}`);
  });

  test('[] in, [] out; an unknown id throws', () => {
    assert.deepEqual(drill([], 1), []);
    assert.throws(() => drill(['corner-three', 'no-such-pattern'], 1), /pattern/);
  });

  test('never mutates its input, and returns fresh arrays', () => {
    const ids = Object.freeze(['corner-three', 'adjacent-threes', 'line-into-three']);
    const a = drill(ids, 9);
    assert.deepEqual(ids, ['corner-three', 'adjacent-threes', 'line-into-three']);
    a[0].picture = 99;
    a.pop();
    const b = drill(ids, 9);
    assert.equal(b.length, 3);
    assert.notEqual(b[0].picture, 99);
  });
});

/**
 * A card that builds on another (SPEC §9.3): every instance of it contains an
 * instance of the listed card(s), so its lesson board cannot help showing
 * them. The one exception to "no lesson board shows any other pattern of the
 * catalogue", and held both ways: on every one of its boards exactly the
 * listed cards appear, each inside it — its clues, givens and conclusion
 * among the card's own — so a stale entry or a loose one fails.
 */
const BUILDS_ON = {
  // A 2 in the corner with a 3 beside it is a 2 in the corner: that card's
  // two lines are half of this one's conclusion.
  'corner-two-three-beside': ['corner-two'],
};

/**
 * Patterns whose soundness proof (SPEC §9.2) runs on a neighbourhood grown by
 * this many extra rings of paper. Per pattern, because widening every proof
 * costs a minute on diagonal-threes-two; and each entry must be needed
 * (checked above), so it cannot outlive its reason.
 */
const PROOF_RINGS = {
  // Three 2s across the corner: the parity argument turns on the board's
  // corner dot, which is a dot beyond the clue cells' corners.
  'corner-twos-odd': 1,
};

/**
 * Border placements whose premise no puzzle can meet, so the oracle finds no
 * assignment at all. The template language cannot rule them out (it has no
 * way to say a cell must be on the board), and they are harmless: they are
 * matched only when one of her marks is wrong, and a hint looks for patterns
 * only on a clean board (§7.2 comes first) and a find is recorded only on one
 * (§9.3). Kept explicit so a change shows up.
 */
const IMPOSSIBLE_AT_THE_BORDER = {
  // The 3 in the board's corner with the 2 along the border (its corner-three
  // lines and the closed 2 cannot both be met), or the 2 in the corner with
  // its closed corner on the border (the corner and the closed corner tie
  // three of its sides together): eight placements each on a 5×5.
  'three-two-closed-corner': 16,
};
