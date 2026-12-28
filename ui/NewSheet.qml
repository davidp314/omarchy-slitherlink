import QtQuick
import qs.Commons
import qs.Ui

// The New puzzle sheet: a size, a difficulty, and Deal; or a puzzle's id,
// typed; or one of the puzzles saved earlier. Rows are chosen with up and
// down and changed with left and right, so the whole sheet works from the
// keyboard: `game.sheetRow` is the row the keys are on.
Column {
  id: root

  required property var game
  required property var strings
  required property var colors

  readonly property int labelWidth: Style.space(96)

  spacing: Style.spacing.xxxl

  // Whether the id field has the keys.
  readonly property bool typing: idField.activeFocus

  function focusId() { idField.forceActiveFocus() }
  // Hand the keys back to the game.
  function blur() {
    idField.focus = false
    root.game.forceActiveFocus()
  }

  // What was typed does not outlive the sheet.
  Connections {
    target: root.game
    function onSheetChanged() { if (root.game.sheet !== "new") idField.text = "" }
  }

  component RowLabel: Label {
    property int row: -1
    width: root.labelWidth
    color: root.game.sheetRow === row ? root.colors.accent : root.colors.quiet
    font.pixelSize: Style.font.bodySmall
  }

  component Stepper: Row {
    id: stepper
    property int value: 0
    property int row: -1
    signal stepped(int by)
    spacing: Style.spacing.xs

    Button {
      text: "−"
      bordered: true
      width: Style.space(30)
      opacity: stepper.value > root.game.minSide ? 1 : 0.38
      onClicked: { root.game.sheetRow = stepper.row; stepper.stepped(-1) }
    }
    Label {
      width: Style.space(34)
      anchors.verticalCenter: parent.verticalCenter
      horizontalAlignment: Text.AlignHCenter
      text: I18n.formatNumber(stepper.value)
      color: root.colors.ink
    }
    Button {
      text: "+"
      bordered: true
      width: Style.space(30)
      opacity: stepper.value < root.game.maxSide ? 1 : 0.38
      onClicked: { root.game.sheetRow = stepper.row; stepper.stepped(1) }
    }
  }

  Label {
    text: root.strings.t("new.title")
    color: root.colors.ink
    font.pixelSize: Style.font.heading
    font.weight: Font.DemiBold
  }

  Row {
    RowLabel { row: 0; text: root.strings.t("new.size"); anchors.verticalCenter: parent.verticalCenter }

    Row {
      spacing: Style.spacing.xs

      Repeater {
        model: root.game.sizes

        Button {
          required property int modelData
          text: I18n.formatNumber(modelData)
          bordered: true
          selected: root.game.nextRows === modelData && root.game.nextCols === modelData
          width: Math.max(implicitWidth, Style.space(38))
          onClicked: { root.game.sheetRow = 0; root.game.setSize(modelData, modelData) }
        }
      }
    }
  }

  Row {
    RowLabel { row: 1; text: root.strings.t("new.rows"); anchors.verticalCenter: parent.verticalCenter }
    Stepper {
      row: 1
      value: root.game.nextRows
      onStepped: function(by) { root.game.setSize(root.game.nextRows + by, root.game.nextCols) }
    }
    Item { width: Style.spacing.huge * 2; height: 1 }
    RowLabel { row: 2; width: implicitWidth + Style.spacing.xxl; text: root.strings.t("new.cols"); anchors.verticalCenter: parent.verticalCenter }
    Stepper {
      row: 2
      value: root.game.nextCols
      onStepped: function(by) { root.game.setSize(root.game.nextRows, root.game.nextCols + by) }
    }
  }

  Row {
    RowLabel { row: 3; text: root.strings.t("new.difficulty"); anchors.verticalCenter: parent.verticalCenter }

    Row {
      spacing: Style.spacing.xs

      Repeater {
        model: root.game.difficulties

        Button {
          required property string modelData
          text: root.strings.t("difficulty." + modelData)
          bordered: true
          selected: root.game.nextDifficulty === modelData
          onClicked: { root.game.sheetRow = 3; root.game.nextDifficulty = modelData }
        }
      }
    }
  }

  Row {
    spacing: Style.spacing.xxl

    Item { width: root.labelWidth - parent.spacing; height: 1 }
    Button {
      text: root.strings.t("new.deal")
      bordered: true
      selected: root.game.sheetRow < 4
      onClicked: root.game.deal()
    }
    Button {
      text: root.strings.t("new.cancel")
      onClicked: root.game.closeSheet()
    }
    Label {
      anchors.verticalCenter: parent.verticalCenter
      text: root.strings.t("header.puzzle")
        .arg(I18n.formatNumber(root.game.nextRows))
        .arg(I18n.formatNumber(root.game.nextCols))
        .arg(root.strings.t("difficulty." + root.game.nextDifficulty))
        .arg(I18n.formatNumber(root.game.nextSeed()))
      color: root.colors.ink
    }
  }

  Rectangle { width: parent.width; height: 1; color: root.colors.rule }

  Column {
    spacing: Style.spacing.sm

    Row {
      RowLabel { text: root.strings.t("new.id"); anchors.verticalCenter: parent.verticalCenter }

      TextField {
        id: idField

        width: Style.space(190)
        foreground: root.colors.ink
        accent: root.colors.accent
        placeholderText: "sq7x7-hard-12"
        maximumLength: 40
        // An id is letters, digits and dashes; nothing else can be typed.
        validator: RegularExpressionValidator { regularExpression: /[A-Za-z0-9 –-]{0,40}/ }
        onTextEdited: root.game.idError = ""
        onAccepted: root.game.dealId(text)
        Keys.onEscapePressed: root.blur()
        Keys.onTabPressed: root.blur()
      }

      Item { width: Style.spacing.md; height: 1 }

      Button {
        anchors.verticalCenter: parent.verticalCenter
        text: root.strings.t("new.deal")
        bordered: true
        opacity: idField.text.length > 0 ? 1 : 0.38
        onClicked: root.game.dealId(idField.text)
      }
    }

    Label {
      x: root.labelWidth
      visible: text !== ""
      text: root.game.idError !== "" ? root.strings.t(root.game.idError) : ""
      color: root.colors.error
      font.pixelSize: Style.font.bodySmall
    }
  }

  // The puzzles kept with Save, newest first: click one to deal it again.
  Row {
    visible: root.game.saved.length > 0

    RowLabel { row: 4; text: root.strings.t("new.saved"); y: Style.spacing.md }

    ListView {
      id: shelf

      readonly property int card: Style.space(88)

      width: Math.min(contentWidth, Style.space(88) * 3.9)
      height: card + Style.font.caption * 2 + Style.spacing.md
      orientation: ListView.Horizontal
      spacing: Style.spacing.md
      clip: true
      boundsBehavior: Flickable.StopAtBounds
      model: root.game.saved
      currentIndex: root.game.savedIndex
      highlightMoveDuration: 0

      delegate: Item {
        id: entry

        required property var modelData
        required property int index
        readonly property bool chosen: root.game.sheetRow === 4 && root.game.savedIndex === index

        width: shelf.card
        height: shelf.height

        Rectangle {
          id: page

          width: shelf.card
          height: shelf.card
          radius: Style.cornerRadius
          color: root.colors.bg
          border.width: 1
          border.color: entry.chosen ? root.colors.accent : pick.containsMouse ? root.colors.quiet : root.colors.rule

          Mini {
            anchors.fill: parent
            anchors.margins: Style.spacing.sm
            puzzle: entry.modelData.puzzle
            ink: root.colors.ink
          }

          MouseArea {
            id: pick
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: root.game.dealSaved(entry.index)
          }

          // Takes the puzzle off the shelf, at once: saving it again is one key.
          Rectangle {
            visible: pick.containsMouse || bin.containsMouse || entry.chosen
            anchors { top: parent.top; right: parent.right; margins: 2 }
            width: Style.space(18)
            height: width
            radius: width / 2
            color: bin.containsMouse ? root.colors.error : root.colors.page

            Label {
              anchors.centerIn: parent
              text: "×"
              color: bin.containsMouse ? root.colors.bg : root.colors.quiet
              font.pixelSize: Style.font.body
            }

            MouseArea {
              id: bin
              anchors.fill: parent
              hoverEnabled: true
              onClicked: root.game.removeSaved(entry.index)
            }
          }
        }

        Label {
          anchors { top: page.bottom; topMargin: Style.spacing.xs; horizontalCenter: page.horizontalCenter }
          width: shelf.card
          horizontalAlignment: Text.AlignHCenter
          elide: Text.ElideRight
          text: root.strings.t("new.savedCaption")
            .arg(I18n.formatNumber(entry.modelData.puzzle.grid.rows))
            .arg(I18n.formatNumber(entry.modelData.puzzle.grid.cols))
          color: entry.chosen ? root.colors.ink : root.colors.quiet
          font.pixelSize: Style.font.caption
        }

        Label {
          anchors { top: page.bottom; topMargin: Style.spacing.xs + Style.font.caption + 1; horizontalCenter: page.horizontalCenter }
          text: root.strings.t("new.savedDetail")
            .arg(root.strings.t("difficulty." + entry.modelData.puzzle.gradedAs))
            .arg(I18n.formatNumber(entry.modelData.puzzle.seed))
          color: root.colors.quiet
          font.pixelSize: Style.font.caption
        }
      }
    }
  }

  Label {
    text: root.strings.t(root.game.sheetRow === 4 ? "new.keys.saved" : "new.keys")
    color: root.colors.quiet
    font.pixelSize: Style.font.caption
  }
}
