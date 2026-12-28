// SPEC.md §2 (topology) and §7 (invariants) are the contract for src/grid.js.
//
// The grid is the one place where a geometric mistake is invisible from the
// UI and fatal everywhere else: a vertex that fails to dedup splits a loop
// into two dangling runs, and a `neighbours` array that is off by one turns
// every clue into a lie. So the topology is checked from both ends — counted
// (Euler, face and edge tallies) and walked (every edge from both its faces,
// every face from both its edges).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import * as gridModule from '../../engine/grid.mjs';
import {
  makeGrid, faceCount, maxFaceEdges,
  SQUARE_CELL, HEX_CIRCUMRADIUS, OCT_SIDE, CAIRO_PITCH, MARGIN,
} from '../../engine/grid.mjs';
import { mulberry32, shuffle, hashSeed } from '../../engine/rng.mjs';

const SQUARE_SPECS = [
  { kind: 'square', rows: 1, cols: 1 },
  { kind: 'square', rows: 2, cols: 3 },
  { kind: 'square', rows: 5, cols: 5 },
  { kind: 'square', rows: 7, cols: 7 },
  { kind: 'square', rows: 10, cols: 15 },
  { kind: 'square', rows: 20, cols: 20 },
];

const HEX_SPECS = [
  { kind: 'hex', radius: 0 },
  { kind: 'hex', radius: 1 },
  { kind: 'hex', radius: 2 },
  { kind: 'hex', radius: 3 },
  { kind: 'hex', radius: 5 },
];

// The two grids of 2026-09-24. The degenerate shapes (one row, one column)
// are where a lattice encoding is most likely to be wrong at the border: an
// oct 1×n has no squares at all, and a cairo board of one row puts every
// tip and every notch on the same two lines.
const RC_SIZES = [[1, 1], [1, 2], [2, 1], [2, 3], [5, 5], [7, 7], [10, 15]];
const OCT_SPECS = RC_SIZES.map(([rows, cols]) => ({ kind: 'oct', rows, cols }));
const CAIRO_SPECS = RC_SIZES.map(([rows, cols]) => ({ kind: 'cairo', rows, cols }));

const ALL_SPECS = [...SQUARE_SPECS, ...HEX_SPECS, ...OCT_SPECS, ...CAIRO_SPECS];

/** A test label for a spec: `square 5x5`, `hex r2`, `oct 5x5`, `cairo 5x5`. */
function labelOf(spec) {
  return spec.kind === 'hex' ? `hex r${spec.radius}` : `${spec.kind} ${spec.rows}x${spec.cols}`;
}

/** The oct pitch, flat to flat across an octagon: 60·(1 + √2) (SPEC §2). */
const OCT_PITCH = 60 * (1 + Math.SQRT2);

/** The cairo edge: 2·140 / (1 + √7), which makes the pentagons equilateral (SPEC §2). */
const CAIRO_SIDE = (2 * 140) / (1 + Math.sqrt(7));

function dist(p, q) {
  return Math.hypot(p.x - q.x, p.y - q.y);
}

/** Distance from point p to the segment ab — clamped, so a far end is a corner. */
function segmentDistance(p, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy)));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

/**
 * Twice the signed area of a face's ring, in screen coordinates (y down).
 * Positive means the ring runs clockwise *on screen*, the way the square
 * grid's top-left, top-right, bottom-right, bottom-left does.
 */
function signedArea2(g, f) {
  const vs = g.faces[f].vertices.map((v) => g.vertices[v]);
  let sum = 0;
  for (let k = 0; k < vs.length; k++) {
    const p = vs[k];
    const q = vs[(k + 1) % vs.length];
    sum += p.x * q.y - q.x * p.y;
  }
  return sum;
}

/** Interior angle at corner k of face f, in degrees. */
function cornerAngle(g, f, k) {
  const vs = g.faces[f].vertices;
  const n = vs.length;
  const p = g.vertices[vs[k]];
  const a = g.vertices[vs[(k + n - 1) % n]];
  const b = g.vertices[vs[(k + 1) % n]];
  const dot = (a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y);
  return (Math.acos(dot / (dist(a, p) * dist(b, p))) * 180) / Math.PI;
}

/** The vertices that lie on a border edge. */
function borderVertices(g) {
  const out = new Set();
  for (const e of g.edges) {
    if (e.faces.length === 1) {
      out.add(e.a);
      out.add(e.b);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shape — SPEC §2
// ---------------------------------------------------------------------------

describe('makeGrid returns the shape SPEC §2 describes', () => {
  for (const spec of ALL_SPECS) {
    const label = labelOf(spec);

    test(`${label}: fields, ids and frozen-ness`, () => {
      const g = makeGrid(spec);
      assert.equal(g.kind, spec.kind);
      assert.deepEqual(g.spec, spec);
      assert.ok(Array.isArray(g.vertices) && g.vertices.length > 0);
      assert.ok(Array.isArray(g.edges) && g.edges.length > 0);
      assert.ok(Array.isArray(g.faces) && g.faces.length > 0);
      assert.equal(g.vertexEdges.length, g.vertices.length);
      assert.ok(g.bounds.w > 0 && g.bounds.h > 0);
      assert.ok(Object.isFrozen(g), 'grid is not frozen');
      assert.ok(Object.isFrozen(g.vertices) && Object.isFrozen(g.edges) && Object.isFrozen(g.faces));
      assert.ok(Object.isFrozen(g.faces[0]) && Object.isFrozen(g.edges[0]));

      for (const v of g.vertices) {
        assert.equal(typeof v.x, 'number');
        assert.equal(typeof v.y, 'number');
        assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y));
      }
      for (const e of g.edges) {
        assert.ok(Number.isInteger(e.a) && e.a >= 0 && e.a < g.vertices.length);
        assert.ok(Number.isInteger(e.b) && e.b >= 0 && e.b < g.vertices.length);
        assert.notEqual(e.a, e.b, 'an edge joined a vertex to itself');
      }
      for (const f of g.faces) {
        assert.equal(typeof f.cx, 'number');
        assert.equal(typeof f.cy, 'number');
        assert.equal(f.edges.length, f.vertices.length);
        assert.equal(f.edges.length, f.neighbours.length);
      }
    });

    test(`${label}: same spec twice gives the same grid`, () => {
      const a = makeGrid(spec);
      const b = makeGrid(spec);
      assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
    });
  }
});

// ---------------------------------------------------------------------------
// Counting — Euler's formula, SPEC §2's own stated check
// ---------------------------------------------------------------------------

describe("Euler's formula V − E + F = 1, counting cells only (SPEC §2)", () => {
  for (const spec of ALL_SPECS) {
    const label = labelOf(spec);
    test(label, () => {
      const g = makeGrid(spec);
      assert.equal(g.vertices.length - g.edges.length + g.faces.length, 1);
    });
  }

  test('square 5x5 is 36 vertices, 60 edges, 25 faces', () => {
    const g = makeGrid({ kind: 'square', rows: 5, cols: 5 });
    assert.equal(g.vertices.length, 36);
    assert.equal(g.edges.length, 60);
    assert.equal(g.faces.length, 25);
  });

  test('square rows x cols counts follow the closed form', () => {
    for (const { rows, cols } of [{ rows: 2, cols: 3 }, { rows: 10, cols: 15 }, { rows: 20, cols: 20 }]) {
      const g = makeGrid({ kind: 'square', rows, cols });
      assert.equal(g.vertices.length, (rows + 1) * (cols + 1));
      assert.equal(g.faces.length, rows * cols);
      assert.equal(g.edges.length, rows * (cols + 1) + cols * (rows + 1));
    }
  });

  test('hex radius r has 3r² + 3r + 1 cells — radius 2 is 19, radius 3 is 37', () => {
    for (const radius of [0, 1, 2, 3, 4, 5, 7]) {
      const g = makeGrid({ kind: 'hex', radius });
      assert.equal(g.faces.length, 3 * radius * radius + 3 * radius + 1, `radius ${radius}`);
    }
    assert.equal(makeGrid({ kind: 'hex', radius: 2 }).faces.length, 19);
    assert.equal(makeGrid({ kind: 'hex', radius: 3 }).faces.length, 37);
  });

  test('hex edge and vertex counts follow from 6F and the border ring', () => {
    for (const radius of [0, 1, 2, 3, 5]) {
      const g = makeGrid({ kind: 'hex', radius });
      const border = g.edges.filter((e) => e.faces.length === 1).length;
      assert.equal(border, 6 * (2 * radius + 1), `radius ${radius} border edges`);
      assert.equal(g.edges.length, (6 * g.faces.length + border) / 2, `radius ${radius} edges`);
    }
  });
});

// ---------------------------------------------------------------------------
// Walking — every incidence agrees with its opposite
// ---------------------------------------------------------------------------

describe('incidences are consistent in both directions', () => {
  for (const spec of ALL_SPECS) {
    const label = labelOf(spec);
    const g = makeGrid(spec);

    test(`${label}: every edge has 1 or 2 distinct faces (SPEC §2)`, () => {
      for (const [i, e] of g.edges.entries()) {
        assert.ok(e.faces.length === 1 || e.faces.length === 2, `edge ${i} has ${e.faces.length} faces`);
        if (e.faces.length === 2) assert.notEqual(e.faces[0], e.faces[1]);
        for (const f of e.faces) assert.ok(f >= 0 && f < g.faces.length);
      }
    });

    test(`${label}: face.edges and edge.faces are mutual`, () => {
      const seen = g.edges.map(() => []);
      for (const [i, f] of g.faces.entries()) {
        for (const e of f.edges) seen[e].push(i);
      }
      for (const [i, e] of g.edges.entries()) {
        assert.deepEqual([...e.faces].sort((p, q) => p - q), seen[i].sort((p, q) => p - q), `edge ${i}`);
      }
    });

    test(`${label}: faces[i].neighbours[k] is the face across faces[i].edges[k] (SPEC §2)`, () => {
      for (const [i, f] of g.faces.entries()) {
        for (let k = 0; k < f.edges.length; k++) {
          const e = g.edges[f.edges[k]];
          const n = f.neighbours[k];
          if (n === null) {
            assert.equal(e.faces.length, 1, `face ${i} edge slot ${k} says border but the edge has 2 faces`);
            assert.equal(e.faces[0], i);
          } else {
            assert.equal(e.faces.length, 2, `face ${i} edge slot ${k} says neighbour ${n} but the edge is a border`);
            assert.deepEqual([...e.faces].sort((p, q) => p - q), [i, n].sort((p, q) => p - q));
            // and the neighbour points back across the same edge
            const back = g.faces[n].neighbours[g.faces[n].edges.indexOf(f.edges[k])];
            assert.equal(back, i, `face ${n} does not name ${i} back across the shared edge`);
          }
        }
      }
    });

    test(`${label}: face.edges[k] joins face.vertices[k] to face.vertices[k+1]`, () => {
      for (const [i, f] of g.faces.entries()) {
        const n = f.vertices.length;
        for (let k = 0; k < n; k++) {
          const e = g.edges[f.edges[k]];
          const want = [f.vertices[k], f.vertices[(k + 1) % n]].sort((p, q) => p - q);
          assert.deepEqual([e.a, e.b].sort((p, q) => p - q), want, `face ${i} slot ${k}`);
        }
        assert.equal(new Set(f.vertices).size, n, `face ${i} repeats a vertex`);
        assert.equal(new Set(f.edges).size, n, `face ${i} repeats an edge`);
      }
    });

    test(`${label}: vertexEdges matches edges, and degrees sum to 2E`, () => {
      let sum = 0;
      for (const [v, list] of g.vertexEdges.entries()) {
        sum += list.length;
        assert.equal(new Set(list).size, list.length, `vertex ${v} repeats an edge`);
        for (const e of list) {
          assert.ok(g.edges[e].a === v || g.edges[e].b === v, `vertex ${v} claims edge ${e}`);
        }
      }
      assert.equal(sum, 2 * g.edges.length);
      for (const [i, e] of g.edges.entries()) {
        assert.ok(g.vertexEdges[e.a].includes(i), `edge ${i} missing from vertex ${e.a}`);
        assert.ok(g.vertexEdges[e.b].includes(i), `edge ${i} missing from vertex ${e.b}`);
      }
    });

    test(`${label}: vertex degrees are in range (SPEC §2: 2–3 on hex and oct, 2–4 on square and cairo)`, () => {
      const hi = { square: 4, hex: 3, oct: 3, cairo: 4 }[spec.kind];
      for (const [v, list] of g.vertexEdges.entries()) {
        assert.ok(list.length >= 2 && list.length <= hi, `vertex ${v} has degree ${list.length}`);
      }
    });

    test(`${label}: no two edges share the same vertex pair`, () => {
      const keys = new Set();
      for (const e of g.edges) {
        const key = e.a < e.b ? `${e.a}-${e.b}` : `${e.b}-${e.a}`;
        assert.equal(keys.has(key), false, `duplicate edge ${key}`);
        keys.add(key);
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Geometry — dedup, world units, bounds
// ---------------------------------------------------------------------------

describe('geometry: dedup, world units and bounds', () => {
  for (const spec of ALL_SPECS) {
    const label = labelOf(spec);
    const g = makeGrid(spec);

    // Vertex dedup is the T-junction case for a grid: four cells meeting at a
    // point must name ONE vertex, or the loop walk finds two stubs instead of
    // a crossing. Two vertices closer than a third of a cell would be that
    // bug. The shortest real distance is one edge: 100 on square, 58 on hex,
    // 60 on oct and 76.8 on cairo, all well clear of pitch / 3.
    test(`${label}: vertices are deduped — none closer than a third of a cell`, () => {
      const pitch = g.pitch;
      let min = Infinity;
      for (let i = 0; i < g.vertices.length; i++) {
        for (let j = i + 1; j < g.vertices.length; j++) {
          min = Math.min(min, dist(g.vertices[i], g.vertices[j]));
        }
      }
      assert.ok(min > pitch / 3, `two vertices only ${min.toFixed(6)} apart`);
    });

    test(`${label}: bounds hold every vertex with a ${MARGIN} margin (SPEC §2)`, () => {
      const xs = g.vertices.map((v) => v.x);
      const ys = g.vertices.map((v) => v.y);
      assert.ok(Math.abs(Math.min(...xs) - MARGIN) < 1e-9, `left margin ${Math.min(...xs)}`);
      assert.ok(Math.abs(Math.min(...ys) - MARGIN) < 1e-9, `top margin ${Math.min(...ys)}`);
      assert.ok(Math.abs(g.bounds.w - (Math.max(...xs) + MARGIN)) < 1e-9);
      assert.ok(Math.abs(g.bounds.h - (Math.max(...ys) + MARGIN)) < 1e-9);
    });

    test(`${label}: every face centre is the mean of its vertices`, () => {
      for (const [i, f] of g.faces.entries()) {
        const vs = f.vertices.map((v) => g.vertices[v]);
        const mx = vs.reduce((s, v) => s + v.x, 0) / vs.length;
        const my = vs.reduce((s, v) => s + v.y, 0) / vs.length;
        assert.ok(Math.abs(mx - f.cx) < 1e-9 && Math.abs(my - f.cy) < 1e-9, `face ${i}`);
      }
    });
  }

  test('a square cell is 100 wide and its edges are 100 long', () => {
    const g = makeGrid({ kind: 'square', rows: 3, cols: 4 });
    assert.equal(SQUARE_CELL, 100);
    for (const e of g.edges) {
      assert.ok(Math.abs(dist(g.vertices[e.a], g.vertices[e.b]) - 100) < 1e-9);
    }
    assert.equal(g.bounds.w, 4 * 100 + 2 * MARGIN);
    assert.equal(g.bounds.h, 3 * 100 + 2 * MARGIN);
    // row-major faces, centres on the half-cell
    assert.deepEqual({ cx: g.faces[0].cx, cy: g.faces[0].cy }, { cx: MARGIN + 50, cy: MARGIN + 50 });
    assert.deepEqual({ cx: g.faces[4].cx, cy: g.faces[4].cy }, { cx: MARGIN + 50, cy: MARGIN + 150 });
  });

  test('a hexagon has circumradius 58, side 58, and is pointy-top', () => {
    assert.equal(HEX_CIRCUMRADIUS, 58);
    const g = makeGrid({ kind: 'hex', radius: 2 });
    for (const [i, f] of g.faces.entries()) {
      for (const v of f.vertices) {
        assert.ok(Math.abs(dist(g.vertices[v], { x: f.cx, y: f.cy }) - 58) < 1e-9, `face ${i} corner`);
      }
    }
    for (const e of g.edges) {
      assert.ok(Math.abs(dist(g.vertices[e.a], g.vertices[e.b]) - 58) < 1e-9);
    }
    // Pointy-top: each cell has exactly one corner straight above its centre
    // and one straight below, and none level with it.
    const f = g.faces[0];
    const dys = f.vertices.map((v) => g.vertices[v].y - f.cy).sort((a, b) => a - b);
    assert.ok(Math.abs(dys[0] + 58) < 1e-9, 'no corner directly above the centre');
    assert.ok(Math.abs(dys[5] - 58) < 1e-9, 'no corner directly below the centre');
    assert.ok(dys.slice(1, 5).every((d) => Math.abs(d - 29) < 1e-9 || Math.abs(d + 29) < 1e-9));
    // ... and the cell pitch is the hexagon width, √3·58 ≈ 100.46
    const east = g.faces.find((q) => q.q === 1 && q.r === 0);
    const home = g.faces.find((q) => q.q === 0 && q.r === 0);
    assert.ok(Math.abs(east.cx - home.cx - Math.sqrt(3) * 58) < 1e-9, 'wrong horizontal pitch');
    assert.ok(Math.abs(east.cy - home.cy) < 1e-9, 'the east neighbour is not level');
  });

  test('hex cells are laid out in axial coordinates, q/r on the face', () => {
    const g = makeGrid({ kind: 'hex', radius: 1 });
    assert.equal(g.faces.length, 7);
    const home = g.faces.filter((f) => f.q === 0 && f.r === 0);
    assert.equal(home.length, 1, 'exactly one cell at the origin');
    for (const f of g.faces) {
      assert.ok(Math.max(Math.abs(f.q), Math.abs(f.r), Math.abs(f.q + f.r)) <= 1);
    }
    // the origin cell sits at the centre of the board
    assert.ok(Math.abs(home[0].cx - g.bounds.w / 2) < 1e-9);
    assert.ok(Math.abs(home[0].cy - g.bounds.h / 2) < 1e-9);
  });
});

// ---------------------------------------------------------------------------
// Every face, every grid: orientation, order, inradius, pitch — SPEC §2
// ---------------------------------------------------------------------------

describe('faces: ring orientation, order and inradius (SPEC §2)', () => {
  for (const spec of ALL_SPECS) {
    const label = labelOf(spec);
    const g = makeGrid(spec);

    test(`${label}: every ring runs clockwise on screen, like the square grid's`, () => {
      for (let f = 0; f < g.faces.length; f++) {
        assert.ok(signedArea2(g, f) > 0, `face ${f} runs anticlockwise on screen`);
      }
    });

    test(`${label}: inradius is the distance from (cx, cy) to the nearest of the face's own edges`, () => {
      for (const [i, f] of g.faces.entries()) {
        const c = { x: f.cx, y: f.cy };
        let want = Infinity;
        for (const e of f.edges) {
          want = Math.min(want, segmentDistance(c, g.vertices[g.edges[e].a], g.vertices[g.edges[e].b]));
        }
        assert.equal(typeof f.inradius, 'number', `face ${i} has no inradius`);
        assert.ok(Math.abs(f.inradius - want) < 1e-9, `face ${i}: inradius ${f.inradius}, nearest edge ${want}`);
      }
    });

    if (spec.kind === 'square') {
      test(`${label}: faces are row-major`, () => {
        for (const [i, f] of g.faces.entries()) {
          assert.equal(f.row * spec.cols + f.col, i, `face ${i} is row ${f.row} col ${f.col}`);
        }
      });
    } else {
      test(`${label}: faces run top to bottom, then left to right`, () => {
        for (let i = 1; i < g.faces.length; i++) {
          const p = g.faces[i - 1];
          const q = g.faces[i];
          const sameRow = Math.abs(q.cy - p.cy) < 1e-6;
          assert.ok(
            (!sameRow && q.cy > p.cy) || (sameRow && q.cx > p.cx + 1e-6),
            `face ${i} (${q.cx.toFixed(2)}, ${q.cy.toFixed(2)}) comes after (${p.cx.toFixed(2)}, ${p.cy.toFixed(2)})`,
          );
        }
      });
    }
  }

  test('inradius on the four grids: square 50, hex 58·√3/2, oct square 30, octagon 30·(1 + √2)', () => {
    const near = (a, b) => Math.abs(a - b) < 1e-9;
    for (const f of makeGrid({ kind: 'square', rows: 3, cols: 4 }).faces) assert.ok(near(f.inradius, 50));
    for (const f of makeGrid({ kind: 'hex', radius: 2 }).faces) assert.ok(near(f.inradius, (58 * Math.sqrt(3)) / 2));
    const oct = makeGrid({ kind: 'oct', rows: 3, cols: 4 });
    for (const f of oct.faces) {
      const want = f.shape === 'square' ? 30 : 30 * (1 + Math.SQRT2);
      assert.ok(near(f.inradius, want), `${f.shape} inradius ${f.inradius}, want ${want}`);
    }
    // 72.43: a square is a third the size of its octagon, which is why the UI
    // sizes by inradius rather than by pitch (SPEC §2).
    assert.ok(Math.abs(30 * (1 + Math.SQRT2) - 72.43) < 0.01);
  });

  test('grid.pitch: square 100, hex 116, oct 60·(1 + √2), cairo 140', () => {
    assert.equal(makeGrid({ kind: 'square', rows: 2, cols: 2 }).pitch, 100);
    assert.equal(makeGrid({ kind: 'hex', radius: 1 }).pitch, 116);
    assert.ok(Math.abs(makeGrid({ kind: 'oct', rows: 2, cols: 2 }).pitch - OCT_PITCH) < 1e-12);
    assert.equal(makeGrid({ kind: 'cairo', rows: 2, cols: 2 }).pitch, 140);
    assert.equal(SQUARE_CELL, 100);
    assert.equal(OCT_SIDE, 60);
    assert.equal(CAIRO_PITCH, 140);
  });
});

// ---------------------------------------------------------------------------
// faceCount and maxFaceEdges — SPEC §2
// ---------------------------------------------------------------------------

describe('faceCount: the closed-form cell count, with nothing built (SPEC §2)', () => {
  for (const spec of ALL_SPECS) {
    test(`${labelOf(spec)}: faceCount matches faces.length`, () => {
      assert.equal(faceCount(spec), makeGrid(spec).faces.length);
    });
  }

  test('the forms: rc, 3r² + 3r + 1, rc + (r−1)(c−1), 2rc', () => {
    assert.equal(faceCount({ kind: 'square', rows: 7, cols: 9 }), 63);
    assert.equal(faceCount({ kind: 'hex', radius: 3 }), 37);
    assert.equal(faceCount({ kind: 'oct', rows: 5, cols: 5 }), 41);
    assert.equal(faceCount({ kind: 'oct', rows: 5, cols: 6 }), 50);
    assert.equal(faceCount({ kind: 'oct', rows: 15, cols: 15 }), 421);
    assert.equal(faceCount({ kind: 'cairo', rows: 5, cols: 5 }), 50);
    assert.equal(faceCount({ kind: 'cairo', rows: 15, cols: 15 }), 450);
  });

  test('SPEC §5.1 gate sizes: oct 5×6 is the first to reach 49 cells, cairo 5×5 already does', () => {
    assert.ok(faceCount({ kind: 'oct', rows: 5, cols: 5 }) < 49);
    assert.ok(faceCount({ kind: 'oct', rows: 5, cols: 6 }) >= 49);
    assert.ok(faceCount({ kind: 'cairo', rows: 5, cols: 5 }) >= 49);
    assert.ok(faceCount({ kind: 'cairo', rows: 4, cols: 6 }) < 49);
  });

  test('it validates exactly as makeGrid does', () => {
    for (const bad of [
      null, { kind: 'triangle', rows: 3, cols: 3 }, { kind: 'square', rows: 0, cols: 3 },
      { kind: 'hex', radius: -1 }, { kind: 'oct', rows: 3 }, { kind: 'oct', rows: 0, cols: 2 },
      { kind: 'cairo', rows: 2.5, cols: 2 }, { kind: 'cairo', cols: 2 },
    ]) {
      assert.throws(() => faceCount(bad), Error, JSON.stringify(bad));
      assert.throws(() => makeGrid(bad), Error, JSON.stringify(bad));
    }
    assert.throws(() => faceCount({ kind: 'oct', rows: 3 }), /rows|cols/i);
    assert.throws(() => faceCount({ kind: 'blob' }), /kind/i);
  });
});

describe('maxFaceEdges: the most-sided cell of the grid (SPEC §2)', () => {
  test('square 4, hex 6, oct 8, cairo 5 — whatever the size', () => {
    for (const [spec, want] of [
      [{ kind: 'square', rows: 1, cols: 1 }, 4], [{ kind: 'square', rows: 7, cols: 7 }, 4],
      [{ kind: 'hex', radius: 0 }, 6], [{ kind: 'hex', radius: 3 }, 6],
      [{ kind: 'oct', rows: 1, cols: 1 }, 8], [{ kind: 'oct', rows: 5, cols: 5 }, 8],
      [{ kind: 'cairo', rows: 1, cols: 1 }, 5], [{ kind: 'cairo', rows: 5, cols: 5 }, 5],
    ]) {
      const g = makeGrid(spec);
      assert.equal(maxFaceEdges(g), want, labelOf(spec));
      assert.equal(maxFaceEdges(g), Math.max(...g.faces.map((f) => f.edges.length)));
    }
  });

  test('cellEdges is gone — it assumed one edge count per grid', () => {
    assert.equal('cellEdges' in gridModule, false);
  });
});

// ---------------------------------------------------------------------------
// oct — octagons and squares, the 4.8.8 tiling (SPEC §2)
// ---------------------------------------------------------------------------

describe('oct: octagons with a square in every gap (SPEC §2)', () => {
  test('every edge is OCT_SIDE = 60 long', () => {
    for (const spec of OCT_SPECS) {
      const g = makeGrid(spec);
      for (const [i, e] of g.edges.entries()) {
        const len = dist(g.vertices[e.a], g.vertices[e.b]);
        assert.ok(Math.abs(len - 60) < 1e-6, `${labelOf(spec)} edge ${i} is ${len}`);
      }
    }
  });

  test('rows × cols octagons and (rows − 1)(cols − 1) squares, each named once by shape, row and col', () => {
    for (const spec of OCT_SPECS) {
      const g = makeGrid(spec);
      const { rows, cols } = spec;
      const seen = new Set();
      for (const f of g.faces) {
        assert.ok(f.shape === 'octagon' || f.shape === 'square', `shape ${f.shape}`);
        assert.equal(f.edges.length, f.shape === 'octagon' ? 8 : 4);
        const rMax = f.shape === 'octagon' ? rows : rows - 1;
        const cMax = f.shape === 'octagon' ? cols : cols - 1;
        assert.ok(Number.isInteger(f.row) && f.row >= 0 && f.row < rMax, `${f.shape} row ${f.row}`);
        assert.ok(Number.isInteger(f.col) && f.col >= 0 && f.col < cMax, `${f.shape} col ${f.col}`);
        const key = `${f.shape}:${f.row}:${f.col}`;
        assert.equal(seen.has(key), false, `two faces are ${key}`);
        seen.add(key);
      }
      assert.equal(g.faces.filter((f) => f.shape === 'octagon').length, rows * cols);
      assert.equal(g.faces.filter((f) => f.shape === 'square').length, (rows - 1) * (cols - 1));
    }
  });

  test('octagon (row, col) sits at (col·pitch, row·pitch), a square on the half step, both shifted by the margin', () => {
    const g = makeGrid({ kind: 'oct', rows: 3, cols: 4 });
    // The leftmost corners are an octagon's (−72.4, ±30), so the shift is
    // MARGIN + pitch/2 on both axes.
    const o = MARGIN + OCT_PITCH / 2;
    for (const f of g.faces) {
      const half = f.shape === 'square' ? 0.5 : 0;
      assert.ok(Math.abs(f.cx - (o + (f.col + half) * OCT_PITCH)) < 1e-9, `${f.shape} ${f.row},${f.col} cx`);
      assert.ok(Math.abs(f.cy - (o + (f.row + half) * OCT_PITCH)) < 1e-9, `${f.shape} ${f.row},${f.col} cy`);
    }
    assert.ok(Math.abs(g.bounds.w - (4 * OCT_PITCH + 2 * MARGIN)) < 1e-9);
    assert.ok(Math.abs(g.bounds.h - (3 * OCT_PITCH + 2 * MARGIN)) < 1e-9);
  });

  test('an octagon has corners (±30, ±72.4) and (±72.4, ±30); a square is a diamond, (0, ±42.4) and (±42.4, 0)', () => {
    const g = makeGrid({ kind: 'oct', rows: 3, cols: 3 });
    const a = 30 * (1 + Math.SQRT2);
    const d = 60 / Math.SQRT2;
    const octagon = [[-30, -a], [30, -a], [a, -30], [a, 30], [30, a], [-30, a], [-a, 30], [-a, -30]];
    const diamond = [[0, -d], [d, 0], [0, d], [-d, 0]];
    const key = ([x, y]) => `${x.toFixed(6)},${y.toFixed(6)}`;
    for (const f of g.faces) {
      const want = new Set((f.shape === 'square' ? diamond : octagon).map(key));
      const got = new Set(f.vertices.map((v) => key([g.vertices[v].x - f.cx, g.vertices[v].y - f.cy])));
      assert.deepEqual(got, want, `${f.shape} ${f.row},${f.col}`);
    }
  });

  test('a flat edge joins two octagons, a diagonal one an octagon and a square; squares never touch the border', () => {
    for (const spec of OCT_SPECS) {
      const g = makeGrid(spec);
      for (const [i, f] of g.faces.entries()) {
        for (let k = 0; k < f.edges.length; k++) {
          const e = g.edges[f.edges[k]];
          const p = g.vertices[e.a];
          const q = g.vertices[e.b];
          const flat = Math.abs(p.x - q.x) < 1e-9 || Math.abs(p.y - q.y) < 1e-9;
          const n = f.neighbours[k];
          if (f.shape === 'square') {
            assert.equal(flat, false, `square ${i} has a flat edge`);
            assert.notEqual(n, null, `square ${i} is on the border`);
            assert.equal(g.faces[n].shape, 'octagon');
          } else if (n !== null) {
            assert.equal(g.faces[n].shape, flat ? 'octagon' : 'square', `octagon ${i} slot ${k}`);
          }
        }
      }
    }
  });

  test('counts: F = rc + (r−1)(c−1), E = 6rc + r + c, V = 4rc + 2r + 2c', () => {
    for (let r = 1; r <= 6; r++) {
      for (let c = 1; c <= 6; c++) {
        const g = makeGrid({ kind: 'oct', rows: r, cols: c });
        const at = `oct ${r}x${c}`;
        assert.equal(g.faces.length, r * c + (r - 1) * (c - 1), `${at} F`);
        assert.equal(g.edges.length, 6 * r * c + r + c, `${at} E`);
        assert.equal(g.vertices.length, 4 * r * c + 2 * r + 2 * c, `${at} V`);
      }
    }
    // by hand: one octagon is 8/8/1; two side by side share one edge and its
    // two ends, 14/15/2; a 2×2 adds the square in the middle, whose four
    // edges are all octagon diagonals already, 24/28/5.
    for (const [r, c, V, E, F] of [[1, 1, 8, 8, 1], [1, 2, 14, 15, 2], [2, 2, 24, 28, 5]]) {
      const g = makeGrid({ kind: 'oct', rows: r, cols: c });
      assert.deepEqual([g.vertices.length, g.edges.length, g.faces.length], [V, E, F], `oct ${r}x${c}`);
    }
  });

  test('every vertex has degree 3 inside, 2 or 3 on the border', () => {
    for (const spec of OCT_SPECS) {
      const g = makeGrid(spec);
      const border = borderVertices(g);
      for (const [v, list] of g.vertexEdges.entries()) {
        if (border.has(v)) assert.ok(list.length === 2 || list.length === 3, `${labelOf(spec)} border vertex ${v}: ${list.length}`);
        else assert.equal(list.length, 3, `${labelOf(spec)} inner vertex ${v}`);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// cairo — equilateral Cairo pentagons, the basketweave (SPEC §2)
// ---------------------------------------------------------------------------

describe('cairo: two equilateral pentagons to a lattice cell (SPEC §2)', () => {
  test('140 = s·(1 + √7)/2, so the dumbbell ends are s from their lattice vertices', () => {
    assert.ok(Math.abs((CAIRO_SIDE * (1 + Math.sqrt(7))) / 2 - CAIRO_PITCH) < 1e-12);
    assert.ok(Math.abs(CAIRO_SIDE - 76.8) < 0.01);
    // (70 − s/2)² + 70² = s²: the end at (70 − s/2, 70) is s from (0, 0)
    assert.ok(Math.abs(Math.hypot(70 - CAIRO_SIDE / 2, 70) - CAIRO_SIDE) < 1e-9);
  });

  test('every edge is 2·140/(1 + √7) long, within 1e-6', () => {
    for (const spec of CAIRO_SPECS) {
      const g = makeGrid(spec);
      for (const [i, e] of g.edges.entries()) {
        const len = dist(g.vertices[e.a], g.vertices[e.b]);
        assert.ok(Math.abs(len - CAIRO_SIDE) < 1e-6, `${labelOf(spec)} edge ${i} is ${len}`);
      }
    }
  });

  test('2·rows·cols pentagons, each (row, col, half) exactly once', () => {
    for (const spec of CAIRO_SPECS) {
      const g = makeGrid(spec);
      assert.equal(g.faces.length, 2 * spec.rows * spec.cols);
      const seen = new Set();
      for (const f of g.faces) {
        assert.equal(f.edges.length, 5);
        assert.ok(f.half === 0 || f.half === 1, `half ${f.half}`);
        assert.ok(Number.isInteger(f.row) && f.row >= 0 && f.row < spec.rows);
        assert.ok(Number.isInteger(f.col) && f.col >= 0 && f.col < spec.cols);
        const key = `${f.row}:${f.col}:${f.half}`;
        assert.equal(seen.has(key), false, `two faces are ${key}`);
        seen.add(key);
      }
    }
  });

  // Counted by hand, then checked against Euler. 1×1: four lattice corners,
  // the dumbbell's two ends and a tip above and below — V 8; two pentagons
  // sharing the dumbbell — E 5 + 5 − 1 = 9. 1×2: six lattice vertices, four
  // dumbbell ends, three tips (top and bottom of the even cell, right of the
  // odd one) — V 13; four pentagons, 20 slots, four edges shared (two
  // dumbbells and the even cell's right-hand pair) — E 16. 2×2: nine lattice
  // vertices, eight ends, four tips — V 21; E = V + F − 1 = 28.
  test('by hand: 1×1 is V 8 E 9 F 2, 1×2 V 13 E 16 F 4, 2×1 V 13 E 16 F 4, 2×2 V 21 E 28 F 8', () => {
    for (const [r, c, V, E, F] of [
      [1, 1, 8, 9, 2], [1, 2, 13, 16, 4], [2, 1, 13, 16, 4], [2, 2, 21, 28, 8],
    ]) {
      const g = makeGrid({ kind: 'cairo', rows: r, cols: c });
      assert.deepEqual([g.vertices.length, g.edges.length, g.faces.length], [V, E, F], `cairo ${r}x${c}`);
      assert.equal(V - E + F, 1, `cairo ${r}x${c}: the hand count breaks Euler`);
    }
  });

  // Every border lattice cell puts either a tip or a notch on each of its
  // border sides, and either way that is two border edges: 4(r + c) border
  // edges, so E = (5F + 4(r + c))/2 = 5rc + 2r + 2c, and Euler gives V.
  test('closed form: E = 5rc + 2r + 2c, V = 3rc + 2r + 2c + 1, border edges 4(r + c)', () => {
    for (let r = 1; r <= 6; r++) {
      for (let c = 1; c <= 6; c++) {
        const g = makeGrid({ kind: 'cairo', rows: r, cols: c });
        const at = `cairo ${r}x${c}`;
        assert.equal(g.faces.length, 2 * r * c, `${at} F`);
        assert.equal(g.edges.length, 5 * r * c + 2 * r + 2 * c, `${at} E`);
        assert.equal(g.vertices.length, 3 * r * c + 2 * r + 2 * c + 1, `${at} V`);
        assert.equal(g.edges.filter((e) => e.faces.length === 1).length, 4 * (r + c), `${at} border`);
      }
    }
  });

  test('every pentagon has angles 90, 114.3, 131.4, 114.3, 90, and its two right angles are not adjacent', () => {
    for (const spec of CAIRO_SPECS) {
      const g = makeGrid(spec);
      for (let f = 0; f < g.faces.length; f++) {
        const angles = [0, 1, 2, 3, 4].map((k) => cornerAngle(g, f, k));
        const sorted = [...angles].sort((a, b) => a - b);
        const want = [90, 90, 114.3, 114.3, 131.4];
        for (let k = 0; k < 5; k++) {
          assert.ok(Math.abs(sorted[k] - want[k]) < 0.05, `${labelOf(spec)} face ${f}: angles ${angles.map((a) => a.toFixed(2))}`);
        }
        const right = angles.map((a) => Math.abs(a - 90) < 1e-6);
        for (let k = 0; k < 5; k++) {
          assert.ok(!(right[k] && right[(k + 1) % 5]), `${labelOf(spec)} face ${f}: adjacent right angles`);
        }
      }
    }
  });

  test('the degree-4 vertices lie on a 140 lattice, and their four edges meet at right angles', () => {
    for (const spec of CAIRO_SPECS) {
      const g = makeGrid(spec);
      const four = g.vertexEdges.map((l, v) => (l.length === 4 ? v : -1)).filter((v) => v >= 0);
      const interior = Math.max(0, spec.rows - 1) * Math.max(0, spec.cols - 1);
      assert.equal(four.length, interior, `${labelOf(spec)}: one degree-4 vertex per interior lattice point`);
      if (four.length === 0) continue;
      const o = g.vertices[four[0]];
      for (const v of four) {
        const p = g.vertices[v];
        for (const d of [(p.x - o.x) / 140, (p.y - o.y) / 140]) {
          assert.ok(Math.abs(d - Math.round(d)) < 1e-9, `${labelOf(spec)} vertex ${v} is off the lattice`);
        }
        const dirs = g.vertexEdges[v].map((e) => {
          const q = g.vertices[g.edges[e].a === v ? g.edges[e].b : g.edges[e].a];
          return Math.atan2(q.y - p.y, q.x - p.x);
        }).sort((a, b) => a - b);
        for (let k = 0; k < 4; k++) {
          const gap = k < 3 ? dirs[k + 1] - dirs[k] : dirs[0] + 2 * Math.PI - dirs[3];
          assert.ok(Math.abs(gap - Math.PI / 2) < 1e-9, `${labelOf(spec)} vertex ${v}: a gap of ${(gap * 180 / Math.PI).toFixed(4)}°`);
        }
      }
    }
  });

  test('the dumbbell: the two halves of a cell share one edge, along x in an even cell and y in an odd one', () => {
    for (const spec of CAIRO_SPECS) {
      const g = makeGrid(spec);
      const byKey = new Map(g.faces.map((f, i) => [`${f.row}:${f.col}:${f.half}`, i]));
      let origin = null;
      for (let row = 0; row < spec.rows; row++) {
        for (let col = 0; col < spec.cols; col++) {
          const a = byKey.get(`${row}:${col}:0`);
          const b = byKey.get(`${row}:${col}:1`);
          const shared = g.faces[a].edges.filter((e) => g.faces[b].edges.includes(e));
          assert.equal(shared.length, 1, `cell ${row},${col}: the halves share ${shared.length} edges`);
          const e = g.edges[shared[0]];
          const p = g.vertices[e.a];
          const q = g.vertices[e.b];
          const even = (row + col) % 2 === 0;
          if (even) {
            assert.ok(Math.abs(p.y - q.y) < 1e-9, `even cell ${row},${col}: the dumbbell is not along x`);
            assert.ok(g.faces[a].cy < g.faces[b].cy, `even cell ${row},${col}: half 0 is not the top one`);
          } else {
            assert.ok(Math.abs(p.x - q.x) < 1e-9, `odd cell ${row},${col}: the dumbbell is not along y`);
            assert.ok(g.faces[a].cx < g.faces[b].cx, `odd cell ${row},${col}: half 0 is not the left one`);
          }
          // lattice cells are 140 apart: dumbbell midpoints step by the pitch
          const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
          if (!origin) origin = mid;
          assert.ok(Math.abs(mid.x - origin.x - 140 * col) < 1e-9, `cell ${row},${col} x`);
          assert.ok(Math.abs(mid.y - origin.y - 140 * row) < 1e-9, `cell ${row},${col} y`);
        }
      }
    }
  });

  test('degrees: 4 at inner lattice vertices, 3 at every dumbbell end, 2–3 elsewhere on the border', () => {
    for (const spec of CAIRO_SPECS) {
      const g = makeGrid(spec);
      const border = borderVertices(g);
      for (const [v, list] of g.vertexEdges.entries()) {
        const d = list.length;
        if (border.has(v)) assert.ok(d >= 2 && d <= 3, `${labelOf(spec)} border vertex ${v}: ${d}`);
        else assert.ok(d === 3 || d === 4, `${labelOf(spec)} inner vertex ${v}: ${d}`);
      }
    }
  });

  // The mean of a pentagon's corners sits (70 + s/2)/5 from its lattice
  // side, so (280 − s/2)/5 ≈ 48.3 from its dumbbell — which is its nearest
  // edge, by a hair (the slanted edges are ≈ 48.6 away).
  test('inradius is (280 − s/2)/5 ≈ 48.3 on every pentagon, so the oct square (30) stays the smallest cell anywhere', () => {
    const g = makeGrid({ kind: 'cairo', rows: 4, cols: 5 });
    const want = (280 - CAIRO_SIDE / 2) / 5;
    for (const f of g.faces) assert.ok(Math.abs(f.inradius - want) < 1e-9, `inradius ${f.inradius}`);
    assert.ok(want > 30);
  });
});

// ---------------------------------------------------------------------------
// Washes — DESIGN.md "Washes": no two neighbouring cells share a hue
// ---------------------------------------------------------------------------

describe('washes on oct and cairo (SPEC §2, DESIGN.md "Washes")', () => {
  const noEqualNeighbours = (g, at) => {
    for (const [i, f] of g.faces.entries()) {
      assert.ok(Number.isInteger(f.wash) && f.wash >= 0 && f.wash <= 3, `${at} face ${i} wash ${f.wash}`);
      for (const n of f.neighbours) {
        if (n !== null) assert.notEqual(g.faces[n].wash, f.wash, `${at}: faces ${i} and ${n} share wash ${f.wash}`);
      }
    }
  };

  test('oct: (row·3 + col·5 + 2·[square]) mod 4', () => {
    const g = makeGrid({ kind: 'oct', rows: 6, cols: 7 });
    for (const f of g.faces) {
      assert.equal(f.wash, (f.row * 3 + f.col * 5 + (f.shape === 'square' ? 2 : 0)) % 4);
    }
  });

  test('cairo: (row·3 + col·5 + 2·half) mod 4 — the square grid\'s mottle, halves apart', () => {
    const g = makeGrid({ kind: 'cairo', rows: 6, cols: 7 });
    for (const f of g.faces) {
      assert.equal(f.wash, (f.row * 3 + f.col * 5 + 2 * f.half) % 4);
    }
  });

  test('no two neighbours share a wash, on every oct and cairo board from 1×1 to 15×15', () => {
    for (let r = 1; r <= 15; r++) {
      for (let c = 1; c <= 15; c++) {
        noEqualNeighbours(makeGrid({ kind: 'oct', rows: r, cols: c }), `oct ${r}x${c}`);
        noEqualNeighbours(makeGrid({ kind: 'cairo', rows: r, cols: c }), `cairo ${r}x${c}`);
      }
    }
  });

  test('square and hex carry no wash — ui.js computes theirs from row/col and q/r', () => {
    for (const f of makeGrid({ kind: 'square', rows: 2, cols: 2 }).faces) assert.equal('wash' in f, false);
    for (const f of makeGrid({ kind: 'hex', radius: 1 }).faces) assert.equal('wash' in f, false);
  });
});

// ---------------------------------------------------------------------------
// Bad specs
// ---------------------------------------------------------------------------

describe('makeGrid rejects what it cannot build', () => {
  test('unknown kinds and missing sizes throw', () => {
    assert.throws(() => makeGrid({ kind: 'triangle', rows: 3, cols: 3 }), /kind/i);
    assert.throws(() => makeGrid({ kind: 'square', rows: 0, cols: 3 }), /rows|cols/i);
    assert.throws(() => makeGrid({ kind: 'square', rows: 3 }), /rows|cols/i);
    assert.throws(() => makeGrid({ kind: 'square', rows: 3.5, cols: 3 }), /rows|cols/i);
    assert.throws(() => makeGrid({ kind: 'hex', radius: -1 }), /radius/i);
    assert.throws(() => makeGrid({ kind: 'hex' }), /radius/i);
    assert.throws(() => makeGrid(null), /spec/i);
  });

  test('oct and cairo want integer rows and cols of at least 1', () => {
    for (const kind of ['oct', 'cairo']) {
      assert.throws(() => makeGrid({ kind, rows: 0, cols: 3 }), /rows|cols/i, kind);
      assert.throws(() => makeGrid({ kind, rows: 3 }), /rows|cols/i, kind);
      assert.throws(() => makeGrid({ kind, rows: 3, cols: 2.5 }), /rows|cols/i, kind);
      assert.throws(() => makeGrid({ kind, rows: -1, cols: 3 }), /rows|cols/i, kind);
      assert.throws(() => makeGrid({ kind, radius: 3 }), /rows|cols/i, kind);
      assert.doesNotThrow(() => makeGrid({ kind, rows: 3, cols: 3 }), `${kind} 3×3 should build`);
    }
  });
});

// ---------------------------------------------------------------------------
// The seeded RNG — CLAUDE.md: mulberry32 only, never Math.random
// ---------------------------------------------------------------------------

describe('src/rng.js', () => {
  test('mulberry32 is deterministic, in [0,1), and seed-sensitive', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const c = mulberry32(43);
    const from = (r) => Array.from({ length: 8 }, () => r());
    const xa = from(a);
    assert.deepEqual(xa, from(b));
    assert.notDeepEqual(xa, from(c));
    for (const x of xa) assert.ok(x >= 0 && x < 1, `${x} out of range`);
  });

  test('mulberry32 spreads across the unit interval', () => {
    const r = mulberry32(7);
    const buckets = new Array(10).fill(0);
    for (let i = 0; i < 10000; i++) buckets[Math.floor(r() * 10)]++;
    for (const [i, n] of buckets.entries()) assert.ok(n > 800 && n < 1200, `bucket ${i} had ${n}`);
  });

  test('shuffle is a seeded permutation — same seed, same order', () => {
    const items = () => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const one = shuffle(items(), mulberry32(3));
    const two = shuffle(items(), mulberry32(3));
    const three = shuffle(items(), mulberry32(4));
    assert.deepEqual(one, two);
    assert.notDeepEqual(one, three);
    assert.deepEqual([...one].sort((a, b) => a - b), items(), 'shuffle lost or duplicated an item');
    assert.equal(one.length, 10);
  });

  test('shuffle actually moves things', () => {
    const sorted = Array.from({ length: 50 }, (_, i) => i);
    const out = shuffle([...sorted], mulberry32(11));
    assert.notDeepEqual(out, sorted);
  });

  test('hashSeed keeps adjacent labels far apart', () => {
    assert.equal(hashSeed('loop:1'), hashSeed('loop:1'));
    assert.notEqual(hashSeed('loop:1'), hashSeed('loop:2'));
    assert.ok(hashSeed('loop:1') >= 0 && Number.isInteger(hashSeed('loop:1')));
  });
});
