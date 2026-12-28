// Slither Link: the generator. SPEC.md §5 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock. Every random
// choice comes from mulberry32 seeded off `seed`, so `generate` is a function
// of its arguments: an id names a puzzle for ever, on any device.
//
// The pipeline, once through:
//
//   grow a region → flip it about → read off its boundary as the loop
//     → full clues → thin them → grade → keep or try the next sub-seed
//
// Two ideas carry the whole file.
//
// **The loop is a region's boundary.** Growing a set of cells and reading off
// its edge boundary is much easier to keep honest than drawing a closed curve
// directly: it cannot self-intersect, and the only conditions to enforce are
// that the region is one piece, has no holes, and never pinches to a point
// (SPEC §5.1). Those are checked, not assumed, on every single flip.
//
// **Difficulty is measured, never guessed.** A clue comes out only if the
// puzzle still solves at the target tier, and the finished board is graded by
// the solver. Which gives the second useful fact: tiers 1–3 deduce only marks
// that hold in *every* solution, so a board that still solves at tier ≤ 3 is
// still unique — the thinning pass gets uniqueness for free and only Expert
// has to pay for a search per candidate clue.

import { makeGrid } from './grid.mjs';
import { mulberry32, subSeed, randInt, shuffledRange } from './rng.mjs';
import { solve, searchSolutions, gradeDetailed } from './solver.mjs';
import { maxClue } from './engine.mjs';
import { formatId, tierOf, difficultyOfTier, DIFFICULTIES } from './ids.mjs';

/** The fraction of the board the loop encloses (SPEC §5.1). */
export const SIZE_RANGE = Object.freeze([0.40, 0.65]);

/** Attempts before settling for the closest grade (SPEC §5.3). */
export const MAX_ATTEMPTS = 12;

/** Random add/remove flips after growing — "a few hundred" (SPEC §5.1). */
function flipCount(F) {
  return Math.min(600, Math.max(200, 2 * F));
}

/** Candidates tried per growth step before falling back to a full sweep. */
const GROW_TRIES = 10;

/**
 * The node ceiling on one uniqueness search while thinning. Bounded work
 * matters more here than a definitive answer: a search that cannot decide
 * inside the budget simply leaves that clue in place, which costs a slightly
 * gentler puzzle and never costs correctness. Deterministic, because this
 * module may not look at a clock — a node count, not a millisecond count.
 */
const THIN_MAX_NODES = 20000;

/**
 * The node ceiling on the one search that grades the finished board. Same
 * reasoning, a bigger number: this one runs once per attempt, not once per
 * clue, and its answer decides the puzzle's label.
 */
const GRADE_MAX_NODES = 200000;

/**
 * The cost of a thinning pass is all in its tail — the last clues, where the
 * cheap tiers have stopped helping. So what is capped is the number of
 * *expensive* tests (the ones that got past tier 2), never the number of
 * clues offered a chance: capping the latter would leave a 20×20 half full of
 * clues and then grade it Easy.
 *
 * Measured on a 20×20: Hard uncapped is 7.6 s, comfortably inside SPEC §5's
 * 30 s, so it is left alone. Expert is the one that needs a ceiling — every
 * one of its tests is a uniqueness search, and on a 15×15 an uncapped pass
 * takes 25 s.
 */
function hardTestCap(tier, F) {
  if (tier <= 3 || F <= 120) return Infinity;
  return 60;
}

/**
 * Attempts for this difficulty and board (SPEC §5.3 says up to 12).
 *
 * Expert on a big board is the exception: one attempt costs 10–25 s there,
 * because every clue it tries to remove has to be proved unique by search,
 * and twelve of those is minutes of a worker's life for a band that is
 * mostly unreachable anyway. Three attempts, and `gradedAs` tells the truth
 * about what came out. See the report in README/ROADMAP.
 */
function attemptsFor(tier, F, override) {
  if (override !== undefined) return override;
  if (tier === 4 && F > 120) return 3;
  return MAX_ATTEMPTS;
}

// ---------------------------------------------------------------------------
// Regions
// ---------------------------------------------------------------------------

function makeCtx(grid) {
  const F = grid.faces.length;
  return {
    grid,
    F,
    V: grid.vertices.length,
    E: grid.edges.length,
    inR: new Uint8Array(F),
    deg: new Int8Array(grid.vertices.length),
    seen: new Int32Array(F),
    stamp: 0,
    stack: new Int32Array(F),
    frontier: new Int32Array(F),
    onBorder: Uint8Array.from(grid.faces, (f) => (f.neighbours.includes(null) ? 1 : 0)),
  };
}

/** Is this face outside the region but touching it? */
function touchesRegion(ctx, f) {
  for (const n of ctx.grid.faces[f].neighbours) {
    if (n !== null && ctx.inR[n]) return true;
  }
  return false;
}

/**
 * Is `ctx.inR` a region whose boundary is one simple closed loop? SPEC §5.1,
 * checked three ways because each catches something the others miss:
 *
 *  1. every vertex the boundary touches has exactly two boundary edges — this
 *     is what forbids two region cells meeting only at a corner, which would
 *     draw a crossing rather than a loop;
 *  2. the region is connected — otherwise the boundary is two loops;
 *  3. the complement is connected once "off the board" is counted as part of
 *     it — otherwise the region has a hole, and the hole's outline is a
 *     second loop.
 */
function regionValid(ctx, size) {
  if (size <= 0 || size > ctx.F) return false;
  const { grid, inR, deg } = ctx;

  // 1. boundary vertex degrees
  deg.fill(0);
  let boundaryEdges = 0;
  for (const edge of grid.edges) {
    const a = inR[edge.faces[0]];
    const b = edge.faces.length > 1 ? inR[edge.faces[1]] : 0;
    if (a === b) continue;
    boundaryEdges++;
    deg[edge.a]++;
    deg[edge.b]++;
  }
  if (boundaryEdges === 0) return false;
  for (let v = 0; v < ctx.V; v++) {
    const d = deg[v];
    if (d !== 0 && d !== 2) return false;
  }

  // 2. the region is one piece
  ctx.stamp++;
  let start = -1;
  for (let f = 0; f < ctx.F; f++) {
    if (inR[f]) {
      start = f;
      break;
    }
  }
  if (start < 0) return false;
  let reached = 1;
  let top = 0;
  ctx.seen[start] = ctx.stamp;
  ctx.stack[top++] = start;
  while (top > 0) {
    const f = ctx.stack[--top];
    for (const n of grid.faces[f].neighbours) {
      if (n === null || !inR[n] || ctx.seen[n] === ctx.stamp) continue;
      ctx.seen[n] = ctx.stamp;
      ctx.stack[top++] = n;
      reached++;
    }
  }
  if (reached !== size) return false;

  // 3. the complement, with the outside world, is one piece
  const outsideCells = ctx.F - size;
  if (outsideCells === 0) return true;
  ctx.stamp++;
  reached = 0;
  top = 0;
  for (let f = 0; f < ctx.F; f++) {
    if (!inR[f] && ctx.onBorder[f]) {
      ctx.seen[f] = ctx.stamp;
      ctx.stack[top++] = f;
      reached++;
    }
  }
  while (top > 0) {
    const f = ctx.stack[--top];
    for (const n of grid.faces[f].neighbours) {
      if (n === null || inR[n] || ctx.seen[n] === ctx.stamp) continue;
      ctx.seen[n] = ctx.stamp;
      ctx.stack[top++] = n;
      reached++;
    }
  }
  return reached === outsideCells;
}

/** Try to add face f; leaves the region untouched if it would spoil it. */
function tryAdd(ctx, f, size) {
  if (ctx.inR[f]) return size;
  ctx.inR[f] = 1;
  if (regionValid(ctx, size + 1)) return size + 1;
  ctx.inR[f] = 0;
  return size;
}

/** Try to remove face f; leaves the region untouched if it would spoil it. */
function tryRemove(ctx, f, size) {
  if (!ctx.inR[f]) return size;
  ctx.inR[f] = 0;
  if (regionValid(ctx, size - 1)) return size - 1;
  ctx.inR[f] = 1;
  return size;
}

/**
 * Grow a region from one random cell to `target` cells, then shake it about
 * with a few hundred flips (SPEC §5.1). Returns the size reached, which the
 * caller checks against the range.
 */
function growRegion(ctx, rng, target) {
  ctx.inR.fill(0);
  let size = 0;
  const start = randInt(rng, ctx.F);
  ctx.inR[start] = 1;
  size = 1;

  while (size < target) {
    let n = 0;
    for (let f = 0; f < ctx.F; f++) {
      if (!ctx.inR[f] && touchesRegion(ctx, f)) ctx.frontier[n++] = f;
    }
    if (n === 0) break;
    const was = size;
    for (let t = 0; t < GROW_TRIES && size === was; t++) {
      size = tryAdd(ctx, ctx.frontier[randInt(rng, n)], size);
    }
    if (size === was) {
      // The random picks all pinched the region; walk the whole frontier once
      // in a seeded order before giving up on this shape.
      for (const i of shuffledRange(n, rng)) {
        size = tryAdd(ctx, ctx.frontier[i], size);
        if (size !== was) break;
      }
    }
    if (size === was) break;
  }
  return size;
}

function flipRegion(ctx, rng, sizeIn, minSize, maxSize) {
  let size = sizeIn;
  const flips = flipCount(ctx.F);
  for (let i = 0; i < flips; i++) {
    const f = randInt(rng, ctx.F);
    if (ctx.inR[f]) {
      if (size > minSize) size = tryRemove(ctx, f, size);
    } else if (size < maxSize && touchesRegion(ctx, f)) {
      size = tryAdd(ctx, f, size);
    }
  }
  return size;
}

/** The region's boundary edges, ascending — the loop (SPEC §5.1). */
function boundaryOf(ctx) {
  const out = [];
  for (const [e, edge] of ctx.grid.edges.entries()) {
    const a = ctx.inR[edge.faces[0]];
    const b = edge.faces.length > 1 ? ctx.inR[edge.faces[1]] : 0;
    if (a !== b) out.push(e);
  }
  return out;
}

/** Full clues: every cell counts its own edges on the loop (SPEC §5.2). */
function cluesFromLoop(grid, loop) {
  const onLoop = new Uint8Array(grid.edges.length);
  for (const e of loop) onLoop[e] = 1;
  const clues = new Int8Array(grid.faces.length);
  for (const [f, face] of grid.faces.entries()) {
    let n = 0;
    for (const e of face.edges) if (onLoop[e]) n++;
    clues[f] = n;
  }
  return clues;
}

// ---------------------------------------------------------------------------
// Thinning — SPEC §5.2
// ---------------------------------------------------------------------------

/**
 * May this board, one clue lighter, still be shipped at this difficulty?
 *
 * For Easy, Medium and Hard the test is "does it still solve at or below the
 * target tier" — and that answers SPEC §5.2's other condition for free,
 * because tiers 1–3 deduce only marks that hold in every solution, so a board
 * they finish has exactly one answer. Expert has no tier to lean on and pays
 * for a search.
 *
 * @returns {{ok: boolean, expensive: boolean}} `expensive` is true when the
 *          cheap tiers did not settle it, which is what `hardTestCap` counts
 */
function stillShippable(grid, clues, tier, maxNodes) {
  if (tier <= 3) {
    const r = solve(grid, clues, { maxTier: tier });
    return { ok: r.status === 'solved', expensive: r.tier >= 3 };
  }
  // Expert: unique, whatever tier it then needs (SPEC §5.2). `prepare: 2`
  // propagates soundly before branching, which is the difference between a
  // search that ends on a 15×15 and one that does not.
  const found = searchSolutions(grid, clues, { maxSolutions: 2, maxNodes, prepare: 2 });
  return { ok: found.count === 1 && !found.capped, expensive: found.nodes > 0 };
}

/**
 * One pass over the clues in seeded random order, deleting each one the board
 * can do without (SPEC §5.2).
 *
 * One pass is enough to reach a minimum, which is worth knowing because it
 * halves the cost: removing a clue only ever makes a board harder, so a clue
 * that could not come out earlier cannot come out later either.
 *
 * @returns {{removed:number, tests:number, hard:number, capped:boolean}}
 */
function thinClues(grid, clues, tier, rng, cap, maxNodes) {
  let removed = 0;
  let tests = 0;
  let hard = 0;
  let capped = false;
  for (const f of shuffledRange(clues.length, rng)) {
    if (clues[f] < 0) continue;
    if (hard >= cap) {
      capped = true;
      break;
    }
    tests++;
    const keep = clues[f];
    clues[f] = -1;
    const verdict = stillShippable(grid, clues, tier, maxNodes);
    if (verdict.expensive) hard++;
    if (verdict.ok) removed++;
    else clues[f] = keep;
  }
  return { removed, tests, hard, capped };
}

// ---------------------------------------------------------------------------
// generate — SPEC §5
// ---------------------------------------------------------------------------

/**
 * Is this clue its own cell's maximum — one less than the cell's edge count?
 * Per face, because on oct a square tops out at 3 and an octagon at 7.
 */
function atOwnMax(grid, clues, f) {
  return clues[f] === grid.faces[f].edges.length - 1;
}

function metricsOf(grid, clues, loop, regionSize, graded, attempts, thinning) {
  // Indexed by clue value, 0 … maxClue(grid), whatever cell carries it
  // (SPEC §5): on oct, histogram[3] counts the squares' 3s and the octagons'.
  const histogram = new Array(maxClue(grid) + 1).fill(0);
  let clueCount = 0;
  for (let f = 0; f < clues.length; f++) {
    const c = clues[f];
    if (c < 0) continue;
    const sides = grid.faces[f].edges.length;
    if (c >= sides) {
      // A cell with every edge on the loop is a loop of its own, which the
      // region checks in §5.1 make impossible. If it ever happens, it is a
      // bug in those checks and it should stop here, not ship.
      throw new Error(`generate: a clue of ${c} on a ${sides}-sided cell would be a lone cell (SPEC §1)`);
    }
    clueCount++;
    histogram[c]++;
  }
  // Feature flags: the footholds a solver looks for first, counted rather
  // than guessed. A 0 and a maximal clue are each a free deduction, and two
  // maximal clues side by side (the classic 3–3 on a square board) are worth
  // three edges between them on sight — so a board with none of these reads
  // as harder than its tier alone suggests, and the rail can say so.
  // "Maximal" is the cell's own maximum: a 3 on an oct square, a 7 on an
  // octagon, never a 3 on an octagon (SPEC §5).
  let zeroClues = 0;
  let maxClues = 0;
  let maxClueAdjacencies = 0;
  for (let f = 0; f < clues.length; f++) {
    if (clues[f] === 0) zeroClues++;
    if (!atOwnMax(grid, clues, f)) continue;
    maxClues++;
    for (const n of grid.faces[f].neighbours) {
      if (n !== null && n > f && atOwnMax(grid, clues, n)) maxClueAdjacencies++;
    }
  }

  return {
    tier: graded.tier,
    uniquenessFrom: graded.uniquenessFrom ?? 'grade',
    steps: graded.steps,
    work: graded.work,
    nodes: graded.nodes,
    clueCount,
    clueDensity: clueCount / grid.faces.length,
    clueHistogram: histogram,
    zeroClues,
    maxClues,
    maxClueAdjacencies,
    loopLength: loop.length,
    regionSize,
    attempts,
    thinTests: thinning.tests,
    thinHardTests: thinning.hard,
    thinCapped: thinning.capped,
  };
}

/**
 * Make a puzzle (SPEC §5). Deterministic in its arguments.
 *
 * @param {object} args
 * @param {object} args.grid a grid spec — `{kind:'square', rows, cols}`,
 *        `{kind:'hex', radius}`, `{kind:'oct', rows, cols}` (rows × cols
 *        octagons) or `{kind:'cairo', rows, cols}` (rows × cols lattice cells,
 *        two pentagons each) — SPEC §2
 * @param {string} args.difficulty easy, medium, hard or expert
 * @param {number} args.seed a non-negative integer
 * @param {object} [args.opts] escape hatches for the bench and debug page:
 *        `maxAttempts`, `maxNodes`, `caps`
 * @returns {{grid:object, clues:Int8Array, loop:number[], id:string,
 *            seed:number, difficulty:string, gradedAs:string,
 *            attempts:number, metrics:object}}
 */
export function generate({ grid: spec, difficulty, seed, opts = {} }) {
  if (!DIFFICULTIES.includes(difficulty)) {
    throw new Error(`generate: unknown difficulty ${JSON.stringify(difficulty)}`);
  }
  if (!Number.isSafeInteger(seed) || seed < 0) {
    throw new Error(`generate: seed must be a non-negative integer, got ${seed}`);
  }
  const grid = makeGrid(spec);
  const target = tierOf(difficulty);
  const ctx = makeCtx(grid);
  const F = ctx.F;
  const maxAttempts = attemptsFor(target, F, opts.maxAttempts);
  const minSize = Math.max(1, Math.ceil(SIZE_RANGE[0] * F));
  const maxSize = Math.max(minSize, Math.floor(SIZE_RANGE[1] * F));

  let best = null;
  let attempts = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attempts = attempt;
    const rng = mulberry32(subSeed(seed, 'attempt', attempt));

    // 1. the loop
    const target0 = minSize + randInt(rng, maxSize - minSize + 1);
    let size = growRegion(ctx, rng, target0);
    if (size < minSize) continue; // pinched itself into a corner; next sub-seed
    size = flipRegion(ctx, rng, size, minSize, maxSize);
    if (!regionValid(ctx, size)) continue;
    const loop = boundaryOf(ctx);

    // 2. the clues
    const clues = cluesFromLoop(grid, loop);
    const thinning = thinClues(
      grid, clues, target, rng,
      opts.cap ?? hardTestCap(target, F),
      opts.maxNodes ?? THIN_MAX_NODES,
    );

    // 3. the grade
    const graded = gradeDetailed(grid, clues, {
      maxNodes: opts.gradeMaxNodes ?? GRADE_MAX_NODES,
      prepare: 2,
    });
    if (graded.tier === null && graded.capped && target === 4) {
      // The grading search ran out of nodes. That is not an unknown puzzle:
      // every clue this pass took out was taken out *because* a search proved
      // the board still had exactly one answer, and the board that came back
      // is the board after the last such removal. So uniqueness is known, the
      // three lower tiers have just been shown not to reach it, and tier 4 is
      // exactly what that means.
      graded.tier = 4;
      graded.uniquenessFrom = 'thinning';
    }
    const candidate = { clues, loop, size, graded, attempt, thinning };
    if (graded.tier === target) {
      best = candidate;
      break;
    }
    if (!best || (graded.tier ?? 0) > (best.graded.tier ?? 0)) best = candidate;
  }

  if (!best) {
    // Every attempt pinched. Only reachable on a board too small to hold a
    // region in the size range, which the playable sizes exclude.
    throw new Error(`generate: could not grow a loop on ${JSON.stringify(spec)} in ${attempts} attempts`);
  }

  if (best.graded.tier === null) {
    // Unreachable: Easy, Medium and Hard are graded by the tiers that thinned
    // them, and Expert's null case is settled above. A throw rather than a
    // guess, because the alternative is shipping a puzzle labelled with a
    // difficulty nobody measured.
    throw new Error(`generate: ${JSON.stringify(spec)} ${difficulty} seed ${seed} could not be graded`);
  }
  const gradedAs = difficultyOfTier(best.graded.tier);
  return {
    grid: Object.assign({}, grid.spec),
    clues: best.clues,
    loop: best.loop,
    id: formatId({ grid: grid.spec, difficulty, seed }),
    seed,
    difficulty,
    gradedAs,
    attempts,
    metrics: metricsOf(grid, best.clues, best.loop, best.size, best.graded, attempts, best.thinning),
  };
}
