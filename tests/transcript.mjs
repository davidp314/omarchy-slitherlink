// One long deterministic exercise of the engine and the plugin's logic, as
// lines of text. tests/run.sh runs it in Node and in Qt's JavaScript engine
// and compares the two: the engine was written for browsers, and this is the
// proof that the shell's engine plays the same game, move for move.

import { generate } from "../engine/generator.mjs"
import { hint, hintText, mistake } from "../engine/hint.mjs"
import { isSolved, setEdge, setPaint, LINE, CROSS, INSIDE, OUTSIDE } from "../engine/engine.mjs"
import { grade, countSolutions } from "../engine/solver.mjs"
import * as Session from "../logic/session.mjs"
import * as View from "../logic/view.mjs"

export const CASES = [
  [5, 5, "easy", 1], [5, 5, "hard", 2], [7, 7, "easy", 2], [7, 7, "medium", 3],
  [7, 7, "hard", 5], [7, 7, "expert", 1], [8, 8, "expert", 4], [10, 10, "medium", 4],
  [10, 10, "hard", 12], [6, 9, "hard", 9], [12, 5, "medium", 7], [12, 12, "easy", 3],
]

function digits(array) {
  let out = ""
  for (let i = 0; i < array.length; i++) out += array[i]
  return out
}

function describe(h) {
  const a = h.anchor
  const anchor = a.face !== undefined ? "f" + a.face : a.vertex !== undefined ? "v" + a.vertex : "e" + a.edge
  const marks = h.edges.map((m) => m.e + "=" + m.mark).join(",") + (h.paint.length ? " p" + h.paint.map((m) => m.f + "=" + m.paint).join(",") : "")
  return [h.kind, h.rule, h.tier, h.scope, anchor, marks].join(" ")
}

function drawn(view) {
  return view.edges.map((e) => "" + e.mark + (e.implied ? "i" : "") + (e.auto ? "a" : "") + (e.pencil ? "p" : "") + (e.first ? "f" : "") + (e.looped ? "l" : "")).join("")
    + "|" + view.faces.map((f) => "" + f.paint + (f.met ? "m" : f.over ? "o" : f.starved ? "s" : ".") + (f.pencil ? "p" : "") + (f.clash ? "c" : "")).join("")
    + "|" + view.met + "/" + view.total + " " + view.lines
}

export function transcript() {
  const lines = []
  for (const c of CASES) {
    const puzzle = generate({ grid: { kind: "square", rows: c[0], cols: c[1] }, difficulty: c[2], seed: c[3] })
    const grid = Session.gridOf(puzzle)
    const packed = Session.packPuzzle(puzzle)
    lines.push("puzzle " + puzzle.id + " as " + puzzle.gradedAs + " attempts " + puzzle.attempts + " clues " + packed.clues
      + " answer " + packed.answer + " grade " + grade(grid, puzzle.clues) + " count " + countSolutions(grid, puzzle.clues, 3))

    // Through a worker's message and the state file, and back.
    const revived = Session.unpackPuzzle(JSON.parse(JSON.stringify(packed)))
    lines.push("  revived " + (revived !== null && digits(revived.puzzle.clues) === digits(puzzle.clues)
      && revived.puzzle.loop.join() === puzzle.loop.slice().sort((a, b) => a - b).join()))

    const autoX = ["off", "zeros", "all"][c[3] % 3]
    let session = Session.newSession(puzzle, grid)
    let presses = 0
    while (!session.solved && presses < 3000) {
      const h = hint(grid, puzzle, session.state, Session.historyOf(session), { branch: session.branch, autoX: autoX })
      if (!h) break
      presses++
      lines.push("  " + describe(h) + " :: " + hintText(h, puzzle))
      const placed = Session.applyHint(session.state, h)
      const next = Session.moved(session, grid, placed.state, placed.last, 0)
      if (!next) { lines.push("  STUCK"); break }
      session = next

      if (presses === 2) session = Session.openBranch(session) || session
      if (presses === 5) {
        lines.push("  branch " + drawn(View.derive(grid, session, autoX)))
        session = Session.keepBranch(session) || session
      }
      if (presses === 6) {
        // A wrong line, noticed, and taken back; then a wrong paint.
        let wrong = -1
        for (let e = 0; e < grid.edges.length && wrong < 0; e++) {
          if (puzzle.loop.indexOf(e) === -1 && session.state.edges[e] === 0) wrong = e
        }
        if (wrong >= 0) {
          const bad = Session.moved(session, grid, setEdge(session.state, wrong, LINE), wrong, 0)
          const m = hint(grid, puzzle, bad.state, Session.historyOf(bad), { branch: bad.branch, autoX: autoX })
          const same = mistake(grid, puzzle, bad.state, Session.historyOf(bad), { branch: bad.branch })
          lines.push("  mistake " + describe(m) + " :: " + hintText(m, puzzle) + " rewind " + Session.rewindSteps(m, bad.undo.length)
            + " check " + (same !== null && same.anchor.edge === m.anchor.edge))
          lines.push("  wrong " + drawn(View.derive(grid, bad, autoX)))
          const back = Session.undo(bad)
          lines.push("  undone " + (digits(back.state.edges) === digits(session.state.edges)))
          const again = Session.redo(back, grid)
          lines.push("  redone " + (digits(again.state.edges) === digits(bad.state.edges)))
          const crossed = Session.moved(session, grid, setEdge(session.state, wrong, CROSS), wrong, 0)
          lines.push("  crossed " + (mistake(grid, puzzle, crossed.state, Session.historyOf(crossed), {}) === null))
        }
        const painted = Session.moved(session, grid, setPaint(setPaint(session.state, 0, INSIDE), 1, OUTSIDE), -1, 0)
        const p = hint(grid, puzzle, painted.state, Session.historyOf(painted), { autoX: autoX })
        lines.push("  painted " + (p ? describe(p) : "none") + " " + drawn(View.derive(grid, painted, autoX)).length)
      }
      if (presses % 7 === 0) {
        const kept = JSON.parse(JSON.stringify(Session.packSession(session)))
        const back = Session.unpackSession(kept)
        lines.push("  saved " + (back !== null && digits(back.session.state.edges) === digits(session.state.edges)
          && back.session.undo.length === session.undo.length))
      }
    }
    const view = View.derive(grid, session, autoX)
    lines.push("  solved " + isSolved(grid, puzzle, session.state) + " in " + presses + " presses, "
      + session.undo.length + " steps, view " + drawn(view))

    // Every edge's own midpoint belongs to it, and every cell's centre to it.
    let hits = 0
    for (let e = 0; e < grid.edges.length; e++) {
      const mid = View.edgeMid(grid, e)
      const hit = View.targetAt(grid, mid.x, mid.y)
      if (hit && hit.edge === e && View.edgeUnderDrag(grid, mid.x + 3, mid.y - 3) === e) hits++
    }
    let own = 0
    for (let f = 0; f < grid.faces.length; f++) {
      const hit = View.targetAt(grid, grid.faces[f].cx + 9, grid.faces[f].cy - 9)
      if (hit && hit.face === f) own++
    }
    const flood = View.wash(grid, session.state, View.edgeMid(grid, puzzle.loop[0]))
    lines.push("  hits " + hits + "/" + grid.edges.length + " cells " + own + "/" + grid.faces.length
      + " inside " + flood.filter((cell) => cell.inside).length + " " + Math.round(flood[flood.length - 1].delay * 1000)
      + " centre " + View.centreFace(grid))
  }
  return lines
}
