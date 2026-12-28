import QtQuick
import qs.Commons
import qs.Commons as Commons

// Every colour the game draws with, mixed from the theme's palette so the
// board recolours with the desktop and stays legible on a light theme and a
// dark one. Nothing else in the plugin names a colour.
QtObject {
  readonly property color bg: Commons.Color.background
  readonly property color ink: Commons.Color.foreground
  readonly property color accent: Commons.Color.accent
  readonly property color error: Commons.Color.urgent
  // The what-if ink: the theme's warning, taken a little towards the ink so
  // it sits on the page with the rest. A theme whose warning is its accent
  // would hide it, which is why its marks are dashed as well.
  readonly property color branch: Util.mix(Commons.Color.warning, Commons.Color.foreground, 0.22)

  readonly property bool dark: Util.luminance(bg) < 0.4

  // The page the board is drawn on, a shade off the window.
  readonly property color page: Util.mix(bg, ink, dark ? 0.045 : 0.035)
  readonly property color rule: Util.mix(bg, ink, 0.16)      // hairlines
  readonly property color quiet: Util.mix(bg, ink, 0.56)     // secondary text
  readonly property color pencil: Util.mix(bg, ink, 0.44)    // crosses, previews
  readonly property color dot: Util.mix(bg, ink, 0.62)       // the dots

  // A cell painted inside takes a wash of the accent; one painted outside,
  // a shade of the ink and a frame, so the two never differ by colour alone.
  readonly property color wash: Util.mix(page, accent, dark ? 0.30 : 0.24)
  readonly property color shade: Util.mix(page, ink, dark ? 0.10 : 0.08)
  readonly property color shadeFrame: Util.mix(page, ink, 0.30)
  // A clue that has its lines steps back.
  readonly property color met: Util.mix(bg, ink, 0.46)
  // The inside of the finished loop.
  readonly property color flood: Util.mix(page, accent, dark ? 0.42 : 0.34)
}
