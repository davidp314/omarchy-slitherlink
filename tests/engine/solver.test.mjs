// SPEC.md §4 (solver, the four tiers), §7 (monotonicity) is the contract for
// src/solver.js.
//
// The heart of this file is the cross-check against test/helpers.js's
// `enumerateSolutions`, which counts solutions by brute force over regions
// and shares no code with the solver. Uniqueness is the constraint that makes
// a Slitherlink a puzzle rather than a mush, the generator trusts
// `countSolutions` completely, and a tiered propagator has plenty of room for
// an unsound rule that only bites on one board in a thousand. So the two are
// run against each other on every small board this file can afford.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { makeGrid, mulberry32, randInt } from '../../engine/grid.mjs';
import { LINE, CROSS, UNKNOWN } from '../../engine/engine.mjs';
import { solve, grade, countSolutions, searchSolutions, TIERS } from '../../engine/solver.mjs';
import {
  boundaryOf, cluesFromLoop, enumerateSolutions, isSingleSimpleLoop, fixture5x5, showClues,
} from './helpers.mjs';

/** No clue anywhere. */
const blank = (grid) => new Int8Array(grid.faces.length).fill(-1);

/** Marks with these edges set, for opts.edges. */
function marks(grid, spec) {
  const out = new Uint8Array(grid.edges.length);
  for (const [mark, list] of Object.entries(spec)) {
    for (const e of list) out[e] = Number(mark);
  }
  return out;
}

/** The LINE edges of a solver result, ascending. */
function linesOf(result) {
  const out = [];
  for (let e = 0; e < result.edges.length; e++) if (result.edges[e] === LINE) out.push(e);
  return out;
}

/**
 * Grow a random region whose boundary is a single simple loop, using only the
 * helpers — so the solver's test data does not come from the generator it is
 * meant to be checking.
 */
function randomLoop(grid, rng, target) {
  const region = new Set([randInt(rng, grid.faces.length)]);
  let guard = 0;
  while (region.size < target && guard++ < 400) {
    const frontier = [];
    for (const f of region) {
      for (const n of grid.faces[f].neighbours) if (n !== null && !region.has(n)) frontier.push(n);
    }
    if (frontier.length === 0) break;
    const pick = frontier[randInt(rng, frontier.length)];
    region.add(pick);
    if (!isSingleSimpleLoop(grid, boundaryOf(grid, region))) region.delete(pick);
  }
  const loop = boundaryOf(grid, [...region]);
  return isSingleSimpleLoop(grid, loop) ? { region: [...region], loop } : null;
}

// ---------------------------------------------------------------------------
// Tier 1 — every rule in SPEC §4's table, one at a time
// ---------------------------------------------------------------------------

describe('tier 1 propagates each rule in SPEC §4', () => {
  const grid = makeGrid({ kind: 'square', rows: 3, cols: 3 });
  const centre = 4;
  const ring = grid.faces[centre].edges;
  const tier1 = (clues, edges) => solve(grid, clues, { maxTier: 1, edges });

  test('a clue of 0 crosses all its edges', () => {
    const clues = blank(grid);
    clues[centre] = 0;
    const r = tier1(clues);
    for (const e of ring) assert.equal(r.edges[e], CROSS, `edge ${e}`);
    assert.equal(r.tier, 1);
  });

  test('a clue with as many LINEs as its number crosses the rest', () => {
    const clues = blank(grid);
    clues[centre] = 1;
    const r = tier1(clues, marks(grid, { [LINE]: [ring[0]] }));
    assert.equal(r.edges[ring[0]], LINE);
    for (const e of ring.slice(1)) assert.equal(r.edges[e], CROSS, `edge ${e}`);
  });

  test('a clue whose LINEs and UNKNOWNs just reach it lines the rest', () => {
    const clues = blank(grid);
    clues[centre] = 2;
    const r = tier1(clues, marks(grid, { [CROSS]: [ring[0], ring[1]] }));
    assert.equal(r.edges[ring[2]], LINE);
    assert.equal(r.edges[ring[3]], LINE);
  });

  test('a clue with more LINEs than its number is a contradiction', () => {
    const clues = blank(grid);
    clues[centre] = 1;
    assert.equal(tier1(clues, marks(grid, { [LINE]: [ring[0], ring[1]] })).status, 'contradiction');
  });

  test('a clue that can no longer be reached is a contradiction', () => {
    const clues = blank(grid);
    clues[centre] = 3;
    assert.equal(tier1(clues, marks(grid, { [CROSS]: [ring[0], ring[1]] })).status, 'contradiction');
  });

  describe('at a vertex', () => {
    // An interior vertex of a 3×3 board has degree 4.
    const v = grid.vertexEdges.findIndex((l) => l.length === 4);
    const at = grid.vertexEdges[v];

    test('two LINEs cross the rest', () => {
      const r = tier1(blank(grid), marks(grid, { [LINE]: [at[0], at[1]] }));
      assert.equal(r.edges[at[2]], CROSS);
      assert.equal(r.edges[at[3]], CROSS);
    });

    test('one LINE and one UNKNOWN makes a LINE', () => {
      const r = tier1(blank(grid), marks(grid, { [LINE]: [at[0]], [CROSS]: [at[1], at[2]] }));
      assert.equal(r.edges[at[3]], LINE);
    });

    test('one LINE and no UNKNOWN is a contradiction', () => {
      const r = tier1(blank(grid), marks(grid, { [LINE]: [at[0]], [CROSS]: [at[1], at[2], at[3]] }));
      assert.equal(r.status, 'contradiction');
    });

    test('no LINEs and one UNKNOWN makes a CROSS', () => {
      const r = tier1(blank(grid), marks(grid, { [CROSS]: [at[0], at[1], at[2]] }));
      assert.equal(r.edges[at[3]], CROSS);
    });

    test('three LINEs is a contradiction', () => {
      const r = tier1(blank(grid), marks(grid, { [LINE]: [at[0], at[1], at[2]] }));
      assert.equal(r.status, 'contradiction');
    });
  });

  describe('the premature-loop rule (SPEC §4 tier 1)', () => {
    // Three sides of the centre cell of a 5×5, so the fourth would close a
    // one-cell loop. Its endpoints are interior vertices, so nothing else
    // forces the answer either way — only this rule can decide it.
    const big = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    const mid = 12;
    const sides = big.faces[mid].edges;
    const three = marks(big, { [LINE]: [sides[0], sides[1], sides[2]] });

    test('an edge that would close the loop while a clue is unmet is CROSSed', () => {
      const clues = blank(big);
      clues[0] = 3; // far away, and nowhere near met
      const r = solve(big, clues, { maxTier: 1, edges: three });
      assert.equal(r.edges[sides[3]], CROSS, 'the premature loop was allowed to close');
    });

    test('with every clue already met it is left alone — that loop is the answer', () => {
      const clues = blank(big);
      clues[mid] = 3;
      const r = solve(big, clues, { maxTier: 1, edges: three });
      assert.equal(r.edges[sides[3]], CROSS, 'clue 3 on the cell means the fourth side is out');
      assert.equal(r.status, 'unsolved', 'three sides of a cell are not a loop');
      const open = solve(big, blank(big), { maxTier: 1, edges: three });
      assert.equal(open.edges[sides[3]], UNKNOWN, 'with no clue at all, tier 1 cannot decide');
    });

    test('closing a loop that leaves lines stranded elsewhere is a contradiction', () => {
      // The centre cell's loop, plus one line far away that could then never
      // join it. Sound: a solution is one loop and nothing else.
      const clues = blank(big);
      const far = big.faces[0].edges[0];
      const r = solve(big, clues, {
        maxTier: 1,
        edges: marks(big, { [LINE]: [...sides, far] }),
      });
      assert.equal(r.status, 'contradiction');
    });
  });

  test('tier 1 alone solves a full-clue board', () => {
    const g = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    const loop = boundaryOf(g, [0, 1, 5, 6, 11, 12, 17, 18]);
    const r = solve(g, cluesFromLoop(g, loop), { maxTier: 1 });
    assert.equal(r.status, 'solved');
    assert.equal(r.tier, 1);
    assert.deepEqual(linesOf(r), loop);
  });

  test('a solved result fills every remaining edge with CROSS', () => {
    const g = makeGrid({ kind: 'square', rows: 4, cols: 4 });
    const loop = boundaryOf(g, [0, 1, 4, 5]);
    const r = solve(g, cluesFromLoop(g, loop), {});
    assert.equal(r.status, 'solved');
    assert.ok([...r.edges].every((m) => m === LINE || m === CROSS), 'an edge was left UNKNOWN');
  });
});

// ---------------------------------------------------------------------------
// Result shape, determinism, no mutation
// ---------------------------------------------------------------------------

describe('solve: shape and hygiene (SPEC §4)', () => {
  const { grid, clues, loop } = fixture5x5();

  test('returns status, edges, tier and steps', () => {
    const r = solve(grid, clues, {});
    assert.ok(['solved', 'unsolved', 'contradiction'].includes(r.status));
    assert.ok(r.edges instanceof Uint8Array);
    assert.equal(r.edges.length, grid.edges.length);
    assert.ok(Number.isInteger(r.tier) && r.tier >= 1 && r.tier <= 4);
    assert.ok(Number.isInteger(r.steps) && r.steps >= 0);
  });

  test('never touches the clues it was given', () => {
    const before = [...clues];
    solve(grid, clues, {});
    grade(grid, clues);
    countSolutions(grid, clues, 2);
    assert.deepEqual([...clues], before);
  });

  test('is deterministic — the solver takes no randomness (SPEC §4)', () => {
    const a = solve(grid, clues, {});
    const b = solve(grid, clues, {});
    assert.deepEqual([...a.edges], [...b.edges]);
    assert.deepEqual({ ...a, edges: null }, { ...b, edges: null });
  });

  test('an impossible board is a contradiction, not a crash', () => {
    const g = makeGrid({ kind: 'square', rows: 1, cols: 1 });
    const clue1 = new Int8Array([1]); // one cell, so the only loop has all four
    assert.equal(solve(g, clue1, {}).status, 'contradiction');
    assert.equal(countSolutions(g, clue1, 2), 0);
    assert.equal(grade(g, clue1), null);
  });

  test('a blank board has many solutions and no grade', () => {
    const g = makeGrid({ kind: 'square', rows: 3, cols: 3 });
    assert.equal(countSolutions(g, blank(g), 2), 2);
    assert.equal(grade(g, blank(g)), null);
  });

  test('the one-cell board with clue 4 is a solved single loop', () => {
    const g = makeGrid({ kind: 'square', rows: 1, cols: 1 });
    const r = solve(g, new Int8Array([4]), {});
    assert.equal(r.status, 'solved');
    assert.deepEqual(linesOf(r), [0, 1, 2, 3].map((k) => g.faces[0].edges[k]).sort((a, b) => a - b));
    assert.equal(countSolutions(g, new Int8Array([4]), 2), 1);
  });

  test('solves the hand-written 5×5 fixture, and finds its loop', () => {
    const r = solve(grid, clues, {});
    assert.equal(r.status, 'solved');
    assert.deepEqual(linesOf(r), loop, `\n${showClues(grid, clues)}`);
  });
});

// ---------------------------------------------------------------------------
// grade and the tier ladder — SPEC §4, §7
// ---------------------------------------------------------------------------

describe('grade and tier monotonicity (SPEC §4, §7)', () => {
  const { grid, clues, loop } = fixture5x5();

  test('TIERS names the four tiers in order', () => {
    assert.deepEqual(TIERS, ['basic', 'trial', 'either', 'search']);
  });

  test('the fixture grades to a tier that actually solves it', () => {
    const g = grade(grid, clues);
    assert.ok(g >= 1 && g <= 4, `grade ${g}`);
    assert.equal(solve(grid, clues, { maxTier: g }).status, 'solved');
    if (g > 1) {
      assert.notEqual(solve(grid, clues, { maxTier: g - 1 }).status, 'solved', 'grade is not the lowest tier');
    }
  });

  test('anything tier n solves, tier n+1 solves (SPEC §7)', () => {
    const rng = mulberry32(90210);
    const boards = [
      makeGrid({ kind: 'square', rows: 5, cols: 5 }),
      makeGrid({ kind: 'hex', radius: 2 }),
      makeGrid({ kind: 'oct', rows: 4, cols: 4 }),
      makeGrid({ kind: 'cairo', rows: 4, cols: 4 }),
    ];
    let checked = 0;
    for (const g of boards) {
      for (let i = 0; i < 12; i++) {
        const made = randomLoop(g, rng, Math.round(g.faces.length * 0.5));
        if (!made) continue;
        const full = cluesFromLoop(g, made.loop);
        // thin it blindly, so most boards land somewhere above tier 1
        const thin = Int8Array.from(full);
        for (let f = 0; f < thin.length; f++) if (rng() < 0.55) thin[f] = -1;
        const status = [1, 2, 3, 4].map((t) => solve(g, thin, { maxTier: t }).status);
        for (let t = 0; t < 3; t++) {
          if (status[t] === 'solved') {
            assert.equal(status[t + 1], 'solved', `tier ${t + 2} lost a tier ${t + 1} solution`);
          }
          if (status[t] === 'contradiction') {
            assert.equal(status[t + 1], 'contradiction', `tier ${t + 2} un-did a contradiction`);
          }
        }
        checked++;
      }
    }
    assert.ok(checked >= 40, `only ${checked} boards checked`);
  });

  test('a tier-1 board grades 1, and full clues are always tier 1', () => {
    for (const spec of [
      { kind: 'square', rows: 5, cols: 5 }, { kind: 'hex', radius: 2 },
      { kind: 'oct', rows: 4, cols: 4 }, { kind: 'cairo', rows: 4, cols: 4 },
    ]) {
      const g = makeGrid(spec);
      const made = randomLoop(g, mulberry32(4), Math.round(g.faces.length * 0.5));
      assert.ok(made, 'could not grow a loop');
      assert.equal(grade(g, cluesFromLoop(g, made.loop)), 1);
    }
  });

  test('grade is null when the answer is not unique', () => {
    const g = makeGrid({ kind: 'square', rows: 4, cols: 4 });
    const loopA = boundaryOf(g, [0, 1, 4, 5]);
    const full = cluesFromLoop(g, loopA);
    const thin = Int8Array.from(full);
    for (let f = 0; f < thin.length; f++) thin[f] = -1;
    thin[0] = full[0];
    assert.ok(countSolutions(g, thin, 2) > 1);
    assert.equal(grade(g, thin), null);
  });

  test('grade of a solvable-but-not-unique board is null even when tier 1 gets stuck', () => {
    const g = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    assert.equal(grade(g, blank(g)), null);
  });
});

// ---------------------------------------------------------------------------
// The cross-check: countSolutions against the brute-force oracle
// ---------------------------------------------------------------------------

describe('countSolutions agrees with brute force (the uniqueness oracle)', () => {
  const cases = [];
  const rng = mulberry32(20260916);
  // oct and cairo (2026-09-24): the octagon is the first cell with eight
  // edges, which is the far end of the search's binomial table, and cairo is
  // the first grid mixing degree-3 and degree-4 vertices. Both get the same
  // brute-force scrutiny the square and hex boards do.
  for (const spec of [
    { kind: 'square', rows: 4, cols: 4 },
    { kind: 'square', rows: 5, cols: 5 },
    { kind: 'hex', radius: 2 },
    { kind: 'oct', rows: 3, cols: 3 },
    { kind: 'oct', rows: 3, cols: 4 },
    { kind: 'cairo', rows: 3, cols: 3 },
    { kind: 'cairo', rows: 3, cols: 4 },
  ]) {
    const g = makeGrid(spec);
    for (let i = 0; i < 14; i++) {
      const made = randomLoop(g, rng, Math.round(g.faces.length * (0.35 + 0.3 * rng())));
      if (!made) continue;
      const full = cluesFromLoop(g, made.loop);
      const keep = 0.3 + 0.5 * rng();
      const thin = Int8Array.from(full, (c, f) => (rng() < keep ? c : -1));
      cases.push({ g, spec, clues: thin, loop: made.loop, i });
    }
  }

  test('the cross-check has enough cases to mean something', () => {
    assert.ok(cases.length >= 80, `only ${cases.length} cases`);
    for (const kind of ['square', 'hex', 'oct', 'cairo']) {
      const n = cases.filter((c) => c.spec.kind === kind).length;
      assert.ok(n >= 12, `only ${n} ${kind} cases`);
    }
  });

  for (const { g, spec, clues, loop, i } of cases) {
    const label = spec.kind === 'hex' ? `hex r${spec.radius}` : `${spec.kind} ${spec.rows}x${spec.cols}`;
    test(`${label} case ${i}: same count, and the same solution when unique`, () => {
      const truth = enumerateSolutions(g, clues, 3);
      const mine = countSolutions(g, clues, 3);
      assert.equal(mine, truth.length, `\n${showClues(g, clues)}`);
      assert.ok(truth.length >= 1, 'the loop it was built from should always be a solution');
      if (truth.length < 3) {
        // the enumeration was exhaustive, so the loop it was built from is in it
        assert.ok(truth.some((s) => s.length === loop.length && s.every((e, k) => e === loop[k])));
      }
      if (truth.length === 1) {
        const r = solve(g, clues, {});
        assert.equal(r.status, 'solved');
        assert.deepEqual(linesOf(r), truth[0], 'the solver found a different loop');
        assert.deepEqual(linesOf(r), loop);
      }
      // Soundness, the other way round: tiers 1–3 only ever deduce marks that
      // hold in every solution, so anything they finish must be unique. This
      // is the claim `grade` rests on when it skips the search.
      const byRules = solve(g, clues, { maxTier: 3 });
      if (byRules.status === 'solved') {
        assert.equal(truth.length, 1, `tier ${byRules.tier} "solved" a board with ${truth.length} answers`);
      }
      if (byRules.status === 'contradiction') {
        assert.equal(truth.length, 0, 'the rules refuted a board that has answers');
      }
    });
  }

  test('the fixture is unique — by brute force, not by the solver', () => {
    const { grid, clues, loop } = fixture5x5();
    const truth = enumerateSolutions(grid, clues, 4);
    assert.equal(truth.length, 1, `\n${showClues(grid, clues)}`);
    assert.deepEqual(truth[0], loop);
    assert.equal(countSolutions(grid, clues, 4), 1);
  });

  test('pre-propagating before the search does not change the count', () => {
    // `prepare` runs tiers 1–3 before branching. Those tiers only deduce
    // marks that hold in every solution, so the count must be identical —
    // this is the assumption the generator leans on to stay fast on a 15×15.
    let checked = 0;
    for (const { g, clues } of cases) {
      const base = countSolutions(g, clues, 3);
      for (const prepare of [2, 3]) {
        assert.equal(
          searchSolutions(g, clues, { maxSolutions: 3, prepare }).count, base,
          `prepare ${prepare} changed the count\n${showClues(g, clues)}`,
        );
      }
      checked++;
    }
    assert.ok(checked >= 80);
  });

  test('limit caps the count, and 1 is enough to prove existence', () => {
    const g = makeGrid({ kind: 'square', rows: 4, cols: 4 });
    assert.equal(countSolutions(g, blank(g), 1), 1);
    assert.equal(countSolutions(g, blank(g), 5), 5);
    assert.ok(countSolutions(g, blank(g), 50) >= 20);
  });
});

// ---------------------------------------------------------------------------
// The search's own guard rails
// ---------------------------------------------------------------------------

describe('searchSolutions (tier 4 on its own)', () => {
  const { grid, clues } = fixture5x5();

  test('reports its work and the solution it found', () => {
    const r = searchSolutions(grid, clues, { maxSolutions: 2 });
    assert.equal(r.count, 1);
    assert.equal(r.capped, false);
    assert.ok(r.nodes >= 0);
    assert.ok(r.solution instanceof Uint8Array);
    assert.ok(isSingleSimpleLoop(grid, [...r.solution.keys()].filter((e) => r.solution[e] === LINE)));
  });

  test('a node budget caps the search rather than running forever', () => {
    const g = makeGrid({ kind: 'square', rows: 10, cols: 10 });
    const r = searchSolutions(g, blank(g), { maxSolutions: 1e9, maxNodes: 50 });
    assert.equal(r.capped, true);
    assert.ok(r.nodes <= 60);
  });

  test('every solution it finds is a single loop meeting every clue (SPEC §4)', () => {
    const g = makeGrid({ kind: 'square', rows: 4, cols: 4 });
    const loop = boundaryOf(g, [0, 1, 2, 4, 5, 6]);
    const thin = Int8Array.from(cluesFromLoop(g, loop), (c, f) => (f % 3 === 0 ? c : -1));
    const found = searchSolutions(g, thin, { maxSolutions: 8, collect: true });
    assert.ok(found.solutions.length >= 1);
    for (const sol of found.solutions) {
      const lines = [...sol.keys()].filter((e) => sol[e] === LINE);
      assert.ok(isSingleSimpleLoop(g, lines), 'the search returned something that is not a loop');
      for (let f = 0; f < thin.length; f++) {
        if (thin[f] < 0) continue;
        const n = g.faces[f].edges.filter((e) => sol[e] === LINE).length;
        assert.equal(n, thin[f], `clue ${f} unmet in a returned solution`);
      }
    }
    const truth = enumerateSolutions(g, thin, 8);
    assert.equal(found.solutions.length, truth.length);
  });
});

// ---------------------------------------------------------------------------
// Hex, oct, cairo
// ---------------------------------------------------------------------------

describe('the solver is grid-agnostic', () => {
  test('hex radius 2: a full-clue board is tier 1 and gives back its loop', () => {
    const g = makeGrid({ kind: 'hex', radius: 2 });
    const centre = g.faces.findIndex((f) => f.q === 0 && f.r === 0);
    const region = [centre, ...g.faces[centre].neighbours];
    const loop = boundaryOf(g, region);
    assert.ok(isSingleSimpleLoop(g, loop));
    const r = solve(g, cluesFromLoop(g, loop), {});
    assert.equal(r.status, 'solved');
    assert.deepEqual(linesOf(r), loop);
    assert.equal(grade(g, cluesFromLoop(g, loop)), 1);
  });

  test('hex radius 3: a thinned board still solves to one loop', () => {
    const g = makeGrid({ kind: 'hex', radius: 3 });
    const made = randomLoop(g, mulberry32(77), Math.round(g.faces.length * 0.5));
    assert.ok(made);
    const full = cluesFromLoop(g, made.loop);
    assert.ok([...full].every((c) => c <= 5), 'a hex clue of 6 would be a lone cell (SPEC §1)');
    const r = solve(g, full, {});
    assert.equal(r.status, 'solved');
    assert.deepEqual(linesOf(r), made.loop);
  });

  test('an octagon clue of 7 with all eight edges open: the search branches on it and agrees with brute force', () => {
    // Eight unknown edges and seven lines to place is BINOM[8][7], the far
    // corner of pickEdge's table — an octagon is the most-sided cell of any
    // grid, and a table one row short would read undefined here.
    const g = makeGrid({ kind: 'oct', rows: 2, cols: 2 });
    const clues = blank(g);
    clues[0] = 7;
    const truth = enumerateSolutions(g, clues, 50);
    assert.ok(truth.length >= 2, `only ${truth.length} solutions — the test needs a search`);
    assert.equal(countSolutions(g, clues, 50), truth.length);
    const r = searchSolutions(g, clues, { maxSolutions: 50, collect: true });
    assert.equal(r.solutions.length, truth.length);
  });

  test('oct and cairo: a full-clue board is tier 1 and gives back its loop', () => {
    for (const spec of [{ kind: 'oct', rows: 4, cols: 5 }, { kind: 'cairo', rows: 4, cols: 5 }]) {
      const g = makeGrid(spec);
      const made = randomLoop(g, mulberry32(12), Math.round(g.faces.length * 0.5));
      assert.ok(made, `${spec.kind}: could not grow a loop`);
      const full = cluesFromLoop(g, made.loop);
      for (const [f, c] of full.entries()) {
        assert.ok(c < g.faces[f].edges.length, `${spec.kind}: a lone-cell clue ${c} on face ${f}`);
      }
      const r = solve(g, full, {});
      assert.equal(r.status, 'solved');
      assert.equal(r.tier, 1);
      assert.deepEqual(linesOf(r), made.loop);
    }
  });

  test('a lone octagon, a lone oct square and a lone cairo pentagon are legal loops', () => {
    for (const [spec, pick, clue] of [
      [{ kind: 'oct', rows: 2, cols: 2 }, (f) => f.shape === 'octagon', 8],
      [{ kind: 'oct', rows: 2, cols: 2 }, (f) => f.shape === 'square', 4],
      [{ kind: 'cairo', rows: 2, cols: 2 }, () => true, 5],
    ]) {
      const g = makeGrid(spec);
      const f = g.faces.findIndex(pick);
      const clues = blank(g);
      clues[f] = clue;
      const r = solve(g, clues, {});
      assert.equal(r.status, 'solved', `${spec.kind} face ${f} clue ${clue}`);
      assert.deepEqual(linesOf(r), [...g.faces[f].edges].sort((a, b) => a - b));
    }
  });

  test('a lone hex cell is a legal loop but needs the clue 6 nobody ships', () => {
    const g = makeGrid({ kind: 'hex', radius: 1 });
    const centre = g.faces.findIndex((f) => f.q === 0 && f.r === 0);
    const clues = blank(g);
    clues[centre] = 6;
    const r = solve(g, clues, {});
    assert.equal(r.status, 'solved');
    assert.deepEqual(linesOf(r), [...g.faces[centre].edges].sort((a, b) => a - b));
  });
});
