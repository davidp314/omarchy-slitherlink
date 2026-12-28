import QtQuick

// One straight stroke along an edge: a line, a preview, a halo or a what-if's
// dashes. Every edge is horizontal or vertical, so a stroke
// is a rectangle (or a row of them when it is dashed) and stays crisp at any
// size. The parent's origin is the edge's start; `offset` is across the edge.
Item {
  id: root

  property bool horizontal: true
  property real length: 0
  property real offset: 0
  property real thickness: 2
  property color color: "white"
  property bool rounded: true
  property bool dashed: false
  property real dash: 6
  property real gap: 4
  // Dashes centred on both ends and spaced evenly between, so a run of
  // strokes meeting end to end reads as one dashed line and corners join.
  property bool centred: false

  x: horizontal ? 0 : offset - thickness / 2
  y: horizontal ? offset - thickness / 2 : 0
  width: horizontal ? length : thickness
  height: horizontal ? thickness : length

  Rectangle {
    visible: !root.dashed
    anchors.fill: parent
    radius: root.rounded ? root.thickness / 2 : 0
    color: root.color
    antialiasing: true
  }

  Repeater {
    id: dashes

    // Whole dashes only, spread so the first and last touch the ends.
    readonly property int fit: Math.max(1, Math.floor((root.length + root.gap) / (root.dash + root.gap)))
    readonly property real pitch: fit > 1 ? (root.length - root.dash) / (fit - 1) : 0

    readonly property int steps: Math.max(1, Math.round(root.length / (root.dash + root.gap)))
    readonly property real step: root.length / steps

    model: !root.dashed || root.length <= 0 ? 0 : root.centred ? steps + 1 : fit

    Rectangle {
      required property int index

      readonly property real at: root.centred ? index * dashes.step - root.dash / 2 : index * dashes.pitch
      readonly property real run: root.centred ? root.dash : Math.min(root.dash, root.length)

      x: root.horizontal ? at : 0
      y: root.horizontal ? 0 : at
      width: root.horizontal ? run : root.thickness
      height: root.horizontal ? root.thickness : run
      radius: root.rounded ? root.thickness / 2 : 0
      color: root.color
      antialiasing: true
    }
  }
}
