// Slither Link: the state and the rules. SPEC.md §3 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock. Every function
// here is a function of (grid, puzzle, state) and returns a new value;
// nothing is ever mutated, because the UI keeps an unlimited undo stack of
// these states and a single in-place write would corrupt the history.
//
// The one idea worth holding on to: **paint is not decoration.** The loop is
// the boundary between inside and outside, so shading a cell is a solving
// move and `effectiveEdges` is where that becomes true — every other
// function here reads the effective marks, never `state.edges` directly.

import { maxFaceEdges } from './grid.mjs';

/** Edge marks (SPEC §3). */
export const UNKNOWN = 0;
export const LINE = 1;
export const CROSS = 2;

/** Face paints (SPEC §3). */
export const NONE = 0;
export const INSIDE = 1;
export const OUTSIDE = 2;

/** No clue on this face. */
export const NO_CLUE = -1;

/**
 * A fresh state: nothing marked, nothing painted.
 *
 * @param {object} grid
 * @returns {{edges: Uint8Array, paint: Uint8Array}}
 */
export function newState(grid) {
  return {
    edges: new Uint8Array(grid.edges.length),
    paint: new Uint8Array(grid.faces.length),
  };
}

/** Copy a state. Both typed arrays are new, so the old one can never change. */
function copy(state) {
  return { edges: Uint8Array.from(state.edges), paint: Uint8Array.from(state.paint) };
}

/**
 * Mark an edge. Returns a new state (SPEC §3).
 *
 * @param {{edges: Uint8Array, paint: Uint8Array}} state
 * @param {number} e edge id
 * @param {0|1|2} mark UNKNOWN, LINE or CROSS
 * @returns {{edges: Uint8Array, paint: Uint8Array}}
 */
export function setEdge(state, e, mark) {
  if (!Number.isInteger(e) || e < 0 || e >= state.edges.length) {
    throw new Error(`setEdge: no edge ${e}`);
  }
  if (mark !== UNKNOWN && mark !== LINE && mark !== CROSS) {
    throw new Error(`setEdge: bad mark ${mark}`);
  }
  const next = copy(state);
  next.edges[e] = mark;
  return next;
}

/**
 * Paint a face. Returns a new state (SPEC §3).
 *
 * @param {{edges: Uint8Array, paint: Uint8Array}} state
 * @param {number} f face id
 * @param {0|1|2} paint NONE, INSIDE or OUTSIDE
 * @returns {{edges: Uint8Array, paint: Uint8Array}}
 */
export function setPaint(state, f, paint) {
  if (!Number.isInteger(f) || f < 0 || f >= state.paint.length) {
    throw new Error(`setPaint: no face ${f}`);
  }
  if (paint !== NONE && paint !== INSIDE && paint !== OUTSIDE) {
    throw new Error(`setPaint: bad paint ${paint}`);
  }
  const next = copy(state);
  next.paint[f] = paint;
  return next;
}

/** UNKNOWN → LINE → CROSS → UNKNOWN (SPEC §3). */
export function cycleEdge(state, e) {
  const mark = state.edges[e];
  return setEdge(state, e, mark === UNKNOWN ? LINE : mark === LINE ? CROSS : UNKNOWN);
}

/** NONE → INSIDE → OUTSIDE → NONE (SPEC §3). */
export function cyclePaint(state, f) {
  const paint = state.paint[f];
  return setPaint(state, f, paint === NONE ? INSIDE : paint === INSIDE ? OUTSIDE : NONE);
}

/**
 * The marks the board actually means (SPEC §3.1).
 *
 * An edge the player marked keeps its mark. An UNKNOWN edge between two
 * painted faces becomes LINE if the paints differ and CROSS if they agree.
 * Off the board counts as OUTSIDE, which is why an INSIDE cell on the border
 * implies LINE along the border.
 *
 * O(E) with one pass and one allocation — about eight hundred edges on the
 * largest board, so it is cheap enough to call on every pointer move.
 *
 * @param {object} grid
 * @param {{edges: Uint8Array, paint: Uint8Array}} state
 * @returns {Uint8Array} one mark per edge
 */
export function effectiveEdges(grid, state) {
  const { edges } = grid;
  const out = Uint8Array.from(state.edges);
  const paint = state.paint;
  for (let e = 0; e < edges.length; e++) {
    if (out[e] !== UNKNOWN) continue;
    const faces = edges[e].faces;
    const p = paint[faces[0]];
    if (p === NONE) continue;
    const q = faces.length > 1 ? paint[faces[1]] : OUTSIDE;
    if (q === NONE) continue;
    out[e] = p === q ? CROSS : LINE;
  }
  return out;
}

/**
 * Per-face and per-vertex LINE counts, plus the number of UNKNOWNs, from a
 * set of effective marks. The shared first half of isSolved, errors and
 * progress.
 *
 * @param {object} grid
 * @param {Uint8Array} eff
 */
function tally(grid, eff) {
  const faceLine = new Int32Array(grid.faces.length);
  const faceUnknown = new Int32Array(grid.faces.length);
  const vertexLine = new Int32Array(grid.vertices.length);
  let lines = 0;
  for (let e = 0; e < eff.length; e++) {
    const mark = eff[e];
    if (mark === UNKNOWN) {
      for (const f of grid.edges[e].faces) faceUnknown[f]++;
      continue;
    }
    if (mark !== LINE) continue;
    lines++;
    for (const f of grid.edges[e].faces) faceLine[f]++;
    vertexLine[grid.edges[e].a]++;
    vertexLine[grid.edges[e].b]++;
  }
  return { faceLine, faceUnknown, vertexLine, lines };
}

/**
 * The connected runs of LINE edges. Each run comes back with its edges and
 * whether it is closed — every vertex it touches carrying exactly two lines,
 * which for a run means it is a simple cycle.
 *
 * @param {object} grid
 * @param {Uint8Array} eff
 * @param {Int32Array} vertexLine
 * @returns {{edges: number[], closed: boolean}[]}
 */
function lineRuns(grid, eff, vertexLine) {
  const seen = new Uint8Array(eff.length);
  const runs = [];
  const stack = [];
  for (let start = 0; start < eff.length; start++) {
    if (eff[start] !== LINE || seen[start]) continue;
    seen[start] = 1;
    stack.length = 0;
    stack.push(start);
    const edges = [];
    let closed = true;
    while (stack.length) {
      const e = stack.pop();
      edges.push(e);
      for (const v of [grid.edges[e].a, grid.edges[e].b]) {
        if (vertexLine[v] !== 2) closed = false;
        for (const n of grid.vertexEdges[v]) {
          if (eff[n] === LINE && !seen[n]) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    edges.sort((a, b) => a - b);
    runs.push({ edges, closed });
  }
  return runs;
}

/** The clue array off a puzzle, whatever shape it arrived in. */
function cluesOf(puzzle) {
  const clues = puzzle && puzzle.clues;
  if (!clues) throw new Error('engine: the puzzle has no clues');
  return clues;
}

/**
 * Is this state a win? (SPEC §3)
 *
 * Every clue met, every vertex carrying 0 or 2 lines, at least one line, and
 * all the lines in one connected loop. Read through `effectiveEdges`, so a
 * fully painted board wins without a single edge tapped; crosses are ignored.
 *
 * The test is the rules, never "equals `puzzle.loop`" — on a unique puzzle
 * the two coincide, and where they do not, the rules are right.
 *
 * @param {object} grid
 * @param {{clues: ArrayLike<number>}} puzzle
 * @param {{edges: Uint8Array, paint: Uint8Array}} state
 * @returns {boolean}
 */
export function isSolved(grid, puzzle, state) {
  const clues = cluesOf(puzzle);
  const eff = effectiveEdges(grid, state);
  const { faceLine, vertexLine, lines } = tally(grid, eff);
  if (lines === 0) return false;
  for (let f = 0; f < clues.length; f++) {
    if (clues[f] >= 0 && faceLine[f] !== clues[f]) return false;
  }
  for (let v = 0; v < vertexLine.length; v++) {
    if (vertexLine[v] !== 0 && vertexLine[v] !== 2) return false;
  }
  const runs = lineRuns(grid, eff, vertexLine);
  return runs.length === 1 && runs[0].closed;
}

/**
 * What is provably wrong with the board right now (SPEC §3). For the *Check*
 * button and, if the player turns it on, live marking.
 *
 * - `clues`: a clue with more lines than its number, or so many crosses that
 *   it can never be reached.
 * - `vertices`: a vertex with three or more lines.
 * - `loops`: a closed loop drawn while the puzzle is not solved.
 * - `paint`: a face whose paint contradicts an edge the player marked
 *   explicitly — two agreeing paints with a LINE between them, or two
 *   differing paints with a CROSS. Off the board counts as OUTSIDE.
 *
 * Every list is ascending and free of duplicates.
 *
 * @param {object} grid
 * @param {{clues: ArrayLike<number>}} puzzle
 * @param {{edges: Uint8Array, paint: Uint8Array}} state
 * @returns {{clues: number[], vertices: number[], loops: number[][], paint: number[]}}
 */
export function errors(grid, puzzle, state) {
  const clues = cluesOf(puzzle);
  const eff = effectiveEdges(grid, state);
  const { faceLine, faceUnknown, vertexLine } = tally(grid, eff);

  const badClues = [];
  for (let f = 0; f < clues.length; f++) {
    const c = clues[f];
    if (c < 0) continue;
    if (faceLine[f] > c || faceLine[f] + faceUnknown[f] < c) badClues.push(f);
  }

  const badVertices = [];
  for (let v = 0; v < vertexLine.length; v++) if (vertexLine[v] >= 3) badVertices.push(v);

  // A closed loop is only an error while the puzzle is unsolved; the winning
  // loop is closed too.
  const loops = [];
  if (!isSolved(grid, puzzle, state)) {
    for (const run of lineRuns(grid, eff, vertexLine)) {
      if (run.closed) loops.push(run.edges);
    }
  }

  // Paint conflicts are judged against the player's explicit marks only. An
  // implied mark comes *from* the paint and so can never contradict it.
  const badPaint = new Set();
  for (let e = 0; e < state.edges.length; e++) {
    const mark = state.edges[e];
    if (mark === UNKNOWN) continue;
    const faces = grid.edges[e].faces;
    const p = state.paint[faces[0]];
    if (p === NONE) continue;
    const q = faces.length > 1 ? state.paint[faces[1]] : OUTSIDE;
    if (q === NONE) continue;
    const implied = p === q ? CROSS : LINE;
    if (implied !== mark) for (const f of faces) if (state.paint[f] !== NONE) badPaint.add(f);
  }

  return {
    clues: badClues,
    vertices: badVertices,
    loops,
    paint: [...badPaint].sort((a, b) => a - b),
  };
}

/**
 * How far along the board is, for the UI only (SPEC §3).
 *
 * @param {object} grid
 * @param {{clues: ArrayLike<number>}} puzzle
 * @param {{edges: Uint8Array, paint: Uint8Array}} state
 * @returns {{cluesMet: number, cluesTotal: number}}
 */
export function progress(grid, puzzle, state) {
  const clues = cluesOf(puzzle);
  const { faceLine } = tally(grid, effectiveEdges(grid, state));
  let met = 0;
  let total = 0;
  for (let f = 0; f < clues.length; f++) {
    if (clues[f] < 0) continue;
    total++;
    if (faceLine[f] === clues[f]) met++;
  }
  return { cluesMet: met, cluesTotal: total };
}

/**
 * The largest clue any cell of this grid can carry in a real puzzle: one less
 * than its most-sided cell's edge count, since a cell with every edge on the
 * loop would be a loop of its own (SPEC §1, §3). 3 on square, 5 on hex, 7 on
 * oct, 4 on cairo.
 *
 * On a grid with two cell shapes this is an upper bound, not a fact about
 * every cell — an oct square's own limit is 3. A cell's own limit is
 * `face.edges.length − 1`.
 *
 * @param {object} grid
 * @returns {number}
 */
export function maxClue(grid) {
  return maxFaceEdges(grid) - 1;
}

// ---------------------------------------------------------------------------
// Auto-crosses: the solver's tier-1 cross rules, one step, as a drawing aid
// ---------------------------------------------------------------------------

/** The levels of the helper setting (SPEC §3.2). */
export const AUTO_OFF = 'off';
export const AUTO_ZEROS = 'zeros';
export const AUTO_ALL = 'all';

/**
 * The crosses the board can fill in for the player, from the marks she has
 * actually made (SPEC §3.2).
 *
 * Two levels, nested rather than independent — a 0 clue is simply a clue
 * satisfied from move zero, so `zeros` is the face rule restricted to them:
 *
 * - `zeros`: every unknown edge of a 0 clue.
 * - `all`:   every unknown edge of *any* clue already carrying its number of
 *            lines, plus solver.js's vertex rule — a corner with two lines
 *            can take no more, and a corner with no lines and one way left
 *            cannot use it, since a corner carries 0 or 2.
 *
 * **One step only.** These are `solver.js`'s tier-1 cross rules, but the
 * solver runs them to a fixpoint, and difficulty here is *defined* as which
 * tier a puzzle needs (SPEC §4) — a full tier-1 pass would hand back every
 * Easy puzzle solved. So each rule reads `eff`, the marks she made and what
 * her paint implies, and no cross derived here is ever fed back in as input
 * to another. Tier 2's `loopSweep` is left out on purpose: it needs
 * union-find reasoning, it is not a glance-level deduction, and on a hard
 * board it is the interesting move.
 *
 * Derived, never stored: nothing here reaches `state`, so undo is untouched
 * and the setting can be changed mid-puzzle.
 *
 * @param {object} grid
 * @param {{clues: ArrayLike<number>}} puzzle
 * @param {Uint8Array} eff effective marks, from `effectiveEdges`
 * @param {'off'|'zeros'|'all'} level
 * @returns {Uint8Array} 1 for each edge the rules cross, 0 elsewhere
 */
export function autoCrosses(grid, puzzle, eff, level = AUTO_OFF) {
  const out = new Uint8Array(grid.edges.length);
  if (level !== AUTO_ZEROS && level !== AUTO_ALL) return out;
  const clues = cluesOf(puzzle);
  const every = level === AUTO_ALL;
  const { faceLine, vertexLine } = tally(grid, eff);

  for (let f = 0; f < clues.length; f++) {
    const c = clues[f];
    if (c < 0 || (!every && c !== 0)) continue;
    if (faceLine[f] !== c) continue;
    for (const e of grid.faces[f].edges) if (eff[e] === UNKNOWN) out[e] = 1;
  }
  if (!every) return out;

  for (let v = 0; v < grid.vertices.length; v++) {
    const adj = grid.vertexEdges[v];
    if (vertexLine[v] === 2) {
      for (const e of adj) if (eff[e] === UNKNOWN) out[e] = 1;
    } else if (vertexLine[v] === 0) {
      let only = -1;
      let unknowns = 0;
      for (const e of adj) if (eff[e] === UNKNOWN) { only = e; unknowns++; }
      if (unknowns === 1) out[only] = 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Branches — SPEC §3.3. A branch is a snapshot of the state taken when it was
// opened; a mark is a *branch mark* when the board's effective mark differs
// from the snapshot's. Nothing is stored per edge: like implied marks and
// helper crosses, the flags are derived on every redraw.
// ---------------------------------------------------------------------------

/**
 * Which marks belong to the open branch (SPEC §3.3).
 *
 * `edges[e]` is 1 where `effectiveEdges(state)` differs from
 * `effectiveEdges(branch)`, so a mark implied by branch paint counts too;
 * `paint[f]` is 1 where the paints differ. A null branch means every flag is
 * 0. Reads its inputs and writes nothing.
 *
 * @param {object} grid
 * @param {{edges: Uint8Array, paint: Uint8Array}|null} branch the snapshot
 * @param {{edges: Uint8Array, paint: Uint8Array}} state the board now
 * @returns {{edges: Uint8Array, paint: Uint8Array}} flags per edge and face
 */
export function branchMarks(grid, branch, state) {
  const edges = new Uint8Array(grid.edges.length);
  const paint = new Uint8Array(grid.faces.length);
  if (!branch) return { edges, paint };
  const now = effectiveEdges(grid, state);
  const then = effectiveEdges(grid, branch);
  for (let e = 0; e < edges.length; e++) if (now[e] !== then[e]) edges[e] = 1;
  for (let f = 0; f < paint.length; f++) if (state.paint[f] !== branch.paint[f]) paint[f] = 1;
  return { edges, paint };
}
