// Shared test helpers. Not a test file — `npm test` globs test/*.test.js.
//
// Everything here is deliberately written from the grid alone, independently
// of src/engine.js, src/solver.js and src/generator.js, so that a test can
// check one of those against something that does not share its bugs. The
// star is `enumerateSolutions`: a dumb exhaustive walk over every simple
// cycle in the dot graph, which is the uniqueness oracle for the oracle.

import { makeGrid } from '../../engine/grid.mjs';

/**
 * The edges that bound a set of faces: an edge is on the boundary when
 * exactly one of its two sides is in the region. Off the board counts as
 * outside, so a region cell on the border contributes its border edges.
 *
 * @param {object} grid
 * @param {Iterable<number>} region face ids
 * @returns {number[]} edge ids, ascending
 */
export function boundaryOf(grid, region) {
  const inRegion = new Set(region);
  const out = [];
  for (const [id, e] of grid.edges.entries()) {
    const a = inRegion.has(e.faces[0]);
    const b = e.faces.length > 1 ? inRegion.has(e.faces[1]) : false;
    if (a !== b) out.push(id);
  }
  return out;
}

/**
 * The full clue set implied by a loop: every face gets the count of its edges
 * that are in the loop.
 *
 * @param {object} grid
 * @param {Iterable<number>} loop edge ids
 * @returns {Int8Array}
 */
export function cluesFromLoop(grid, loop) {
  const onLoop = new Set(loop);
  const clues = new Int8Array(grid.faces.length);
  for (const [f, face] of grid.faces.entries()) {
    let n = 0;
    for (const e of face.edges) if (onLoop.has(e)) n++;
    clues[f] = n;
  }
  return clues;
}

/**
 * A state with these edges marked LINE and nothing else. Built by hand
 * rather than through setEdge so that engine tests do not lean on the engine
 * to make their own inputs.
 *
 * @param {object} grid
 * @param {Iterable<number>} lines edge ids
 * @returns {{edges: Uint8Array, paint: Uint8Array}}
 */
export function stateWithLines(grid, lines) {
  const edges = new Uint8Array(grid.edges.length);
  for (const e of lines) edges[e] = 1;
  return { edges, paint: new Uint8Array(grid.faces.length) };
}

/**
 * Is this edge set one single simple closed loop? Every vertex it touches has
 * exactly two of its edges, and the whole set is connected through those
 * vertices. Written from the grid alone — engine tests check `isSolved`
 * against this, and generator tests check the loop it produces.
 *
 * @param {object} grid
 * @param {Iterable<number>} edges edge ids
 * @returns {boolean}
 */
export function isSingleSimpleLoop(grid, edges) {
  const set = [...edges];
  if (set.length === 0) return false;
  const deg = new Map();
  for (const e of set) {
    for (const v of [grid.edges[e].a, grid.edges[e].b]) deg.set(v, (deg.get(v) ?? 0) + 1);
  }
  for (const d of deg.values()) if (d !== 2) return false;

  const inSet = new Set(set);
  const seen = new Set([set[0]]);
  const stack = [set[0]];
  while (stack.length) {
    const e = stack.pop();
    for (const v of [grid.edges[e].a, grid.edges[e].b]) {
      for (const n of grid.vertexEdges[v]) {
        if (inSet.has(n) && !seen.has(n)) {
          seen.add(n);
          stack.push(n);
        }
      }
    }
  }
  return seen.size === set.length;
}

/**
 * Every solution of a puzzle, by exhaustive search over *regions* rather than
 * over edges — the uniqueness oracle, sharing no code with src/solver.js.
 *
 * Why regions: a solution is a single simple loop, a loop has a well-defined
 * inside, and inside → boundary is injective (two different face subsets
 * always differ on some border edge, where "outside the board" breaks the
 * tie). So enumerating face subsets enumerates candidate loops without
 * missing any and without double counting. A subset's boundary is a solution
 * exactly when every clue is met, every boundary vertex has degree 2, and the
 * boundary is connected.
 *
 * It stays cheap because a face's clue is fully determined once the face and
 * all its neighbours have been decided, so the walk checks and prunes every
 * clue as soon as its last neighbour is fixed. That keeps only about
 * 2^(cols+1) branches alive on a square board — fine to 7×7 or a hex of
 * radius 2, hopeless beyond, which is all the oracle is ever asked for.
 *
 * @param {object} grid
 * @param {ArrayLike<number>} clues −1 for no clue
 * @param {number} [limit] stop after this many solutions
 * @returns {number[][]} each solution as an ascending list of edge ids
 */
export function enumerateSolutions(grid, clues, limit = Infinity) {
  const F = grid.faces.length;
  const inS = new Uint8Array(F);
  const found = [];

  // After deciding face i, which clues have all their neighbours decided?
  const checkAfter = Array.from({ length: F }, () => []);
  for (let f = 0; f < F; f++) {
    if (clues[f] < 0) continue;
    let last = f;
    for (const n of grid.faces[f].neighbours) if (n !== null && n > last) last = n;
    checkAfter[last].push(f);
  }

  const boundaryCount = (f) => {
    const face = grid.faces[f];
    let n = 0;
    for (let k = 0; k < face.edges.length; k++) {
      const nb = face.neighbours[k];
      const other = nb === null ? 0 : inS[nb];
      if (other !== inS[f]) n++;
    }
    return n;
  };

  const boundaryEdges = () => {
    const out = [];
    for (const [id, e] of grid.edges.entries()) {
      const a = inS[e.faces[0]];
      const b = e.faces.length > 1 ? inS[e.faces[1]] : 0;
      if (a !== b) out.push(id);
    }
    return out;
  };

  const walk = (i) => {
    if (found.length >= limit) return;
    if (i === F) {
      const edges = boundaryEdges();
      if (isSingleSimpleLoop(grid, edges)) found.push(edges);
      return;
    }
    for (let v = 0; v <= 1; v++) {
      inS[i] = v;
      let ok = true;
      for (const f of checkAfter[i]) {
        if (boundaryCount(f) !== clues[f]) { ok = false; break; }
      }
      if (ok) walk(i + 1);
      if (found.length >= limit) break;
    }
    inS[i] = 0;
  };

  walk(0);
  return found;
}

// ---------------------------------------------------------------------------
// The hand-written fixture — a 5×5 puzzle with one solution, checked by
// `enumerateSolutions` in test/solver.test.js rather than asserted on faith.
//
// The loop encloses this snake of cells (X inside, · outside):
//
//     X X X · ·
//     · · X · ·
//     · · X X X
//     · · · · X
//     · · · · X
//
// Its full clue set is
//
//     3 2 2 1 0        and the fixture below is that set with sixteen clues
//     1 2 2 2 1        rubbed out. The nine that remain still admit exactly
//     0 1 2 2 2        one loop, which `enumerateSolutions` — not the solver
//     0 0 1 2 2        — is what proves, in test/solver.test.js.
//     0 0 0 1 3
// ---------------------------------------------------------------------------

/** The inside cells of the fixture's loop, as row-major face ids on a 5×5. */
export const FIXTURE_REGION = [0, 1, 2, 7, 12, 13, 14, 19, 24];

/** `-` is no clue. Row-major, 5×5. */
const FIXTURE_CLUES = [
  '3', '-', '-', '-', '0',
  '1', '-', '2', '-', '-',
  '-', '1', '-', '-', '-',
  '0', '-', '1', '-', '-',
  '-', '0', '-', '-', '3',
];

/**
 * The hand-written 5×5 fixture: grid, clues, and the loop that solves it.
 *
 * @returns {{grid: object, spec: object, clues: Int8Array, loop: number[], region: number[]}}
 */
export function fixture5x5() {
  const spec = { kind: 'square', rows: 5, cols: 5 };
  const grid = makeGrid(spec);
  const loop = boundaryOf(grid, FIXTURE_REGION);
  const clues = new Int8Array(FIXTURE_CLUES.map((c) => (c === '-' ? -1 : Number(c))));
  return { grid, spec, clues, loop, region: [...FIXTURE_REGION] };
}

/**
 * Read a picture of a square board into a region: rows of characters, any of
 * `X`, `x` or `#` meaning inside.
 *
 * @param {string[]} rows
 * @returns {{spec: object, region: number[]}}
 */
export function regionFromPicture(rows) {
  const cols = rows[0].length;
  const region = [];
  for (const [r, line] of rows.entries()) {
    if (line.length !== cols) throw new Error('ragged picture');
    for (let c = 0; c < cols; c++) {
      if ('Xx#'.includes(line[c])) region.push(r * cols + c);
    }
  }
  return { spec: { kind: 'square', rows: rows.length, cols }, region };
}

/** A clue array as a printable grid, for when a test fails at 2am. */
export function showClues(grid, clues) {
  if (grid.kind !== 'square') return [...clues].join(' ');
  const { rows, cols } = grid.spec;
  const lines = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    for (let c = 0; c < cols; c++) {
      const v = clues[r * cols + c];
      row.push(v < 0 ? '·' : String(v));
    }
    lines.push(row.join(' '));
  }
  return lines.join('\n');
}
