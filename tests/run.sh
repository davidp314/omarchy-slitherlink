#!/bin/bash

# Every test the plugin has. Run it before a commit:
#
#   tests/run.sh
#
#   1. node --test        the engine against its contract (engine/SPEC.md),
#                         logic/, and the rules the shell puts on both
#   2. the transcript     the same long game in Node and in Qt's JavaScript
#                         engine, compared line for line
#   3. tests/panel.sh     Panel.qml in an offscreen shell of its own: keys,
#                         the saved game, a damaged or oversized file, QML warnings
#   4. tests/pointer.sh   real mouse events on the board
#
# None of it touches the running omarchy-shell or the real saved game.

set -uo pipefail
cd "$(dirname "$0")/.."
failures=0

echo "== node"
node --test tests/*.test.mjs tests/engine/*.test.mjs 2>&1 | grep -E "^✖|^ℹ (tests|pass|fail)" | sed 's/^/   /'
(( PIPESTATUS[0] == 0 )) || failures=$((failures + 1))

echo "== transcript: Node against Qt"
node tests/transcript-node.mjs >/tmp/slitherlink-transcript-node.$$ || failures=$((failures + 1))
QT_QPA_PLATFORM=offscreen QT_FORCE_STDERR_LOGGING=1 timeout 600 "${QML:-/usr/lib/qt6/bin/qml}" tests/Transcript.qml 2>&1 \
  | sed -n 's/^qml: T|//p; /T-ERROR/p' >/tmp/slitherlink-transcript-qt.$$
if [[ -s /tmp/slitherlink-transcript-node.$$ ]] && cmp -s /tmp/slitherlink-transcript-node.$$ /tmp/slitherlink-transcript-qt.$$; then
  echo "   ok    $(wc -l </tmp/slitherlink-transcript-node.$$) lines, identical"
else
  echo "   FAIL  the two engines disagree:"
  diff /tmp/slitherlink-transcript-node.$$ /tmp/slitherlink-transcript-qt.$$ | head -10 | sed 's/^/      /'
  failures=$((failures + 1))
fi
rm -f /tmp/slitherlink-transcript-node.$$ /tmp/slitherlink-transcript-qt.$$

echo "== panel"
tests/panel.sh | sed 's/^/   /'
(( PIPESTATUS[0] == 0 )) || failures=$((failures + 1))

echo "== pointer"
tests/pointer.sh | sed 's/^/   /'
(( PIPESTATUS[0] == 0 )) || failures=$((failures + 1))

echo "== manifest"
if omarchy plugin validate "$PWD" >/dev/null 2>&1; then echo "   ok    valid"; else echo "   FAIL  omarchy plugin validate"; failures=$((failures + 1)); fi

(( failures == 0 )) && echo "All passed." || echo "$failures part(s) failed."
exit $(( failures > 0 ))
