import QtQuick
import QtMultimedia

// The game's three sounds (tools/make-sounds.py makes them). Game.qml loads
// this only while sound is switched on, so with it off, which is how the game
// starts, nothing here exists and no audio stream is opened.
Item {
  id: root

  function play(name) {
    var effect = name === "line" ? line : name === "cross" ? cross : name === "win" ? win : null
    if (effect && effect.status === SoundEffect.Ready) effect.play()
  }

  SoundEffect { id: line; source: Qt.resolvedUrl("../sounds/line.wav"); volume: 0.5 }
  SoundEffect { id: cross; source: Qt.resolvedUrl("../sounds/cross.wav"); volume: 0.5 }
  SoundEffect { id: win; source: Qt.resolvedUrl("../sounds/win.wav"); volume: 0.55 }
}
