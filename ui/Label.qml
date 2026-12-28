import QtQuick
import qs.Commons

// The plugin's text. Always plain: nothing shown here is ever read as markup,
// whatever a state file or a translation holds.
Text {
  textFormat: Text.PlainText
  font.family: Style.font.family
  font.pixelSize: Style.font.body
}
