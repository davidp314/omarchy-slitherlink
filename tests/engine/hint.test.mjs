// Hints. SPEC.md §7 is the contract, §8's last bullet the invariant list.
//
// The tests below are built out of three things and nothing else: a
// hand-written 5×5 fixture whose loop is known, `generate` for real puzzles,
// and `solve` as an independent oracle for "is this mark actually deducible".
// A hint that says something true about a board is the whole product here —
// a wrong deduction shown to the player with a confident sentence under it is
// worse than no hint button at all — so every sentence the module can produce
// is asserted, and every mark it places is checked against the answer.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { makeGrid } from '../../engine/grid.mjs';
import {
  newState, setEdge, setPaint, effectiveEdges, isSolved, autoCrosses,
  UNKNOWN, LINE, CROSS, NONE, INSIDE, OUTSIDE,
} from '../../engine/engine.mjs';
import { solve } from '../../engine/solver.mjs';
import { generate } from '../../engine/generator.mjs';
import { hint, hintText, branchFirst, mistake } from '../../engine/hint.mjs';
import { mulberry32, hashSeed } from '../../engine/rng.mjs';
import { PATTERNS, patternById, findPatterns } from '../../engine/patterns.mjs';
import { fixture5x5, regionFromPicture, boundaryOf, cluesFromLoop } from './helpers.mjs';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** The fixture as a `puzzle` (SPEC §3): grid spec, clues, loop. */
function fixturePuzzle() {
  const { grid, spec, clues, loop } = fixture5x5();
  return { grid, puzzle: { grid: spec, clues, loop, gradedAs: 'hard', difficulty: 'hard' } };
}

/** Vertex id on a 5×5 board, from row and column of dots. */
const V5 = (r, c) => r * 6 + c;

/** The edge joining two vertices, or −1. */
function edgeBetween(grid, u, v) {
  for (const [id, e] of grid.edges.entries()) {
    if ((e.a === u && e.b === v) || (e.a === v && e.b === u)) return id;
  }
  return -1;
}

/** Apply a hint's marks as one move. Returns the new state. */
function applyHint(state, h) {
  let next = state;
  for (const { e, mark } of h.edges) next = setEdge(next, e, mark);
  for (const p of h.paint) next = setPaint(next, p.f, p.paint);
  return next;
}

/** A deep, comparable snapshot of everything `hint` is handed. */
function snapshot(grid, puzzle, state, history, branch = null) {
  return JSON.stringify({
    edges: [...state.edges],
    paint: [...state.paint],
    clues: [...puzzle.clues],
    loop: [...puzzle.loop],
    history: history.map((s) => [[...s.edges], [...s.paint]]),
    branch: branch ? [[...branch.edges], [...branch.paint]] : null,
    gridEdges: grid.edges.length,
  });
}

/**
 * Press Hint, apply it, repeat, until the board is solved. The workhorse of
 * SPEC §8's last invariant: it must terminate, never offer a mistake on a
 * board it built itself, and never place a mark that is not in the answer.
 *
 * @returns {{state: object, presses: number, kinds: object, rules: object}}
 */
function solveByHints(grid, puzzle, opts = {}) {
  const onLoop = new Set(puzzle.loop);
  let state = newState(grid);
  const history = [];
  const kinds = {};
  const rules = {};
  const limit = grid.edges.length + 8;
  let presses = 0;
  while (!isSolved(grid, puzzle, state)) {
    presses++;
    assert.ok(presses <= limit, `no progress after ${presses} hints on ${puzzle.id ?? 'fixture'}`);
    const h = hint(grid, puzzle, state, history, opts);
    assert.ok(h, `hint returned null on an unsolved board (${puzzle.id ?? 'fixture'})`);
    kinds[h.kind] = (kinds[h.kind] ?? 0) + 1;
    if (h.rule) rules[h.rule] = (rules[h.rule] ?? 0) + 1;
    assert.notEqual(h.kind, 'mistake', `a mistake on a board built only from hints (${puzzle.id ?? 'fixture'})`);
    assert.ok(h.edges.length + h.paint.length > 0, 'a hint that places nothing');
    const eff = effectiveEdges(grid, state);
    for (const { e, mark } of h.edges) {
      assert.equal(eff[e], UNKNOWN, `hint re-marked edge ${e}, which was not open`);
      assert.equal(mark, onLoop.has(e) ? LINE : CROSS, `hint placed a mark that is not in the answer (edge ${e})`);
    }
    history.push(state);
    state = applyHint(state, h);
  }
  return { state, presses, kinds, rules };
}

/** Every mark `solve` settles at `maxTier` from these marks. */
function settledAt(grid, puzzle, eff, maxTier) {
  return solve(grid, puzzle.clues, { maxTier, edges: eff }).edges;
}

/** A handful of real puzzles, generated once and shared by the slow tests. */
const CASES = [
  { spec: { kind: 'square', rows: 5, cols: 5 }, difficulty: 'easy', seeds: [1, 2, 3] },
  { spec: { kind: 'square', rows: 5, cols: 5 }, difficulty: 'medium', seeds: [4, 5, 6] },
  { spec: { kind: 'square', rows: 5, cols: 5 }, difficulty: 'hard', seeds: [7, 8] },
  { spec: { kind: 'square', rows: 7, cols: 7 }, difficulty: 'easy', seeds: [11, 12] },
  { spec: { kind: 'square', rows: 7, cols: 7 }, difficulty: 'medium', seeds: [13, 14] },
  { spec: { kind: 'square', rows: 7, cols: 7 }, difficulty: 'hard', seeds: [15, 16] },
  { spec: { kind: 'square', rows: 7, cols: 7 }, difficulty: 'expert', seeds: [17] },
  { spec: { kind: 'hex', radius: 2 }, difficulty: 'easy', seeds: [21, 22] },
  { spec: { kind: 'hex', radius: 2 }, difficulty: 'medium', seeds: [23, 24] },
  { spec: { kind: 'hex', radius: 2 }, difficulty: 'hard', seeds: [25] },
  { spec: { kind: 'oct', rows: 4, cols: 4 }, difficulty: 'easy', seeds: [31] },
  { spec: { kind: 'oct', rows: 4, cols: 5 }, difficulty: 'hard', seeds: [32] },
  { spec: { kind: 'cairo', rows: 4, cols: 4 }, difficulty: 'medium', seeds: [41] },
  { spec: { kind: 'cairo', rows: 4, cols: 5 }, difficulty: 'hard', seeds: [42] },
];

const generated = [];
for (const { spec, difficulty, seeds } of CASES) {
  for (const seed of seeds) {
    const puzzle = generate({ grid: spec, difficulty, seed });
    generated.push({ grid: makeGrid(puzzle.grid), puzzle });
  }
}

// ---------------------------------------------------------------------------
// SPEC §8 — the invariants
// ---------------------------------------------------------------------------

describe('SPEC §8: hint on a finished board', () => {
  test('the answer drawn as lines gets no hint', () => {
    for (const { grid, puzzle } of generated) {
      let state = newState(grid);
      for (const e of puzzle.loop) state = setEdge(state, e, LINE);
      assert.ok(isSolved(grid, puzzle, state), `${puzzle.id} is not solved by its own loop`);
      assert.equal(hint(grid, puzzle, state, []), null, `${puzzle.id} still offered a hint`);
    }
  });

  test('a blank board never returns a mistake', () => {
    for (const { grid, puzzle } of generated) {
      const h = hint(grid, puzzle, newState(grid), []);
      assert.ok(h, `${puzzle.id} offered no hint on a blank board`);
      assert.notEqual(h.kind, 'mistake');
    }
  });
});

describe('SPEC §8: applying hints repeatedly solves every puzzle', () => {
  for (const { grid, puzzle } of generated) {
    test(`${puzzle.id} (graded ${puzzle.gradedAs}) solves by hint alone`, () => {
      const { state, presses } = solveByHints(grid, puzzle);
      assert.ok(isSolved(grid, puzzle, state));
      assert.ok(presses > 0);
    });
  }

  test('and does so with the helper turned all the way up', () => {
    for (const { grid, puzzle } of generated.slice(0, 6)) {
      const { state } = solveByHints(grid, puzzle, { autoX: 'all' });
      assert.ok(isSolved(grid, puzzle, state), `${puzzle.id}`);
    }
  });
});

describe('SPEC §8: every hint is true', () => {
  // With the helper on, stage 1 skips rules whose crosses are already drawn
  // and looks one step further, so the tier-1 fixpoint can be ahead of the
  // board. Both paths have to hold the same invariants, which is why this
  // runs twice.
  for (const autoX of ['off', 'all']) {
    test(`rules agree with the tier-1 fixpoint, trials are refuted, reveals match the loop (autoX ${autoX})`, () => {
      const seen = { rule: 0, pattern: 0, trial: 0, reveal: 0 };
      const rules = new Set();
      for (const { grid, puzzle } of generated) {
        const onLoop = new Set(puzzle.loop);
        let state = newState(grid);
        const history = [];
        while (!isSolved(grid, puzzle, state)) {
          const h = hint(grid, puzzle, state, history, { autoX });
          const eff = effectiveEdges(grid, state);
          const fix = settledAt(grid, puzzle, eff, 1);
          seen[h.kind]++;
          if (h.kind === 'rule') {
            rules.add(h.rule);
            assert.equal(h.tier, 1);
            for (const { e, mark } of h.edges) {
              assert.equal(fix[e], mark, `rule ${h.rule} placed a mark tier 1 does not derive`);
            }
          } else if (h.kind === 'pattern') {
            // SPEC §7.3 stage 1a: a named pattern, only once tier 1 is silent.
            assert.equal(h.tier, 2);
            assert.ok(patternById(h.rule), `pattern hint names an unknown pattern ${h.rule}`);
            if (autoX === 'off') assert.deepEqual([...fix], [...eff], `pattern ${h.rule} offered while tier 1 still had work`);
            assert.ok(h.edges.length > 0);
            for (const { e, mark } of h.edges) {
              assert.equal(eff[e], UNKNOWN);
              assert.equal(mark, onLoop.has(e) ? LINE : CROSS, `pattern ${h.rule} placed a mark off the loop`);
            }
            // …and it is a real instance on the board, anchored where it says.
            // (With the helper up, stage 1 may have taken crosses as read that
            // are not on `eff`, so the instance is looked for only with it off.)
            if (autoX === 'off') {
              const inst = findPatterns(grid, puzzle.clues, eff)
                .find((i) => i.id === h.rule && i.faces[0] === h.anchor.face
                  && h.edges.every((m) => i.edges.some((x) => x.e === m.e && x.mark === m.mark)));
              assert.ok(inst, `pattern hint ${h.rule} at ${h.anchor.face} is no instance findPatterns reports`);
            }
          } else if (h.kind === 'trial') {
            assert.equal(h.tier, 2);
            if (autoX === 'off') {
              // Stage 1a comes first: when a trial is offered, no pattern had anything new.
              const fresh = findPatterns(grid, puzzle.clues, eff).filter((i) => i.edges.some((m) => eff[m.e] === UNKNOWN)
                && i.edges.every((m) => m.mark === (onLoop.has(m.e) ? LINE : CROSS)));
              assert.deepEqual(fresh.map((i) => i.id), [], 'a trial offered while a pattern had something new');
            }
            assert.equal(h.edges.length, 1);
            // Tier 1 really has nothing to say about this edge…
            assert.equal(fix[h.edges[0].e], UNKNOWN, 'a trial hint for an edge tier 1 settles');
            // …and the opposite mark is refuted by a single tier-1 trial.
            const probe = Uint8Array.from(eff);
            probe[h.edges[0].e] = h.edges[0].mark === LINE ? CROSS : LINE;
            const r = solve(grid, puzzle.clues, { maxTier: 1, edges: probe });
            assert.equal(r.status, 'contradiction', 'a trial hint that a tier-1 trial does not refute');
          } else if (h.kind === 'reveal') {
            assert.equal(h.edges.length, 1);
            const { e, mark } = h.edges[0];
            assert.equal(mark, onLoop.has(e) ? LINE : CROSS);
          } else {
            assert.fail(`unexpected hint kind ${h.kind}`);
          }
          history.push(state);
          state = applyHint(state, h);
        }
      }
      assert.ok(seen.rule > 0, 'no tier-1 hint in the whole sweep');
      assert.ok(seen.trial > 0, 'no tier-2 hint in the whole sweep');
      assert.ok(seen.pattern > 0, 'no pattern hint in the whole sweep');
      assert.ok(seen.reveal > 0, 'no reveal in the whole sweep — is the fallback reachable?');
      if (autoX === 'off') {
        // Every rule in SPEC §7.3's table is reachable from real play. A rule
        // that never fires is either dead code or a scan that has drifted from
        // the solver, and neither shows up any other way.
        assert.deepEqual(
          [...rules].sort(),
          ['clue-full', 'clue-needs-all', 'corner-dead', 'corner-one', 'corner-two', 'loop-close', 'zero'],
        );
      } else {
        // …and with the helper all the way up, the cross-only rules are the
        // helper's own, so the hint never offers one: what is left is the two
        // rules that draw a line and the one cross the helper does not do
        // (SPEC §3.2 leaves loopSweep out on purpose).
        assert.deepEqual([...rules].sort(), ['clue-needs-all', 'corner-one', 'loop-close']);
      }
    });
  }
});

describe('SPEC §7.3: the tier-1 scan is exactly solve’s tier 1', () => {
  // Soundness — every mark a rule places is in the fixpoint — is checked by
  // the sweep above. This is the other half, and the half a bug hides in:
  // *completeness*. If the scan misses a rule the solver has, stage 2 runs
  // anyway and tells her "no single rule settles this" about an edge a single
  // rule settles. So: on a few hundred random positions, the scan finding
  // nothing must mean the fixpoint finds nothing.
  test('no rule fires exactly when the tier-1 fixpoint makes no progress', () => {
    let positions = 0;
    let silent = 0;
    for (const { grid, puzzle } of generated) {
      const rng = mulberry32(hashSeed(`scan:${puzzle.id}`));
      const answer = new Uint8Array(grid.edges.length).fill(CROSS);
      for (const e of puzzle.loop) answer[e] = LINE;
      for (let trial = 0; trial < 25; trial++) {
        // A random clean position: some of the answer's own marks, nothing else.
        const density = rng();
        let state = newState(grid);
        for (let e = 0; e < answer.length; e++) if (rng() < density) state = setEdge(state, e, answer[e]);
        if (isSolved(grid, puzzle, state)) continue;
        positions++;
        const eff = effectiveEdges(grid, state);
        const h = hint(grid, puzzle, state, [], { autoX: 'off' });
        assert.notEqual(h.kind, 'mistake', 'a position built from the answer cannot hold a mistake');
        const fix = settledAt(grid, puzzle, eff, 1);
        if (h.kind === 'rule') {
          for (const { e, mark } of h.edges) assert.equal(fix[e], mark);
        } else {
          silent++;
          assert.deepEqual([...fix], [...eff], `${h.kind} offered while tier 1 still had work`);
        }
      }
    }
    assert.ok(positions > 200, `only ${positions} positions tried`);
    assert.ok(silent > 0, 'tier 1 never ran dry — the completeness half is untested');
  });
});

describe('hint never mutates its inputs', () => {
  test('not the state, not the history, not the puzzle', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    const wrong = setEdge(blank, nonLoopEdge(grid, puzzle), LINE);
    const scenarios = [
      { state: blank, history: [] },
      { state: wrong, history: [blank] },
      { state: setPaint(blank, 24, INSIDE), history: [blank] },
    ];
    for (const { state, history } of scenarios) {
      const before = snapshot(grid, puzzle, state, history);
      hint(grid, puzzle, state, history, { autoX: 'all' });
      assert.equal(snapshot(grid, puzzle, state, history), before);
    }
    for (const { grid: g, puzzle: p } of generated.slice(0, 4)) {
      const state = newState(g);
      const before = snapshot(g, p, state, []);
      hint(g, p, state, []);
      assert.equal(snapshot(g, p, state, []), before);
    }
  });
});

/** Some edge that is not in the answer — a wrong LINE waiting to happen. */
function nonLoopEdge(grid, puzzle, from = 0) {
  const onLoop = new Set(puzzle.loop);
  for (let e = from; e < grid.edges.length; e++) if (!onLoop.has(e)) return e;
  throw new Error('every edge is in the loop');
}

// ---------------------------------------------------------------------------
// SPEC §7.2 — mistakes come first
// ---------------------------------------------------------------------------

describe('SPEC §7.2: mistakes', () => {
  test('one wrong line is found, with the loop’s mark as the fix', () => {
    const { grid, puzzle } = fixturePuzzle();
    const bad = nonLoopEdge(grid, puzzle);
    const blank = newState(grid);
    const state = setEdge(blank, bad, LINE);
    const h = hint(grid, puzzle, state, [blank]);
    assert.equal(h.kind, 'mistake');
    assert.equal(h.tier, 0);
    assert.deepEqual(h.anchor, { edge: bad });
    assert.deepEqual(h.edges, [{ e: bad, mark: CROSS }]);
    assert.deepEqual(h.paint, []);
    assert.equal(h.movesAgo, 0);
    assert.equal(h.text, 'This line is the oldest mark that is not in the answer. It was your last move.');
  });

  test('a wrong cross on a loop edge is a mistake too', () => {
    const { grid, puzzle } = fixturePuzzle();
    const good = puzzle.loop[3];
    const blank = newState(grid);
    const state = setEdge(blank, good, CROSS);
    const h = hint(grid, puzzle, state, [blank]);
    assert.equal(h.kind, 'mistake');
    assert.deepEqual(h.edges, [{ e: good, mark: LINE }]);
    assert.equal(h.text, 'This cross is the oldest mark that is not in the answer. It was your last move.');
  });

  test('the oldest wrong mark wins, and movesAgo counts back to it', () => {
    const { grid, puzzle } = fixturePuzzle();
    const first = nonLoopEdge(grid, puzzle);
    const second = nonLoopEdge(grid, puzzle, first + 1);
    const third = nonLoopEdge(grid, puzzle, second + 1);
    const blank = newState(grid);
    // Three wrong lines, youngest last. The oldest is `first`: it went down on
    // the move blank → s1, which is two moves before the one that just landed
    // (SPEC §7.2: movesAgo = history.length − setAt, so the last move is 0).
    const s1 = setEdge(blank, first, LINE);
    const s2 = setEdge(s1, second, LINE);
    const s3 = setEdge(s2, third, LINE);
    const h = hint(grid, puzzle, s3, [blank, s1, s2]);
    assert.equal(h.kind, 'mistake');
    assert.deepEqual(h.anchor, { edge: first });
    assert.equal(h.movesAgo, 2);
    assert.equal(h.text, 'This line is the oldest mark that is not in the answer. It went down 2 moves ago.');
    // …and the youngest of the three, asked on its own, is the last move.
    assert.equal(hint(grid, puzzle, setEdge(blank, third, LINE), [blank]).movesAgo, 0);
  });

  test('a mark that was overwritten and set again dates from its last setting', () => {
    const { grid, puzzle } = fixturePuzzle();
    const older = nonLoopEdge(grid, puzzle);
    const newer = nonLoopEdge(grid, puzzle, older + 1);
    const blank = newState(grid);
    const s1 = setEdge(blank, older, LINE);       // the older wrong mark goes down
    const s2 = setEdge(s1, newer, LINE);          // a second wrong mark
    const s3 = setEdge(s2, older, UNKNOWN);       // the older one is rubbed out…
    const s4 = setEdge(s3, older, LINE);          // …and drawn again, so it is the youngest
    const h = hint(grid, puzzle, s4, [blank, s1, s2, s3]);
    assert.equal(h.kind, 'mistake');
    assert.deepEqual(h.anchor, { edge: newer }, 'the restored mark should now be the younger of the two');
    assert.equal(h.movesAgo, 2);
    // And the restored mark, asked for on its own, dates from the last setting.
    const only = setEdge(setEdge(setEdge(blank, older, LINE), older, UNKNOWN), older, LINE);
    const h2 = hint(grid, puzzle, only, [blank, setEdge(blank, older, LINE), blank]);
    assert.equal(h2.movesAgo, 0);
  });

  test('a mistake outranks every deduction', () => {
    const { grid, puzzle } = fixturePuzzle();
    const bad = nonLoopEdge(grid, puzzle);
    const state = setEdge(newState(grid), bad, LINE);
    const h = hint(grid, puzzle, state, []);
    assert.equal(h.kind, 'mistake');
    assert.equal(h.movesAgo, 0, 'with no history the mark dates from the last move');
  });
});

describe('SPEC §7.2: mistakes that came from paint', () => {
  // Cell 4 (top right) is outside the answer's loop. Painting it INSIDE puts
  // implied LINEs along its two border edges, neither of which is in the loop.
  const outsideCell = 4;

  test('a wrong paint is reported on the face, with the right paint to put back', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    const state = setPaint(blank, outsideCell, INSIDE);
    const h = hint(grid, puzzle, state, [blank]);
    assert.equal(h.kind, 'mistake');
    assert.deepEqual(h.anchor, { face: outsideCell });
    assert.deepEqual(h.paint, [{ f: outsideCell, paint: OUTSIDE }]);
    assert.deepEqual(h.edges, []);
    assert.equal(h.movesAgo, 0);
    assert.equal(h.text, 'This cell is painted inside, but in the answer it is outside. It was your last move.');
  });

  test('painting an inside cell outside is a mistake the other way round', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    const state = setPaint(blank, 0, OUTSIDE); // cell 0 is inside the answer
    const h = hint(grid, puzzle, state, [blank]);
    assert.equal(h.kind, 'mistake');
    assert.deepEqual(h.anchor, { face: 0 });
    assert.deepEqual(h.paint, [{ f: 0, paint: INSIDE }]);
    assert.equal(h.text, 'This cell is painted outside, but in the answer it is inside. It was painted 0 moves ago.'
      .replace('It was painted 0 moves ago.', 'It was your last move.'));
  });

  test('paint she has over-ridden with explicit marks is ignored', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    let state = setPaint(blank, outsideCell, INSIDE);
    // Over-ride every edge the paint implies with the answer's own mark.
    const eff = effectiveEdges(grid, state);
    const onLoop = new Set(puzzle.loop);
    let overrides = 0;
    for (let e = 0; e < eff.length; e++) {
      if (eff[e] === UNKNOWN || state.edges[e] !== UNKNOWN) continue;
      state = setEdge(state, e, onLoop.has(e) ? LINE : CROSS);
      overrides++;
    }
    assert.ok(overrides > 0, 'the paint implied nothing — bad fixture');
    const h = hint(grid, puzzle, state, [blank]);
    assert.notEqual(h.kind, 'mistake', 'an over-ridden paint was still reported');
  });

  test('an explicit wrong mark older than a wrong paint is reported first', () => {
    const { grid, puzzle } = fixturePuzzle();
    const bad = nonLoopEdge(grid, puzzle);
    const blank = newState(grid);
    const s1 = setEdge(blank, bad, LINE);
    const s2 = setPaint(s1, outsideCell, INSIDE);
    const h = hint(grid, puzzle, s2, [blank, s1]);
    assert.equal(h.kind, 'mistake');
    assert.deepEqual(h.anchor, { edge: bad });
    assert.equal(h.movesAgo, 1, 'the edge went down one move before the paint');
  });
});

// ---------------------------------------------------------------------------
// SPEC §7.3 — the tier-1 rules and their order
// ---------------------------------------------------------------------------

describe('SPEC §7.3: tier-1 rules', () => {
  test('a blank fixture offers the nearest 0, and ties go to the lowest id', () => {
    const { grid, puzzle } = fixturePuzzle();
    const h = hint(grid, puzzle, newState(grid), [], { autoX: 'off' });
    assert.equal(h.kind, 'rule');
    assert.equal(h.rule, 'zero');
    assert.equal(h.tier, 1);
    // Faces 15 and 21 are the same distance from the board centre; 15 is lower.
    assert.deepEqual(h.anchor, { face: 15 });
    assert.equal(h.edges.length, 4);
    for (const { mark } of h.edges) assert.equal(mark, CROSS);
    assert.equal(h.text, 'A 0 has no lines, so every side of it is a cross.');
    assert.equal(h.movesAgo, null);
  });

  test('the nearest 0 follows her last move', () => {
    const { grid, puzzle } = fixturePuzzle();
    const near4 = edgeBetween(grid, V5(0, 3), V5(1, 3));
    assert.ok(puzzle.loop.includes(near4), 'the fixture move must be a correct one');
    const blank = newState(grid);
    const state = setEdge(blank, near4, LINE);
    const h = hint(grid, puzzle, state, [blank], { autoX: 'off' });
    assert.equal(h.rule, 'zero');
    assert.deepEqual(h.anchor, { face: 4 }, 'the 0 nearest the last move should win');
  });

  test('a rule that draws a line beats a nearer rule that only crosses', () => {
    const { grid, puzzle } = fixturePuzzle();
    const between01 = edgeBetween(grid, V5(0, 1), V5(1, 1));
    assert.ok(!puzzle.loop.includes(between01));
    const state = setEdge(newState(grid), between01, CROSS);
    const h = hint(grid, puzzle, state, [], { autoX: 'off' });
    assert.equal(h.rule, 'clue-needs-all');
    assert.deepEqual(h.anchor, { face: 0 });
    assert.equal(h.edges.length, 3);
    for (const { e, mark } of h.edges) {
      assert.equal(mark, LINE);
      assert.ok(puzzle.loop.includes(e));
    }
    assert.equal(h.text, 'This 3 needs 3 lines and has only 3 sides open, so they are all lines.');
  });

  test('loop-close crosses the edge that would shut the loop too soon', () => {
    const { grid, puzzle } = fixturePuzzle();
    // All clues rubbed out, so no face rule can fire and the only reason to
    // refuse the join is the line left stranded elsewhere.
    const open = { ...puzzle, clues: new Int8Array(grid.faces.length).fill(-1) };
    const dots = [[1, 2], [1, 1], [1, 0], [0, 0], [0, 1], [0, 2], [0, 3], [1, 3]].map(([r, c]) => V5(r, c));
    let state = newState(grid);
    const drawn = [];
    for (let i = 0; i + 1 < dots.length; i++) {
      const e = edgeBetween(grid, dots[i], dots[i + 1]);
      assert.ok(puzzle.loop.includes(e), `path edge ${i} is not in the answer`);
      drawn.push(e);
      state = setEdge(state, e, LINE);
    }
    // Close off the path's inner dots so no vertex rule has anything to say.
    for (let i = 1; i + 1 < dots.length; i++) {
      for (const e of grid.vertexEdges[dots[i]]) {
        if (state.edges[e] !== UNKNOWN) continue;
        assert.ok(!puzzle.loop.includes(e), `crossing edge ${e} would be a mistake`);
        state = setEdge(state, e, CROSS);
      }
    }
    // A line stranded away from the path: closing the loop now would leave it out.
    const stranded = edgeBetween(grid, V5(3, 3), V5(3, 4));
    assert.ok(puzzle.loop.includes(stranded));
    state = setEdge(state, stranded, LINE);

    const join = edgeBetween(grid, dots[0], dots[dots.length - 1]);
    assert.ok(!puzzle.loop.includes(join));
    const h = hint(grid, open, state, []);
    assert.equal(h.kind, 'rule');
    assert.equal(h.rule, 'loop-close');
    assert.deepEqual(h.anchor, { edge: join });
    assert.deepEqual(h.edges, [{ e: join, mark: CROSS }]);
    assert.equal(h.text, 'Joining these two ends would close the loop too soon, so this edge is a cross.');
  });
});

describe('SPEC §7.3: one rule at a time', () => {
  // Four fixtures, each built so that exactly one rule of §7.3's table has
  // anything to say. Three of them rub out every clue, which kills the face
  // rules outright and leaves the vertex rule alone on the board — the
  // cheapest way to test one predicate without the others answering first.
  const noClues = (grid, puzzle) => ({ ...puzzle, clues: new Int8Array(grid.faces.length).fill(-1) });

  test('clue-full: a 1 with its line crosses the rest', () => {
    const { grid, puzzle } = fixturePuzzle();
    // Cell 5's single loop edge is the one it shares with cell 0.
    const met = edgeBetween(grid, V5(1, 0), V5(1, 1));
    assert.ok(puzzle.loop.includes(met));
    const blank = newState(grid);
    const state = setEdge(blank, met, LINE);
    const h = hint(grid, puzzle, state, [blank], { autoX: 'off' });
    assert.equal(h.rule, 'clue-full');
    assert.deepEqual(h.anchor, { face: 5 });
    assert.equal(h.edges.length, 3);
    for (const { e, mark } of h.edges) {
      assert.equal(mark, CROSS);
      assert.ok(!puzzle.loop.includes(e));
    }
    assert.equal(h.text, 'This 1 already has its line, so its other sides are crosses.');
  });

  test('corner-two: a dot with two lines crosses the rest', () => {
    const { grid, puzzle } = fixturePuzzle();
    const dot = V5(2, 2);
    const up = edgeBetween(grid, V5(1, 2), dot);
    const down = edgeBetween(grid, dot, V5(3, 2));
    assert.ok(puzzle.loop.includes(up) && puzzle.loop.includes(down));
    let state = setEdge(newState(grid), up, LINE);
    state = setEdge(state, down, LINE);
    const h = hint(grid, noClues(grid, puzzle), state, []);
    assert.equal(h.rule, 'corner-two');
    assert.deepEqual(h.anchor, { vertex: dot });
    assert.deepEqual(h.edges.map((m) => m.mark), [CROSS, CROSS]);
    assert.equal(h.text, 'This dot already has two lines, so its other edges are crosses.');
  });

  test('corner-one: a line with one way on must take it', () => {
    const { grid, puzzle } = fixturePuzzle();
    const dot = V5(2, 2);
    const up = edgeBetween(grid, V5(1, 2), dot);
    const down = edgeBetween(grid, dot, V5(3, 2));
    let state = setEdge(newState(grid), up, LINE);
    for (const e of [edgeBetween(grid, V5(2, 1), dot), edgeBetween(grid, dot, V5(2, 3))]) {
      assert.ok(!puzzle.loop.includes(e));
      state = setEdge(state, e, CROSS);
    }
    const h = hint(grid, noClues(grid, puzzle), state, []);
    assert.equal(h.rule, 'corner-one');
    assert.deepEqual(h.anchor, { vertex: dot });
    assert.deepEqual(h.edges, [{ e: down, mark: LINE }]);
    assert.equal(h.text, 'A line cannot stop at a dot, and from this dot there is only one way on.');
  });

  test('corner-dead: a dot with one way left and no line crosses it', () => {
    const { grid, puzzle } = fixturePuzzle();
    const dot = V5(4, 1); // no loop edge comes anywhere near it
    const last = edgeBetween(grid, dot, V5(5, 1));
    let state = newState(grid);
    for (const e of grid.vertexEdges[dot]) {
      if (e === last) continue;
      assert.ok(!puzzle.loop.includes(e));
      state = setEdge(state, e, CROSS);
    }
    const h = hint(grid, noClues(grid, puzzle), state, []);
    assert.equal(h.rule, 'corner-dead');
    assert.deepEqual(h.anchor, { vertex: dot });
    assert.deepEqual(h.edges, [{ e: last, mark: CROSS }]);
    assert.equal(h.text, 'Only one open edge meets this dot, and a line cannot end here, so it is a cross.');
  });
});

describe('SPEC §7.3: the helper’s crosses are not offered as hints', () => {
  test('with the 0s filled in, the hint moves on to something new', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    const off = hint(grid, puzzle, blank, [], { autoX: 'off' });
    assert.equal(off.rule, 'zero');

    const on = hint(grid, puzzle, blank, [], { autoX: 'zeros' });
    assert.notEqual(on.rule, 'zero', 'a rule already on screen was offered as the hint');
    const shown = autoCrosses(grid, puzzle, effectiveEdges(grid, blank), 'zeros');
    assert.ok(on.edges.some(({ e }) => !shown[e]), 'every mark of the hint was already on screen');
  });
});

describe('the shape of a Hint (SPEC §7.1)', () => {
  test('every hint carries every field, so the caller never has to test for one', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    const seen = new Set();
    const samples = [
      hint(grid, puzzle, setEdge(blank, nonLoopEdge(grid, puzzle), LINE), [blank]),
      hint(grid, puzzle, setPaint(blank, 4, INSIDE), [blank]),
      hint(grid, puzzle, blank, [], { autoX: 'off' }),
      hint(grid, puzzle, blank, [], { autoX: 'all' }),
    ];
    for (const { grid: g, puzzle: p } of generated) {
      let state = newState(g);
      const history = [];
      while (!isSolved(g, p, state)) {
        const h = hint(g, p, state, history);
        if (!seen.has(h.kind)) samples.push(h);
        seen.add(h.kind);
        history.push(state);
        state = applyHint(state, h);
      }
    }
    for (const h of samples) {
      assert.deepEqual(
        Object.keys(h).sort(),
        ['abandon', 'anchor', 'edges', 'kind', 'movesAgo', 'paint', 'rule', 'scope', 'text', 'tier'],
        `${h.kind} is missing a field`,
      );
      // Off a branch every hint is about the board and nothing is abandoned (§7.6).
      assert.equal(h.scope, 'board', `${h.kind} came back with the wrong scope`);
      assert.equal(h.abandon, false, `${h.kind} asked to abandon a branch`);
      assert.ok(Array.isArray(h.edges) && Array.isArray(h.paint));
      assert.equal(Object.keys(h.anchor).length, 1);
      assert.ok(['face', 'vertex', 'edge'].includes(Object.keys(h.anchor)[0]));
      assert.equal(h.tier, { mistake: 0, rule: 1, pattern: 2, trial: 2 }[h.kind] ?? h.tier);
      assert.equal(h.rule === null, h.kind !== 'rule' && h.kind !== 'pattern');
      if (h.kind === 'pattern') assert.ok(h.anchor.face !== undefined, 'a pattern hint haloes a face');
      assert.equal(h.movesAgo === null, h.kind !== 'mistake');
      assert.equal(typeof h.text, 'string');
    }
    assert.deepEqual([...seen].sort(), ['pattern', 'reveal', 'rule', 'trial']);
  });

  test('the history is optional', () => {
    const { grid, puzzle } = fixturePuzzle();
    const state = setEdge(newState(grid), nonLoopEdge(grid, puzzle), LINE);
    assert.equal(hint(grid, puzzle, state).kind, 'mistake');
    assert.equal(hint(grid, puzzle, state).movesAgo, 0);
    assert.equal(hint(grid, puzzle, newState(grid)).kind, 'rule');
  });

  test('a puzzle with no answer to check against is refused, not guessed at', () => {
    const { grid, puzzle } = fixturePuzzle();
    assert.throws(() => hint(grid, { ...puzzle, loop: undefined }, newState(grid), []), /loop/);
  });
});

// ---------------------------------------------------------------------------
// SPEC §7.4 — the sentences
// ---------------------------------------------------------------------------

describe('SPEC §7.4: the text table', () => {
  const { puzzle } = fixturePuzzle();
  const rows = [
    [{ kind: 'rule', rule: 'zero', anchor: { face: 4 }, edges: [{ e: 1, mark: CROSS }] },
      'A 0 has no lines, so every side of it is a cross.'],
    [{ kind: 'rule', rule: 'clue-full', anchor: { face: 0 }, edges: [{ e: 1, mark: CROSS }] },
      'This 3 already has its 3 lines, so its other sides are crosses.'],
    [{ kind: 'rule', rule: 'clue-full', anchor: { face: 5 }, edges: [{ e: 1, mark: CROSS }] },
      'This 1 already has its line, so its other sides are crosses.'],
    [{ kind: 'rule', rule: 'clue-needs-all', anchor: { face: 0 }, edges: [{ e: 1, mark: LINE }, { e: 2, mark: LINE }, { e: 3, mark: LINE }] },
      'This 3 needs 3 lines and has only 3 sides open, so they are all lines.'],
    [{ kind: 'rule', rule: 'clue-needs-all', anchor: { face: 7 }, edges: [{ e: 1, mark: LINE }] },
      'This 2 needs 1 more line and has only 1 side open, so it is a line.'],
    [{ kind: 'rule', rule: 'corner-two', anchor: { vertex: 3 }, edges: [{ e: 1, mark: CROSS }] },
      'This dot already has two lines, so its other edges are crosses.'],
    [{ kind: 'rule', rule: 'corner-one', anchor: { vertex: 3 }, edges: [{ e: 1, mark: LINE }] },
      'A line cannot stop at a dot, and from this dot there is only one way on.'],
    [{ kind: 'rule', rule: 'corner-dead', anchor: { vertex: 3 }, edges: [{ e: 1, mark: CROSS }] },
      'Only one open edge meets this dot, and a line cannot end here, so it is a cross.'],
    [{ kind: 'rule', rule: 'loop-close', anchor: { edge: 9 }, edges: [{ e: 9, mark: CROSS }] },
      'Joining these two ends would close the loop too soon, so this edge is a cross.'],
    [{ kind: 'trial', anchor: { edge: 9 }, edges: [{ e: 9, mark: LINE }] },
      'No single rule settles this. Suppose this edge is a cross and follow it: it runs into a contradiction, so it is a line.'],
    [{ kind: 'trial', anchor: { edge: 9 }, edges: [{ e: 9, mark: CROSS }] },
      'No single rule settles this. Suppose this edge is a line and follow it: it runs into a contradiction, so it is a cross.'],
    [{ kind: 'reveal', anchor: { edge: 9 }, edges: [{ e: 9, mark: LINE }] },
      'No short rule reaches this. In the answer this edge is a line.'],
    [{ kind: 'reveal', anchor: { edge: 9 }, edges: [{ e: 9, mark: CROSS }] },
      'No short rule reaches this. In the answer this edge is a cross.'],
    [{ kind: 'mistake', anchor: { edge: 9 }, edges: [{ e: 9, mark: CROSS }], paint: [], movesAgo: 0 },
      'This line is the oldest mark that is not in the answer. It was your last move.'],
    [{ kind: 'mistake', anchor: { edge: 9 }, edges: [{ e: 9, mark: LINE }], paint: [], movesAgo: 1 },
      'This cross is the oldest mark that is not in the answer. It went down 1 move ago.'],
    [{ kind: 'mistake', anchor: { edge: 9 }, edges: [{ e: 9, mark: CROSS }], paint: [], movesAgo: 7 },
      'This line is the oldest mark that is not in the answer. It went down 7 moves ago.'],
    [{ kind: 'mistake', anchor: { face: 4 }, edges: [], paint: [{ f: 4, paint: OUTSIDE }], movesAgo: 0 },
      'This cell is painted inside, but in the answer it is outside. It was your last move.'],
    [{ kind: 'mistake', anchor: { face: 0 }, edges: [], paint: [{ f: 0, paint: INSIDE }], movesAgo: 2 },
      'This cell is painted outside, but in the answer it is inside. It was painted 2 moves ago.'],
  ];

  rows.push([{ kind: 'pattern', rule: 'adjacent-threes', anchor: { face: 7 }, edges: [{ e: 9, mark: LINE }] },
    'Threes side by side. The shared side and the two parallel to it are lines; '
    + 'the two edges continuing the shared side are crosses.']);
  for (const p of PATTERNS) {
    if (p.id === 'adjacent-threes') continue;
    rows.push([{ kind: 'pattern', rule: p.id, anchor: { face: 7 }, edges: [{ e: 9, mark: LINE }] }, `${p.name}. ${p.text}`]);
  }

  test('a pattern hint for no known pattern is refused', () => {
    assert.throws(() => hintText({ kind: 'pattern', rule: 'no-such', anchor: { face: 0 }, edges: [] }, puzzle), /pattern/);
  });

  for (const [h, want] of rows) {
    test(`${h.kind}${h.rule ? `/${h.rule}` : ''}${h.movesAgo === undefined ? '' : ` (${h.movesAgo} back)`}`, () => {
      assert.equal(hintText(h, puzzle), want);
    });
  }

  test('every hint carries its own sentence already', () => {
    for (const { grid, puzzle: p } of generated.slice(0, 4)) {
      let state = newState(grid);
      const history = [];
      for (let i = 0; i < 12 && !isSolved(grid, p, state); i++) {
        const h = hint(grid, p, state, history);
        assert.equal(h.text, hintText(h, p));
        assert.ok(h.text.length > 10 && h.text.endsWith('.'));
        history.push(state);
        state = applyHint(state, h);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// SPEC §7.3 stage 1a — a named pattern
// ---------------------------------------------------------------------------

describe('SPEC §7.3 stage 1a: pattern hints', () => {
  // A U-shaped answer whose top row is 3 3 3 (faces 6, 7, 8):
  //
  //     · · · · ·
  //     X · X        ← 3 3 3 across row 1
  //     X X X
  //     · · · · ·
  const { spec, region } = regionFromPicture(['.....', '.X.X.', '.XXX.', '.....', '.....']);
  const grid = makeGrid(spec);
  const loop = boundaryOf(grid, region);
  const full = cluesFromLoop(grid, loop);
  const only = (faces) => {
    const clues = new Int8Array(grid.faces.length).fill(-1);
    for (const f of faces) clues[f] = full[f];
    return { grid: spec, clues, loop, gradedAs: 'medium', difficulty: 'medium' };
  };

  test('with tier 1 silent, two 3s side by side are named, not tried', () => {
    const puzzle = only([6, 7]);
    assert.deepEqual([...puzzle.clues].filter((c) => c >= 0), [3, 3]);
    const h = hint(grid, puzzle, newState(grid), [], { autoX: 'off' });
    assert.equal(h.kind, 'pattern');
    assert.equal(h.rule, 'adjacent-threes');
    assert.equal(h.tier, 2);
    assert.deepEqual(h.anchor, { face: 6 });
    assert.equal(h.scope, 'board');
    assert.equal(h.abandon, false);
    assert.equal(h.movesAgo, null);
    assert.deepEqual(h.paint, []);
    const want = [
      [V5(1, 2), V5(2, 2), LINE], [V5(1, 1), V5(2, 1), LINE], [V5(1, 3), V5(2, 3), LINE],
      [V5(0, 2), V5(1, 2), CROSS], [V5(2, 2), V5(3, 2), CROSS],
    ].map(([u, v, mark]) => ({ e: edgeBetween(grid, u, v), mark })).sort((a, b) => a.e - b.e);
    assert.deepEqual([...h.edges].sort((a, b) => a.e - b.e), want);
    assert.equal(h.text, `Threes side by side. ${patternById('adjacent-threes').text}`);
  });

  test('only the marks not already on the board are placed', () => {
    const puzzle = only([6, 7]);
    const shared = edgeBetween(grid, V5(1, 2), V5(2, 2));
    const blank = newState(grid);
    const state = setEdge(blank, shared, LINE);
    const h = hint(grid, puzzle, state, [blank], { autoX: 'off' });
    // One line on the shared edge leaves tier 1 nothing (both its ends have
    // three ways on), so the pattern is still the hint, minus that edge.
    assert.equal(h.kind, 'pattern');
    assert.equal(h.edges.length, 4);
    assert.ok(h.edges.every((m) => m.e !== shared));
  });

  test('a pattern whose marks are all down is not offered again', () => {
    const puzzle = only([6, 7]);
    let state = newState(grid);
    const first = hint(grid, puzzle, state, []);
    for (const { e, mark } of first.edges) state = setEdge(state, e, mark);
    const next = hint(grid, puzzle, state, [newState(grid)]);
    assert.ok(!(next.kind === 'pattern' && next.rule === 'adjacent-threes' && next.anchor.face === 6));
  });

  test('tier-1 rules still come first', () => {
    // Add the 0 in the corner: the zero rule fires, and the pattern waits.
    const puzzle = only([0, 6, 7]);
    assert.equal(puzzle.clues[0], 0);
    const h = hint(grid, puzzle, newState(grid), [], { autoX: 'off' });
    assert.equal(h.kind, 'rule');
    assert.equal(h.rule, 'zero');
  });

  test('the instance nearest her last move wins', () => {
    const puzzle = only([6, 7, 8]);
    // Blank, the centre of the board is nearest the pair anchored on 7.
    const centreHint = hint(grid, puzzle, newState(grid), [], { autoX: 'off' });
    assert.equal(centreHint.kind, 'pattern');
    assert.deepEqual(centreHint.anchor, { face: 7 });
    // A quiet correct cross low on the left pulls it to the pair anchored on 6.
    const quiet = edgeBetween(grid, V5(4, 0), V5(4, 1));
    assert.ok(!loop.includes(quiet));
    const blank = newState(grid);
    const state = setEdge(blank, quiet, CROSS);
    const h = hint(grid, puzzle, state, [blank], { autoX: 'off' });
    assert.equal(h.kind, 'pattern');
    assert.deepEqual(h.anchor, { face: 6 });
  });

  test('the degenerate case of §9.2 is guarded: a pattern that disagrees with the answer is never offered', () => {
    // Two 3s on a 1×2 board: the whole answer is the domino round them, so
    // the shared edge the pattern calls a line is a cross.
    const g = makeGrid({ kind: 'square', rows: 1, cols: 2 });
    const domino = boundaryOf(g, [0, 1]);
    const puzzle = { grid: g.spec, clues: new Int8Array([3, 3]), loop: domino, gradedAs: 'medium', difficulty: 'medium' };
    const inst = findPatterns(g, puzzle.clues, new Uint8Array(g.edges.length)).find((i) => i.id === 'adjacent-threes');
    assert.ok(inst, 'the matcher does see the pattern');
    // solveByHints fails on any mark off the loop; the 3s in the corners are
    // still named (they are true here), the side-by-side pattern never is.
    const { state, rules } = solveByHints(g, puzzle);
    assert.ok(isSolved(g, puzzle, state));
    assert.equal(rules['adjacent-threes'] ?? 0, 0);
  });

  test('pattern hints turn up in real hint-driven solves, and every one is in the answer', () => {
    const rules = {};
    let presses = 0;
    for (const { grid: g, puzzle } of generated) {
      const r = solveByHints(g, puzzle);
      presses += r.presses;
      for (const [k, v] of Object.entries(r.rules)) if (patternById(k)) rules[k] = (rules[k] ?? 0) + v;
    }
    const total = Object.values(rules).reduce((a, b) => a + b, 0);
    assert.ok(total > 0, 'no pattern hint in any generated solve');
    assert.ok(presses > total);
  });
});

// ---------------------------------------------------------------------------
// SPEC §7.3 stage 2 and 3
// ---------------------------------------------------------------------------

describe('SPEC §7.3: trials and reveals', () => {
  test('a trial hint names an edge tier 2 settles and tier 1 does not', () => {
    // A hard puzzle, run to the point where tier 1 has nothing left.
    const { grid, puzzle } = generated.find((g) => g.puzzle.gradedAs === 'hard' || g.puzzle.gradedAs === 'expert');
    let state = newState(grid);
    const history = [];
    let sawTrial = false;
    while (!isSolved(grid, puzzle, state)) {
      const h = hint(grid, puzzle, state, history);
      if (h.kind === 'trial') {
        sawTrial = true;
        const eff = effectiveEdges(grid, state);
        const tier2 = settledAt(grid, puzzle, eff, 2);
        assert.equal(tier2[h.edges[0].e], h.edges[0].mark);
        assert.deepEqual(h.anchor, { edge: h.edges[0].e });
        assert.equal(h.movesAgo, null);
        assert.equal(h.rule, null);
      }
      history.push(state);
      state = applyHint(state, h);
    }
    assert.ok(sawTrial, 'no trial hint on a hard puzzle');
  });

  test('a reveal names the puzzle’s own tier and an edge of the answer', () => {
    let sawReveal = false;
    for (const { grid, puzzle } of generated) {
      let state = newState(grid);
      const history = [];
      const onLoop = new Set(puzzle.loop);
      while (!isSolved(grid, puzzle, state)) {
        const h = hint(grid, puzzle, state, history);
        if (h.kind === 'reveal') {
          sawReveal = true;
          assert.equal(h.tier, { easy: 1, medium: 2, hard: 3, expert: 4 }[puzzle.gradedAs]);
          assert.ok(onLoop.has(h.edges[0].e), 'a reveal that is not on the loop');
          assert.equal(h.edges[0].mark, LINE);
        }
        history.push(state);
        state = applyHint(state, h);
      }
    }
    assert.ok(sawReveal, 'no reveal anywhere — the fallback is untested');
  });
});

// ---------------------------------------------------------------------------
// SPEC §7.6 — hints inside a branch
// ---------------------------------------------------------------------------

describe('SPEC §7.6: hints inside a branch', () => {
  // Every board here is built the way main.js will build one: some moves, then
  // the branch opens and the snapshot *is* the state at that moment, so every
  // later mark differs from it and is a branch mark by construction (§3.3).
  // The question each test asks is which unit the hint blames — the mark, or
  // the whole hypothesis.

  test('a wrong branch mark condemns the branch, not the mark', () => {
    const { grid, puzzle } = fixturePuzzle();
    const bad = nonLoopEdge(grid, puzzle);
    const blank = newState(grid);
    const state = setEdge(blank, bad, LINE);
    const h = hint(grid, puzzle, state, [blank], { branch: blank });
    assert.equal(h.kind, 'mistake');
    assert.equal(h.scope, 'branch');
    assert.equal(h.abandon, true);
    assert.equal(h.tier, 0);
    assert.equal(h.rule, null);
    assert.deepEqual(h.anchor, { edge: bad });
    assert.deepEqual(h.edges, [], 'a branch hint must not offer a per-edge fix');
    assert.deepEqual(h.paint, []);
    assert.equal(h.movesAgo, 0);
    assert.equal(h.text, 'This what-if cannot be the answer. It was your last move.');

    // The same board with no branch open is the ordinary §7.2 mistake, fix and all.
    const plain = hint(grid, puzzle, state, [blank]);
    assert.equal(plain.scope, 'board');
    assert.equal(plain.abandon, false);
    assert.deepEqual(plain.edges, [{ e: bad, mark: CROSS }]);
  });

  test('the anchor is the branch’s first mark, even when a later one is the wrong one', () => {
    const { grid, puzzle } = fixturePuzzle();
    const before = puzzle.loop[0];   // a correct mark, made before the branch
    const first = puzzle.loop[1];    // the hypothesis the branch opened with — correct
    const bad = nonLoopEdge(grid, puzzle);
    const blank = newState(grid);
    const s1 = setEdge(blank, before, LINE);
    const branch = s1;               // …and here the branch opens
    const s2 = setEdge(s1, first, LINE);
    const s3 = setEdge(s2, bad, LINE);

    const h = hint(grid, puzzle, s3, [blank, s1, s2], { branch });
    assert.equal(h.kind, 'mistake');
    assert.equal(h.scope, 'branch');
    assert.equal(h.abandon, true);
    assert.deepEqual(h.anchor, { edge: first }, 'anchored on the wrong mark rather than the hypothesis');
    assert.deepEqual(h.edges, []);
    assert.deepEqual(h.paint, []);
    assert.equal(h.movesAgo, 1, 'the first branch mark went down one move before the last');
    assert.equal(h.text, 'This what-if cannot be the answer. Its first mark went down 1 move ago.');
  });

  test('a wrong mark older than the branch is an ordinary mistake with a fix', () => {
    const { grid, puzzle } = fixturePuzzle();
    const bad = nonLoopEdge(grid, puzzle);
    const good = puzzle.loop[0];
    const blank = newState(grid);
    const s1 = setEdge(blank, bad, LINE);   // the mistake, before the branch
    const branch = s1;
    const s2 = setEdge(s1, good, LINE);     // a correct branch mark on top of it

    const h = hint(grid, puzzle, s2, [blank, s1], { branch });
    assert.equal(h.kind, 'mistake');
    assert.equal(h.scope, 'board', 'a mark that is wrong in the snapshot too is not the branch’s fault');
    assert.equal(h.abandon, false);
    assert.deepEqual(h.anchor, { edge: bad });
    assert.deepEqual(h.edges, [{ e: bad, mark: CROSS }]);
    assert.deepEqual(h.paint, []);
    assert.equal(h.movesAgo, 1);
    assert.equal(h.text, 'This line is the oldest mark that is not in the answer. It went down 1 move ago.');
  });

  test('a branch with nothing in it yet blames the board', () => {
    // She taps *Branch* and presses Hint before drawing anything: the snapshot
    // equals the state, so `branchMarks` flags nothing and every wrong mark on
    // the board predates the branch.
    const { grid, puzzle } = fixturePuzzle();
    const bad = nonLoopEdge(grid, puzzle);
    const blank = newState(grid);
    const state = setEdge(blank, bad, LINE);
    const h = hint(grid, puzzle, state, [blank], { branch: state });
    assert.equal(h.kind, 'mistake');
    assert.equal(h.scope, 'board');
    assert.equal(h.abandon, false);
    assert.deepEqual(h.edges, [{ e: bad, mark: CROSS }]);
  });

  test('a branch mark implied by branch paint is blamed on the paint, not the edge', () => {
    const { grid, puzzle } = fixturePuzzle();
    const outsideCell = 4;          // outside the answer's loop, as in §7.2's tests
    const good = puzzle.loop[0];
    assert.ok(!grid.faces[outsideCell].edges.includes(good), 'the later mark must be elsewhere');
    const blank = newState(grid);
    const branch = blank;
    const s1 = setPaint(blank, outsideCell, INSIDE);   // the hypothesis, and wrong
    const s2 = setEdge(s1, good, LINE);                // a correct branch mark after it

    // What is wrong here is an edge she never marked: the paint implies it.
    const eff = effectiveEdges(grid, s2);
    const onLoop = new Set(puzzle.loop);
    const implied = grid.faces[outsideCell].edges
      .filter((e) => s2.edges[e] === UNKNOWN && eff[e] !== UNKNOWN && !onLoop.has(e));
    assert.ok(implied.length > 0, 'the paint implied no wrong edge — bad fixture');

    const h = hint(grid, puzzle, s2, [blank, s1], { branch });
    assert.equal(h.kind, 'mistake');
    assert.equal(h.scope, 'branch');
    assert.equal(h.abandon, true);
    assert.deepEqual(h.anchor, { face: outsideCell }, 'an implied branch mark belongs to its paint');
    assert.deepEqual(h.edges, []);
    assert.deepEqual(h.paint, []);
    assert.equal(h.movesAgo, 1);
    assert.equal(h.text, 'This what-if cannot be the answer. Its first mark went down 1 move ago.');
  });

  test('ties among the branch’s marks go to an explicit edge before a paint', () => {
    // Marks already down when the history began all date from move 0 (§7.2),
    // which is the one way to reach the tie-break at all.
    const { grid, puzzle } = fixturePuzzle();
    const bad = nonLoopEdge(grid, puzzle);
    const blank = newState(grid);
    const state = setPaint(setEdge(blank, bad, LINE), 4, INSIDE);
    const h = hint(grid, puzzle, state, [], { branch: blank });
    assert.equal(h.scope, 'branch');
    assert.deepEqual(h.anchor, { edge: bad });
    assert.equal(h.movesAgo, 0);
    assert.equal(h.text, 'This what-if cannot be the answer. It was your last move.');
  });

  test('a branch opened on a clean board gets the deduction it would have anyway', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    const state = setEdge(blank, puzzle.loop[0], LINE);   // a correct branch mark
    const withBranch = hint(grid, puzzle, state, [blank], { branch: blank, autoX: 'off' });
    const without = hint(grid, puzzle, state, [blank], { autoX: 'off' });
    assert.notEqual(withBranch.kind, 'mistake');
    assert.equal(withBranch.scope, 'board');
    assert.equal(withBranch.abandon, false);
    assert.deepEqual(withBranch, without, 'an open branch changed a deduction');
  });

  test('walking a real puzzle by hints with a branch open never condemns it', () => {
    for (const { grid, puzzle } of generated.slice(0, 4)) {
      const branch = newState(grid);   // opened on the blank board and left open
      let state = newState(grid);
      const history = [];
      let presses = 0;
      while (!isSolved(grid, puzzle, state)) {
        const h = hint(grid, puzzle, state, history, { branch });
        assert.ok(++presses <= grid.edges.length + 8, `no progress on ${puzzle.id}`);
        assert.notEqual(h.kind, 'mistake', `${puzzle.id}: a mistake on a board built from hints`);
        assert.equal(h.scope, 'board', `${puzzle.id}: a branch with no wrong mark in it was condemned`);
        assert.equal(h.abandon, false);
        history.push(state);
        state = applyHint(state, h);
      }
      assert.ok(isSolved(grid, puzzle, state));
    }
  });

  test('the branch, the state and the history are never mutated', () => {
    const { grid, puzzle } = fixturePuzzle();
    const bad = nonLoopEdge(grid, puzzle);
    const blank = newState(grid);
    const s1 = setEdge(blank, puzzle.loop[0], LINE);
    const scenarios = [
      { state: setEdge(s1, bad, LINE), history: [blank, s1], branch: s1 },
      { state: setPaint(s1, 4, INSIDE), history: [blank, s1], branch: s1 },
      { state: s1, history: [blank], branch: blank },
      { state: setEdge(s1, bad, LINE), history: [blank, s1], branch: setEdge(s1, bad, LINE) },
    ];
    for (const { state, history, branch } of scenarios) {
      const before = snapshot(grid, puzzle, state, history, branch);
      hint(grid, puzzle, state, history, { branch, autoX: 'all' });
      assert.equal(snapshot(grid, puzzle, state, history, branch), before);
    }
  });

  test('opts.branch null or missing is exactly the old behaviour', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    const boards = [
      { state: blank, history: [] },
      { state: setEdge(blank, nonLoopEdge(grid, puzzle), LINE), history: [blank] },
      { state: setPaint(blank, 4, INSIDE), history: [blank] },
    ];
    for (const { state, history } of boards) {
      const plain = hint(grid, puzzle, state, history, { autoX: 'off' });
      for (const branch of [null, undefined]) {
        assert.deepEqual(hint(grid, puzzle, state, history, { autoX: 'off', branch }), plain);
      }
      // The shape of §7.1 as it was, plus exactly the two new fields.
      assert.deepEqual(
        Object.keys(plain).sort(),
        ['abandon', 'anchor', 'edges', 'kind', 'movesAgo', 'paint', 'rule', 'scope', 'text', 'tier'],
      );
      assert.equal(plain.scope, 'board');
      assert.equal(plain.abandon, false);
    }
    for (const { grid: g, puzzle: p } of generated.slice(0, 3)) {
      const state = newState(g);
      assert.deepEqual(hint(g, p, state, [], { branch: null }), hint(g, p, state, []));
    }
  });

  test('the §7.4 branch row, at 0, 1 and several moves back', () => {
    const { puzzle } = fixturePuzzle();
    const row = (movesAgo) => hintText({
      kind: 'mistake', rule: null, tier: 0, scope: 'branch', abandon: true,
      anchor: { edge: 9 }, edges: [], paint: [], movesAgo,
    }, puzzle);
    assert.equal(row(0), 'This what-if cannot be the answer. It was your last move.');
    assert.equal(row(1), 'This what-if cannot be the answer. Its first mark went down 1 move ago.');
    assert.equal(row(6), 'This what-if cannot be the answer. Its first mark went down 6 moves ago.');
  });
});

// ---------------------------------------------------------------------------
// Cost (SPEC §7.5). Skipped by default: it is a measurement, not a rule.
// ---------------------------------------------------------------------------

describe('SPEC §7.5: cost', () => {
  // Measured 2026-09-22 on sq20x20-hard-7/11/23, walking each board from
  // blank to solved by hint alone (641 presses on seed 7): tier-1 hints
  // median 0.1 ms / max 1.9 ms, tier-2 hints median 3.6-10 ms / max 20.3 ms,
  // reveals 1.2 ms. The tier-2 worst case had 472 candidate edges to choose
  // between, and still spent its time in the one tier-2 `solve` rather than
  // in the verifying trials — the first candidate it tries almost always
  // verifies. Comfortably inside a press, so `solve` needed no new entry
  // point for this.
  //
  // Skipped because it generates a 20x20 (seconds, not milliseconds) and
  // because a timing assertion on a shared machine is a flake waiting to
  // happen. Run it with `node --test-skip-pattern='' test/hint.test.js`.
  test('a tier-2 hint on a 20x20 hard board', { skip: 'measurement, run by hand' }, () => {
    const puzzle = generate({ grid: { kind: 'square', rows: 20, cols: 20 }, difficulty: 'hard', seed: 7 });
    const grid = makeGrid(puzzle.grid);
    let state = newState(grid);
    const history = [];
    let worst = 0;
    while (!isSolved(grid, puzzle, state)) {
      const t0 = process.hrtime.bigint();
      const h = hint(grid, puzzle, state, history, { autoX: 'zeros' });
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (h.kind === 'trial') worst = Math.max(worst, ms);
      history.push(state);
      state = applyHint(state, h);
    }
    assert.ok(worst < 200, `worst tier-2 hint took ${worst.toFixed(1)} ms`);
  });
});

// ---------------------------------------------------------------------------
// SPEC §3.3 — the branch's first move, which the board sets apart
// ---------------------------------------------------------------------------

describe('SPEC §3.3: branchFirst finds the hypothesis', () => {
  const { grid } = fixturePuzzle();
  const blank = newState(grid);
  const [a, b, c] = [0, 1, 7];

  test('no branch, or a branch with nothing in it, has no first move', () => {
    const s = setEdge(blank, a, LINE);
    assert.deepEqual(branchFirst(grid, null, s, [blank]), { edges: [], faces: [] });
    assert.deepEqual(branchFirst(grid, s, s, [blank]), { edges: [], faces: [] });
  });

  test('the oldest mark since the snapshot, not the marks before it', () => {
    const s1 = setEdge(blank, a, LINE);      // before the branch
    const s2 = setEdge(s1, b, CROSS);        // the hypothesis
    const s3 = setEdge(s2, c, LINE);
    assert.deepEqual(branchFirst(grid, s1, s3, [blank, s1, s2]), { edges: [b], faces: [] });
  });

  test('one stroke that drew several edges is one first move', () => {
    const s1 = setEdge(setEdge(blank, a, LINE), b, LINE);  // one coalesced undo entry
    const s2 = setEdge(s1, c, LINE);
    assert.deepEqual(branchFirst(grid, blank, s2, [blank, s1]), { edges: [a, b], faces: [] });
  });

  test('a first paint is a face; rubbing the first mark out passes the title on', () => {
    const s1 = setPaint(blank, 4, INSIDE);
    const s2 = setEdge(s1, c, LINE);
    assert.deepEqual(branchFirst(grid, blank, s2, [blank, s1]), { edges: [], faces: [4] });
    const s3 = setPaint(s2, 4, NONE);
    assert.deepEqual(branchFirst(grid, blank, s3, [blank, s1, s2]), { edges: [c], faces: [] });
  });
});

// ---------------------------------------------------------------------------
// SPEC §7.7 — mistake(), the Check button's question
// ---------------------------------------------------------------------------

describe('SPEC §7.7: mistake() is the hint\'s mistake check on its own', () => {
  test('a blank board has no mistake', () => {
    const { grid, puzzle } = fixturePuzzle();
    assert.equal(mistake(grid, puzzle, newState(grid)), null);
  });

  test('a board of correct marks only has no mistake', () => {
    const { grid, puzzle } = fixturePuzzle();
    let state = newState(grid);
    state = setEdge(state, puzzle.loop[0], LINE);
    state = setEdge(state, nonLoopEdge(grid, puzzle), CROSS);
    assert.equal(mistake(grid, puzzle, state), null);
  });

  test('the solved board has no mistake', () => {
    const { grid, puzzle } = fixturePuzzle();
    let state = newState(grid);
    for (const e of puzzle.loop) state = setEdge(state, e, LINE);
    assert.equal(mistake(grid, puzzle, state), null);
  });

  test('a rule-abiding wrong guess is found, exactly as hint() finds it', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    const bad = nonLoopEdge(grid, puzzle);
    const s1 = setEdge(blank, bad, LINE);
    const s2 = setEdge(s1, puzzle.loop[0], LINE);
    const history = [blank, s1];
    const m = mistake(grid, puzzle, s2, history);
    assert.deepEqual(m, hint(grid, puzzle, s2, history));
    assert.equal(m.kind, 'mistake');
    assert.deepEqual(m.anchor, { edge: bad });
    assert.equal(m.movesAgo, 1);
  });

  test('inside a branch it blames the branch, as hint() does', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    const state = setEdge(blank, nonLoopEdge(grid, puzzle), LINE);
    const m = mistake(grid, puzzle, state, [blank], { branch: blank });
    assert.equal(m.scope, 'branch');
    assert.deepEqual(m, hint(grid, puzzle, state, [blank], { branch: blank }));
  });

  test('a puzzle with no loop throws, as hint() does', () => {
    const { grid, puzzle } = fixturePuzzle();
    assert.throws(() => mistake(grid, { clues: puzzle.clues }, newState(grid)));
  });

  test('never mutates what it is given', () => {
    const { grid, puzzle } = fixturePuzzle();
    const blank = newState(grid);
    const state = setEdge(blank, nonLoopEdge(grid, puzzle), LINE);
    const before = snapshot(grid, puzzle, state, [blank]);
    mistake(grid, puzzle, state, [blank]);
    assert.equal(snapshot(grid, puzzle, state, [blank]), before);
  });
});
