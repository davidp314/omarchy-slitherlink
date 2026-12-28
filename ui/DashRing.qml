import QtQuick
import QtQuick.Shapes

// A dashed circle centred on its parent: the keyboard cursor, and the inner
// ring of an island that is only met inside a what-if.
Shape {
  id: root

  property real radius: 10
  property real thickness: 1.5
  property color color: "white"
  // Dash and gap, in multiples of the thickness.
  property var pattern: [4, 3]

  anchors.centerIn: parent
  width: radius * 2 + thickness
  height: width
  preferredRendererType: Shape.CurveRenderer

  ShapePath {
    strokeColor: root.color
    strokeWidth: root.thickness
    fillColor: "transparent"
    strokeStyle: ShapePath.DashLine
    dashPattern: root.pattern
    capStyle: ShapePath.FlatCap

    PathAngleArc {
      centerX: root.width / 2
      centerY: root.height / 2
      radiusX: root.radius
      radiusY: root.radius
      startAngle: -90
      sweepAngle: 360
    }
  }
}
