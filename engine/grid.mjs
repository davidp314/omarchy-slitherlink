// Slither Link: the topologies. SPEC.md §2 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock.
//
// The engine, the solver, the generator and the hint only ever ask "which
// edges bound this face", "which edges meet at this vertex" and "what is
// across this edge", and none of them assumes a cell has any particular
// number of sides or a vertex any particular degree — so the *logic* of a new
// grid is a cell list here. A new grid is not only that, though: it also
// needs its closed form in `faceCount`, its id form and playable sizes in
// ids.js (SPEC §6), and whatever the UI does per kind (the wash, the zoom
// threshold, the size picker). Four grids ship: square, hex, oct and cairo.
//
// Every grid is built the same way:
//
//   1. list the cells, each as an ordered ring of corner points, clockwise on
//      screen (y grows downwards, so top-left, top-right, bottom-right …);
//   2. dedup the corners into `vertices`;
//   3. dedup the consecutive corner pairs into `edges`, recording faces;
//   4. read `neighbours` back off the edges, so a face's k-th neighbour is by
//      construction the face across its k-th edge (SPEC §2).
//
// Corner points are addressed by *integer lattice coordinates*, not floats.
// A hexagon corner shared by three cells is reached by three different
// routes, and if each route did its own floating-point arithmetic the three
// answers could differ in the last bit and the corner would dedup into two or
// three vertices — a T-junction bug that no test of the rendered board would
// ever show, but which splits the loop into dangling runs. Integers make the
// three routes produce the identical float; the rounding in `pointKey` below
// is then only a belt to the braces.
//
// The lattice must be *injective* — two lattice points, one world point would
// be two vertices in one place, which `build` refuses. Square and hex are
// plain scaled lattices. Oct and cairo are periodic ones: lattice index i is
// `period·q + t`, world x is `q·pitch + offsets[t]`, and the offsets increase
// strictly and stay under `pitch + offsets[0]`, so x increases strictly with i.

import { mulberry32, shuffle, shuffledRange, hashSeed, subSeed, randInt } from './rng.mjs';

export { mulberry32, shuffle, shuffledRange, hashSeed, subSeed, randInt };

/** A square cell is 100 world units wide (SPEC §2). */
export const SQUARE_CELL = 100;

/** A hexagon's circumradius, i.e. centre to corner, and also its side (SPEC §2). */
export const HEX_CIRCUMRADIUS = 58;

/** Every edge of the oct grid, octagon and square alike (SPEC §2). */
export const OCT_SIDE = 60;

/** The cairo grid's degree-4 vertices form a square lattice of this pitch (SPEC §2). */
export const CAIRO_PITCH = 140;

/** World-unit margin on all four sides, included in `bounds` (SPEC §2). */
export const MARGIN = 50;

/** An octagon across its flats, which is also the octagon-to-octagon pitch: 60·(1 + √2). */
const OCT_PITCH = OCT_SIDE * (1 + Math.SQRT2);

/**
 * Oct lattice offsets within one octagon pitch (SPEC §2): lattice i = 3·col + t
 * sits at x = col·pitch + OCT_OFFSETS[t]. An octagon's corners are at ±30 and
 * ±72.4 from its centre, and −72.4 is the previous column's +72.4, so three
 * offsets cover every corner, the squares' included.
 */
const OCT_OFFSETS = [-OCT_SIDE / 2, OCT_SIDE / 2, OCT_PITCH / 2];

/** The cairo edge: 2·140/(1 + √7) ≈ 76.8, which makes every pentagon equilateral. */
const CAIRO_SIDE = (2 * CAIRO_PITCH) / (1 + Math.sqrt(7));

/**
 * Cairo lattice offsets within one lattice cell (SPEC §2): lattice i = 4·m + t
 * sits at x = m·140 + CAIRO_OFFSETS[t] — the lattice vertex, the near end of
 * a dumbbell along x, the centre line (where a dumbbell along y lies), the far
 * end.
 */
const CAIRO_OFFSETS = [0, CAIRO_PITCH / 2 - CAIRO_SIDE / 2, CAIRO_PITCH / 2, CAIRO_PITCH / 2 + CAIRO_SIDE / 2];

/**
 * One axis of a periodic lattice: index i → world coordinate. `Math.floor`,
 * not truncation, because the left and top borders reach index −1.
 */
function periodic(i, offsets, pitch) {
  const period = offsets.length;
  const q = Math.floor(i / period);
  return q * pitch + offsets[i - q * period];
}

/** Half the width of a pointy-top hexagon: √3·R / 2. */
const HEX_HALF_W = (Math.sqrt(3) * HEX_CIRCUMRADIUS) / 2;

/** Half the height of a pointy-top hexagon's row step: R / 2. */
const HEX_HALF_H = HEX_CIRCUMRADIUS / 2;

/**
 * Pointy-top hexagon corners, clockwise on screen from the top, as offsets in
 * the lattice coordinates below: top, upper-right, lower-right, bottom,
 * lower-left, upper-left. Corner k and corner k+1 bound edge k, so edge 0 is
 * the north-east edge and its neighbour is the north-east cell.
 */
const HEX_CORNERS = [
  [0, -2], [1, -1], [1, 1], [0, 2], [-1, 1], [-1, -1],
];

/** Round to 1/10000 of a world unit for the dedup key. */
function pointKey(x, y) {
  return `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`;
}

/** Distance from (px, py) to the segment ab, clamped to the segment. */
function segmentDistance(px, py, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / (vx * vx + vy * vy)));
  return Math.hypot(px - (a.x + t * vx), py - (a.y + t * vy));
}

/**
 * The mean of a cell's corners, in world units before the margin shift —
 * SPEC §2's `cx, cy` for the grids whose centre is not a lattice point.
 */
function meanOf(corners, place) {
  let x = 0;
  let y = 0;
  for (const [i, j] of corners) {
    const p = place(i, j);
    x += p.x;
    y += p.y;
  }
  return { cx: x / corners.length, cy: y / corners.length };
}

/**
 * Build the grid from a list of cells.
 *
 * @param {'square'|'hex'|'oct'|'cairo'} kind
 * @param {object} spec the normalised spec, stored on the grid
 * @param {number} pitch the world-unit size of one cell's footprint (SPEC §2)
 * @param {{cx:number, cy:number, corners:number[][], meta:object}[]} cells
 *        each cell's corners in ring order, clockwise on screen, as integer
 *        lattice coordinates; cells already in face-id order
 * @param {(i:number, j:number) => {x:number, y:number}} place lattice → world
 * @param {(a:number[], b:number[]) => number} vertexOrder canonical sort for
 *        vertex ids, so they come out in a predictable order for the UI
 * @returns {object} the frozen grid of SPEC §2
 */
function build(kind, spec, pitch, cells, place, vertexOrder) {
  // --- 1. vertices, in a canonical order ------------------------------------
  const latticeByKey = new Map();
  for (const cell of cells) {
    for (const c of cell.corners) {
      const key = `${c[0]},${c[1]}`;
      if (!latticeByKey.has(key)) latticeByKey.set(key, c);
    }
  }
  const lattice = [...latticeByKey.values()].sort(vertexOrder);

  const raw = lattice.map(([i, j]) => place(i, j));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of raw) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const dx = MARGIN - minX;
  const dy = MARGIN - minY;

  const vertices = raw.map((p) => Object.freeze({ x: p.x + dx, y: p.y + dy }));
  const vertexIdByPoint = new Map();
  for (const [id, p] of vertices.entries()) {
    const key = pointKey(p.x, p.y);
    if (vertexIdByPoint.has(key)) {
      throw new Error(`grid: two vertices landed on ${key} — the lattice is wrong`);
    }
    vertexIdByPoint.set(key, id);
  }

  /** Lattice coordinate → vertex id, via the rounded world point. */
  const idOf = (c) => {
    const p = place(c[0], c[1]);
    const id = vertexIdByPoint.get(pointKey(p.x + dx, p.y + dy));
    if (id === undefined) throw new Error(`grid: corner ${c} has no vertex`);
    return id;
  };

  // --- 2. edges -------------------------------------------------------------
  // Collect them first, sort canonically, then number them: edge ids then run
  // roughly in reading order, which keeps the solver's id-order iteration
  // cache-friendly and its output stable.
  const faceCorners = cells.map((cell) => cell.corners.map(idOf));
  const edgeKeys = new Map(); // 'a-b' (a<b) → {a, b}
  for (const ring of faceCorners) {
    for (let k = 0; k < ring.length; k++) {
      const u = ring[k];
      const v = ring[(k + 1) % ring.length];
      const a = Math.min(u, v);
      const b = Math.max(u, v);
      const key = `${a}-${b}`;
      if (!edgeKeys.has(key)) edgeKeys.set(key, { a, b });
    }
  }
  const edgeList = [...edgeKeys.values()].sort((p, q) => (p.a - q.a) || (p.b - q.b));
  const edgeIdByKey = new Map();
  for (const [id, e] of edgeList.entries()) edgeIdByKey.set(`${e.a}-${e.b}`, id);

  const edgeFaces = edgeList.map(() => []);
  const faceEdges = faceCorners.map((ring, f) => {
    const out = new Array(ring.length);
    for (let k = 0; k < ring.length; k++) {
      const u = ring[k];
      const v = ring[(k + 1) % ring.length];
      const id = edgeIdByKey.get(`${Math.min(u, v)}-${Math.max(u, v)}`);
      out[k] = id;
      edgeFaces[id].push(f);
    }
    return out;
  });

  for (const [id, fs] of edgeFaces.entries()) {
    if (fs.length !== 1 && fs.length !== 2) {
      throw new Error(`grid: edge ${id} has ${fs.length} faces (SPEC §2 allows 1 or 2)`);
    }
  }

  const edges = edgeList.map((e, id) => Object.freeze({
    a: e.a,
    b: e.b,
    faces: Object.freeze([...edgeFaces[id]]),
  }));

  // --- 3. faces, with neighbours read back off the edges --------------------
  // `inradius` is what the UI sizes a ring or a glyph on a cell by: on oct a
  // square is a third the size of its octagon, so the grid's pitch will not do.
  const faces = cells.map((cell, f) => {
    const cx = cell.cx + dx;
    const cy = cell.cy + dy;
    const ring = faceCorners[f];
    let inradius = Infinity;
    for (let k = 0; k < ring.length; k++) {
      const a = vertices[ring[k]];
      const b = vertices[ring[(k + 1) % ring.length]];
      inradius = Math.min(inradius, segmentDistance(cx, cy, a, b));
    }
    return Object.freeze(Object.assign({}, cell.meta, {
      cx,
      cy,
      inradius,
      edges: Object.freeze([...faceEdges[f]]),
      vertices: Object.freeze([...ring]),
      neighbours: Object.freeze(faceEdges[f].map((e) => {
        const fs = edgeFaces[e];
        if (fs.length === 1) return null;
        return fs[0] === f ? fs[1] : fs[0];
      })),
    }));
  });

  // --- 4. vertexEdges -------------------------------------------------------
  const vertexEdges = vertices.map(() => []);
  for (const [id, e] of edges.entries()) {
    vertexEdges[e.a].push(id);
    vertexEdges[e.b].push(id);
  }

  return Object.freeze({
    kind,
    spec: Object.freeze(spec),
    pitch,
    vertices: Object.freeze(vertices),
    edges: Object.freeze(edges),
    faces: Object.freeze(faces),
    vertexEdges: Object.freeze(vertexEdges.map((l) => Object.freeze(l))),
    bounds: Object.freeze({
      w: maxX - minX + 2 * MARGIN,
      h: maxY - minY + 2 * MARGIN,
    }),
  });
}

/**
 * rows × cols of squares. Cells are row-major, so face id = row·cols + col,
 * and a face's edges run top, right, bottom, left. Vertex ids are row-major
 * too: vertex id = row·(cols+1) + col.
 */
function squareGrid(rows, cols) {
  const cells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cells.push({
        cx: (c + 0.5) * SQUARE_CELL,
        cy: (r + 0.5) * SQUARE_CELL,
        // top-left, top-right, bottom-right, bottom-left
        corners: [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]],
        meta: { row: r, col: c },
      });
    }
  }
  return build(
    'square',
    { kind: 'square', rows, cols },
    SQUARE_CELL,
    cells,
    (i, j) => ({ x: i * SQUARE_CELL, y: j * SQUARE_CELL }),
    (p, q) => (p[1] - q[1]) || (p[0] - q[0]),
  );
}

/**
 * A hexagonal board of pointy-top hexagons in axial coordinates: every cell
 * with hex-distance ≤ radius from the origin, so radius 2 is 19 cells
 * (1 + 6 + 12) and radius r is 3r² + 3r + 1.
 *
 * Lattice coordinates (i, j) with x = i·√3R/2 and y = j·R/2 put every corner
 * of every cell on integers: cell (q, r)'s centre is at i = 2q + r,
 * j = 3r, and its corners at the six offsets in HEX_CORNERS.
 */
function hexGrid(radius) {
  const cells = [];
  for (let q = -radius; q <= radius; q++) {
    for (let r = -radius; r <= radius; r++) {
      if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) > radius) continue;
      const i = 2 * q + r;
      const j = 3 * r;
      cells.push({
        cx: i * HEX_HALF_W,
        cy: j * HEX_HALF_H,
        corners: HEX_CORNERS.map(([di, dj]) => [i + di, j + dj]),
        meta: { q, r },
      });
    }
  }
  // Rows top to bottom, then left to right within a row.
  cells.sort((a, b) => (a.cy - b.cy) || (a.cx - b.cx));
  return build(
    'hex',
    { kind: 'hex', radius },
    2 * HEX_CIRCUMRADIUS,
    cells,
    (i, j) => ({ x: i * HEX_HALF_W, y: j * HEX_HALF_H }),
    (p, q) => (p[1] - q[1]) || (p[0] - q[0]),
  );
}

/**
 * rows × cols regular octagons with a square in every gap between four — the
 * 4.8.8 tiling (SPEC §2).
 *
 * Octagon (row, col) is centred on (col·pitch, row·pitch) with its flat edges
 * facing the four axis directions, so octagons in a row or a column share a
 * flat edge. The square between octagons (r, c) and (r+1, c+1) is a diamond
 * on the half step, its four edges the four octagons' diagonals; it carries
 * the first octagon's row and col. Faces run top to bottom, left to right: a
 * row of octagons, then the row of squares below it.
 *
 * `wash` is DESIGN.md's hue, (row·3 + col·5 + 2·[square]) mod 4: across a flat
 * edge it changes by 3 or 5 and across a diagonal by 2, 3, 1 or 6 — never a
 * multiple of 4, so no two neighbours share a hue.
 */
function octGrid(rows, cols) {
  const place = (i, j) => ({
    x: periodic(i, OCT_OFFSETS, OCT_PITCH),
    y: periodic(j, OCT_OFFSETS, OCT_PITCH),
  });
  const cells = [];
  const push = (corners, meta) => cells.push(Object.assign({}, meanOf(corners, place), { corners, meta }));
  for (let r = 0; r < rows; r++) {
    const j = 3 * r;
    for (let c = 0; c < cols; c++) {
      const i = 3 * c;
      // clockwise on screen from the left end of the top flat edge: top,
      // north-east diagonal, right, south-east, bottom, south-west, left,
      // north-west
      push(
        [[i, j - 1], [i + 1, j - 1], [i + 2, j], [i + 2, j + 1],
          [i + 1, j + 2], [i, j + 2], [i - 1, j + 1], [i - 1, j]],
        { shape: 'octagon', row: r, col: c, wash: (r * 3 + c * 5) % 4 },
      );
    }
    if (r === rows - 1) continue;
    for (let c = 0; c < cols - 1; c++) {
      const i = 3 * c;
      // the diamond: top, right, bottom, left corners
      push(
        [[i + 2, j + 1], [i + 3, j + 2], [i + 2, j + 3], [i + 1, j + 2]],
        { shape: 'square', row: r, col: c, wash: (r * 3 + c * 5 + 2) % 4 },
      );
    }
  }
  return build(
    'oct',
    { kind: 'oct', rows, cols },
    OCT_PITCH,
    cells,
    place,
    (p, q) => (p[1] - q[1]) || (p[0] - q[0]),
  );
}

/**
 * rows × cols lattice cells of equilateral Cairo pentagons, two to a cell —
 * the basketweave (SPEC §2).
 *
 * Lattice cell (m, n) is col m, row n. Its "dumbbell", one edge through its
 * centre, lies along x when m + n is even and along y when odd; each end
 * joins the two lattice vertices on its side. A pentagon is a dumbbell, the
 * two lattice vertices at one side of it, and the near end of the
 * perpendicular dumbbell in the next cell over — which, at the border, is a
 * cell that is not there, so its end is a tip sticking out of the board.
 * Even cells hold a top (half 0) and a bottom (half 1) pentagon, odd cells a
 * left (half 0) and a right (half 1).
 *
 * Within a lattice row the pentagon centres fall on three lines — even tops,
 * then every odd cell's pair, then even bottoms — so building them in that
 * order is the top-to-bottom, left-to-right face order of SPEC §2.
 *
 * `wash` is (row·3 + col·5 + 2·half) mod 4, the square grid's mottle with
 * the two halves of a cell two hues apart. Across a shared edge the two
 * faces differ by one of 2 (the dumbbell), 3 or 1 (a row), 5 or 3 (a col,
 * with or without the half) — never a multiple of 4. Checked on every board
 * size 1…15 in test/grid.test.js.
 */
function cairoGrid(rows, cols) {
  const place = (i, j) => ({
    x: periodic(i, CAIRO_OFFSETS, CAIRO_PITCH),
    y: periodic(j, CAIRO_OFFSETS, CAIRO_PITCH),
  });
  const cells = [];
  const push = (corners, n, m, half) => cells.push(Object.assign({}, meanOf(corners, place), {
    corners,
    meta: { half, row: n, col: m, wash: (n * 3 + m * 5 + 2 * half) % 4 },
  }));
  const even = (m, n) => (m + n) % 2 === 0;
  for (let n = 0; n < rows; n++) {
    const j = 4 * n;
    // Even cells, top halves: the lattice vertex top-left, the tip above
    // (the bottom end of the cell above's dumbbell), top-right, then the
    // dumbbell's right and left ends.
    for (let m = 0; m < cols; m++) {
      if (!even(m, n)) continue;
      const i = 4 * m;
      push([[i, j], [i + 2, j - 1], [i + 4, j], [i + 3, j + 2], [i + 1, j + 2]], n, m, 0);
    }
    // Odd cells, left then right: the dumbbell runs down the middle, the tips
    // are the ends of the neighbouring cells' dumbbells.
    for (let m = 0; m < cols; m++) {
      if (even(m, n)) continue;
      const i = 4 * m;
      push([[i, j], [i + 2, j + 1], [i + 2, j + 3], [i, j + 4], [i - 1, j + 2]], n, m, 0);
      push([[i + 4, j], [i + 5, j + 2], [i + 4, j + 4], [i + 2, j + 3], [i + 2, j + 1]], n, m, 1);
    }
    // Even cells, bottom halves.
    for (let m = 0; m < cols; m++) {
      if (!even(m, n)) continue;
      const i = 4 * m;
      push([[i + 1, j + 2], [i + 3, j + 2], [i + 4, j + 4], [i + 2, j + 5], [i, j + 4]], n, m, 1);
    }
  }
  return build(
    'cairo',
    { kind: 'cairo', rows, cols },
    CAIRO_PITCH,
    cells,
    place,
    (p, q) => (p[1] - q[1]) || (p[0] - q[0]),
  );
}

/**
 * Throw, in makeGrid's words, unless `spec` is a grid this file can build.
 *
 * @param {object} spec
 * @param {string} who the caller, for the message
 */
function checkSpec(spec, who) {
  if (!spec || typeof spec !== 'object') throw new Error(`${who}: spec must be an object`);
  const { kind } = spec;
  if (kind === 'square' || kind === 'oct' || kind === 'cairo') {
    const { rows, cols } = spec;
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || cols < 1) {
      throw new Error(`${who}: ${kind} needs integer rows and cols ≥ 1, got ${rows}×${cols}`);
    }
    return;
  }
  if (kind === 'hex') {
    const { radius } = spec;
    if (!Number.isInteger(radius) || radius < 0) {
      throw new Error(`${who}: hex needs an integer radius ≥ 0, got ${radius}`);
    }
    return;
  }
  throw new Error(`${who}: unknown grid kind ${JSON.stringify(kind)}`);
}

/**
 * Build a grid. SPEC §2.
 *
 * @param {{kind:'square'|'oct'|'cairo', rows:number, cols:number}|{kind:'hex', radius:number}} spec
 * @returns {object} the frozen grid
 */
export function makeGrid(spec) {
  checkSpec(spec, 'makeGrid');
  switch (spec.kind) {
    case 'square': return squareGrid(spec.rows, spec.cols);
    case 'hex': return hexGrid(spec.radius);
    case 'oct': return octGrid(spec.rows, spec.cols);
    default: return cairoGrid(spec.rows, spec.cols);
  }
}

/**
 * How many cells a grid of this spec has, from the closed form, without
 * building it (SPEC §2) — for the UI's Expert gate (SPEC §5.1) and anything
 * else that wants a size before paying for a grid. Validates as makeGrid does.
 *
 * @param {object} spec a grid spec
 * @returns {number}
 */
export function faceCount(spec) {
  checkSpec(spec, 'faceCount');
  const { rows, cols, radius } = spec;
  switch (spec.kind) {
    case 'square': return rows * cols;
    case 'hex': return 3 * radius * radius + 3 * radius + 1;
    case 'oct': return rows * cols + (rows - 1) * (cols - 1);
    default: return 2 * rows * cols;
  }
}

/**
 * The most edges any one cell of this grid has: 4 on square, 6 on hex, 8 on
 * oct, 5 on cairo. A clue is at most one less than its *own* cell's count
 * (SPEC §1), so on a mixed grid this is an upper bound, never a per-cell fact.
 *
 * @param {object} grid
 * @returns {number}
 */
export function maxFaceEdges(grid) {
  let most = 0;
  for (const f of grid.faces) if (f.edges.length > most) most = f.edges.length;
  return most;
}
