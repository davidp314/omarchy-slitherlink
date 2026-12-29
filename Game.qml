import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "ui"
import "engine/engine.mjs" as Engine
import "engine/hint.mjs" as Hints
import "logic/session.mjs" as Session
import "logic/view.mjs" as View

// The game: one session, the board it is played on, and everything round it.
// Panel.qml gives it a window and a file; nothing here knows about either, so
// tests/ can run it with no shell at all.
//
// The rules live in engine/ and the moves in logic/session.mjs. This file
// turns keys and clicks into those moves and keeps what is shown in step:
// `session` is replaced, never changed in place, and every replacement goes
// through commit().
FocusScope {
  id: root

  // Set once the saved game (or the lack of one) has been read.
  property bool ready: false

  property var session: null
  property var grid: null
  property var view: null

  // What New puzzle will make, and the number each size and difficulty has
  // got to: "no. 6" is the same puzzle on every machine.
  property int nextRows: 7
  property int nextCols: 7
  property string nextDifficulty: "medium"
  property var seeds: ({})

  // The hint or mistake on show, and how many presses in: 1 where, 2 why.
  property var hint: null
  property int hintStage: 0
  property bool checking: false
  property int rewindBy: 0

  // The line under the board. A key into i18n/, or "text" for the engine's
  // own sentence in noteText (the hints, which are English only).
  property string noteKey: ""
  property string noteText: ""
  property var noteArgs: []
  property bool noteAlert: false

  property int cursor: -1
  // A what-if that has broken a rule, and what to do about it: null, or
  // Session.refutation()'s answer.
  property var refuted: null
  // What o would mark: the opposite of an open what-if's first mark, when it
  // has exactly one.
  readonly property var turned: session && grid && branching ? Session.opposite(grid, session) : null
  readonly property bool turnable: !!turned && (turned.edge !== undefined || turned.face !== undefined)
  // The sheet over the board: "new", "keys" or none. `shownSheet` is the last
  // one opened, which stays drawn while it fades out.
  property string sheet: ""
  property string shownSheet: "new"
  onSheetChanged: if (sheet !== "") shownSheet = sheet
  // In the New puzzle sheet: the row the keys are on (0 size, 1 rows,
  // 2 columns, 3 difficulty, 4 the saved shelf), the saved puzzle chosen, and
  // what is wrong with the id that was typed (a key into i18n/).
  property int sheetRow: 0
  property int savedIndex: 0
  property string idError: ""
  property bool dealing: false
  property int request: 0
  // What was last asked for; `counted` is whether it uses up the next number
  // of its size and difficulty (a typed id does not).
  property var asked: null
  property var wash: []

  // The pantry: the next puzzle New puzzle would deal, made on a second
  // thread while this one is played, so the wait for it is usually nothing.
  // `pantry` is { id, puzzle } once made; `pantryAsked` the id being made.
  property var pantry: null
  property string pantryAsked: ""
  property int pantryRequest: 0

  // The options. The helper crosses round the 0s from the start; the rest
  // are off.
  property string autoX: "zeros"
  property bool showMistakes: false
  property bool showTimer: false
  property bool sound: false
  onAutoXChanged: if (session && grid) view = View.derive(grid, session, autoX)

  // Puzzles kept with Save: [{ puzzle, savedAt }], newest first.
  property var saved: []
  readonly property bool isSaved: !!session && Session.isSaved(saved, session.puzzle.id)

  // The clock runs while the window is open on an unsolved puzzle, whether
  // or not it is shown, and is kept with the game. Nothing ticks unless it
  // is shown: the time is worked out from when the clock last started.
  property bool active: true
  property real elapsedBase: 0
  property real runningSince: 0
  property string clockText: "0:00"
  readonly property bool clockRunning: ready && active && !!session && !solved && !dealing
  onClockRunningChanged: {
    var now = Date.now()
    if (clockRunning) {
      runningSince = now
    } else if (runningSince > 0) {
      elapsedBase += now - runningSince
      runningSince = 0
    }
    clockText = Session.formatElapsed(elapsed())
  }

  function elapsed() {
    return elapsedBase + (runningSince > 0 ? Date.now() - runningSince : 0)
  }

  Timer {
    interval: 1000
    repeat: true
    triggeredOnStart: true
    running: root.clockRunning && root.showTimer
    onTriggered: root.clockText = Session.formatElapsed(root.elapsed())
  }

  // Loaded only while sound is on, so with it off no audio stream is opened.
  Loader {
    id: sounds
    active: root.sound
    source: "ui/Sounds.qml"
  }

  function play(name) {
    if (sounds.item) sounds.item.play(name)
  }

  readonly property var sizes: [5, 7, 10, 12, 15]
  readonly property int minSide: Session.MIN_SIDE
  readonly property int maxSide: Session.MAX_SIDE
  readonly property var difficulties: Session.offeredDifficulties(nextRows, nextCols)
  readonly property bool solved: !!session && session.solved
  readonly property bool branching: !!session && session.branch !== null
  readonly property bool playable: !!session && !solved && !dealing && sheet === ""

  // The game changed in a way worth writing down.
  signal changed()

  // For tools/look.sh, which aims a mouse at the board.
  readonly property alias chart: chart

  Palette { id: pal }
  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  // ------------------------------------------------------------- the note

  function say(key, args, alert) {
    noteKey = key || ""
    noteArgs = args || []
    noteText = ""
    noteAlert = alert === true
  }

  function sayText(text, alert) {
    noteKey = "text"
    noteText = String(text || "")
    noteArgs = []
    noteAlert = alert === true
  }

  // The line that stands when nothing else has been said: a what-if that
  // has broken a rule, a what-if, or nothing.
  function standingNote() {
    if (refuted) say(refuted.edge !== undefined || refuted.face !== undefined ? "note.refuted" : "note.broken", [], true)
    else say(branching ? "note.branch" : "")
  }

  function clearHint() {
    hint = null
    hintStage = 0
    checking = false
    rewindBy = 0
  }

  // ------------------------------------------------------------ the moves

  // Every change to the game ends here. `note` is a line to show for it and
  // `effect` the sound it makes, both optional.
  function commit(next, note, effect) {
    var wasSolved = solved
    session = next
    view = View.derive(grid, next, autoX)
    clearHint()
    refuted = Session.refutation(grid, next)
    if (next.solved && !wasSolved) {
      var origin = next.last >= 0 ? View.edgeMid(grid, next.last) : { x: grid.bounds.w / 2, y: grid.bounds.h / 2 }
      wash = View.wash(grid, next.state, origin)
      if (showTimer) say("note.solvedIn", [Session.formatElapsed(elapsed())])
      else say("note.solved")
      play("win")
    } else {
      if (effect) play(effect)
      if (!next.solved) wash = []
      if (note && !refuted) say(note)
      else standingNote()
    }
    changed()
  }

  // Put a mark on an edge: 0 none, 1 a line, 2 a cross.
  function mark(edge, value, gesture) {
    if (!playable || edge < 0 || edge >= grid.edges.length) return
    var next = Session.moved(session, grid, Engine.setEdge(session.state, edge, value), edge, gesture || 0)
    if (next) commit(next, "", value === 1 ? "line" : "cross")
  }

  // Paint a cell: 0 none, 1 inside, 2 outside.
  function paint(face, value, gesture) {
    if (!playable || face < 0 || face >= grid.faces.length) return
    var next = Session.moved(session, grid, Engine.setPaint(session.state, face, value), -1, gesture || 0)
    if (next) commit(next, "", "cross")
  }

  function undo() {
    if (!session || dealing) return
    var next = Session.undo(session)
    if (next) commit(next)
  }

  function redo() {
    if (!session || dealing) return
    var next = Session.redo(session, grid)
    if (next) commit(next)
  }

  function startOver() {
    if (!playable || branching) return
    var next = Session.startOver(session, grid)
    if (next) commit(next)
  }

  function branchOrKeep() {
    if (!playable) return
    var next = branching ? Session.keepBranch(session) : Session.openBranch(session)
    if (next) commit(next, branching ? "note.kept" : "")
  }

  function abandon() {
    if (!playable || !branching) return
    var next = Session.abandonBranch(session)
    if (next) commit(next, "note.abandoned")
  }

  // Open a what-if for the mark that is about to be made (ctrl and a click).
  function suppose() {
    if (!playable || branching) return
    var next = Session.openBranch(session)
    if (next) commit(next)
  }

  // Go back to where the what-if began and mark the opposite of its first
  // mark. Always there while a what-if is open: the game offers it when a
  // rule is broken, but the player may see that coming first. A what-if
  // with no one first mark is left alone; Abandon is its own key.
  function refute() {
    if (!playable || !branching) return
    var turned = Session.opposite(grid, session)
    if (!turned) return
    if (turned.edge === undefined && turned.face === undefined) {
      say("note.noOpposite")
      return
    }
    var next = Session.refute(session, grid, turned)
    if (next) commit(next, "note.opposite", turned.mark === 1 ? "line" : "cross")
  }

  // ------------------------------------------------------- hint and check

  function findHint(mistakesOnly) {
    var find = mistakesOnly ? Hints.mistake : Hints.hint
    return find(grid, session.puzzle, session.state, Session.historyOf(session), { branch: session.branch, autoX: autoX })
  }

  function showHint(found, stage) {
    hint = found
    hintStage = stage
    rewindBy = stage >= 2 ? Session.rewindSteps(found, session.undo.length) : 0
    if (stage === 1) say("note.look")
    else sayText(Hints.hintText(found, session.puzzle), found.kind === "mistake")
  }

  // Three presses: where to look, why, then the move as one undoable step.
  function pressHint() {
    if (!playable) return
    if (!hint || checking || hintStage === 0) {
      var found = findHint(false)
      if (!found) return
      checking = false
      showHint(found, 1)
      return
    }
    var stage = Session.nextHintStage(hintStage, hint)
    if (stage === 2) {
      showHint(hint, 2)
      return
    }
    if (stage === 3) {
      var placed = Session.applyHint(session.state, hint)
      var next = Session.moved(session, grid, placed.state, placed.last, 0)
      if (next) commit(next, "", "line")
      else clearHint()
    }
  }

  // Two presses: is anything wrong, then where.
  function pressCheck() {
    if (!playable) return
    var found = findHint(true)
    if (!found) {
      clearHint()
      say(Session.isBlank(session.state) ? "note.blank" : "note.clean")
      return
    }
    if (checking) {
      showHint(found, 2)
      return
    }
    clearHint()
    checking = true
    say("note.wrong", [], true)
  }

  function rewind() {
    if (!playable || rewindBy < 1) return
    var next = Session.rewind(session, rewindBy)
    if (next) commit(next)
  }

  // ---------------------------------------------------------- new puzzles

  function seedKey(rows, cols, difficulty) {
    return rows + "x" + cols + ":" + difficulty
  }

  function nextSeed() {
    var seed = seeds[seedKey(nextRows, nextCols, nextDifficulty)]
    return seed >= 1 ? seed : 1
  }

  // What the sheet describes: the next number of its size and difficulty.
  function nextRequest() {
    return { grid: { kind: "square", rows: nextRows, cols: nextCols }, difficulty: nextDifficulty, seed: nextSeed() }
  }

  // Deal a puzzle: the one the sheet describes, or `wanted`
  // ({ grid, difficulty, seed }, from a typed id). It comes off the pantry
  // shelf if it is there, is waited for if the pantry is making it, and is
  // otherwise made now.
  function deal(wanted) {
    if (dealing) return
    var want = wanted || nextRequest()
    asked = { grid: want.grid, difficulty: want.difficulty, seed: want.seed, counted: !wanted, id: Session.idOf(want) }
    closeSheet()
    clearHint()
    request++
    if (pantry && pantry.id === asked.id) {
      var stocked = pantry.puzzle
      pantry = null
      dealt({ request: request, ok: true, puzzle: stocked })
      return
    }
    dealing = true
    say("note.dealing")
    if (pantryAsked === asked.id) return
    worker.sendMessage({ request: request, grid: asked.grid, difficulty: asked.difficulty, seed: asked.seed })
  }

  function dealId(text) {
    var wanted = Session.requestFromId(text)
    if (wanted.error) {
      idError = wanted.error
      return
    }
    deal(wanted)
  }

  function dealt(message) {
    if (!message || message.request !== request) return
    dealing = false
    var got = message.ok ? Session.unpackPuzzle(message.puzzle) : null
    if (!got) {
      if (message.error) console.warn("slitherlink: generate failed:", message.error)
      say("note.failed", [], true)
      return
    }
    if (asked && asked.counted) {
      var used = Object.assign({}, seeds)
      used[seedKey(asked.grid.rows, asked.grid.cols, asked.difficulty)] = got.puzzle.seed + 1
      seeds = used
    }
    take(Session.newSession(got.puzzle, got.grid), got.grid, 0)
    if (got.puzzle.gradedAs !== got.puzzle.difficulty) {
      say("note.graded", [strings.t("difficulty." + got.puzzle.difficulty), strings.t("difficulty." + got.puzzle.gradedAs)])
    }
    changed()
    stock()
  }

  // Have the pantry make what New puzzle would deal next, unless it has it
  // or is busy; when it finishes it is asked again, so it follows the sheet.
  function stock() {
    if (!ready || pantryAsked !== "") return
    var want = nextRequest()
    var id = Session.idOf(want)
    if (pantry && pantry.id === id) return
    if (session && session.puzzle.id === id) return
    pantryAsked = id
    pantryRequest++
    pantryWorker.sendMessage({ request: pantryRequest, grid: want.grid, difficulty: want.difficulty, seed: want.seed })
  }

  function stocked(message) {
    if (!message || message.request !== pantryRequest) return
    var id = pantryAsked
    pantryAsked = ""
    if (message.ok) {
      if (dealing && asked && asked.id === id) {
        dealt({ request: request, ok: true, puzzle: message.puzzle })
        return
      }
      pantry = { id: id, puzzle: message.puzzle }
      changed()
    } else if (dealing && asked && asked.id === id) {
      dealt({ request: request, ok: false, error: message.error })
      return
    } else {
      // Do not ask for the same failure again and again.
      return
    }
    stock()
  }

  // ------------------------------------------------------- saved puzzles

  function toggleSave() {
    if (!session) return
    var id = session.puzzle.id
    if (Session.isSaved(saved, id)) {
      saved = Session.withoutSaved(saved, id)
      say("note.unsaved")
    } else {
      saved = Session.withSaved(saved, Session.savedEntry(session.puzzle, Date.now()))
      say("note.saved")
    }
    savedIndex = 0
    changed()
  }

  function dealSaved(index) {
    if (dealing || index < 0 || index >= saved.length) return
    var got = Session.unpackPuzzle(saved[index].puzzle)
    if (!got) return
    closeSheet()
    take(Session.newSession(got.puzzle, got.grid), got.grid, 0)
    changed()
  }

  function removeSaved(index) {
    if (index < 0 || index >= saved.length) return
    saved = Session.withoutSaved(saved, saved[index].puzzle.id)
    savedIndex = Math.max(0, Math.min(savedIndex, saved.length - 1))
    if (saved.length === 0 && sheetRow === 4) sheetRow = 3
    changed()
  }

  // -------------------------------------------------------------- options

  function toggleOption(name) {
    var on
    if (name === "autox") {
      autoX = autoX === "off" ? "zeros" : autoX === "zeros" ? "all" : "off"
      // A hint on show was worked out for the crosses then on show.
      clearHint()
      say("note.autox." + autoX)
      changed()
      return
    }
    if (name === "mistakes") on = showMistakes = !showMistakes
    else if (name === "timer") on = showTimer = !showTimer
    else if (name === "sound") on = sound = !sound
    else return
    say("note." + name + (on ? ".on" : ".off"))
    changed()
  }

  // Put a session on the board, new or read back from disk.
  function take(next, nextGrid, elapsedMs) {
    // The old game goes first, so nothing draws one puzzle's marks on
    // another's grid and the old clock stops before the new one is set.
    session = null
    view = null
    clearHint()
    elapsedBase = elapsedMs > 0 ? elapsedMs : 0
    cursor = -1
    refuted = null
    wash = []
    grid = nextGrid
    view = View.derive(nextGrid, next, autoX)
    session = next
    if (next.solved) wash = View.wash(nextGrid, next.state, { x: nextGrid.bounds.w / 2, y: nextGrid.bounds.h / 2 })
    say(next.solved ? "note.solved" : next.branch ? "note.branch" : "")
    runningSince = clockRunning ? Date.now() : 0
    clockText = Session.formatElapsed(elapsed())
  }

  // ------------------------------------------------------------ the sheet

  function openNew() {
    if (dealing) return
    sheetRow = 0
    savedIndex = 0
    idError = ""
    sheet = "new"
  }

  function closeSheet() {
    var was = sheet
    sheet = ""
    idError = ""
    newSheet.blur()
    if (was === "new") stock()
  }

  // Left and right on the sheet's current row.
  function adjust(by) {
    if (sheetRow === 0) stepSize(by)
    else if (sheetRow === 1) setSize(nextRows + by, nextCols)
    else if (sheetRow === 2) setSize(nextRows, nextCols + by)
    else if (sheetRow === 3) stepDifficulty(by)
    else savedIndex = Math.max(0, Math.min(saved.length - 1, savedIndex + by))
  }

  function setSize(rows, cols) {
    nextRows = Math.max(minSide, Math.min(maxSide, rows))
    nextCols = Math.max(minSide, Math.min(maxSide, cols))
    if (difficulties.indexOf(nextDifficulty) === -1) nextDifficulty = difficulties[difficulties.length - 1]
  }

  // To the next square preset up or down, from wherever the size is now.
  function stepSize(by) {
    var side = Math.max(nextRows, nextCols)
    var at = -1
    for (var i = 0; i < sizes.length; i++) {
      if (by > 0 ? sizes[i] > side || (sizes[i] === side && nextRows !== nextCols) : sizes[i] < side) {
        at = i
        if (by > 0) break
      }
    }
    if (at >= 0) setSize(sizes[at], sizes[at])
    else if (nextRows !== nextCols) setSize(side, side)
  }

  function stepDifficulty(by) {
    var at = Math.max(0, difficulties.indexOf(nextDifficulty))
    nextDifficulty = difficulties[Math.max(0, Math.min(difficulties.length - 1, at + by))]
  }

  // -------------------------------------------------- to the file and back

  // The game as the save file holds it; `bare` leaves the undo history out.
  function snapshot(bare) {
    var current = session ? Session.packSession(session) : null
    if (current && bare) { current.undo = []; current.redo = [] }
    if (current) current.elapsed = Math.round(elapsed())
    return JSON.stringify({
      v: 1,
      settings: { autoX: autoX, mistakes: showMistakes, timer: showTimer, sound: sound },
      next: { rows: nextRows, cols: nextCols, difficulty: nextDifficulty },
      seeds: seeds,
      current: current,
      saved: saved,
      pantry: pantry ? pantry.puzzle : null,
    })
  }

  // Read a saved game. The file is checked before it is believed, and an
  // unreadable one is simply a first run: a puzzle is dealt.
  function restore(text) {
    var kept = null
    try {
      if (typeof text === "string" && text.length > 0 && text.length < 8000000) kept = JSON.parse(text)
    } catch (e) {
      kept = null
    }
    if (kept && typeof kept === "object") {
      var options = kept.settings
      if (options && typeof options === "object") {
        if (options.autoX === "off" || options.autoX === "zeros" || options.autoX === "all") autoX = options.autoX
        if (typeof options.mistakes === "boolean") showMistakes = options.mistakes
        if (typeof options.timer === "boolean") showTimer = options.timer
        if (typeof options.sound === "boolean") sound = options.sound
      }
      var next = kept.next
      if (next && Session.playable(next.rows, next.cols)) {
        setSize(next.rows, next.cols)
        if (difficulties.indexOf(next.difficulty) !== -1) nextDifficulty = next.difficulty
      }
      var counted = ({})
      var names = kept.seeds && typeof kept.seeds === "object" ? Object.keys(kept.seeds).slice(0, 800) : []
      for (var i = 0; i < names.length; i++) {
        var seed = kept.seeds[names[i]]
        if (/^\d{1,2}x\d{1,2}:[a-z]{4,6}$/.test(names[i]) && Number.isSafeInteger(seed) && seed >= 1) counted[names[i]] = seed
      }
      seeds = counted
      saved = Session.unpackSaved(kept.saved)
      var shelved = Session.unpackPuzzle(kept.pantry)
      if (shelved) pantry = { id: shelved.puzzle.id, puzzle: Session.packPuzzle(shelved.puzzle) }
      var got = Session.unpackSession(kept.current)
      if (got) {
        var spent = kept.current.elapsed
        take(got.session, got.grid, Number.isFinite(spent) && spent > 0 && spent < 8.64e9 ? spent : 0)
      }
    }
    ready = true
    if (!session) deal()
    else stock()
  }

  WorkerScript {
    id: worker
    source: "engine/gen-worker.mjs"
    onMessage: function(message) { root.dealt(message) }
  }

  WorkerScript {
    id: pantryWorker
    source: "engine/gen-worker.mjs"
    onMessage: function(message) { root.stocked(message) }
  }

  // ------------------------------------------------------------- the keys

  // An arrow: move the cursor a cell.
  function towards(direction) {
    if (!grid) return
    if (cursor < 0 || cursor >= grid.faces.length) {
      cursor = View.centreFace(grid)
      return
    }
    var to = View.neighbour(grid, cursor, direction)
    if (to >= 0) cursor = to
  }

  // Shift and an arrow: a line (1) on that side of the cell, or none. Ctrl
  // and an arrow: a cross (2), or none.
  function markTowards(direction, value) {
    if (!grid || cursor < 0) {
      towards(direction)
      return
    }
    var side = View.sideOf(grid, cursor, direction)
    mark(side, session.state.edges[side] === value ? 0 : value, 0)
  }

  function paintCursor(backwards) {
    if (!playable) return
    if (cursor < 0) {
      cursor = View.centreFace(grid)
      return
    }
    var now = session.state.paint[cursor]
    paint(cursor, backwards ? (now === 0 ? 2 : now - 1) : (now + 1) % 3, 0)
  }

  // Every key, here and nowhere else, so a scripted key and a pressed one
  // cannot drift apart. Returns whether the key was used.
  function handleKey(key, shift, ctrl) {
    var direction = key === Qt.Key_Up ? 0 : key === Qt.Key_Right ? 1 : key === Qt.Key_Down ? 2 : key === Qt.Key_Left ? 3 : -1

    if (sheet === "keys") {
      // The options answer to their keys here too; anything else closes it.
      if (key === Qt.Key_A) toggleOption("autox")
      else if (key === Qt.Key_E) toggleOption("mistakes")
      else if (key === Qt.Key_T) toggleOption("timer")
      else if (key === Qt.Key_M) toggleOption("sound")
      else closeSheet()
      return true
    }
    if (sheet === "new") {
      var sideways = direction === 1 ? 1 : direction === 3 ? -1 : 0
      if (I18n.rightToLeft) sideways = -sideways
      if (key === Qt.Key_Escape || key === Qt.Key_N) closeSheet()
      else if (key === Qt.Key_Return || key === Qt.Key_Enter || key === Qt.Key_Space) {
        if (sheetRow === 4) dealSaved(savedIndex)
        else deal()
      }
      else if (key === Qt.Key_Tab || key === Qt.Key_I) newSheet.focusId()
      else if (direction === 0) sheetRow = Math.max(0, sheetRow - 1)
      else if (direction === 2) sheetRow = Math.min(saved.length > 0 ? 4 : 3, sheetRow + 1)
      else if (sideways !== 0) adjust(sideways)
      else if ((key === Qt.Key_Delete || key === Qt.Key_Backspace) && sheetRow === 4) removeSaved(savedIndex)
      else return false
      return true
    }

    if (direction >= 0) {
      if (!playable) return false
      if (shift) markTowards(direction, 1)
      else if (ctrl) markTowards(direction, 2)
      else towards(direction)
      return true
    }

    switch (key) {
    case Qt.Key_Space:
      paintCursor(shift)
      return true
    case Qt.Key_Z:
    case Qt.Key_U:
      if (shift) redo()
      else undo()
      return true
    case Qt.Key_Y:
      redo()
      return true
    case Qt.Key_R:
      if (ctrl) redo()
      else rewind()
      return true
    case Qt.Key_H:
      pressHint()
      return true
    case Qt.Key_C:
      pressCheck()
      return true
    case Qt.Key_B:
      if (shift) abandon()
      else branchOrKeep()
      return true
    case Qt.Key_O:
      refute()
      return true
    case Qt.Key_N:
      openNew()
      return true
    case Qt.Key_S:
      toggleSave()
      return true
    case Qt.Key_A:
      toggleOption("autox")
      return true
    case Qt.Key_E:
      toggleOption("mistakes")
      return true
    case Qt.Key_T:
      toggleOption("timer")
      return true
    case Qt.Key_M:
      toggleOption("sound")
      return true
    case Qt.Key_Question:
    case Qt.Key_Slash:
      sheet = "keys"
      return true
    case Qt.Key_Escape:
      if (hint || checking) { clearHint(); standingNote() }
      else if (cursor >= 0) cursor = -1
      else return false
      return true
    }
    return false
  }

  focus: true
  // While an id is being typed the keys are the field's: what it does not
  // use (up, down, letters its validator refuses) must not play the game.
  readonly property bool typing: newSheet.typing
  Keys.onPressed: function(event) {
    if (root.typing) {
      event.accepted = true
      return
    }
    if (root.handleKey(event.key, (event.modifiers & Qt.ShiftModifier) !== 0, (event.modifiers & Qt.ControlModifier) !== 0))
      event.accepted = true
  }

  // ------------------------------------------------------------ the page

  readonly property int gutter: Style.spacing.panelPadding

  Item {
    id: header

    anchors { top: parent.top; left: parent.left; right: parent.right; margins: root.gutter }
    height: Math.max(title.implicitHeight, progress.implicitHeight)

    Row {
      id: heading
      anchors.left: parent.left
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.spacing.xl

      Label {
        id: title
        anchors.baseline: parent.verticalCenter
        anchors.baselineOffset: Math.round(font.pixelSize * 0.36)
        text: strings.t("title")
        color: pal.ink
        font.pixelSize: Style.font.display
        font.weight: Font.DemiBold
      }

      Label {
        anchors.baseline: title.baseline
        visible: !!root.session
        text: root.session
          ? strings.t("header.puzzle")
              .arg(I18n.formatNumber(root.session.puzzle.grid.rows))
              .arg(I18n.formatNumber(root.session.puzzle.grid.cols))
              .arg(strings.t("difficulty." + root.session.puzzle.gradedAs))
              .arg(I18n.formatNumber(root.session.puzzle.seed))
          : ""
        color: pal.quiet
        font.pixelSize: Style.font.subtitle
      }

      Label {
        anchors.baseline: title.baseline
        visible: root.branching
        text: strings.t("header.branch")
        color: pal.branch
        font.pixelSize: Style.font.subtitle
      }
    }

    Label {
      id: clock
      anchors.right: progress.visible ? progress.left : parent.right
      anchors.rightMargin: progress.visible ? Style.spacing.huge : 0
      anchors.baseline: progress.baseline
      visible: root.showTimer && !!root.session && heading.width + implicitWidth + Style.spacing.huge <= header.width
      text: root.clockText
      color: pal.quiet
      font.pixelSize: Style.font.subtitle
    }

    Label {
      id: progress
      anchors.right: parent.right
      anchors.baseline: parent.verticalCenter
      anchors.baselineOffset: Math.round(title.font.pixelSize * 0.36)
      // The first thing to go when the window is narrow.
      visible: !!root.view && heading.width + implicitWidth + Style.spacing.huge * 2 + (root.showTimer ? clock.implicitWidth : 0) <= header.width
      text: root.view
        ? strings.tn("header.progress", root.view.total)
            .arg(I18n.formatNumber(root.view.met))
            .arg(I18n.formatNumber(root.view.total))
        : ""
      color: root.solved ? pal.accent : pal.quiet
      font.pixelSize: Style.font.subtitle
    }
  }

  Board {
    id: chart

    anchors {
      top: header.bottom; bottom: note.top; left: parent.left; right: parent.right
      topMargin: root.gutter; bottomMargin: Style.spacing.lg
      leftMargin: root.gutter; rightMargin: root.gutter
    }
    colors: pal
    grid: root.grid
    puzzle: root.session ? root.session.puzzle : null
    position: root.session ? root.session.state : null
    view: root.view
    hint: root.hint
    hintStage: root.hintStage
    cursor: root.cursor
    branching: root.branching
    solved: root.solved
    wash: root.wash
    interactive: root.playable
    mistakes: root.showMistakes
    opacity: root.dealing ? 0.35 : 1

    Behavior on opacity { NumberAnimation { duration: Style.duration(140); easing.type: Easing.OutCubic } }

    onSupposed: root.suppose()
    onEdgeMarked: function(edge, mark, gesture) { root.mark(edge, mark, gesture) }
    onFacePainted: function(face, paint, gesture) { root.paint(face, paint, gesture) }
  }

  // The margin note: one line of what just happened, or the hint's sentence.
  Item {
    id: note

    anchors { bottom: tools.top; left: parent.left; right: parent.right; margins: root.gutter; bottomMargin: Style.spacing.lg }
    // Room for three lines whether or not there are any, so the board does
    // not move when a hint speaks; the longest sentence a pattern has needs
    // them at the window's first size.
    height: Math.max(noteLine.font.pixelSize * 4.3, noteRow.implicitHeight)

    Row {
      id: noteRow
      anchors.centerIn: parent
      spacing: Style.spacing.xl

      Label {
        id: noteLine
        anchors.verticalCenter: parent.verticalCenter
        width: Math.min(implicitWidth, note.width - (rewindLink.visible ? rewindLink.width + noteRow.spacing : 0) - (refuteLink.visible ? refuteLink.width + noteRow.spacing : 0))
        text: {
          if (root.noteKey === "") return ""
          if (root.noteKey === "text") return root.noteText
          var line = strings.t(root.noteKey)
          for (var i = 0; i < root.noteArgs.length; i++) line = line.arg(root.noteArgs[i])
          return line
        }
        color: root.noteAlert ? pal.error : root.solved ? pal.accent : pal.quiet
        font.pixelSize: Style.font.subtitle
        horizontalAlignment: Text.AlignHCenter
        wrapMode: Text.WordWrap
        maximumLineCount: 3
        elide: Text.ElideRight
      }

      Button {
        id: rewindLink
        anchors.verticalCenter: parent.verticalCenter
        visible: root.rewindBy > 0
        bordered: true
        text: strings.t("note.rewind")
        fontSize: Style.font.bodySmall
        onClicked: root.rewind()
      }

      Button {
        id: refuteLink
        anchors.verticalCenter: parent.verticalCenter
        visible: !!root.refuted && root.playable && !root.hint && !root.checking
        bordered: true
        text: strings.t(root.refuted && (root.refuted.edge !== undefined || root.refuted.face !== undefined) ? "note.refute" : "tool.abandon")
        foreground: pal.branch
        fontSize: Style.font.bodySmall
        onClicked: root.refuted.edge !== undefined || root.refuted.face !== undefined ? root.refute() : root.abandon()
      }
    }
  }

  Flow {
    id: tools

    anchors { bottom: parent.bottom; horizontalCenter: parent.horizontalCenter; bottomMargin: root.gutter }
    spacing: Style.spacing.sm

    // One centred row when there is room. In a narrow window, two rows of
    // about the same length rather than one long and one orphan.
    readonly property real room: root.width - root.gutter * 2
    readonly property real naturalWidth: {
      var sum = 0
      for (var i = 0; i < children.length; i++) if (children[i].visible) sum += children[i].width + spacing
      return Math.max(0, sum - spacing)
    }
    width: naturalWidth <= room ? naturalWidth : Math.min(room, Math.ceil(naturalWidth * 0.58))

    component Tool: Button {
      property bool available: true
      enabled: available
      opacity: available ? 1 : 0.38
      Behavior on opacity { NumberAnimation { duration: Style.duration(120) } }
    }

    Tool {
      text: strings.t("tool.undo")
      tooltipText: strings.t("tip.undo")
      available: !!root.session && root.session.undo.length > 0 && !root.dealing
      onClicked: root.undo()
    }
    Tool {
      text: strings.t("tool.redo")
      tooltipText: strings.t("tip.redo")
      available: !!root.session && root.session.redo.length > 0 && !root.dealing
      onClicked: root.redo()
    }
    Tool {
      text: strings.t("tool.hint")
      tooltipText: strings.t("tip.hint")
      available: root.playable
      active: !!root.hint && !root.checking
      onClicked: root.pressHint()
    }
    Tool {
      text: strings.t("tool.check")
      tooltipText: strings.t("tip.check")
      available: root.playable
      active: root.checking
      onClicked: root.pressCheck()
    }
    Tool {
      text: strings.t(root.branching ? "tool.keep" : "tool.branch")
      tooltipText: strings.t(root.branching ? "tip.keep" : "tip.branch")
      available: root.playable
      foreground: root.branching ? pal.branch : pal.ink
      onClicked: root.branchOrKeep()
    }
    Tool {
      visible: root.branching
      text: strings.t("tool.abandon")
      tooltipText: strings.t("tip.abandon")
      available: root.playable
      foreground: pal.branch
      onClicked: root.abandon()
    }
    Tool {
      visible: root.branching
      text: strings.t("tool.opposite")
      tooltipText: strings.t(root.turnable ? "tip.opposite" : "tip.noOpposite")
      available: root.playable && root.turnable
      foreground: pal.branch
      onClicked: root.refute()
    }
    Tool {
      visible: !root.branching
      text: strings.t("tool.startOver")
      tooltipText: strings.t("tip.startOver")
      available: root.playable && !!root.session && !Session.isBlank(root.session.state)
      onClicked: root.startOver()
    }
    Tool {
      text: strings.t(root.isSaved ? "tool.saved" : "tool.save")
      tooltipText: strings.t(root.isSaved ? "tip.saved" : "tip.save")
      available: !!root.session && !root.dealing
      active: root.isSaved
      onClicked: root.toggleSave()
    }
    Tool {
      text: strings.t("tool.keys")
      tooltipText: strings.t("tip.keys")
      onClicked: root.sheet = "keys"
    }
    Tool {
      text: strings.t("tool.new")
      tooltipText: strings.t("tip.new")
      bordered: true
      selected: root.solved
      available: !root.dealing
      onClicked: root.openNew()
    }
  }

  // ---------------------------------------------------------- the sheets

  Rectangle {
    id: scrim

    anchors.fill: parent
    visible: opacity > 0
    opacity: root.sheet !== "" ? 1 : 0
    color: Util.alpha(pal.bg, 0.72)

    Behavior on opacity { NumberAnimation { duration: Style.duration(root.sheet !== "" ? 160 : 110); easing.type: Easing.OutCubic } }

    MouseArea {
      anchors.fill: parent
      hoverEnabled: true
      acceptedButtons: Qt.AllButtons
      onClicked: root.closeSheet()
      onWheel: function(wheel) { wheel.accepted = true }
    }

    Rectangle {
      id: card

      anchors.centerIn: parent
      width: (root.shownSheet === "keys" ? keysSheet.width : newSheet.implicitWidth) + root.gutter * 3
      height: (root.shownSheet === "keys" ? keysSheet.implicitHeight : newSheet.implicitHeight) + root.gutter * 3
      radius: Style.cornerRadius
      color: pal.page
      border.width: 1
      border.color: pal.rule
      // A sheet taller than a small window is shown smaller, not cut off.
      readonly property real fit: Math.min(1, (scrim.height - root.gutter) / Math.max(1, height), (scrim.width - root.gutter) / Math.max(1, width))
      scale: fit * (root.sheet !== "" ? 1 : 0.97)

      Behavior on scale {
        NumberAnimation { duration: Style.duration(160); easing.type: Easing.Bezier; easing.bezierCurve: Style.easeOut }
      }

      // Clicks on the card are not clicks on the scrim.
      MouseArea { anchors.fill: parent; acceptedButtons: Qt.AllButtons }

      NewSheet {
        id: newSheet

        anchors.centerIn: parent
        visible: root.shownSheet === "new"
        game: root
        strings: strings
        colors: pal
      }

      HelpSheet {
        id: keysSheet

        anchors.centerIn: parent
        visible: root.shownSheet === "keys"
        width: Math.min(Style.space(500), scrim.width - root.gutter * 5)
        game: root
        strings: strings
        colors: pal
      }
    }
  }
}
