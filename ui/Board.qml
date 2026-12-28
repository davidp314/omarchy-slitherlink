import QtQuick
import qs.Commons
import "../logic/view.mjs" as View

// The board: cells with their clues and paint, edges with their lines and
// crosses, the dots, and the marks laid over them (the hint's halo, the
// keyboard cursor, the what-if's second ink, the flood on a win). It draws
// what it is given and reports what the pointer asks for; it never changes
// the game itself. Game.qml owns the session.
//
// Everything is placed in the engine's world units (one cell = 100) times
// `unit`, the pixels per world unit that fit the board in this item.
Item {
  id: root

  required property var colors
  property var grid: null
  property var puzzle: null
  // The engine's state, and View.derive()'s answer for it.
  property var position: null
  property var view: null
  // The hint being shown (engine/hint.mjs), and how far its three presses
  // have got; 0 is none.
  property var hint: null
  property int hintStage: 0
  // The cell the keyboard is on, or -1.
  property int cursor: -1
  property bool branching: false
  property bool solved: false
  // View.wash(), or empty until the puzzle is solved.
  property var wash: []
  property bool interactive: true
  // "Show mistakes": also mark a clue that can no longer be reached, a loop
  // closed too soon, and paint that contradicts a mark. A clue with too many
  // lines and a dot where three meet are marked whether this is on or not.
  property bool mistakes: false

  // A press or a drag asks for a mark on an edge or a paint on a cell.
  // `gesture` is the same number for everything one drag does.
  // `supposed` comes first when ctrl is held and no what-if is open: the
  // mark that follows is to be its first.
  signal supposed()
  signal edgeMarked(int edge, int mark, int gesture)
  signal facePainted(int face, int paint, int gesture)

  readonly property real boundsW: grid ? grid.bounds.w : 1
  readonly property real boundsH: grid ? grid.bounds.h : 1
  // Capped, so a 5 x 5 on a wide monitor is not a wall of paving slabs.
  readonly property real unit: Math.min(width / boundsW, height / boundsH, Style.spaceReal(1.0))

  // Weights in pixels, each with a floor so a 15 x 15 in a small window still
  // has ink you can see.
  readonly property real lineWidth: Math.max(2.5, 9 * unit)
  readonly property real thinWidth: Math.max(1.6, 5 * unit)
  readonly property real pencilWidth: Math.max(1.8, 5.5 * unit)
  readonly property real dotSize: Math.max(3, 11 * unit)
  readonly property real crossSize: Math.max(7, 20 * unit)
  readonly property real crossWidth: Math.max(1.3, 2.8 * unit)

  // Where the page's corner sits in this item.
  readonly property point origin: Qt.point(page.x, page.y)

  // What the pointer is over, and the drag in hand.
  property int hoverEdge: -1
  property int hoverFace: -1
  property int gesture: 0

  onGridChanged: {
    hoverEdge = -1
    hoverFace = -1
  }

  readonly property bool hintIsMistake: !!hint && hint.kind === "mistake"
  readonly property int hintEdge: hintStage > 0 && hint && hint.anchor.edge !== undefined ? hint.anchor.edge : -1
  readonly property int hintFace: hintStage > 0 && hint && hint.anchor.face !== undefined ? hint.anchor.face : -1
  readonly property int hintDot: hintStage > 0 && hint && hint.anchor.vertex !== undefined ? hint.anchor.vertex : -1
  // From the second press, the marks the hint is about to make, by edge.
  readonly property var hintMarks: {
    var out = ({})
    if (hintStage >= 2 && hint && !hintIsMistake) {
      for (var i = 0; i < hint.edges.length; i++) out[hint.edges[i].e] = hint.edges[i].mark
    }
    return out
  }

  // A cross: two short strokes, centred on its parent.
  component Cross: Item {
    id: cross

    property color color: "white"
    property real size: root.crossSize
    property real weight: root.crossWidth

    anchors.centerIn: parent

    Repeater {
      model: 2

      Rectangle {
        required property int index

        anchors.centerIn: parent
        width: cross.size
        height: cross.weight
        radius: height / 2
        rotation: index === 0 ? 45 : -45
        color: cross.color
        antialiasing: true
      }
    }
  }

  Rectangle {
    id: page

    anchors.centerIn: parent
    width: Math.round(root.boundsW * root.unit)
    height: Math.round(root.boundsH * root.unit)
    radius: Style.cornerRadius
    color: root.colors.page
    border.width: 1
    border.color: root.branching ? Util.alpha(root.colors.branch, 0.7) : root.colors.rule
    clip: true

    Behavior on border.color { ColorAnimation { duration: Style.duration(160) } }

    // ---------------------------------------------------------- the cells
    Repeater {
      model: root.grid ? root.grid.faces.length : 0

      Item {
        id: cell

        required property int index
        readonly property var place: root.grid.faces[index]
        readonly property var look: root.view ? root.view.faces[index] : null
        readonly property int clue: root.puzzle ? root.puzzle.clues[index] : -1
        readonly property int paint: look ? look.paint : 0
        readonly property bool wrong: !!look && (look.over || (root.mistakes && look.starved))
        readonly property var flooded: root.solved && index < root.wash.length ? root.wash[index] : null

        x: (place.cx - View.CELL / 2) * root.unit
        y: (place.cy - View.CELL / 2) * root.unit
        width: View.CELL * root.unit
        height: width

        // Paint: inside is a wash, outside a shade with a frame.
        Rectangle {
          anchors.fill: parent
          visible: cell.paint !== 0 && !root.solved
          color: cell.paint === 1 ? root.colors.wash : root.colors.shade
        }

        Rectangle {
          anchors.fill: parent
          anchors.margins: Math.max(2, 9 * root.unit)
          visible: !root.solved && (cell.paint === 2 || (cell.paint !== 0 && (cell.look.pencil || (root.mistakes && cell.look.clash))))
          color: "transparent"
          radius: Math.max(1, 5 * root.unit)
          border.width: Math.max(1, (cell.look && cell.look.first ? 3.2 : 1.6) * root.unit)
          border.color: root.mistakes && cell.look && cell.look.clash ? root.colors.error
            : cell.look && cell.look.pencil ? root.colors.branch
            : root.colors.shadeFrame
        }

        // The inside of the finished loop, spreading from the last line.
        Loader {
          anchors.fill: parent
          active: !!cell.flooded && cell.flooded.inside
          sourceComponent: Rectangle {
            id: flood

            property real shown: 0

            color: root.colors.flood
            opacity: shown

            SequentialAnimation {
              running: true
              PauseAnimation { duration: Style.duration(cell.flooded ? cell.flooded.delay * 700 : 0) }
              NumberAnimation { target: flood; property: "shown"; to: 1; duration: Style.duration(420); easing.type: Easing.OutCubic }
            }
          }
        }

        // The hint's halo on a cell.
        Rectangle {
          anchors.centerIn: parent
          visible: root.hintFace === cell.index
          width: 76 * root.unit
          height: width
          radius: width / 2
          color: Util.alpha(root.hintIsMistake ? root.colors.error : root.colors.accent, 0.30)
          antialiasing: true
        }

        // What a click here would paint.
        Rectangle {
          anchors.fill: parent
          visible: root.interactive && root.hoverFace === cell.index && root.gesture === 0
          color: Util.alpha(root.colors.ink, 0.05)
        }

        // A clue with too many lines can never be right.
        Rectangle {
          anchors.centerIn: parent
          visible: cell.wrong
          width: 64 * root.unit
          height: width
          radius: width / 2
          color: "transparent"
          border.width: Math.max(1.5, 2.6 * root.unit)
          border.color: root.colors.error
          antialiasing: true
        }

        // Met is never told by colour alone: the number also loses weight.
        Text {
          anchors.centerIn: parent
          visible: cell.clue >= 0
          textFormat: Text.PlainText
          text: cell.clue >= 0 ? cell.clue : ""
          color: cell.wrong ? root.colors.error
            : cell.look && cell.look.met ? root.colors.met
            : root.colors.ink
          font.family: Style.font.family
          font.pixelSize: Math.max(8, Math.round(46 * root.unit))
          font.weight: cell.look && cell.look.met ? Font.Normal : Font.DemiBold
        }
      }
    }

    // ---------------------------------------------------------- the edges
    Repeater {
      model: root.grid ? root.grid.edges.length : 0

      Item {
        id: edge

        required property int index
        readonly property var ends: View.edgeEnds(root.grid, index)
        readonly property bool horizontal: ends.y1 === ends.y2
        readonly property real length: View.CELL * root.unit
        readonly property var look: root.view ? root.view.edges[index] : null
        readonly property int mark: look ? look.mark : 0
        readonly property bool pencil: !!look && look.pencil
        readonly property bool wrong: root.mistakes && !!look && look.looped
        readonly property var hinted: root.hintMarks[index]

        x: ends.x1 * root.unit
        y: ends.y1 * root.unit

        // The what-if's first mark is bookmarked with a soft glow.
        Stroke {
          visible: !!edge.look && edge.look.first
          horizontal: edge.horizontal
          length: edge.length
          thickness: Math.max(root.lineWidth * 2.2, 22 * root.unit)
          color: Util.alpha(root.colors.branch, 0.20)
        }

        // The hint's halo along an edge.
        Stroke {
          visible: root.hintEdge === edge.index
          horizontal: edge.horizontal
          length: edge.length
          thickness: Math.max(root.lineWidth * 3, 30 * root.unit)
          color: Util.alpha(root.hintIsMistake ? root.colors.error : root.colors.accent, 0.30)
        }

        // Where a click would put a line.
        Stroke {
          visible: root.interactive && edge.mark !== 1 && root.hoverEdge === edge.index && root.gesture === 0
          horizontal: edge.horizontal
          length: edge.length
          thickness: root.lineWidth
          color: Util.alpha(root.colors.pencil, 0.45)
        }

        // The line the hint is about to draw.
        Stroke {
          visible: edge.hinted === 1 && edge.mark !== 1
          horizontal: edge.horizontal
          length: edge.length
          thickness: root.thinWidth
          dashed: true
          dash: Math.max(3, 9 * root.unit)
          gap: Math.max(3, 8 * root.unit)
          color: root.colors.accent
        }

        // A line. One implied by paint is thinner.
        Stroke {
          visible: edge.mark === 1 && !edge.pencil
          horizontal: edge.horizontal
          // Run a little past both dots so corners join.
          x: -thickness / 2
          y: -thickness / 2
          length: edge.length + thickness
          thickness: edge.look && edge.look.implied ? root.thinWidth : root.lineWidth
          color: edge.wrong ? root.colors.error
            : edge.look && edge.look.implied ? Util.alpha(root.colors.ink, 0.62)
            : root.colors.ink
        }

        // A line made inside a what-if: the second ink, finer and dashed,
        // with a dash centred on each dot so a run of them is one line.
        Stroke {
          visible: edge.mark === 1 && edge.pencil
          horizontal: edge.horizontal
          length: edge.length
          thickness: root.pencilWidth
          dashed: true
          centred: true
          dash: Math.max(4, 15 * root.unit)
          gap: Math.max(3, 10 * root.unit)
          color: edge.wrong ? root.colors.error : root.colors.branch
        }

        // A cross, or the one the helper offers, or the one a hint is about
        // to make.
        Item {
          x: (edge.horizontal ? edge.length / 2 : 0)
          y: (edge.horizontal ? 0 : edge.length / 2)
          visible: !root.solved

          Loader {
            anchors.centerIn: parent
            active: edge.mark === 2 || (!!edge.look && edge.look.auto) || (edge.hinted === 2 && edge.mark !== 2)
            sourceComponent: Cross {
              readonly property bool offered: edge.mark !== 2
              size: offered && edge.hinted !== 2 ? root.crossSize * 0.78 : root.crossSize
              color: edge.hinted === 2 && offered ? root.colors.accent
                : edge.pencil ? root.colors.branch
                : offered ? Util.alpha(root.colors.pencil, 0.5)
                : edge.look.implied ? Util.alpha(root.colors.pencil, 0.7)
                : root.colors.pencil
            }
          }
        }
      }
    }

    // ----------------------------------------------------------- the dots
    Repeater {
      model: root.grid ? root.grid.vertices.length : 0

      Item {
        id: dot

        required property int index
        readonly property var place: root.grid.vertices[index]
        readonly property bool wrong: !!root.view && root.view.dots[index] === 1

        x: place.x * root.unit
        y: place.y * root.unit

        // The hint's halo round a dot.
        Rectangle {
          anchors.centerIn: parent
          visible: root.hintDot === dot.index
          width: 56 * root.unit
          height: width
          radius: width / 2
          color: Util.alpha(root.hintIsMistake ? root.colors.error : root.colors.accent, 0.30)
          antialiasing: true
        }

        // Three lines at a dot can never be right.
        Rectangle {
          anchors.centerIn: parent
          visible: dot.wrong
          width: 34 * root.unit
          height: width
          radius: width / 2
          color: "transparent"
          border.width: Math.max(1.5, 2.6 * root.unit)
          border.color: root.colors.error
          antialiasing: true
        }

        Rectangle {
          anchors.centerIn: parent
          width: root.dotSize
          height: width
          radius: width / 2
          color: dot.wrong ? root.colors.error : root.colors.dot
          antialiasing: true
        }
      }
    }

    // --------------------------------------------------- the keyboard cursor
    Item {
      visible: root.cursor >= 0 && !!root.grid && root.cursor < root.grid.faces.length && root.interactive
      x: visible ? root.grid.faces[root.cursor].cx * root.unit : 0
      y: visible ? root.grid.faces[root.cursor].cy * root.unit : 0

      DashRing {
        radius: 38 * root.unit
        thickness: Math.max(1.5, 2.4 * root.unit)
        color: root.colors.accent
        pattern: [4, 2.5]
      }
    }

    // ---------------------------------------------------------- the pointer
    //
    // A press marks at once: the left button a line (or takes one off), the
    // right a cross (or takes one off); in the middle of a cell, the left
    // paints it one step on and the right one step back. With ctrl held, the
    // mark opens a what-if and is its first. Dragging on carries
    // the same mark to every edge, or the same paint to every cell, the
    // pointer passes over, as one undo step.
    MouseArea {
      id: pointer

      anchors.fill: parent
      enabled: root.interactive && !!root.grid
      hoverEnabled: true
      acceptedButtons: Qt.LeftButton | Qt.RightButton
      cursorShape: root.hoverEdge >= 0 || root.hoverFace >= 0 ? Qt.PointingHandCursor : Qt.ArrowCursor

      property int counter: 0
      // What the drag in hand lays down: a mark on edges, or a paint on cells.
      property int dragMark: -1
      property int dragPaint: -1
      property int lastEdge: -1
      property int lastFace: -1

      function target(mouse) {
        return View.targetAt(root.grid, mouse.x / root.unit, mouse.y / root.unit)
      }

      function stop() {
        root.gesture = 0
        dragMark = -1
        dragPaint = -1
        lastEdge = -1
        lastFace = -1
      }

      onPressed: function(mouse) {
        stop()
        var hit = target(mouse)
        if (!hit || !root.position) return
        var right = mouse.button === Qt.RightButton
        var edges = root.position.edges
        var paints = root.position.paint
        if ((mouse.modifiers & Qt.ControlModifier) && !root.branching) root.supposed()
        counter++
        root.gesture = counter
        if (hit.edge !== undefined) {
          var wanted = right ? 2 : 1
          dragMark = edges[hit.edge] === wanted ? 0 : wanted
          lastEdge = hit.edge
          root.edgeMarked(hit.edge, dragMark, root.gesture)
        } else {
          var now = paints[hit.face]
          dragPaint = right ? (now === 0 ? 2 : now - 1) : (now + 1) % 3
          lastFace = hit.face
          root.facePainted(hit.face, dragPaint, root.gesture)
        }
      }

      onPositionChanged: function(mouse) {
        if (!pressed) {
          var hit = target(mouse)
          root.hoverEdge = hit && hit.edge !== undefined ? hit.edge : -1
          root.hoverFace = hit && hit.face !== undefined ? hit.face : -1
          return
        }
        if (root.gesture === 0) return
        var x = mouse.x / root.unit
        var y = mouse.y / root.unit
        if (dragMark >= 0) {
          var e = View.edgeUnderDrag(root.grid, x, y)
          if (e >= 0 && e !== lastEdge) {
            lastEdge = e
            root.edgeMarked(e, dragMark, root.gesture)
          }
        } else if (dragPaint >= 0) {
          var over = View.targetAt(root.grid, x, y)
          if (over && over.face !== undefined && over.face !== lastFace) {
            lastFace = over.face
            root.facePainted(over.face, dragPaint, root.gesture)
          }
        }
      }

      onReleased: stop()
      onCanceled: stop()

      onExited: {
        root.hoverEdge = -1
        root.hoverFace = -1
      }
    }
  }
}
