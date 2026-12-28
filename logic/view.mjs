// What the board draws and where a pointer lands, worked out from the engine's
// grid and a session. Pure: Board.qml only places what this hands it, and
// Node runs the same file in tests/.
//
// Everything is in the grid's world units: one cell is 100 across, with a
// margin of 50 all round (grid.bounds). Board.qml scales that to the window.

import { effectiveEdges, autoCrosses, branchMarks, errors, UNKNOWN, LINE, NO_CLUE } from "../engine/engine.mjs"
import { branchFirst } from "../engine/hint.mjs"
import { historyOf } from "./session.mjs"

export const CELL = 100
export const MARGIN = 50
// How near a side of a cell a click must land to mean that edge, not the cell.
export const EDGE_ZONE = 27
// A drag marks an edge only when it passes this close to it, and this far
// from its ends, so sweeping over a dot marks nothing by accident.
export const DRAG_ZONE = 22
export const DRAG_ENDS = 18

// --------------------------------------------------------------- geometry
//
// The grid says which edges bound a cell but not which side each is on. The
// layout works that out once a grid: dirs[f] is the cell's edges as
// [north, east, south, west], mids[e] the middle of an edge, and flat[e]
// whether it runs left to right.

let layoutGrid = null
let layoutOut = null

export function layout(grid) {
  if (layoutGrid === grid) return layoutOut
  const E = grid.edges.length
  const mids = []
  const flat = new Uint8Array(E)
  for (let e = 0; e < E; e++) {
    const a = grid.vertices[grid.edges[e].a]
    const b = grid.vertices[grid.edges[e].b]
    mids.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
    flat[e] = Math.abs(a.y - b.y) < 1e-6 ? 1 : 0
  }
  const dirs = []
  for (let f = 0; f < grid.faces.length; f++) {
    const face = grid.faces[f]
    const four = [-1, -1, -1, -1]
    for (const e of face.edges) {
      const m = mids[e]
      if (flat[e]) four[m.y < face.cy ? 0 : 2] = e
      else four[m.x > face.cx ? 1 : 3] = e
    }
    dirs.push(four)
  }
  layoutGrid = grid
  layoutOut = { rows: grid.spec.rows, cols: grid.spec.cols, mids: mids, flat: flat, dirs: dirs }
  return layoutOut
}

// An edge's two ends, left or top first.
export function edgeEnds(grid, e) {
  const a = grid.vertices[grid.edges[e].a]
  const b = grid.vertices[grid.edges[e].b]
  const first = a.x < b.x || a.y < b.y ? a : b
  const second = first === a ? b : a
  return { x1: first.x, y1: first.y, x2: second.x, y2: second.y }
}

export function edgeMid(grid, e) {
  return layout(grid).mids[e]
}

// The cell a step north (0), east (1), south (2) or west (3) of `f`, or -1.
export function neighbour(grid, f, direction) {
  const e = layout(grid).dirs[f][direction]
  const faces = grid.edges[e].faces
  if (faces.length < 2) return -1
  return faces[0] === f ? faces[1] : faces[0]
}

export function sideOf(grid, f, direction) {
  return layout(grid).dirs[f][direction]
}

// The cell the keyboard cursor starts on: the one in the middle.
export function centreFace(grid) {
  const lay = layout(grid)
  return Math.floor((lay.rows - 1) / 2) * lay.cols + Math.floor((lay.cols - 1) / 2)
}

// ------------------------------------------------------------ hit-testing

function cellAt(grid, x, y, slack) {
  const lay = layout(grid)
  const gx = x - MARGIN
  const gy = y - MARGIN
  if (gx < -slack || gy < -slack || gx > lay.cols * CELL + slack || gy > lay.rows * CELL + slack) return -1
  const col = Math.max(0, Math.min(lay.cols - 1, Math.floor(gx / CELL)))
  const row = Math.max(0, Math.min(lay.rows - 1, Math.floor(gy / CELL)))
  return row * lay.cols + col
}

// How far a point is from an edge, and how far along it (0 to CELL; outside
// that the point is past an end).
function offEdge(grid, lay, e, x, y) {
  const ends = edgeEnds(grid, e)
  return lay.flat[e]
    ? { d: Math.abs(y - ends.y1), along: x - ends.x1 }
    : { d: Math.abs(x - ends.x1), along: y - ends.y1 }
}

// What a click at a point means: { edge } near a side of a cell (just outside
// the board counts, for the border), { face } in the middle of one, or null
// off the board. The nearest side wins; on a tie, the lower edge id.
export function targetAt(grid, x, y) {
  const f = cellAt(grid, x, y, EDGE_ZONE)
  if (f < 0) return null
  const lay = layout(grid)
  let best = -1
  let bestD = EDGE_ZONE
  for (const e of lay.dirs[f]) {
    const off = offEdge(grid, lay, e, x, y)
    if (off.along < -EDGE_ZONE || off.along > CELL + EDGE_ZONE) continue
    if (off.d < bestD - 1e-9 || (Math.abs(off.d - bestD) <= 1e-9 && best >= 0 && e < best)) {
      bestD = off.d
      best = e
    }
  }
  if (best >= 0) return { edge: best }
  const face = grid.faces[f]
  if (Math.abs(x - face.cx) > CELL / 2 || Math.abs(y - face.cy) > CELL / 2) return null
  return { face: f }
}

// The edge a drag is passing over, or -1: nearer than a click needs, and
// clear of the dots at its ends.
export function edgeUnderDrag(grid, x, y) {
  const f = cellAt(grid, x, y, DRAG_ZONE)
  if (f < 0) return -1
  const lay = layout(grid)
  let best = -1
  let bestD = DRAG_ZONE
  for (const e of lay.dirs[f]) {
    const off = offEdge(grid, lay, e, x, y)
    if (off.along < DRAG_ENDS || off.along > CELL - DRAG_ENDS) continue
    if (off.d < bestD) {
      bestD = off.d
      best = e
    }
  }
  return best
}

// --------------------------------------------------------- what is drawn

// Everything about the current position the board draws, as plain arrays the
// delegates index by edge, cell or dot:
//
//   edges[e]  { mark, implied, auto, pencil, first, looped }
//     mark     0 nothing, 1 a line, 2 a cross: what the player marked, or
//              what the paint on both sides implies
//     implied  the mark comes from paint, not from a mark on the edge
//     auto     nothing is marked, and the "fill in the crosses" helper
//              offers a cross here
//     pencil   the mark was made inside the what-if
//     first    it is the what-if's oldest mark, which gets the bookmark band
//     looped   it is part of a loop that closed too soon
//   faces[f]  { paint, pencil, first, lines, met, over, starved, clash }
//     paint    0 none, 1 inside, 2 outside
//     pencil   painted inside the what-if; first: its oldest mark
//     lines    lines round the cell now
//     met      the cell has a clue and exactly that many lines
//     over     it has more: always wrong, always shown
//     starved  it can no longer reach its clue
//     clash    its paint contradicts a mark made on one of its edges
//   dots[v]   1 where three or more lines meet: always wrong, always shown
//   met, total  clues that have their number, and how many there are
//   lines       how many lines are on the board
export function derive(grid, session, autoX) {
  const state = session.state
  const puzzle = session.puzzle
  const clues = puzzle.clues
  const E = grid.edges.length
  const F = grid.faces.length
  const eff = effectiveEdges(grid, state)
  const auto = autoCrosses(grid, puzzle, eff, autoX || "off")
  const marks = branchMarks(grid, session.branch, state)
  const first = session.branch ? branchFirst(grid, session.branch, state, historyOf(session)) : { edges: [], faces: [] }
  const found = errors(grid, puzzle, state)

  const edges = []
  const count = new Int32Array(F)
  let lines = 0
  for (let e = 0; e < E; e++) {
    const mark = eff[e]
    if (mark === LINE) {
      lines++
      for (const f of grid.edges[e].faces) count[f]++
    }
    edges.push({
      mark: mark,
      implied: mark !== state.edges[e],
      auto: mark === UNKNOWN && auto[e] === 1,
      pencil: marks.edges[e] === 1,
      first: false,
      looped: false,
    })
  }
  for (const e of first.edges) edges[e].first = true
  for (const loop of found.loops) for (const e of loop) edges[e].looped = true

  const faces = []
  let met = 0
  let total = 0
  for (let f = 0; f < F; f++) {
    const clue = clues[f]
    const has = clue !== NO_CLUE
    if (has) total++
    if (has && count[f] === clue) met++
    faces.push({
      paint: state.paint[f],
      pencil: marks.paint[f] === 1,
      first: false,
      lines: count[f],
      met: has && count[f] === clue,
      over: has && count[f] > clue,
      starved: false,
      clash: false,
    })
  }
  for (const f of first.faces) faces[f].first = true
  for (const f of found.clues) if (!faces[f].over) faces[f].starved = true
  for (const f of found.paint) faces[f].clash = true

  const dots = new Uint8Array(grid.vertices.length)
  for (const v of found.vertices) dots[v] = 1

  return { edges: edges, faces: faces, dots: dots, met: met, total: total, lines: lines }
}

// The wash that floods the inside of the loop on a win: for every cell,
// whether the loop encloses it, and `delay` (0 to 1), how far it is from
// where the last line went down, so the colour spreads from there. A cell is
// outside when it can be reached from off the board without crossing a line.
export function wash(grid, state, origin) {
  const eff = effectiveEdges(grid, state)
  const F = grid.faces.length
  const outside = new Uint8Array(F)
  const queue = []
  for (let e = 0; e < eff.length; e++) {
    const faces = grid.edges[e].faces
    if (faces.length === 1 && eff[e] !== LINE && !outside[faces[0]]) {
      outside[faces[0]] = 1
      queue.push(faces[0])
    }
  }
  while (queue.length) {
    const f = queue.pop()
    for (const e of grid.faces[f].edges) {
      if (eff[e] === LINE) continue
      for (const g of grid.edges[e].faces) {
        if (!outside[g]) {
          outside[g] = 1
          queue.push(g)
        }
      }
    }
  }
  const out = []
  let far = 1
  for (let f = 0; f < F; f++) {
    const face = grid.faces[f]
    const d = Math.sqrt((face.cx - origin.x) * (face.cx - origin.x) + (face.cy - origin.y) * (face.cy - origin.y))
    if (d > far) far = d
    out.push({ inside: outside[f] === 0, delay: d })
  }
  for (const cell of out) cell.delay = cell.delay / far
  return out
}
