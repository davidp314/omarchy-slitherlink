// The WorkerScript that makes puzzles, on a thread of its own: a Hard board
// takes the generator thousands of runs of the solver, and the thread it
// would otherwise run on is the one that draws the bar.
//
// In:  { request, grid: { kind, rows, cols }, difficulty, seed }
// Out: { request, ok: true, puzzle }   the puzzle as packPuzzle() writes it
//      { request, ok: false, error }
//
// Every failure comes back as a message; nothing is thrown into the shell.

import { generate } from "./generator.mjs"
import { packPuzzle } from "../logic/session.mjs"

WorkerScript.onMessage = function(message) {
  const request = message ? message.request : -1
  try {
    const puzzle = generate({ grid: message.grid, difficulty: message.difficulty, seed: message.seed })
    WorkerScript.sendMessage({ request: request, ok: true, puzzle: packPuzzle(puzzle) })
  } catch (e) {
    WorkerScript.sendMessage({ request: request, ok: false, error: String((e && e.message) || e) })
  }
}
