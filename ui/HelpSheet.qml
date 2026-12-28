import QtQuick
import qs.Commons
import qs.Ui

// The Help sheet: the rules in a paragraph, every key, and the options
// (each also a key of its own, so none needs the sheet).
Column {
  id: root

  required property var game
  required property var strings
  required property var colors

  readonly property int keyWidth: Style.space(190)

  spacing: Style.spacing.xxxl

  Label {
    text: root.strings.t("keys.title")
    color: root.colors.ink
    font.pixelSize: Style.font.heading
    font.weight: Font.DemiBold
  }

  Label {
    width: parent.width
    text: root.strings.t("keys.rules")
    color: root.colors.quiet
    wrapMode: Text.WordWrap
    lineHeight: 1.25
  }

  Column {
    width: parent.width
    spacing: Style.spacing.sm

    Repeater {
      model: ["mouse.click", "mouse.right", "mouse.cell", "mouse.drag", "mouse.ctrl", "arrows", "shift", "ctrl", "space", "z", "h", "c", "b", "o", "s", "n", "esc"]

      Row {
        id: keyRow

        required property string modelData
        spacing: Style.spacing.xxl

        Label {
          width: root.keyWidth
          text: root.strings.t("keys." + keyRow.modelData)
          color: root.colors.ink
        }
        Label {
          width: root.width - root.keyWidth - keyRow.spacing
          text: root.strings.t("keys." + keyRow.modelData + ".does")
          color: root.colors.quiet
          wrapMode: Text.WordWrap
        }
      }
    }
  }

  Rectangle { width: parent.width; height: 1; color: root.colors.rule }

  Column {
    width: parent.width
    spacing: Style.spacing.xs

    Repeater {
      model: [
        { key: "a", name: "autox", on: root.game.autoX !== "off", value: "option.autox." + root.game.autoX },
        { key: "e", name: "mistakes", on: root.game.showMistakes },
        { key: "t", name: "timer", on: root.game.showTimer },
        { key: "m", name: "sound", on: root.game.sound }
      ]

      Row {
        id: option

        required property var modelData
        spacing: Style.spacing.xxl

        Label {
          width: root.keyWidth
          anchors.verticalCenter: parent.verticalCenter
          text: option.modelData.key
          color: root.colors.ink
        }
        Button {
          leftAlign: true
          horizontalPadding: 0
          width: Style.space(150)
          text: root.strings.t("option." + option.modelData.name)
          foreground: root.colors.quiet
          onClicked: root.game.toggleOption(option.modelData.name)
        }
        Button {
          bordered: true
          selected: option.modelData.on
          width: Math.max(implicitWidth, Style.space(44))
          text: root.strings.t(option.modelData.value || (option.modelData.on ? "option.on" : "option.off"))
          fontSize: Style.font.bodySmall
          verticalPadding: Style.spacing.xs
          anchors.verticalCenter: parent.verticalCenter
          onClicked: root.game.toggleOption(option.modelData.name)
        }
      }
    }
  }
}
