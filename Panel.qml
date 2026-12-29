import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons

// Slitherlink for omarchy-shell. The shell host summons and dismisses it:
//
//   omarchy-shell shell toggle davidp314.slitherlink
//
// It calls open(payload) and close() and reads `opened`. This file is only
// the window and the file the game is kept in; the game is Game.qml.
//
// Nothing is kept loaded. Closing the window lets the host destroy this
// instance, so a closed game costs the shell nothing; the puzzle in hand, its
// undo stack and the settings live in one JSON file, written a moment after
// each move and again on close, and read back on the next open.
//
// The window is a FloatingWindow, which is to say an ordinary window rather
// than a layer over the desktop: Hyprland tiles it, focuses it and closes it
// like any other, and the board fits itself to whatever size it is given.
Item {
  id: root

  readonly property string selfId: "davidp314.slitherlink"

  property bool opened: false
  // Injected by the host once the Loader resolves.
  property var shell: null
  property var manifest: null

  readonly property string stateDir: (Quickshell.env("XDG_STATE_HOME") || (Quickshell.env("HOME") + "/.local/state")) + "/" + selfId
  readonly property string statePath: stateDir + "/state.json"
  property bool stateDirReady: false
  // The most the save file may hold, in bytes. No more than this is ever
  // read into the shell, and nothing longer is ever written, so a game that
  // was saved can always be read back.
  readonly property int stateLimit: 8000000
  property bool stateRead: false
  // Set when the save file could not be read: it is then never written.
  property bool notSaving: false
  property bool unsaved: false

  function open(payloadJson) {
    root.opened = true
    Qt.callLater(function() { game.forceActiveFocus() })
  }

  function close() {
    if (!root.opened) return
    root.opened = false
    root.save()
    // Keep the host's idea of what is open honest when the window was closed
    // from the compositor rather than by the host.
    if (root.shell && typeof root.shell.hide === "function") root.shell.hide(root.selfId)
  }

  function toggle() {
    if (root.opened) root.close()
    else root.open("")
  }

  function save() {
    saveSoon.stop()
    if (!root.unsaved || !game.ready || !root.stateDirReady || root.notSaving) return
    root.unsaved = false
    var text = game.snapshot(false)
    // The undo history is bounded well inside the limit (tests/session.test.mjs
    // measures it); were a save ever to outgrow it all the same, the history
    // is what goes, not the game.
    if (text.length >= root.stateLimit) text = game.snapshot(true)
    if (text.length >= root.stateLimit) {
      console.warn("slitherlink: the game is too big to save (" + text.length + " bytes); not written")
      return
    }
    stateFile.setText(text)
  }

  // What readState read: the whole file, or its first stateLimit + 1 bytes.
  function stateArrived(text) {
    if (root.stateRead) return
    root.stateRead = true
    readWatch.stop()
    if (text.length > root.stateLimit) {
      console.warn("slitherlink: " + root.statePath + " is over " + root.stateLimit + " bytes, too big to be a saved game; starting afresh")
      text = ""
    }
    game.restore(text)
  }

  Process {
    id: makeStateDir
    command: ["mkdir", "-p", root.stateDir]
    onExited: { root.stateDirReady = true; readState.running = true; readWatch.start() }
  }

  // The save file is read once, by a process of its own that stops a byte
  // past the limit: there is no moment between measuring the file and
  // reading it for it to be swapped or to grow, and nothing bigger than the
  // limit can reach the shell whatever the file turns out to be.
  Process {
    id: readState
    command: ["head", "-c", String(root.stateLimit + 1), "--", root.statePath]
    // No file yet prints nothing, which is a first run.
    stdout: StdioCollector { onStreamFinished: root.stateArrived(text) }
  }

  // A read that does not finish (a pipe where the file should be, or a
  // disk that is slow to answer) leaves whatever is there exactly as it is:
  // nothing is moved, removed or written over. The game is played without
  // being saved, says so, and the file is read again the next time it opens.
  Timer {
    id: readWatch
    interval: 10000
    onTriggered: {
      if (root.stateRead) return
      console.warn("slitherlink: " + root.statePath + " could not be read in time; it is left as it is and this game will not be saved")
      root.notSaving = true
      root.stateArrived("")
      readState.running = false
    }
  }

  Component.onCompleted: makeStateDir.running = true
  // A hot reload of the plugin destroys an open game without closing it.
  Component.onDestruction: {
    try { root.save() } catch (e) { console.warn("slitherlink: could not save on the way out: " + e) }
  }

  // Only ever written through: reading is readState's.
  FileView {
    id: stateFile
    path: root.stateDirReady ? root.statePath : ""
    preload: false
    atomicWrites: true
    blockWrites: true
    watchChanges: false
    printErrors: false
    onSaveFailed: function(error) { console.warn("slitherlink: could not save the game to " + root.statePath + ": " + error) }
  }

  // One write a moment after the last move, not one a move.
  Timer {
    id: saveSoon
    interval: 700
    onTriggered: root.save()
  }

  // A scripted hand on the same keys the fingers press, and a way to ask how
  // the game stands:
  //
  //   omarchy-shell davidp314.slitherlink status
  //   omarchy-shell davidp314.slitherlink press "Down Shift+Right h h h"
  //   omarchy-shell davidp314.slitherlink deal sq10x10-hard-12
  ShellIpc {
    target: root.selfId

    function status(): string {
      if (!game.session) return game.dealing ? "dealing" : "no puzzle"
      return game.session.puzzle.id + " " + game.view.met + "/" + game.view.total
        + (game.solved ? " solved" : "") + (game.branching ? " what-if" : "")
    }

    // Deal the puzzle an id names, as typing it into the New puzzle sheet does.
    function deal(id: string): string {
      if (game.dealing) return "dealing"
      game.idError = ""
      game.dealId(id)
      return game.idError !== "" ? "not a playable puzzle id" : "dealing"
    }

    function press(keys: string): string {
      var names = String(keys || "").split(/\s+/)
      for (var i = 0; i < names.length && i < 200; i++) {
        var parts = names[i].split("+")
        var name = parts[parts.length - 1]
        if (name === "") continue
        var key = name.length === 1 ? name.toUpperCase().charCodeAt(0) : Qt["Key_" + name]
        if (name === "?") key = Qt.Key_Question
        if (key === undefined) return "no key named " + name
        game.handleKey(key, parts.indexOf("Shift") !== -1, parts.indexOf("Ctrl") !== -1)
      }
      return status()
    }
  }

  FloatingWindow {
    id: window

    visible: root.opened
    title: "Slitherlink"
    color: Commons.Color.background
    implicitWidth: Style.space(720)
    implicitHeight: Style.space(800)
    minimumSize: Qt.size(Style.space(420), Style.space(460))

    // Closing the window from the compositor is closing the game.
    onClosed: root.close()

    Game {
      id: game

      anchors.fill: parent
      focus: true
      onChanged: {
        root.unsaved = true
        saveSoon.restart()
      }
    }

    // Said for as long as it is true: the one thing a player must know.
    Rectangle {
      visible: root.notSaving
      anchors { left: parent.left; right: parent.right; bottom: parent.bottom }
      height: notSavingText.implicitHeight + Style.space(12)
      color: Commons.Color.background
      border.color: Commons.Color.urgent
      border.width: 1

      Text {
        id: notSavingText
        anchors { left: parent.left; right: parent.right; verticalCenter: parent.verticalCenter; margins: Style.space(10) }
        textFormat: Text.PlainText
        wrapMode: Text.WordWrap
        horizontalAlignment: Text.AlignHCenter
        text: panelStrings.t("panel.notSaving")
        color: Commons.Color.foreground
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
      }
    }
  }

  Commons.Translations { id: panelStrings; directory: Qt.resolvedUrl("i18n") }
}
