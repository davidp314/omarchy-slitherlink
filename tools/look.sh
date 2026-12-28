#!/bin/bash

# Renders the game offscreen and saves a picture of it, so a change can be
# looked at without opening a window on the desktop or touching the running
# shell. Modelled on `omarchy agent look plugin`, which only knows bar widgets.
#
#   tools/look.sh [--size WxH] [--state file.json] [--do 'javascript'] [--print 'expression'] [--out file.png]
#
# --state   a saved game to start from (default: none, so a puzzle is dealt)
# --do      statements run once the game is ready, with `game` in scope:
#             --do 'game.handleKey(Qt.Key_H, false, false)'
#           Separate several with ; and they run in order, a beat apart at each `;;`.
#           `hand` is a mouse, in the board's own units (see logic/view.mjs):
#             hand.click(x, y)   hand.rightClick(x, y)   hand.drag(x1, y1, x2, y2)
#             hand.ctrlClick(x, y)   hand.ctrlRightClick(x, y)
#             hand.edge(e) and hand.face(f) give the point to aim at, and
#             hand.side(f, d) the side of cell f to the north (0), east (1),
#             south (2) or west (3); hand.sideId(f, d) is that edge's number
#             hand.key(Qt.Key_H) presses a real key, with the game focused
# --theme   a stock or installed theme to draw in, by name (default: the current one)
# --print   an expression of `game`, printed after the steps as "value: ..."
#
# Prints the picture's path, then any QML warnings the game logged.

set -uo pipefail

size=760x840 state="" script="" out="" print="" theme=""
while (( $# )); do
  case $1 in
    --size) size=$2; shift 2 ;;
    --state) state=$(realpath "$2"); shift 2 ;;
    --do) script=$2; shift 2 ;;
    --print) print=$2; shift 2 ;;
    --theme) theme=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    *) echo "Usage: tools/look.sh [--size WxH] [--state file.json] [--do 'javascript'] [--print 'expression'] [--out file.png]" >&2; exit 2 ;;
  esac
done

plugin=$(cd "$(dirname "$0")/.." && pwd)
shell=${OMARCHY_PATH:-/usr/share/omarchy}/shell
[[ -n $out ]] || out=$(mktemp --suffix=.png -p "${TMPDIR:-/tmp}" slitherlink-look-XXXXXX)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/config"
for item in "$shell"/*; do
  [[ $(basename "$item") == "shell.qml" ]] || ln -s "$item" "$work/config/$(basename "$item")"
done

# Another theme is a throwaway home holding only its colours, which is all the
# shell's Color reads from the home.
home=$HOME
if [[ -n $theme ]]; then
  colors=""
  for dir in "$HOME/.config/omarchy/themes/$theme" "${OMARCHY_PATH:-/usr/share/omarchy}/themes/$theme"; do
    [[ -f $dir/colors.toml ]] && colors=$dir/colors.toml && break
  done
  [[ -n $colors ]] || { echo "No theme $theme with a colors.toml" >&2; exit 2; }
  home=$work/home
  mkdir -p "$home/.local/state/omarchy/current/theme"
  /bin/cp "$colors" "$home/.local/state/omarchy/current/theme/colors.toml"
fi

steps="[]"
if [[ -n $script ]]; then
  steps=$(awk 'BEGIN { RS=";;" } { gsub(/^[ \t\n]+|[ \t\n]+$/, ""); if (length($0)) printf "%sfunction(game, hand) { %s }", (n++ ? ", " : ""), $0 }' <<<"$script")
  steps="[$steps]"
fi
print_expr=${print:-'""'}
saved='""'
[[ -n $state ]] && saved=$(jq -Rs . <"$state")

cat >"$work/config/shell.qml" <<QML
import QtQuick
import QtTest
import Quickshell
import qs.Commons as Commons
import "file://$plugin/logic/view.mjs" as View

ShellRoot {
  id: root
  property var game: null

  TestEvent { id: events }

  // A mouse that speaks the board's world units.
  readonly property var hand: ({
    at: function(x, y) {
      var chart = root.game.chart
      return chart.mapToItem(host, chart.origin.x + x * chart.unit, chart.origin.y + y * chart.unit)
    },
    click: function(x, y) { var p = this.at(x, y); events.mouseClick(host, p.x, p.y, Qt.LeftButton, Qt.NoModifier, -1) },
    ctrlClick: function(x, y) { var p = this.at(x, y); events.mouseClick(host, p.x, p.y, Qt.LeftButton, Qt.ControlModifier, -1) },
    ctrlRightClick: function(x, y) { var p = this.at(x, y); events.mouseClick(host, p.x, p.y, Qt.RightButton, Qt.ControlModifier, -1) },
    rightClick: function(x, y) { var p = this.at(x, y); events.mouseClick(host, p.x, p.y, Qt.RightButton, Qt.NoModifier, -1) },
    drag: function(x1, y1, x2, y2) {
      var a = this.at(x1, y1)
      var b = this.at(x2, y2)
      events.mousePress(host, a.x, a.y, Qt.LeftButton, Qt.NoModifier, -1)
      for (var i = 1; i <= 24; i++) events.mouseMove(host, a.x + (b.x - a.x) * i / 24, a.y + (b.y - a.y) * i / 24, -1, Qt.LeftButton, Qt.NoModifier)
      events.mouseRelease(host, b.x, b.y, Qt.LeftButton, Qt.NoModifier, -1)
    },
    key: function(key, modifiers) { events.keyClick(key, modifiers || Qt.NoModifier, -1) },
    move: function(x, y) { var p = this.at(x, y); events.mouseMove(host, p.x, p.y, -1, Qt.NoButton, Qt.NoModifier) },
    edge: function(e) { return View.edgeMid(root.game.grid, e) },
    sideId: function(f, direction) { return View.sideOf(root.game.grid, f, direction) },
    side: function(f, direction) { return View.edgeMid(root.game.grid, View.sideOf(root.game.grid, f, direction)) },
    face: function(f) { var c = root.game.grid.faces[f]; return { x: c.cx, y: c.cy } }
  })
  property int tick: 0
  property int next: 0
  readonly property var steps: $steps

  FloatingWindow {
    implicitWidth: ${size%x*}
    implicitHeight: ${size#*x}
    color: Commons.Color.background
    Rectangle { id: host; width: ${size%x*}; height: ${size#*x}; color: Commons.Color.background }
  }

  Timer {
    interval: 250
    repeat: true
    running: true
    onTriggered: {
      root.tick++
      if (!root.game) {
        var component = Qt.createComponent("file://$plugin/Game.qml")
        if (component.status !== Component.Ready) {
          console.log("LOOK_ERROR " + component.errorString())
          Qt.quit()
          return
        }
        root.game = component.createObject(host, { width: host.width, height: host.height })
        root.game.forceActiveFocus()
        root.game.restore($saved)
        return
      }
      if (!root.game.ready || root.game.dealing) {
        if (root.tick > 240) { console.log("LOOK_ERROR the game never became ready"); Qt.quit() }
        return
      }
      if (root.next < root.steps.length) {
        try { root.steps[root.next](root.game, root.hand) } catch (e) { console.log("LOOK_ERROR step " + root.next + ": " + e) }
        root.next++
        return
      }
      if (root.next === root.steps.length) { root.next++; return }
      if (root.next === root.steps.length + 1) {
        root.next++
        host.grabToImage(function(result) {
          result.saveToFile("$work/shot.png")
          console.log("LOOK_SAVED " + (root.game.session ? root.game.session.puzzle.id : "no puzzle")
            + " note=" + root.game.noteKey + " " + root.game.noteText)
          console.log("LOOK_VALUE " + (function(game) { return $print_expr })(root.game))
          Qt.quit()
        })
      }
    }
  }
}
QML

for backend in rhi software; do
  HOME=$home QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=$backend QT_QPA_PLATFORMTHEME= QT_STYLE_OVERRIDE= \
    timeout 90 quickshell -p "$work/config" --no-color >"$work/log" 2>&1 </dev/null
  [[ -s $work/shot.png ]] && break
done

if [[ ! -s $work/shot.png ]]; then
  echo "The game did not render:" >&2
  grep -E "WARN|ERROR|LOOK_" "$work/log" | head -30 >&2
  exit 1
fi
[[ $out == /dev/null ]] || /bin/cp "$work/shot.png" "$out"
echo "picture: $out ($backend)"
grep -oE "LOOK_SAVED.*" "$work/log"
[[ -n $print ]] && grep -oE "LOOK_VALUE.*" "$work/log" | sed 's/^LOOK_VALUE /value: /'
grep -E "WARN|ERROR|LOOK_ERROR" "$work/log" | grep -vE "LOOK_SAVED|LOOK_VALUE|WAYLAND_DISPLAY|--- WARNING|hyprland-toplevel-mapping|QT_QPA_PLATFORM|invalid nullptr|window masks|Ignoring unresolvable import" | sed -E 's/^ *(WARN|ERROR)[^:]*: //' | sort -u | head -30
exit 0
