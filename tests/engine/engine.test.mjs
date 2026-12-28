// SPEC.md §3 (state), §3.1 (paint implies edges) and §7 (invariants) are the
// contract for src/engine.js.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { makeGrid } from '../../engine/grid.mjs';
import {
  UNKNOWN, LINE, CROSS, NONE, INSIDE, OUTSIDE,
  newState, setEdge, setPaint, cycleEdge, cyclePaint,
  effectiveEdges, isSolved, errors, progress,
  autoCrosses, AUTO_OFF, AUTO_ZEROS, AUTO_ALL,
  branchMarks, maxClue, NO_CLUE,
} from '../../engine/engine.mjs';
import {
  boundaryOf, cluesFromLoop, stateWithLines, fixture5x5, isSingleSimpleLoop, regionFromPicture,
} from './helpers.mjs';

/** A 5×5 board, a hand-picked region, its loop and its full clues. */
function scene() {
  const { region, spec } = regionFromPicture([
    'XX···',
    'XX···',
    '·XX··',
    '··XX·',
    '·····',
  ]);
  const grid = makeGrid(spec);
  const loop = boundaryOf(grid, region);
  if (!isSingleSimpleLoop(grid, loop)) throw new Error('the test scene is not a single loop');
  const clues = cluesFromLoop(grid, loop);
  return { grid, region, loop, clues, puzzle: { grid: spec, clues, loop } };
}

describe('constants (SPEC §3)', () => {
  test('edge marks and face paints are 0, 1, 2', () => {
    assert.deepEqual([UNKNOWN, LINE, CROSS], [0, 1, 2]);
    assert.deepEqual([NONE, INSIDE, OUTSIDE], [0, 1, 2]);
  });
});

describe('maxClue: one less than the grid\'s most-sided cell (SPEC §3)', () => {
  test('3 on square, 5 on hex, 7 on oct, 4 on cairo — at every size', () => {
    for (const [spec, want] of [
      [{ kind: 'square', rows: 1, cols: 1 }, 3], [{ kind: 'square', rows: 7, cols: 7 }, 3],
      [{ kind: 'hex', radius: 0 }, 5], [{ kind: 'hex', radius: 3 }, 5],
      [{ kind: 'oct', rows: 1, cols: 1 }, 7], [{ kind: 'oct', rows: 5, cols: 5 }, 7],
      [{ kind: 'cairo', rows: 1, cols: 1 }, 4], [{ kind: 'cairo', rows: 5, cols: 5 }, 4],
    ]) {
      assert.equal(maxClue(makeGrid(spec)), want, JSON.stringify(spec));
    }
  });

  test('on oct it is an upper bound: a square cell\'s own limit is 3, whatever the face order', () => {
    const g = makeGrid({ kind: 'oct', rows: 2, cols: 2 });
    const square = g.faces.find((f) => f.shape === 'square');
    assert.equal(square.edges.length - 1, 3);
    assert.equal(maxClue(g), 7);
    // the first face is an octagon here, and the answer must not hang on that
    assert.equal(maxClue(g), Math.max(...g.faces.map((f) => f.edges.length)) - 1);
  });

  test('NO_CLUE is −1', () => {
    assert.equal(NO_CLUE, -1);
  });
});

describe('newState', () => {
  test('is all UNKNOWN and all NONE, the right lengths, typed', () => {
    const grid = makeGrid({ kind: 'square', rows: 3, cols: 4 });
    const s = newState(grid);
    assert.ok(s.edges instanceof Uint8Array);
    assert.ok(s.paint instanceof Uint8Array);
    assert.equal(s.edges.length, grid.edges.length);
    assert.equal(s.paint.length, grid.faces.length);
    assert.ok([...s.edges].every((m) => m === UNKNOWN));
    assert.ok([...s.paint].every((p) => p === NONE));
  });

  test('two states do not share arrays', () => {
    const grid = makeGrid({ kind: 'hex', radius: 2 });
    const a = newState(grid);
    const b = newState(grid);
    assert.notEqual(a.edges, b.edges);
    assert.notEqual(a.paint, b.paint);
  });
});

// ---------------------------------------------------------------------------
// Immutability — SPEC §3 "return a new state", §7 "never mutate their inputs"
// ---------------------------------------------------------------------------

describe('every engine function leaves its inputs alone (SPEC §7)', () => {
  const { grid, puzzle, loop } = scene();

  /** Call fn with a state and assert the state came back untouched. */
  function unchanged(name, fn) {
    test(name, () => {
      const s = { edges: Uint8Array.from(stateWithLines(grid, loop.slice(0, 4)).edges), paint: new Uint8Array(grid.faces.length) };
      s.paint[0] = INSIDE;
      s.paint[6] = OUTSIDE;
      const before = { edges: Uint8Array.from(s.edges), paint: Uint8Array.from(s.paint) };
      fn(s);
      assert.deepEqual([...s.edges], [...before.edges], `${name} mutated edges`);
      assert.deepEqual([...s.paint], [...before.paint], `${name} mutated paint`);
    });
  }

  unchanged('setEdge', (s) => setEdge(s, 0, CROSS));
  unchanged('setPaint', (s) => setPaint(s, 1, INSIDE));
  unchanged('cycleEdge', (s) => cycleEdge(s, 0));
  unchanged('cyclePaint', (s) => cyclePaint(s, 1));
  unchanged('effectiveEdges', (s) => effectiveEdges(grid, s));
  unchanged('isSolved', (s) => isSolved(grid, puzzle, s));
  unchanged('errors', (s) => errors(grid, puzzle, s));
  unchanged('progress', (s) => progress(grid, puzzle, s));

  test('setEdge copies both typed arrays rather than aliasing them', () => {
    const s = newState(grid);
    const t = setEdge(s, 3, LINE);
    assert.notEqual(t.edges, s.edges);
    assert.notEqual(t.paint, s.paint);
    assert.equal(t.edges[3], LINE);
    assert.equal(s.edges[3], UNKNOWN);
  });

  test('setPaint copies both typed arrays rather than aliasing them', () => {
    const s = newState(grid);
    const t = setPaint(s, 3, OUTSIDE);
    assert.notEqual(t.edges, s.edges);
    assert.notEqual(t.paint, s.paint);
    assert.equal(t.paint[3], OUTSIDE);
    assert.equal(s.paint[3], NONE);
  });

  test('setEdge and setPaint reject ids off the board', () => {
    const s = newState(grid);
    assert.throws(() => setEdge(s, -1, LINE), /edge/i);
    assert.throws(() => setEdge(s, grid.edges.length, LINE), /edge/i);
    assert.throws(() => setEdge(s, 0, 7), /mark/i);
    assert.throws(() => setPaint(s, grid.faces.length, INSIDE), /face/i);
    assert.throws(() => setPaint(s, 0, 7), /paint/i);
  });
});

// ---------------------------------------------------------------------------
// Cycling — SPEC §3
// ---------------------------------------------------------------------------

describe('cycleEdge and cyclePaint (SPEC §3)', () => {
  const grid = makeGrid({ kind: 'square', rows: 2, cols: 2 });

  test('an edge goes UNKNOWN → LINE → CROSS → UNKNOWN', () => {
    let s = newState(grid);
    const marks = [];
    for (let i = 0; i < 4; i++) {
      s = cycleEdge(s, 2);
      marks.push(s.edges[2]);
    }
    assert.deepEqual(marks, [LINE, CROSS, UNKNOWN, LINE]);
  });

  test('a face goes NONE → INSIDE → OUTSIDE → NONE', () => {
    let s = newState(grid);
    const paints = [];
    for (let i = 0; i < 4; i++) {
      s = cyclePaint(s, 1);
      paints.push(s.paint[1]);
    }
    assert.deepEqual(paints, [INSIDE, OUTSIDE, NONE, INSIDE]);
  });

  test('cycling one edge leaves the others alone', () => {
    const s = cycleEdge(newState(grid), 2);
    assert.equal([...s.edges].filter((m) => m !== UNKNOWN).length, 1);
  });
});

// ---------------------------------------------------------------------------
// effectiveEdges — SPEC §3.1 and §7
// ---------------------------------------------------------------------------

describe('effectiveEdges: paint implies edges (SPEC §3.1)', () => {
  const grid = makeGrid({ kind: 'square', rows: 3, cols: 3 });
  // faces are row-major: 0 1 2 / 3 4 5 / 6 7 8. Face 4 is the only interior one.
  const between = (f, g) => {
    const k = grid.faces[f].neighbours.indexOf(g);
    assert.notEqual(k, -1, `faces ${f} and ${g} are not neighbours`);
    return grid.faces[f].edges[k];
  };
  const borderEdgesOf = (f) => grid.faces[f].edges.filter((e) => grid.edges[e].faces.length === 1);

  test('with no paint it equals state.edges, as a separate array (SPEC §7)', () => {
    let s = newState(grid);
    s = setEdge(s, 0, LINE);
    s = setEdge(s, 5, CROSS);
    const eff = effectiveEdges(grid, s);
    assert.deepEqual([...eff], [...s.edges]);
    assert.notEqual(eff, s.edges);
  });

  test('two INSIDE faces sharing an edge imply CROSS on it (SPEC §7)', () => {
    let s = newState(grid);
    s = setPaint(s, 4, INSIDE);
    s = setPaint(s, 1, INSIDE);
    assert.equal(effectiveEdges(grid, s)[between(4, 1)], CROSS);
  });

  test('two OUTSIDE faces sharing an edge imply CROSS on it', () => {
    let s = newState(grid);
    s = setPaint(s, 4, OUTSIDE);
    s = setPaint(s, 1, OUTSIDE);
    assert.equal(effectiveEdges(grid, s)[between(4, 1)], CROSS);
  });

  test('differing paints imply LINE', () => {
    let s = newState(grid);
    s = setPaint(s, 4, INSIDE);
    s = setPaint(s, 1, OUTSIDE);
    assert.equal(effectiveEdges(grid, s)[between(4, 1)], LINE);
    assert.equal(effectiveEdges(grid, s)[between(4, 3)], UNKNOWN, 'an unpainted neighbour implies nothing');
  });

  test('an INSIDE border face implies LINE on its border edges (SPEC §7)', () => {
    const s = setPaint(newState(grid), 0, INSIDE);
    const eff = effectiveEdges(grid, s);
    for (const e of borderEdgesOf(0)) assert.equal(eff[e], LINE, `border edge ${e}`);
    assert.equal(eff[between(0, 1)], UNKNOWN);
  });

  test('an OUTSIDE border face implies CROSS on its border edges — off the board is OUTSIDE', () => {
    const s = setPaint(newState(grid), 0, OUTSIDE);
    const eff = effectiveEdges(grid, s);
    for (const e of borderEdgesOf(0)) assert.equal(eff[e], CROSS, `border edge ${e}`);
  });

  test('an explicit mark always beats the paint implication', () => {
    let s = newState(grid);
    s = setPaint(s, 4, INSIDE);
    s = setPaint(s, 1, INSIDE);
    const e = between(4, 1);
    s = setEdge(s, e, LINE);
    assert.equal(effectiveEdges(grid, s)[e], LINE, 'paint over-rode an explicit line');
    s = setEdge(s, e, CROSS);
    assert.equal(effectiveEdges(grid, s)[e], CROSS);
  });

  test('hex: the same rules, six edges to a cell', () => {
    const hex = makeGrid({ kind: 'hex', radius: 1 });
    const centre = hex.faces.findIndex((f) => f.q === 0 && f.r === 0);
    let s = setPaint(newState(hex), centre, INSIDE);
    const eff = effectiveEdges(hex, s);
    assert.ok(hex.faces[centre].edges.every((e) => eff[e] === UNKNOWN), 'unpainted ring implied something');
    for (const n of hex.faces[centre].neighbours) s = setPaint(s, n, OUTSIDE);
    const eff2 = effectiveEdges(hex, s);
    for (const e of hex.faces[centre].edges) assert.equal(eff2[e], LINE);
    assert.ok(isSingleSimpleLoop(hex, hex.faces[centre].edges), 'the centre cell is a loop');
  });
});

// ---------------------------------------------------------------------------
// isSolved — SPEC §3 and §7
// ---------------------------------------------------------------------------

describe('isSolved (SPEC §3, §7)', () => {
  const { grid, loop, puzzle, region } = scene();

  test('the stored loop, drawn as LINEs, is solved', () => {
    assert.ok(isSolved(grid, puzzle, stateWithLines(grid, loop)));
  });

  test('every proper subset of the loop is not solved (SPEC §7)', () => {
    for (const drop of loop) {
      const subset = loop.filter((e) => e !== drop);
      assert.equal(isSolved(grid, puzzle, stateWithLines(grid, subset)), false, `dropping edge ${drop}`);
    }
  });

  test('any extra LINE breaks it (SPEC §7)', () => {
    const onLoop = new Set(loop);
    let checked = 0;
    for (const [e] of grid.edges.entries()) {
      if (onLoop.has(e)) continue;
      assert.equal(isSolved(grid, puzzle, stateWithLines(grid, [...loop, e])), false, `adding edge ${e}`);
      checked++;
    }
    assert.ok(checked > 0);
  });

  test('the empty state is not solved — a loop needs at least one edge', () => {
    assert.equal(isSolved(grid, puzzle, newState(grid)), false);
  });

  test('crosses anywhere else are ignored (SPEC §3)', () => {
    const onLoop = new Set(loop);
    let s = stateWithLines(grid, loop);
    for (const [e] of grid.edges.entries()) if (!onLoop.has(e)) s = setEdge(s, e, CROSS);
    assert.ok(isSolved(grid, puzzle, s));
  });

  test('painting the inside solves it with no edge marks at all (SPEC §3.1)', () => {
    let s = newState(grid);
    for (const f of region) s = setPaint(s, f, INSIDE);
    for (const [f] of grid.faces.entries()) if (!region.includes(f)) s = setPaint(s, f, OUTSIDE);
    assert.ok(isSolved(grid, puzzle, s), 'a fully painted board is a solved board');
  });

  test('a wrong paint over-ridden by explicit edges does not block the win (SPEC §3)', () => {
    // Paint the true inside, plus one interior cell that should be outside;
    // then draw the real loop explicitly. The mistaken cell implies CROSS on
    // an edge the loop needs, and the explicit LINE must win.
    const wrong = grid.faces.findIndex((f, i) => (
      !region.includes(i)
      && f.edges.every((e) => grid.edges[e].faces.length === 2)
      && f.neighbours.some((n) => region.includes(n))
    ));
    assert.notEqual(wrong, -1, 'the board has no interior cell next to the region');
    let s = newState(grid);
    for (const f of region) s = setPaint(s, f, INSIDE);
    s = setPaint(s, wrong, INSIDE);
    const implied = effectiveEdges(grid, s);
    const clash = grid.faces[wrong].edges.filter((e) => loop.includes(e) && implied[e] === CROSS);
    assert.ok(clash.length > 0, 'the mistaken paint did not actually clash with the loop');
    for (const e of loop) s = setEdge(s, e, LINE);
    assert.ok(isSolved(grid, puzzle, s));
  });

  test('two separate loops are not solved, even when every clue is met (SPEC §3)', () => {
    // Clue 4 on two cells that do not touch: each cell's own four edges meet
    // its clue and every vertex has 0 or 2 lines, so only the one-loop rule
    // can reject this.
    const g = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    const clues = new Int8Array(25).fill(-1);
    clues[0] = 4;
    clues[24] = 4;
    const p = { grid: g.spec, clues, loop: [] };
    const both = [...g.faces[0].edges, ...g.faces[24].edges];
    assert.equal(isSolved(g, p, stateWithLines(g, both)), false, 'two loops counted as solved');
    // one of them alone is a single loop, but then the other clue is unmet
    assert.equal(isSolved(g, p, stateWithLines(g, g.faces[0].edges)), false);
    // and with only one clue, that one loop is a win
    const one = { grid: g.spec, clues: Int8Array.from(clues, (c, i) => (i === 24 ? -1 : c)), loop: [] };
    assert.ok(isSolved(g, one, stateWithLines(g, g.faces[0].edges)));
  });

  test('an unmet clue is not solved even with a perfect loop', () => {
    const f = puzzle.clues.findIndex((c) => c >= 0);
    const bumped = Int8Array.from(puzzle.clues);
    bumped[f] = puzzle.clues[f] === 3 ? 2 : puzzle.clues[f] + 1;
    assert.equal(isSolved(grid, { ...puzzle, clues: bumped }, stateWithLines(grid, loop)), false);
  });

  test('the win is the rules, not the stored loop (SPEC §3)', () => {
    // Two clues, satisfied by either of two different single loops: both win.
    const g = makeGrid({ kind: 'square', rows: 1, cols: 3 });
    const clues = new Int8Array([4, -1, 4]);
    const nope = { grid: g.spec, clues, loop: g.faces[0].edges };
    // face 0 and face 2 both want all four edges: no single loop can do that
    assert.equal(isSolved(g, nope, stateWithLines(g, [...g.faces[0].edges, ...g.faces[2].edges])), false);
    const onlyLeft = { grid: g.spec, clues: new Int8Array([4, -1, -1]), loop: g.faces[2].edges };
    assert.ok(isSolved(g, onlyLeft, stateWithLines(g, g.faces[0].edges)), 'a valid loop that is not the stored one must still win');
  });

  test('the hand-written 5×5 fixture is solved by its loop', () => {
    const fx = fixture5x5();
    const p = { grid: fx.spec, clues: fx.clues, loop: fx.loop };
    assert.ok(isSolved(fx.grid, p, stateWithLines(fx.grid, fx.loop)));
  });
});

// ---------------------------------------------------------------------------
// errors — SPEC §3
// ---------------------------------------------------------------------------

describe('errors (SPEC §3)', () => {
  const { grid, loop, puzzle } = scene();

  test('a solved state has no errors (SPEC §7)', () => {
    const e = errors(grid, puzzle, stateWithLines(grid, loop));
    assert.deepEqual(e, { clues: [], vertices: [], loops: [], paint: [] });
  });

  test('an empty state has no errors either — nothing is wrong yet', () => {
    assert.deepEqual(errors(grid, puzzle, newState(grid)), { clues: [], vertices: [], loops: [], paint: [] });
  });

  test('a vertex with three LINEs is reported (SPEC §7)', () => {
    const v = grid.vertexEdges.findIndex((l) => l.length >= 3);
    const s = stateWithLines(grid, grid.vertexEdges[v].slice(0, 3));
    assert.deepEqual(errors(grid, puzzle, s).vertices, [v]);
  });

  test('an over-full clue is reported (SPEC §7)', () => {
    const f = puzzle.clues.findIndex((c) => c >= 0 && c < 4);
    const s = stateWithLines(grid, grid.faces[f].edges.slice(0, puzzle.clues[f] + 1));
    assert.ok(errors(grid, puzzle, s).clues.includes(f), 'over-full clue not reported');
  });

  test('a clue that can no longer be reached is reported (SPEC §3)', () => {
    const f = puzzle.clues.findIndex((c) => c >= 2);
    let s = newState(grid);
    // cross out enough edges that the clue is unreachable
    for (const e of grid.faces[f].edges.slice(0, 4 - puzzle.clues[f] + 1)) s = setEdge(s, e, CROSS);
    assert.ok(errors(grid, puzzle, s).clues.includes(f), 'starved clue not reported');
  });

  test('a closed loop while the puzzle is unsolved is reported (SPEC §3)', () => {
    const g = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    const clues = new Int8Array(25).fill(-1);
    clues[24] = 3; // never met by a loop round face 0
    const p = { grid: g.spec, clues, loop: [] };
    const s = stateWithLines(g, g.faces[0].edges);
    const e = errors(g, p, s);
    assert.equal(e.loops.length, 1);
    assert.deepEqual([...e.loops[0]].sort((a, b) => a - b), [...g.faces[0].edges].sort((a, b) => a - b));
    assert.deepEqual(e.vertices, []);
  });

  test('two premature loops are both reported', () => {
    const g = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    const clues = new Int8Array(25).fill(-1);
    clues[12] = 3;
    const p = { grid: g.spec, clues, loop: [] };
    const s = stateWithLines(g, [...g.faces[0].edges, ...g.faces[24].edges]);
    assert.equal(errors(g, p, s).loops.length, 2);
  });

  test('a paint conflict is reported (SPEC §3)', () => {
    const g = makeGrid({ kind: 'square', rows: 3, cols: 3 });
    const p = { grid: g.spec, clues: new Int8Array(9).fill(-1), loop: [] };
    const shared = g.faces[4].edges[g.faces[4].neighbours.indexOf(1)];
    // two INSIDE faces with an explicit LINE between them
    let s = setPaint(setPaint(newState(g), 4, INSIDE), 1, INSIDE);
    s = setEdge(s, shared, LINE);
    assert.deepEqual(errors(g, p, s).paint.sort((a, b) => a - b), [1, 4]);
    // differing paints with an explicit CROSS between them
    let t = setPaint(setPaint(newState(g), 4, INSIDE), 1, OUTSIDE);
    t = setEdge(t, shared, CROSS);
    assert.deepEqual(errors(g, p, t).paint.sort((a, b) => a - b), [1, 4]);
    // and agreeing paints with a CROSS are fine
    let u = setPaint(setPaint(newState(g), 4, INSIDE), 1, INSIDE);
    u = setEdge(u, shared, CROSS);
    assert.deepEqual(errors(g, p, u).paint, []);
  });

  test('an OUTSIDE border face with a LINE on its border edge is a paint conflict', () => {
    const g = makeGrid({ kind: 'square', rows: 3, cols: 3 });
    const p = { grid: g.spec, clues: new Int8Array(9).fill(-1), loop: [] };
    const border = g.faces[0].edges.find((e) => g.edges[e].faces.length === 1);
    let s = setPaint(newState(g), 0, OUTSIDE);
    s = setEdge(s, border, LINE);
    assert.deepEqual(errors(g, p, s).paint, [0]);
  });

  test('errors ignore implied marks that came from the paint itself', () => {
    // A cell painted INSIDE next to one painted OUTSIDE implies LINE, and
    // that implication can never contradict the paint that produced it.
    const g = makeGrid({ kind: 'square', rows: 3, cols: 3 });
    const p = { grid: g.spec, clues: new Int8Array(9).fill(-1), loop: [] };
    let s = newState(g);
    for (const [f] of g.faces.entries()) s = setPaint(s, f, f === 4 ? INSIDE : OUTSIDE);
    assert.deepEqual(errors(g, p, s).paint, []);
  });

  test('error lists are ascending and free of duplicates', () => {
    const g = makeGrid({ kind: 'square', rows: 4, cols: 4 });
    const clues = new Int8Array(16).fill(0); // every clue wants no lines
    const p = { grid: g.spec, clues, loop: [] };
    let s = newState(g);
    for (const [e] of g.edges.entries()) s = setEdge(s, e, LINE);
    const out = errors(g, p, s);
    for (const key of ['clues', 'vertices', 'paint']) {
      const list = out[key];
      assert.deepEqual(list, [...new Set(list)], `${key} has duplicates`);
      assert.deepEqual(list, [...list].sort((a, b) => a - b), `${key} is not ascending`);
    }
    assert.equal(out.clues.length, 16);
    assert.ok(out.vertices.length > 0);
  });
});

// ---------------------------------------------------------------------------
// progress — SPEC §3
// ---------------------------------------------------------------------------

describe('progress (SPEC §3)', () => {
  const { grid, loop, puzzle } = scene();

  test('counts met clues against the total', () => {
    const total = [...puzzle.clues].filter((c) => c >= 0).length;
    assert.deepEqual(progress(grid, puzzle, stateWithLines(grid, loop)), { cluesMet: total, cluesTotal: total });
    const empty = progress(grid, puzzle, newState(grid));
    assert.equal(empty.cluesTotal, total);
    assert.equal(empty.cluesMet, [...puzzle.clues].filter((c) => c === 0).length);
  });

  test('a clue with too many lines does not count as met', () => {
    const f = puzzle.clues.findIndex((c) => c === 0);
    assert.notEqual(f, -1);
    const met = (st) => progress(grid, puzzle, st).cluesMet;
    const before = met(newState(grid));
    const after = met(stateWithLines(grid, [grid.faces[f].edges[0]]));
    // one line can satisfy other clues as it breaks this one, so compare the
    // face itself rather than the tally
    assert.ok(after <= before + 1);
    const only = { grid: puzzle.grid, clues: Int8Array.from(puzzle.clues, (c, i) => (i === f ? c : -1)), loop };
    assert.deepEqual(progress(grid, only, newState(grid)), { cluesMet: 1, cluesTotal: 1 });
    assert.deepEqual(
      progress(grid, only, stateWithLines(grid, [grid.faces[f].edges[0]])),
      { cluesMet: 0, cluesTotal: 1 },
    );
  });

  test('paint counts towards progress, like everything else (SPEC §3.1)', () => {
    const g = makeGrid({ kind: 'square', rows: 3, cols: 3 });
    const clues = new Int8Array(9).fill(-1);
    clues[4] = 4;
    const p = { grid: g.spec, clues, loop: [] };
    let s = setPaint(newState(g), 4, INSIDE);
    assert.equal(progress(g, p, s).cluesMet, 0);
    for (const n of g.faces[4].neighbours) s = setPaint(s, n, OUTSIDE);
    assert.deepEqual(progress(g, p, s), { cluesMet: 1, cluesTotal: 1 });
  });
});

describe('autoCrosses: the helper marks (SPEC §3.2)', () => {
  const { grid, loop, puzzle } = scene();
  const blank = newState(grid);
  const effOf = (st) => effectiveEdges(grid, st);
  const on = (out) => [...out].flatMap((v, e) => (v ? [e] : []));

  test('off yields nothing, and an unknown level is off', () => {
    assert.deepEqual(on(autoCrosses(grid, puzzle, effOf(blank), AUTO_OFF)), []);
    assert.deepEqual(on(autoCrosses(grid, puzzle, effOf(blank), undefined)), []);
    assert.deepEqual(on(autoCrosses(grid, puzzle, effOf(blank), 'nonsense')), []);
  });

  test('zeros is exactly the edges of the 0 clues, on a blank board', () => {
    const want = new Set();
    for (let f = 0; f < puzzle.clues.length; f++) {
      if (puzzle.clues[f] === 0) for (const e of grid.faces[f].edges) want.add(e);
    }
    assert.ok(want.size > 0, 'the scene has no 0 clue to test with');
    assert.deepEqual(on(autoCrosses(grid, puzzle, effOf(blank), AUTO_ZEROS)), [...want].sort((a, b) => a - b));
  });

  test('zeros is a special case of all, not a separate rule', () => {
    const zeros = autoCrosses(grid, puzzle, effOf(blank), AUTO_ZEROS);
    const all = autoCrosses(grid, puzzle, effOf(blank), AUTO_ALL);
    for (const e of on(zeros)) assert.equal(all[e], 1, `edge ${e} is crossed by zeros but not by all`);
  });

  test('all crosses the rest of a clue her lines have already met', () => {
    const g = makeGrid({ kind: 'square', rows: 3, cols: 3 });
    const clues = new Int8Array(9).fill(-1);
    clues[4] = 1;
    const p = { grid: g.spec, clues, loop: [] };
    const face = g.faces[4];
    const drawn = stateWithLines(g, [face.edges[0]]);
    const out = autoCrosses(g, p, effectiveEdges(g, drawn), AUTO_ALL);
    for (const e of face.edges.slice(1)) assert.equal(out[e], 1, `edge ${e} of the met 1 clue is not crossed`);
    assert.equal(out[face.edges[0]], 0, 'the line she drew is not an unknown');
    // The same board with the clue unmet offers nothing on that face.
    const none = autoCrosses(g, p, effectiveEdges(g, newState(g)), AUTO_ALL);
    for (const e of face.edges) assert.equal(none[e], 0);
  });

  test('all crosses what a corner cannot take: two lines already, or none and one way out', () => {
    const g = makeGrid({ kind: 'square', rows: 3, cols: 3 });
    const clues = new Int8Array(9).fill(-1);
    const p = { grid: g.spec, clues, loop: [] };
    // A corner carrying two lines can take no third.
    const v = g.vertices.findIndex((_, i) => g.vertexEdges[i].length >= 3);
    const [a, b, ...rest] = g.vertexEdges[v];
    const two = autoCrosses(g, p, effectiveEdges(g, stateWithLines(g, [a, b])), AUTO_ALL);
    for (const e of rest) assert.equal(two[e], 1, `edge ${e} at a full corner is not crossed`);
    // A corner with no line and one way left cannot use it: a corner carries
    // 0 or 2. Cross every edge of one corner but the last by hand.
    let st = newState(g);
    for (const e of rest) st = setEdge(st, e, CROSS);
    st = setEdge(st, a, CROSS);
    const one = autoCrosses(g, p, effectiveEdges(g, st), AUTO_ALL);
    assert.equal(one[b], 1, 'the last way out of an empty corner is not crossed');
  });

  test('it reads what the paint implies, like everything else (SPEC §3.1)', () => {
    const g = makeGrid({ kind: 'square', rows: 3, cols: 3 });
    const clues = new Int8Array(9).fill(-1);
    clues[4] = 4;
    const p = { grid: g.spec, clues, loop: [] };
    let st = setPaint(newState(g), 4, INSIDE);
    for (const n of g.faces[4].neighbours) st = setPaint(st, n, OUTSIDE);
    // The middle cell's clue is met entirely by paint, so the rule fires on
    // the neighbours' far edges — and never on the four it already implies.
    const out = autoCrosses(g, p, effectiveEdges(g, st), AUTO_ALL);
    for (const e of g.faces[4].edges) assert.equal(out[e], 0, 'an implied line is not an unknown');
    assert.ok(on(out).length > 0, 'the paint alone should force crosses elsewhere');
  });

  test('never lands on an edge that already carries a mark', () => {
    for (const level of [AUTO_ZEROS, AUTO_ALL]) {
      const st = stateWithLines(grid, loop.slice(0, 3));
      const eff = effectiveEdges(grid, st);
      const out = autoCrosses(grid, puzzle, eff, level);
      for (const e of on(out)) assert.equal(eff[e], UNKNOWN, `edge ${e} is crossed over a mark`);
    }
  });

  test('one step only: it is deliberately not a fixpoint (SPEC §3.2)', () => {
    const eff = effectiveEdges(grid, blank);
    const once = autoCrosses(grid, puzzle, eff, AUTO_ALL);
    const fed = Uint8Array.from(eff);
    for (const e of on(once)) fed[e] = CROSS;
    const twice = autoCrosses(grid, puzzle, fed, AUTO_ALL);
    assert.ok(
      on(twice).some((e) => !once[e]),
      'a second pass finds nothing new, so this scene cannot show the one-step rule',
    );
  });

  test('derives, never stores: the state and the marks it reads are untouched', () => {
    const st = stateWithLines(grid, loop.slice(0, 4));
    const before = { edges: Uint8Array.from(st.edges), paint: Uint8Array.from(st.paint) };
    const eff = effectiveEdges(grid, st);
    const effBefore = Uint8Array.from(eff);
    autoCrosses(grid, puzzle, eff, AUTO_ALL);
    assert.deepEqual(st.edges, before.edges);
    assert.deepEqual(st.paint, before.paint);
    assert.deepEqual(eff, effBefore);
  });

  test('the helpers change neither the win nor the errors', () => {
    const solved = stateWithLines(grid, loop);
    assert.ok(isSolved(grid, puzzle, solved));
    assert.deepEqual(errors(grid, puzzle, solved), { clues: [], vertices: [], loops: [], paint: [] });
  });
});

describe('branchMarks (SPEC §3.3)', () => {
  test('a null branch flags nothing, sized to the grid', () => {
    const { grid } = scene();
    const s = setEdge(newState(grid), 3, LINE);
    const bm = branchMarks(grid, null, s);
    assert.equal(bm.edges.length, grid.edges.length);
    assert.equal(bm.paint.length, grid.faces.length);
    assert.ok(bm.edges.every((v) => v === 0));
    assert.ok(bm.paint.every((v) => v === 0));
  });

  test('a snapshot equal to the state flags nothing', () => {
    const { grid } = scene();
    let s = setEdge(newState(grid), 3, LINE);
    s = setPaint(s, 0, INSIDE);
    const bm = branchMarks(grid, s, s);
    assert.ok(bm.edges.every((v) => v === 0));
    assert.ok(bm.paint.every((v) => v === 0));
  });

  test('flags exactly the edges and paints that differ from the snapshot', () => {
    const { grid } = scene();
    const snap = setEdge(newState(grid), 3, LINE);
    let s = setEdge(snap, 7, CROSS);          // new since the snapshot
    s = setEdge(s, 3, CROSS);                 // changed since the snapshot
    s = setPaint(s, 12, OUTSIDE);             // painted since the snapshot
    const bm = branchMarks(grid, snap, s);
    const flaggedEdges = [...bm.edges].map((v, e) => (v ? e : -1)).filter((e) => e >= 0);
    const flaggedFaces = [...bm.paint].map((v, f) => (v ? f : -1)).filter((f) => f >= 0);
    assert.deepEqual(flaggedEdges.filter((e) => e === 3 || e === 7), [3, 7]);
    assert.deepEqual(flaggedFaces, [12]);
  });

  test('an edge implied by branch paint is a branch mark; one that paint only confirms is not', () => {
    const { grid } = scene();
    const border = grid.faces[0].edges.find((e) => grid.edges[e].faces.length === 1);
    // The snapshot already has an explicit LINE on the border edge of face 0.
    const snap = setEdge(newState(grid), border, LINE);
    // Painting face 0 INSIDE implies LINE on every border edge of face 0 —
    // the one already drawn is unchanged, the others are new.
    const s = setPaint(snap, 0, INSIDE);
    const bm = branchMarks(grid, snap, s);
    assert.equal(bm.edges[border], 0, 'an edge the snapshot already had is not a branch mark');
    const otherBorder = grid.faces[0].edges.filter((e) => e !== border && grid.edges[e].faces.length === 1);
    assert.ok(otherBorder.length > 0);
    for (const e of otherBorder) assert.equal(bm.edges[e], 1, 'a newly implied border line is');
    assert.equal(bm.paint[0], 1);
  });

  test('reads and never writes its inputs', () => {
    const { grid } = scene();
    const snap = setEdge(newState(grid), 3, LINE);
    const s = setEdge(snap, 7, CROSS);
    const snapCopy = { edges: Uint8Array.from(snap.edges), paint: Uint8Array.from(snap.paint) };
    const sCopy = { edges: Uint8Array.from(s.edges), paint: Uint8Array.from(s.paint) };
    branchMarks(grid, snap, s);
    assert.deepEqual(snap, snapCopy);
    assert.deepEqual(s, sCopy);
  });
});
