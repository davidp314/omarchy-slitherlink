import QtQuick

// A saved puzzle as a little board: a mark in every cell that carries a clue
// (the numbers themselves would be illegible at this size), bigger for a
// bigger clue.
Item {
  id: root

  // The puzzle as logic/session.mjs packs it: `clues` is a character a cell,
  // a digit or a dot.
  property var puzzle: null
  property color ink: "white"

  readonly property int rows: puzzle ? puzzle.grid.rows : 1
  readonly property int cols: puzzle ? puzzle.grid.cols : 1
  readonly property real step: Math.min(width / cols, height / rows)

  Repeater {
    model: root.puzzle ? Math.min(root.puzzle.clues.length, root.rows * root.cols) : 0

    Rectangle {
      required property int index
      readonly property int clue: root.puzzle.clues.charCodeAt(index) - 48

      visible: clue >= 0 && clue <= 3
      x: (root.width - root.cols * root.step) / 2 + (index % root.cols + 0.5) * root.step - width / 2
      y: (root.height - root.rows * root.step) / 2 + (Math.floor(index / root.cols) + 0.5) * root.step - height / 2
      width: Math.max(1.5, root.step * (0.3 + 0.14 * clue))
      height: width
      radius: width / 2
      color: root.ink
      opacity: 0.45 + 0.18 * clue
      antialiasing: true
    }
  }
}
