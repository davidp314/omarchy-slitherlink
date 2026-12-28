import QtQuick
import "transcript.mjs" as T

// The same transcript, run by Qt's JavaScript engine. tests/run.sh reads the
// lines back off stderr.
Item {
  Component.onCompleted: {
    try {
      const lines = T.transcript()
      for (const line of lines) console.warn("T|" + line)
      console.warn("T-END " + lines.length)
    } catch (e) {
      console.warn("T-ERROR " + e + (e && e.stack ? "\n" + e.stack : ""))
    }
    Qt.exit(0)
  }
}
