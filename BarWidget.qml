import QtQuick
import qs.Commons
import qs.Ui

// The bar icon: a loop through its dots. A click toggles the game by the same
// route a keybinding would take. Nothing runs while the game is closed.
BarWidget {
  id: root
  moduleName: "davidp314.slitherlink"

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: "\u{F0560}"
    tooltipText: strings.t("bar.tooltip")
    onPressed: function(mouseButton) {
      if (root.bar) root.bar.run("omarchy-shell shell toggle davidp314.slitherlink")
    }
  }
}
