// logic/session.mjs: the moves, the what-if, hints as moves, and what is
// believed when it comes back from disk.

import { test } from "node:test"
import assert from "node:assert/strict"
import { generate } from "../engine/generator.mjs"
import { setEdge, setPaint, LINE, CROSS, UNKNOWN, INSIDE } from "../engine/engine.mjs"
import { hint } from "../engine/hint.mjs"
import * as Session from "../logic/session.mjs"

function fresh(size = 7, difficulty = "medium", seed = 3) {
  const puzzle = generate({ grid: { kind: "square", rows: size, cols: size }, difficulty, seed })
  const grid = Session.gridOf(puzzle)
  return { puzzle, grid, session: Session.newSession(puzzle, grid) }
}

const text = (a) => Array.from(a).join("")
const line = (session, grid, e, gesture) => Session.moved(session, grid, setEdge(session.state, e, LINE), e, gesture)

// An edge the answer leaves empty.
function wrongEdge(puzzle, grid) {
  for (let e = 0; e < grid.edges.length; e++) if (puzzle.loop.indexOf(e) === -1) return e
  return -1
}

function solveByHints(puzzle, grid, session) {
  let guard = 0
  while (!session.solved && guard++ < 2000) {
    const h = hint(grid, puzzle, session.state, Session.historyOf(session), { branch: session.branch })
    const placed = Session.applyHint(session.state, h)
    session = Session.moved(session, grid, placed.state, placed.last, 0)
  }
  return session
}

test("a move is one undo step and clears redo; no change is no move", () => {
  const { grid, session } = fresh()
  const one = line(session, grid, 0)
  assert.equal(one.undo.length, 1)
  assert.equal(one.last, 0)
  assert.equal(Session.moved(one, grid, one.state, 0), null)
  assert.equal(Session.moved(one, grid, setEdge(one.state, 0, LINE), 0), null)
  const back = Session.undo(one)
  assert.equal(text(back.state.edges), text(session.state.edges))
  assert.equal(back.redo.length, 1)
  const again = Session.redo(back, grid)
  assert.equal(text(again.state.edges), text(one.state.edges))
  assert.equal(Session.undo(session), null)
  assert.equal(Session.redo(session, grid), null)
  const other = Session.moved(back, grid, setPaint(back.state, 1, INSIDE), -1)
  assert.equal(other.redo.length, 0)
  assert.equal(other.state.paint[1], INSIDE)
})

test("one drag is one undo step, however many edges it marks", () => {
  const { grid, session } = fresh()
  let s = line(session, grid, 0, 7)
  s = line(s, grid, 1, 7)
  s = line(s, grid, 2, 7)
  assert.equal(s.undo.length, 1)
  assert.equal(text(Session.undo(s).state.edges), text(session.state.edges))
  // The next drag, and a plain click after it, are steps of their own.
  s = line(s, grid, 3, 8)
  s = line(s, grid, 4, 0)
  s = line(s, grid, 5, 0)
  assert.equal(s.undo.length, 4)
  // A drag does not join a step across an undo.
  const t = line(Session.undo(line(session, grid, 0, 9)), grid, 1, 9)
  assert.equal(t.undo.length, 1)
  assert.equal(t.state.edges[0], UNKNOWN)
})

test("nothing mutates the session it was given", () => {
  const { grid, session } = fresh()
  const one = line(session, grid, 0)
  const frozen = JSON.stringify(Session.packSession(one))
  Session.openBranch(one)
  Session.startOver(one, grid)
  Session.undo(one)
  line(one, grid, 3, 4)
  Session.moved(one, grid, setEdge(one.state, 0, CROSS), 0, 0)
  assert.equal(JSON.stringify(Session.packSession(one)), frozen)
})

test("start over is one undo step, and nothing on a blank board", () => {
  const { grid, session } = fresh()
  assert.equal(Session.startOver(session, grid), null)
  let s = line(session, grid, 0)
  s = Session.moved(s, grid, setPaint(s.state, 2, INSIDE), -1)
  const cleared = Session.startOver(s, grid)
  assert.ok(Session.isBlank(cleared.state))
  assert.equal(cleared.undo.length, 3)
  assert.equal(text(Session.undo(cleared).state.paint), text(s.state.paint))
})

test("a what-if: keep leaves the marks, abandon takes them back, undo reopens it", () => {
  const { grid, session } = fresh()
  const base = line(session, grid, 0)
  const open = Session.openBranch(base)
  assert.ok(open.branch)
  assert.equal(Session.openBranch(open), null)
  const inside = line(open, grid, 1)
  const kept = Session.keepBranch(inside)
  assert.equal(kept.branch, null)
  assert.equal(kept.state.edges[1], LINE)
  const dropped = Session.abandonBranch(inside)
  assert.equal(dropped.branch, null)
  assert.equal(dropped.state.edges[1], UNKNOWN)
  assert.equal(dropped.state.edges[0], LINE)
  const reopened = Session.undo(dropped)
  assert.ok(reopened.branch)
  assert.equal(reopened.state.edges[1], LINE)
  assert.equal(Session.keepBranch(base), null)
  assert.equal(Session.abandonBranch(base), null)
})

test("a what-if that breaks a rule is refuted: abandon it and mark the opposite", () => {
  const { puzzle, grid, session } = fresh()
  const clued = Array.from(puzzle.clues).findIndex((c) => c >= 1 && c <= 2)
  const sides = grid.faces[clued].edges
  assert.equal(Session.refutation(grid, session), null)

  // Suppose a line, follow it round a clue until the clue has too many.
  let s = Session.openBranch(line(session, grid, 0))
  assert.equal(Session.refutation(grid, s), null)
  s = line(s, grid, sides[0])
  assert.equal(Session.refutation(grid, s), null)
  for (const e of sides.slice(1)) s = line(s, grid, e)
  assert.deepEqual(Session.refutation(grid, s), { edge: sides[0], mark: CROSS })
  const back = Session.refute(s, grid, Session.refutation(grid, s))
  assert.equal(back.branch, null)
  assert.equal(back.state.edges[sides[0]], CROSS)
  assert.equal(back.state.edges[sides[1]], UNKNOWN)
  assert.equal(back.state.edges[0], LINE)
  assert.equal(back.last, sides[0])
  assert.equal(back.undo.length, s.undo.length + 1)
  assert.ok(Session.undo(back).branch, "undo reopens the what-if")

  // Supposing a cross, the opposite is a line; supposing a paint, the other paint.
  let x = Session.openBranch(session)
  x = Session.moved(x, grid, setEdge(x.state, sides[0], CROSS), sides[0], 0)
  for (const e of sides.slice(1)) x = Session.moved(x, grid, setEdge(x.state, e, CROSS), e, 0)
  assert.deepEqual(Session.refutation(grid, x), { edge: sides[0], mark: LINE })
  let p = Session.openBranch(session)
  p = Session.moved(p, grid, setPaint(p.state, clued, INSIDE), -1, 0)
  for (const e of sides) p = line(p, grid, e)
  assert.deepEqual(Session.refutation(grid, p), { face: clued, paint: 2 })
  assert.equal(Session.refute(p, grid, Session.refutation(grid, p)).state.paint[clued], 2)

  // The opposite is there before any rule is broken, for a player who sees
  // the contradiction coming; and not without a what-if.
  const early = line(Session.openBranch(session), grid, sides[0])
  assert.equal(Session.refutation(grid, early), null)
  assert.deepEqual(Session.opposite(grid, early), { edge: sides[0], mark: CROSS })
  assert.deepEqual(Session.opposite(grid, line(early, grid, sides[1])), { edge: sides[0], mark: CROSS })
  assert.equal(Session.opposite(grid, session), null)
  assert.deepEqual(Session.opposite(grid, Session.openBranch(session)), {})

  // A what-if that began with a whole drag has no one opposite: only abandon.
  let d = Session.openBranch(session)
  for (const e of sides) d = line(d, grid, e, 5)
  assert.deepEqual(Session.refutation(grid, d), {})
  assert.ok(Session.isBlank(Session.refute(d, grid, {}).state))

  // A board already broken before the what-if proves nothing about it.
  let b = session
  for (const e of sides) b = line(b, grid, e)
  b = line(Session.openBranch(b), grid, 0)
  assert.equal(Session.refutation(grid, b), null)
  assert.equal(Session.refute(session, grid, { edge: 0, mark: CROSS }), null)
})

test("hints solve every puzzle, and a win inside a what-if keeps it", () => {
  for (const [size, difficulty, seed] of [[5, "easy", 1], [7, "medium", 2], [7, "hard", 3], [8, "expert", 4]]) {
    const { puzzle, grid, session } = fresh(size, difficulty, seed)
    const done = solveByHints(puzzle, grid, Session.openBranch(session))
    assert.ok(done.solved, puzzle.id)
    assert.equal(done.branch, null)
    assert.equal(Session.openBranch(done), null)
    assert.equal(Session.undo(done).solved, false)
  }
})

test("the hint's stages stop at two for a mistake, and rewind goes back to before it", () => {
  const { puzzle, grid, session } = fresh()
  assert.equal(Session.nextHintStage(1, null), 2)
  assert.equal(Session.nextHintStage(2, { kind: "rule" }), 3)
  assert.equal(Session.nextHintStage(2, { kind: "mistake" }), 2)

  const wrong = wrongEdge(puzzle, grid)
  let s = line(session, grid, wrong)
  for (let i = 0; i < 3; i++) {
    const h = hint(grid, puzzle, Session.newSession(puzzle, grid).state, [], {})
    s = Session.moved(s, grid, setEdge(s.state, puzzle.loop[i], LINE), puzzle.loop[i], 0)
    assert.ok(h)
  }
  const m = hint(grid, puzzle, s.state, Session.historyOf(s), {})
  assert.equal(m.kind, "mistake")
  assert.equal(m.anchor.edge, wrong)
  assert.equal(m.movesAgo, 3)
  const k = Session.rewindSteps(m, s.undo.length)
  assert.equal(k, 4)
  const back = Session.rewind(s, k)
  assert.ok(Session.isBlank(back.state))
  assert.equal(back.redo.length, 4)
  // Not for the last move, a what-if, or a mark older than the stack.
  assert.equal(Session.rewindSteps({ kind: "mistake", scope: "board", movesAgo: 0 }, 5), 0)
  assert.equal(Session.rewindSteps({ kind: "mistake", scope: "branch", movesAgo: 2 }, 5), 0)
  assert.equal(Session.rewindSteps({ kind: "mistake", scope: "board", movesAgo: 9 }, 5), 0)
  assert.equal(Session.rewindSteps({ kind: "rule" }, 5), 0)
  assert.equal(Session.rewind(s, 99), null)
})

test("the undo stack is capped", () => {
  const { grid, session } = fresh(5, "easy", 1)
  let s = session
  for (let i = 0; i < Session.UNDO_MAX + 40; i++) s = Session.moved(s, grid, setEdge(s.state, 0, i % 2 ? UNKNOWN : LINE), 0, 0)
  assert.equal(s.undo.length, Session.UNDO_MAX)
})

test("a session survives JSON and comes back equal", () => {
  const { puzzle, grid, session } = fresh()
  let s = line(session, grid, puzzle.loop[0])
  s = Session.moved(s, grid, setPaint(s.state, 5, INSIDE), -1, 0)
  s = Session.openBranch(s)
  s = Session.moved(s, grid, setEdge(s.state, 9, CROSS), 9, 0)
  s = Session.undo(s)
  const back = Session.unpackSession(JSON.parse(JSON.stringify(Session.packSession(s))))
  assert.equal(back.session.puzzle.id, puzzle.id)
  assert.equal(back.session.puzzle.seed, puzzle.seed)
  assert.equal(back.session.puzzle.gradedAs, puzzle.gradedAs)
  assert.deepEqual(Array.from(back.session.puzzle.clues), Array.from(puzzle.clues))
  assert.deepEqual(back.session.puzzle.loop, puzzle.loop.slice().sort((a, b) => a - b))
  assert.equal(text(back.session.state.edges), text(s.state.edges))
  assert.equal(text(back.session.state.paint), text(s.state.paint))
  assert.equal(text(back.session.branch.edges), text(s.branch.edges))
  assert.equal(back.session.undo.length, s.undo.length)
  assert.equal(back.session.redo.length, 1)
  assert.equal(back.grid.edges.length, grid.edges.length)

  const done = solveByHints(puzzle, grid, session)
  const solved = Session.unpackSession(JSON.parse(JSON.stringify(Session.packSession(done))))
  assert.equal(solved.session.solved, true)
})

test("what is not a puzzle is not believed", () => {
  const { puzzle, grid, session } = fresh()
  const good = Session.packPuzzle(puzzle)
  assert.ok(Session.unpackPuzzle(good))
  const bad = (change) => {
    const copy = JSON.parse(JSON.stringify(good))
    change(copy)
    return Session.unpackPuzzle(copy)
  }
  assert.equal(Session.unpackPuzzle(null), null)
  assert.equal(Session.unpackPuzzle("<img src=x>"), null)
  assert.equal(Session.unpackPuzzle({}), null)
  assert.equal(bad((p) => { p.grid.kind = "hex" }), null)
  assert.equal(bad((p) => { p.grid.rows = 99 }), null)
  assert.equal(bad((p) => { p.grid.rows = 4 }), null)
  assert.equal(bad((p) => { p.grid.cols = "7" }), null)
  assert.equal(bad((p) => { p.clues = p.clues.slice(1) }), null)
  assert.equal(bad((p) => { p.clues = "9" + p.clues.slice(1) }), null)
  assert.equal(bad((p) => { p.clues = ["<b>"] }), null)
  assert.equal(bad((p) => { p.answer = p.answer.replace("1", "0") }), null, "an answer that is not a loop")
  assert.equal(bad((p) => { p.answer = p.answer.replace(/1/g, "0") }), null)
  assert.equal(bad((p) => { p.answer = "2" + p.answer.slice(1) }), null)
  assert.equal(bad((p) => { p.id = "sq8x8-medium-3" }), null, "an id for another board")
  assert.equal(bad((p) => { p.id = "<img src=x>" }), null)
  assert.equal(bad((p) => { p.id = "hx3-medium-3" }), null)
  // A clue the answer does not meet.
  const f = Array.from(puzzle.clues).findIndex((c) => c >= 0)
  assert.equal(bad((p) => { p.clues = p.clues.slice(0, f) + ((puzzle.clues[f] + 1) % 4) + p.clues.slice(f + 1) }), null)
  // What is only decoration falls back; it does not spoil the puzzle.
  assert.equal(bad((p) => { p.gradedAs = "<b>" }).puzzle.gradedAs, "medium")
  assert.equal(bad((p) => { p.id = " SQ7x7-Medium-3 " }).puzzle.id, "sq7x7-medium-3")

  const packed = JSON.parse(JSON.stringify(Session.packSession(line(session, grid, 0))))
  assert.equal(Session.unpackSession(null), null)
  assert.equal(Session.unpackSession({ puzzle: "x" }), null)
  const noBoard = Session.unpackSession(Object.assign({}, packed, { state: { edges: "012", paint: "" } }))
  assert.ok(Session.isBlank(noBoard.session.state), "a damaged board costs the progress but keeps the puzzle")
  const noStack = Session.unpackSession(Object.assign({}, packed, { undo: [{ state: { edges: "3", paint: "" } }] }))
  assert.equal(noStack.session.undo.length, 0)
  assert.equal(noStack.session.state.edges[0], LINE)
})

test("saved puzzles: newest first, each once, removable, and checked when read back", () => {
  const a = fresh(5, "easy", 1).puzzle
  const b = fresh(5, "easy", 2).puzzle
  let saved = []
  saved = Session.withSaved(saved, Session.savedEntry(a, 100))
  saved = Session.withSaved(saved, Session.savedEntry(b, 200))
  saved = Session.withSaved(saved, Session.savedEntry(a, 300))
  assert.deepEqual(saved.map((e) => e.puzzle.id), [a.id, b.id])
  assert.ok(Session.isSaved(saved, b.id))
  assert.equal(Session.isSaved(Session.withoutSaved(saved, b.id), b.id), false)
  assert.equal(saved[0].puzzle.seed, 1)

  const read = Session.unpackSaved(JSON.parse(JSON.stringify(saved.concat([{ puzzle: "<img>" }, 7, null, saved[0], { puzzle: saved[1].puzzle, savedAt: "x" }]))))
  assert.deepEqual(read.map((e) => e.puzzle.id), [a.id, b.id])
  assert.equal(read[0].savedAt, 300)
  assert.deepEqual(Session.unpackSaved("no"), [])
  let many = []
  for (let i = 0; i < Session.SAVED_MAX + 5; i++) many = Session.withSaved(many, { puzzle: { id: "p" + i }, savedAt: i })
  assert.equal(many.length, Session.SAVED_MAX)
})

test("a typed id is a request, or a reason", () => {
  assert.deepEqual(Session.requestFromId(" SQ7x9-Hard-12 "), { grid: { kind: "square", rows: 7, cols: 9 }, difficulty: "hard", seed: 12 })
  assert.equal(Session.idOf(Session.requestFromId("sq7x9–hard–12")), "sq7x9-hard-12")
  assert.deepEqual(Session.requestFromId("hello"), { error: "id.bad" })
  assert.deepEqual(Session.requestFromId(""), { error: "id.bad" })
  assert.deepEqual(Session.requestFromId(null), { error: "id.bad" })
  assert.deepEqual(Session.requestFromId("hx3-medium-1"), { error: "id.shape" })
  assert.deepEqual(Session.requestFromId("oc5x5-medium-1"), { error: "id.shape" })
  assert.deepEqual(Session.requestFromId("sq4x7-easy-1"), { error: "id.size" })
  assert.deepEqual(Session.requestFromId("sq7x16-easy-1"), { error: "id.size" })
  assert.deepEqual(Session.requestFromId("sq7x7-easy-1" + "0".repeat(80)), { error: "id.bad" })
})

test("what is offered: 5 to 15 a side, Expert from 49 cells", () => {
  assert.ok(Session.playable(5, 15))
  assert.equal(Session.playable(4, 7), false)
  assert.equal(Session.playable(7, 16), false)
  assert.equal(Session.playable(7.5, 7), false)
  assert.deepEqual(Session.offeredDifficulties(5, 9), ["easy", "medium", "hard"])
  assert.deepEqual(Session.offeredDifficulties(7, 7), ["easy", "medium", "hard", "expert"])
})

test("the timer's text", () => {
  assert.equal(Session.formatElapsed(0), "0:00")
  assert.equal(Session.formatElapsed(7400), "0:07")
  assert.equal(Session.formatElapsed(750000), "12:30")
  assert.equal(Session.formatElapsed(3723000), "1:02:03")
  assert.equal(Session.formatElapsed(-5), "0:00")
  assert.equal(Session.formatElapsed(NaN), "0:00")
})

// The save file is read back only up to Panel.qml's stateLimit, so the
// fullest game there can be has to fit well inside it: the biggest board, a
// what-if open at every step, and as much history as is ever kept.
test("the fullest save there can be fits well inside the limit it is read back under", () => {
  const limit = 8000000
  const spec = { kind: "square", rows: Session.MAX_SIDE, cols: Session.MAX_SIDE }
  const puzzle = { grid: spec, clues: new Int8Array(spec.rows * spec.cols).fill(3), loop: [], id: "sq15x15-hard-999999", seed: 999999, difficulty: "hard", gradedAs: "hard" }
  const grid = Session.gridOf(puzzle)
  let session = Session.newSession(puzzle, grid)
  for (let i = 0; i < Session.UNDO_MAX + 50; i++) {
    const next = { edges: session.state.edges.slice(), paint: session.state.paint.slice() }
    next.edges[i % next.edges.length] = (next.edges[i % next.edges.length] + 1) % 3
    session = Session.moved(Object.assign({}, session, { branch: next }), grid, next, i % next.edges.length, 0)
  }
  assert.equal(session.undo.length, Session.UNDO_MAX)
  // Undoing moves history to the redo stack without adding to it.
  let back = session
  for (let i = 0; i < 700; i++) back = Session.undo(back)
  assert.ok(back.undo.length + back.redo.length <= Session.UNDO_MAX)
  const shelf = []
  for (let i = 0; i < Session.SAVED_MAX; i++) shelf.push(Session.savedEntry(puzzle, 1e12))
  for (const s of [session, back]) {
    const bytes = JSON.stringify({ v: 1, current: Session.packSession(s), saved: shelf, pantry: Session.packPuzzle(puzzle) }).length
    assert.ok(bytes < limit / 2, bytes + " bytes")
    if (process.env.SHOW_SIZE) console.log("fullest save: " + bytes + " bytes")
  }
})
