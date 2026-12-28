// logic/view.mjs: where a pointer lands and what the board is told to draw.

import { test } from "node:test"
import assert from "node:assert/strict"
import { makeGrid } from "../engine/grid.mjs"
import { newState, setEdge, setPaint, isSolved, LINE, CROSS, INSIDE, OUTSIDE } from "../engine/engine.mjs"
import { generate } from "../engine/generator.mjs"
import * as Session from "../logic/session.mjs"
import * as View from "../logic/view.mjs"

const grid = makeGrid({ kind: "square", rows: 5, cols: 7 })
const face = (r, c) => r * 7 + c
const centre = (r, c) => ({ x: View.MARGIN + (c + 0.5) * View.CELL, y: View.MARGIN + (r + 0.5) * View.CELL })

test("the layout knows which side of a cell each edge is on", () => {
  for (let f = 0; f < grid.faces.length; f++) {
    const [n, e, s, w] = View.layout(grid).dirs[f]
    assert.deepEqual([n, e, s, w].slice().sort((a, b) => a - b), grid.faces[f].edges.slice().sort((a, b) => a - b))
    const c = grid.faces[f]
    assert.ok(View.edgeMid(grid, n).y < c.cy && View.edgeMid(grid, s).y > c.cy)
    assert.ok(View.edgeMid(grid, e).x > c.cx && View.edgeMid(grid, w).x < c.cx)
  }
  // Neighbours share the side between them; the border has none.
  assert.equal(View.neighbour(grid, face(2, 3), 0), face(1, 3))
  assert.equal(View.neighbour(grid, face(2, 3), 1), face(2, 4))
  assert.equal(View.neighbour(grid, face(2, 3), 2), face(3, 3))
  assert.equal(View.neighbour(grid, face(2, 3), 3), face(2, 2))
  assert.equal(View.sideOf(grid, face(2, 3), 1), View.sideOf(grid, face(2, 4), 3))
  assert.equal(View.neighbour(grid, face(0, 0), 0), -1)
  assert.equal(View.neighbour(grid, face(4, 6), 1), -1)
  assert.equal(View.centreFace(grid), face(2, 3))
  assert.equal(View.centreFace(makeGrid({ kind: "square", rows: 6, cols: 6 })), 2 * 6 + 2)
})

test("an edge's ends run left to right or top to bottom, a cell apart", () => {
  for (let e = 0; e < grid.edges.length; e++) {
    const p = View.edgeEnds(grid, e)
    assert.equal(Math.abs(p.x2 - p.x1) + Math.abs(p.y2 - p.y1), View.CELL)
    assert.ok(p.x2 >= p.x1 && p.y2 >= p.y1)
  }
})

test("a click near a side is that edge; in the middle, the cell; off the board, nothing", () => {
  const c = centre(2, 3)
  const [n, e, s, w] = View.layout(grid).dirs[face(2, 3)]
  assert.deepEqual(View.targetAt(grid, c.x, c.y), { face: face(2, 3) })
  assert.deepEqual(View.targetAt(grid, c.x + 20, c.y - 20), { face: face(2, 3) })
  assert.deepEqual(View.targetAt(grid, c.x, c.y - 40), { edge: n })
  assert.deepEqual(View.targetAt(grid, c.x + 40, c.y), { edge: e })
  assert.deepEqual(View.targetAt(grid, c.x, c.y + 49), { edge: s })
  assert.deepEqual(View.targetAt(grid, c.x - 30, c.y + 5), { edge: w })
  // From either side of an edge it is the same edge.
  assert.deepEqual(View.targetAt(grid, c.x, c.y - 60), { edge: n })
  // In a corner, the nearer side.
  assert.deepEqual(View.targetAt(grid, c.x + 45, c.y - 30), { edge: e })
  assert.deepEqual(View.targetAt(grid, c.x + 30, c.y - 45), { edge: n })
  // Just outside the board is still the border; further out is nothing.
  const top = centre(0, 0)
  assert.deepEqual(View.targetAt(grid, top.x, View.MARGIN - 15), { edge: View.sideOf(grid, face(0, 0), 0) })
  assert.deepEqual(View.targetAt(grid, View.MARGIN - 15, top.y), { edge: View.sideOf(grid, face(0, 0), 3) })
  assert.equal(View.targetAt(grid, top.x, View.MARGIN - 40), null)
  assert.equal(View.targetAt(grid, 2, 2), null)
  assert.equal(View.targetAt(grid, grid.bounds.w - 5, grid.bounds.h / 2), null)
  // Every edge's own midpoint is its, and every cell's centre its own.
  for (let i = 0; i < grid.edges.length; i++) {
    const m = View.edgeMid(grid, i)
    assert.deepEqual(View.targetAt(grid, m.x, m.y), { edge: i })
  }
  for (let f = 0; f < grid.faces.length; f++) assert.deepEqual(View.targetAt(grid, grid.faces[f].cx, grid.faces[f].cy), { face: f })
})

test("a drag marks an edge only close to it and clear of its dots", () => {
  const c = centre(2, 3)
  const n = View.sideOf(grid, face(2, 3), 0)
  assert.equal(View.edgeUnderDrag(grid, c.x, c.y - 45), n)
  assert.equal(View.edgeUnderDrag(grid, c.x, c.y - 55), n)
  assert.equal(View.edgeUnderDrag(grid, c.x, c.y - 25), -1)
  assert.equal(View.edgeUnderDrag(grid, c.x, c.y), -1)
  // Over a dot, nothing.
  assert.equal(View.edgeUnderDrag(grid, c.x + 48, c.y - 48), -1)
  assert.equal(View.edgeUnderDrag(grid, c.x + 40, c.y - 50), -1)
  assert.equal(View.edgeUnderDrag(grid, 0, 0), -1)
})

function game(size = 7, difficulty = "medium", seed = 3) {
  const puzzle = generate({ grid: { kind: "square", rows: size, cols: size }, difficulty, seed })
  const g = Session.gridOf(puzzle)
  return { puzzle, grid: g, session: Session.newSession(puzzle, g) }
}

test("derive: marks, paint and what it implies, the helper's crosses", () => {
  const { puzzle, grid: g, session } = game()
  const blank = View.derive(g, session, "off")
  assert.equal(blank.edges.length, g.edges.length)
  assert.equal(blank.faces.length, g.faces.length)
  assert.equal(blank.total, Array.from(puzzle.clues).filter((c) => c >= 0).length)
  assert.equal(blank.lines, 0)
  assert.ok(blank.edges.every((e) => e.mark === 0 && !e.auto))

  const zero = Array.from(puzzle.clues).indexOf(0)
  if (zero >= 0) {
    const helped = View.derive(g, session, "zeros")
    for (const e of g.faces[zero].edges) assert.ok(helped.edges[e].auto)
    assert.equal(helped.met, blank.met)
  }

  // Two cells painted differently imply a line between them; the same, a cross.
  const a = 8, b = View.neighbour(g, 8, 1), c = View.neighbour(g, 8, 2)
  let state = setPaint(setPaint(setPaint(session.state, a, INSIDE), b, OUTSIDE), c, INSIDE)
  let v = View.derive(g, Object.assign({}, session, { state }), "off")
  const ab = View.sideOf(g, a, 1), ac = View.sideOf(g, a, 2)
  assert.deepEqual([v.edges[ab].mark, v.edges[ab].implied], [LINE, true])
  assert.deepEqual([v.edges[ac].mark, v.edges[ac].implied], [CROSS, true])
  assert.deepEqual([v.faces[a].paint, v.faces[b].paint], [INSIDE, OUTSIDE])
  assert.equal(v.lines, 1)
  // A mark made on the edge is not implied, and one that disagrees with the
  // paint is a clash on both cells.
  state = setEdge(state, ab, CROSS)
  v = View.derive(g, Object.assign({}, session, { state }), "off")
  assert.deepEqual([v.edges[ab].mark, v.edges[ab].implied], [CROSS, false])
  assert.ok(v.faces[a].clash && v.faces[b].clash && !v.faces[c].clash)
})

test("derive: too many lines at a clue or a dot, a starved clue, a loop closed too soon", () => {
  const { puzzle, grid: g, session } = game()
  const clued = Array.from(puzzle.clues).findIndex((c) => c >= 1 && c <= 2)
  let state = session.state
  for (const e of g.faces[clued].edges) state = setEdge(state, e, LINE)
  let v = View.derive(g, Object.assign({}, session, { state }), "off")
  assert.ok(v.faces[clued].over && !v.faces[clued].met && !v.faces[clued].starved)
  assert.equal(v.faces[clued].lines, 4)
  for (const e of g.faces[clued].edges) assert.ok(v.edges[e].looped)

  state = session.state
  for (const e of g.faces[clued].edges) state = setEdge(state, e, CROSS)
  v = View.derive(g, Object.assign({}, session, { state }), "off")
  assert.ok(v.faces[clued].starved && !v.faces[clued].over)

  const dot = g.vertexEdges.findIndex((list) => list.length === 4)
  state = session.state
  for (const e of g.vertexEdges[dot].slice(0, 3)) state = setEdge(state, e, LINE)
  v = View.derive(g, Object.assign({}, session, { state }), "off")
  assert.equal(v.dots[dot], 1)
  assert.equal(Array.from(v.dots).reduce((x, y) => x + y, 0), 1)
})

test("derive: marks made inside a what-if are pencil, and the oldest is first", () => {
  const { grid: g, session } = game()
  let s = Session.moved(session, g, setEdge(session.state, 0, LINE), 0, 0)
  s = Session.openBranch(s)
  s = Session.moved(s, g, setEdge(s.state, 5, LINE), 5, 0)
  s = Session.moved(s, g, setEdge(s.state, 6, CROSS), 6, 0)
  s = Session.moved(s, g, setPaint(s.state, 20, INSIDE), -1, 0)
  const v = View.derive(g, s, "off")
  assert.ok(!v.edges[0].pencil && v.edges[5].pencil && v.edges[6].pencil)
  assert.ok(v.edges[5].first && !v.edges[6].first)
  assert.ok(v.faces[20].pencil && !v.faces[20].first && !v.faces[19].pencil)
  const kept = View.derive(g, Session.keepBranch(s), "off")
  assert.ok(!kept.edges[5].pencil && !kept.edges[5].first)
})

test("the wash floods exactly the inside of the finished loop, from where the last line went", () => {
  const { puzzle, grid: g, session } = game()
  let state = session.state
  for (const e of puzzle.loop) state = setEdge(state, e, LINE)
  assert.ok(isSolved(g, puzzle, state))
  const origin = View.edgeMid(g, puzzle.loop[0])
  const cells = View.wash(g, state, origin)
  assert.equal(cells.length, g.faces.length)
  // Crossing one edge of the loop changes sides; any other edge does not.
  const onLoop = new Set(puzzle.loop)
  for (let e = 0; e < g.edges.length; e++) {
    const faces = g.edges[e].faces
    const here = cells[faces[0]].inside
    const there = faces.length > 1 ? cells[faces[1]].inside : false
    assert.equal(here !== there, onLoop.has(e), "edge " + e)
  }
  assert.ok(cells.some((c) => c.inside) && cells.some((c) => !c.inside))
  assert.ok(cells.every((c) => c.delay >= 0 && c.delay <= 1))
  assert.equal(Math.max.apply(null, cells.map((c) => c.delay)), 1)
})
