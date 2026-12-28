// A game in progress and everything that can happen to it, with no QML in
// sight: Node runs this file in tests/ exactly as the shell does.
//
// A session is one plain object,
//
//   { puzzle, state, branch, undo, redo, solved, last, gesture }
//
// where `state` is the engine's state (a mark per edge and a paint per cell),
// `branch` is null or the state the board was in when a what-if was opened,
// `undo` / `redo` are stacks of { state, branch }, `last` is the edge the
// newest move touched (-1 for none), which is where the win spreads from, and
// `gesture` is the drag the newest move belongs to (0 for none), so one drag
// is one undo step. Nothing here mutates a session: every function returns a
// new one, or null when there is nothing to do, so the caller can tell a move
// from a refusal.
//
// Written for Qt's JavaScript engine as much as for Node: no object spread
// (a syntax error there) and no weak collections (a crash there).

import { makeGrid } from "../engine/grid.mjs"
import { newState, setEdge, setPaint, isSolved, errors, LINE, CROSS, INSIDE, OUTSIDE, NO_CLUE } from "../engine/engine.mjs"
import { branchFirst } from "../engine/hint.mjs"
import { tryParseId, formatId, DIFFICULTIES } from "../engine/ids.mjs"

// A long game's undo stack is written to disk on every move; past this the
// oldest steps are let go.
export const UNDO_MAX = 2000

// The boards this game deals: squares, 5 to 15 a side. The engine goes to
// 30, but Qt's JavaScript engine makes a 15 x 15 Hard in about twelve
// seconds and a 20 x 20 in minutes.
export const MIN_SIDE = 5
export const MAX_SIDE = 15
// Expert is scarce below 7 x 7 by nature (engine/SPEC.md, 5.1), so it is not
// offered there.
export const EXPERT_CELLS = 49

function withChanges(session, changes) {
  return Object.assign({}, session, changes)
}

function entry(state, branch) {
  return { state: state, branch: branch || null }
}

function pushed(stack, state, branch) {
  const out = stack.length >= UNDO_MAX ? stack.slice(stack.length - UNDO_MAX + 1) : stack.slice()
  out.push(entry(state, branch))
  return out
}

export function gridOf(puzzle) {
  return makeGrid(puzzle.grid)
}

export function newSession(puzzle, grid) {
  return { puzzle: puzzle, state: newState(grid), branch: null, undo: [], redo: [], solved: false, last: -1, gesture: 0 }
}

export function isBlank(state) {
  for (let e = 0; e < state.edges.length; e++) if (state.edges[e] !== 0) return false
  for (let f = 0; f < state.paint.length; f++) if (state.paint[f] !== 0) return false
  return true
}

function sameState(a, b) {
  if (a === b) return true
  for (let e = 0; e < a.edges.length; e++) if (a.edges[e] !== b.edges[e]) return false
  for (let f = 0; f < a.paint.length; f++) if (a.paint[f] !== b.paint[f]) return false
  return true
}

// The states of the undo stack, oldest first: what hint.mjs dates a mark by.
export function historyOf(session) {
  return session.undo.map((e) => e.state)
}

// What may be dealt.
export function playable(rows, cols) {
  return Number.isInteger(rows) && Number.isInteger(cols)
    && rows >= MIN_SIDE && rows <= MAX_SIDE && cols >= MIN_SIDE && cols <= MAX_SIDE
}

export function offeredDifficulties(rows, cols) {
  return rows * cols >= EXPERT_CELLS ? DIFFICULTIES.slice() : DIFFICULTIES.slice(0, 3)
}

// ------------------------------------------------------------------- moves

// The board after a move that produced `next`, touching edge `e`. A win
// inside a branch keeps the branch: the answer is the answer. A move with
// the gesture of the one before it joins that one's undo step.
export function moved(session, grid, next, e, gesture) {
  if (!next || sameState(next, session.state)) return null
  const solved = isSolved(grid, session.puzzle, next)
  const joins = gesture > 0 && session.gesture === gesture && session.undo.length > 0
  return withChanges(session, {
    state: next,
    branch: solved ? null : session.branch,
    undo: joins ? session.undo : pushed(session.undo, session.state, session.branch),
    redo: [],
    solved: solved,
    last: e === undefined ? -1 : e,
    gesture: gesture > 0 ? gesture : 0,
  })
}

export function undo(session) {
  if (!session.undo.length) return null
  const stack = session.undo.slice()
  const top = stack.pop()
  return withChanges(session, {
    state: top.state,
    branch: top.branch,
    undo: stack,
    redo: session.redo.concat([entry(session.state, session.branch)]),
    solved: false,
    last: -1,
    gesture: 0,
  })
}

export function redo(session, grid) {
  if (!session.redo.length) return null
  const stack = session.redo.slice()
  const top = stack.pop()
  return withChanges(session, {
    state: top.state,
    branch: top.branch,
    undo: session.undo.concat([entry(session.state, session.branch)]),
    redo: stack,
    solved: isSolved(grid, session.puzzle, top.state),
    last: -1,
    gesture: 0,
  })
}

// A blank board with the whole current one as a single undo step, which is
// why starting over asks no confirmation.
export function startOver(session, grid) {
  if (isBlank(session.state)) return null
  return withChanges(session, {
    state: newState(grid),
    undo: pushed(session.undo, session.state, session.branch),
    redo: [],
    solved: false,
    last: -1,
    gesture: 0,
  })
}

// ------------------------------------------------------------- the branch
//
// One snapshot and no second kind of mark. Opening, keeping and abandoning
// are one undo step each, and the snapshot rides on the undo entries, so
// Undo after Abandon brings the branch back open.

export function openBranch(session) {
  if (session.branch || session.solved) return null
  return withChanges(session, {
    branch: session.state,
    undo: pushed(session.undo, session.state, null),
    redo: [],
    gesture: 0,
  })
}

export function keepBranch(session) {
  if (!session.branch) return null
  return withChanges(session, {
    branch: null,
    undo: pushed(session.undo, session.state, session.branch),
    redo: [],
    gesture: 0,
  })
}

export function abandonBranch(session) {
  if (!session.branch) return null
  return withChanges(session, {
    state: session.branch,
    branch: null,
    undo: pushed(session.undo, session.state, session.branch),
    redo: [],
    last: -1,
    gesture: 0,
  })
}

// A what-if that has run into the rules is over, and says something: if
// supposing a line breaks the puzzle, the edge is a cross.
//
// refutation() is null while the what-if still stands, or when the board
// was already broken before it opened. Otherwise it is what the what-if
// began with, turned round: { edge, mark } or { face, paint }, the opposite
// of its first mark; or {} when it began with more than one mark at once, or
// by rubbing one out, and there is no single opposite to offer.

function broken(grid, puzzle, state) {
  const found = errors(grid, puzzle, state)
  return found.clues.length > 0 || found.vertices.length > 0 || found.loops.length > 0 || found.paint.length > 0
}

export function refutation(grid, session) {
  if (!session.branch || session.solved) return null
  if (!broken(grid, session.puzzle, session.state) || broken(grid, session.puzzle, session.branch)) return null
  return opposite(grid, session)
}

// The opposite of what an open what-if began with, whether or not it has
// broken a rule yet: the player often sees the contradiction coming before
// it is on the board. Null with no what-if; {} when there is no one mark to
// turn round.
export function opposite(grid, session) {
  if (!session.branch || session.solved) return null
  const first = branchFirst(grid, session.branch, session.state, historyOf(session))
  if (first.faces.length === 1) {
    const f = first.faces[0]
    const now = session.state.paint[f]
    if (now === INSIDE || now === OUTSIDE) return { face: f, paint: now === INSIDE ? OUTSIDE : INSIDE }
    return {}
  }
  if (first.faces.length === 0 && first.edges.length === 1) {
    const e = first.edges[0]
    const now = session.state.edges[e]
    if (now === LINE || now === CROSS) return { edge: e, mark: now === LINE ? CROSS : LINE }
  }
  return {}
}

// Abandon the what-if and put the opposite of its first mark on the board
// it started from: one undo step, like Abandon.
export function refute(session, grid, opposite) {
  if (!session.branch || !opposite) return null
  let state = session.branch
  let last = -1
  if (opposite.edge !== undefined) {
    state = setEdge(state, opposite.edge, opposite.mark)
    last = opposite.edge
  } else if (opposite.face !== undefined) {
    state = setPaint(state, opposite.face, opposite.paint)
  }
  return withChanges(session, {
    state: state,
    branch: null,
    undo: pushed(session.undo, session.state, session.branch),
    redo: [],
    solved: isSolved(grid, session.puzzle, state),
    last: last,
    gesture: 0,
  })
}

// ------------------------------------------------------------------ hints

// A hint is three presses: where to look, why, and then the move itself.
// A mistake stops at the second, because Hint never fixes one.
export function nextHintStage(stage, hint) {
  if (stage === 1) return 2
  if (stage === 2) return hint && hint.kind === "mistake" ? 2 : 3
  return 1
}

// The state with a hint's marks placed as one move.
export function applyHint(state, hint) {
  let next = state
  let last = -1
  for (const mark of hint.edges) {
    if (next.edges[mark.e] === mark.mark) continue
    next = setEdge(next, mark.e, mark.mark)
    if (last < 0 || mark.mark === LINE) last = mark.e
  }
  return { state: next, last: last }
}

// How many undos take the board back to just before a mistake went down, or
// 0 when no rewind is offered: not for the last move (Undo is right there),
// not for a branch (Abandon is), and not for a mark older than the stack.
export function rewindSteps(hint, undoLength) {
  if (!hint || hint.kind !== "mistake" || hint.scope === "branch") return 0
  if (!(hint.movesAgo >= 1)) return 0
  const k = hint.movesAgo + 1
  return k <= undoLength ? k : 0
}

export function rewind(session, k) {
  if (!(k >= 1) || k > session.undo.length) return null
  let out = session
  for (let i = 0; i < k; i++) out = undo(out)
  return out
}

// -------------------------------------------------------- to disk and back
//
// A state is a digit per edge and a digit per cell, written as digit strings
// so a long undo stack stays small. What comes back from disk is checked
// before it is believed: the file is the user's, but anything could have
// written it.

function digits(array) {
  let out = ""
  for (let i = 0; i < array.length; i++) out += array[i]
  return out
}

function fromDigits(text, length, max) {
  if (typeof text !== "string" || text.length !== length) return null
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    const v = text.charCodeAt(i) - 48
    if (!(v >= 0 && v <= max)) return null
    out[i] = v
  }
  return out
}

function packState(state) {
  return { edges: digits(state.edges), paint: digits(state.paint) }
}

function unpackState(saved, grid) {
  if (!saved) return null
  const edges = fromDigits(saved.edges, grid.edges.length, 2)
  const paint = fromDigits(saved.paint, grid.faces.length, 2)
  if (!edges || !paint) return null
  return { edges: edges, paint: paint }
}

function packEntry(e) {
  return { state: packState(e.state), branch: e.branch ? packState(e.branch) : null }
}

function unpackStack(saved, grid) {
  if (!Array.isArray(saved)) return []
  const out = []
  for (const item of saved.slice(-UNDO_MAX)) {
    const state = unpackState(item && item.state, grid)
    if (!state) return []
    const branch = item.branch ? unpackState(item.branch, grid) : null
    if (item.branch && !branch) return []
    out.push(entry(state, branch))
  }
  return out
}

// A clue a cell: its digit, or a dot where there is none.
function packClues(clues) {
  let out = ""
  for (let f = 0; f < clues.length; f++) out += clues[f] < 0 ? "." : clues[f]
  return out
}

// A puzzle as plain JSON: what a worker sends back and what goes to disk.
// The answer is a digit an edge, 1 where the loop runs.
export function packPuzzle(puzzle) {
  const grid = makeGrid(puzzle.grid)
  const answer = new Uint8Array(grid.edges.length)
  for (const e of puzzle.loop) answer[e] = 1
  return {
    grid: { kind: "square", rows: puzzle.grid.rows, cols: puzzle.grid.cols },
    clues: packClues(puzzle.clues),
    answer: digits(answer),
    id: puzzle.id,
    seed: puzzle.seed,
    difficulty: puzzle.difficulty,
    gradedAs: puzzle.gradedAs,
  }
}

// The puzzle and its grid, or null if the data is not a square puzzle of a
// size this game plays whose stored answer is one loop meeting every clue.
export function unpackPuzzle(saved) {
  try {
    if (!saved || !saved.grid || saved.grid.kind !== "square") return null
    const rows = saved.grid.rows
    const cols = saved.grid.cols
    if (!playable(rows, cols)) return null
    const spec = { kind: "square", rows: rows, cols: cols }
    const grid = makeGrid(spec)
    const text = saved.clues
    if (typeof text !== "string" || text.length !== grid.faces.length) return null
    const clues = new Int8Array(grid.faces.length)
    for (let f = 0; f < clues.length; f++) {
      const ch = text.charCodeAt(f)
      if (ch === 46) clues[f] = NO_CLUE
      else if (ch >= 48 && ch <= 51) clues[f] = ch - 48
      else return null
    }
    const answer = fromDigits(saved.answer, grid.edges.length, 1)
    if (!answer) return null
    const loop = []
    for (let e = 0; e < answer.length; e++) if (answer[e] === 1) loop.push(e)
    const parsed = tryParseId(String(saved.id || "").slice(0, 64))
    if (!parsed || parsed.grid.kind !== "square" || parsed.grid.rows !== rows || parsed.grid.cols !== cols) return null
    const puzzle = {
      grid: spec,
      clues: clues,
      loop: loop,
      id: formatId(parsed),
      seed: parsed.seed,
      difficulty: parsed.difficulty,
      gradedAs: DIFFICULTIES.indexOf(saved.gradedAs) !== -1 ? saved.gradedAs : parsed.difficulty,
    }
    if (!isSolved(grid, puzzle, { edges: answer, paint: new Uint8Array(grid.faces.length) })) return null
    return { puzzle: puzzle, grid: grid }
  } catch (e) {
    return null
  }
}

export function packSession(session) {
  return {
    puzzle: packPuzzle(session.puzzle),
    state: packState(session.state),
    branch: session.branch ? packState(session.branch) : null,
    undo: session.undo.map(packEntry),
    redo: session.redo.map(packEntry),
  }
}

// { session, grid }, or null. A damaged undo stack costs only the stack; a
// damaged board costs the progress but keeps the puzzle.
export function unpackSession(saved) {
  const got = unpackPuzzle(saved && saved.puzzle)
  if (!got) return null
  const session = newSession(got.puzzle, got.grid)
  const state = unpackState(saved.state, got.grid)
  if (!state) return { session: session, grid: got.grid }
  session.state = state
  session.branch = saved.branch ? unpackState(saved.branch, got.grid) : null
  session.undo = unpackStack(saved.undo, got.grid)
  session.redo = unpackStack(saved.redo, got.grid)
  session.solved = isSolved(got.grid, got.puzzle, state)
  if (session.solved) session.branch = null
  return { session: session, grid: got.grid }
}

// ---------------------------------------------------------- saved puzzles
//
// Kept only when the player asks, as dealt (no marks), newest first, until
// removed. An entry is { puzzle, savedAt }, the puzzle as packPuzzle() wrote
// it, so dealing one again needs no generating.

export const SAVED_MAX = 60

export function savedEntry(puzzle, now) {
  return { puzzle: packPuzzle(puzzle), savedAt: now }
}

export function isSaved(saved, id) {
  return saved.some((e) => e.puzzle.id === id)
}

export function withSaved(saved, item) {
  return [item].concat(withoutSaved(saved, item.puzzle.id)).slice(0, SAVED_MAX)
}

export function withoutSaved(saved, id) {
  return saved.filter((e) => e.puzzle.id !== id)
}

// The entries of a list read from disk that really are puzzles, each once.
export function unpackSaved(list) {
  const out = []
  if (!Array.isArray(list)) return out
  for (const item of list.slice(0, SAVED_MAX * 2)) {
    const got = unpackPuzzle(item && item.puzzle)
    if (!got || isSaved(out, got.puzzle.id)) continue
    const at = item.savedAt
    out.push({ puzzle: packPuzzle(got.puzzle), savedAt: Number.isFinite(at) && at > 0 ? at : 0 })
    if (out.length === SAVED_MAX) break
  }
  return out
}

// --------------------------------------------------------------- typed ids

// What a typed puzzle id asks for: { grid, difficulty, seed }, or { error }
// naming why not: "id.bad" for something that is not an id, "id.shape" for
// a board that is not square cells, "id.size" for a size this game does not
// deal.
export function requestFromId(text) {
  const parsed = tryParseId(String(text || "").slice(0, 64))
  if (!parsed) return { error: "id.bad" }
  if (parsed.grid.kind !== "square") return { error: "id.shape" }
  const rows = parsed.grid.rows
  const cols = parsed.grid.cols
  if (!playable(rows, cols)) return { error: "id.size" }
  return { grid: { kind: "square", rows: rows, cols: cols }, difficulty: parsed.difficulty, seed: parsed.seed }
}

// The id a request names: what the pantry is labelled with.
export function idOf(request) {
  return formatId({ grid: request.grid, difficulty: request.difficulty, seed: request.seed })
}

// --------------------------------------------------------------- the timer

// "0:07", "12:30", "1:02:03".
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const two = (n) => (n < 10 ? "0" : "") + n
  return h > 0 ? h + ":" + two(m) + ":" + two(s) : m + ":" + two(s)
}
