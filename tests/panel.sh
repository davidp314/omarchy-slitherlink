#!/bin/bash

# The plugin's entry point, end to end, in a shell of its own: Panel.qml is
# opened offscreen with a throwaway state directory, played through the same
# IPC route a script would use, closed, and opened again to see that the game
# came back as it was left. The running omarchy-shell is not touched.

set -uo pipefail

plugin=$(cd "$(dirname "$0")/.." && pwd)
shell=${OMARCHY_PATH:-/usr/share/omarchy}/shell
work=$(mktemp -d)
trap 'pkill -f -- "quickshell -p $work/config" 2>/dev/null; rm -rf "$work"' EXIT
mkdir -p "$work/config" "$work/state"
for item in "$shell"/*; do
  [[ $(basename "$item") == "shell.qml" ]] || ln -s "$item" "$work/config/$(basename "$item")"
done
cat >"$work/config/shell.qml" <<QML
import QtQuick
import Quickshell

ShellRoot {
  Loader {
    source: "file://$plugin/Panel.qml"
    onLoaded: item.open("")
    onStatusChanged: if (status === Loader.Error) console.log("PANEL_ERROR")
  }
}
QML

failures=0
check() {
  if [[ $2 == "$3" ]]; then echo "ok    $1"; else echo "FAIL  $1: got '$2', wanted '$3'"; failures=$((failures + 1)); fi
}

start() {
  XDG_STATE_HOME=$work/state QT_QPA_PLATFORM=offscreen QT_QPA_PLATFORMTHEME= QT_STYLE_OVERRIDE= \
    quickshell -p "$work/config" --no-color >>"$work/log" 2>&1 </dev/null &
  for _ in {1..60}; do
    [[ $(call status 2>/dev/null) == sq* ]] && return 0
    sleep 0.25
  done
  return 1
}

stop() {
  pkill -f -- "quickshell -p $work/config"
  for _ in {1..40}; do pgrep -f -- "quickshell -p $work/config" >/dev/null || return 0; sleep 0.1; done
}

call() { quickshell ipc -p "$work/config" call davidp314.slitherlink "$@"; }

start || { echo "FAIL  the panel never dealt a puzzle"; grep -E "WARN|ERROR" "$work/log" | head -20; exit 1; }
check "a first run deals the default puzzle" "$(call status)" "sq7x7-medium-1 3/18"

# Three hints (three presses each) are three moves.
after=$(call press "h h h h h h h h h")
check "hints make moves" "$([[ $after != "sq7x7-medium-1 3/18" ]] && echo moved)" "moved"
check "a what-if opens" "$(call press "b" | grep -o 'what-if')" "what-if"
call press "Down Shift+Right Space" >/dev/null
before=$(call status)
sleep 1.2
check "the game is written a moment after a move" "$(jq -r '.current.puzzle.id' "$work/state/davidp314.slitherlink/state.json" 2>/dev/null)" "sq7x7-medium-1"
check "the what-if is in the file" "$(jq -r '.current.branch != null' "$work/state/davidp314.slitherlink/state.json" 2>/dev/null)" "true"

stop
start || { echo "FAIL  the panel did not come back"; exit 1; }
check "the game comes back as it was left" "$(call status)" "$before"
check "undo still reaches back past the restart" "$(call press "z z z z z z z z z z" )" "sq7x7-medium-1 3/18"

# A new puzzle of another size, by the keys the sheet answers to: one size
# down, then down three rows to the difficulty and one harder.
call press "s n Left Down Down Down Right Return" >/dev/null
for _ in {1..80}; do [[ $(call status) == sq5x5-hard-1* ]] && break; sleep 0.25; done
check "the sheet deals another size and difficulty" "$(call status | cut -d' ' -f1)" "sq5x5-hard-1"

# Rows and columns need not match, and a puzzle can be asked for by its id.
call press "n Down Right Right Down Right Down Left Return" >/dev/null
for _ in {1..80}; do [[ $(call status) == sq7x6-medium-1* ]] && break; sleep 0.25; done
check "rows and columns are set apart" "$(call status | cut -d' ' -f1)" "sq7x6-medium-1"
check "an id that is not one is refused" "$(call deal "sq9x99-hard-1")" "not a playable puzzle id"
check "nor is a board that is not squares" "$(call deal "hx3-hard-1")" "not a playable puzzle id"
call deal " SQ6x12-Easy-41 " >/dev/null
for _ in {1..80}; do [[ $(call status) == sq6x12-easy-41* ]] && break; sleep 0.25; done
check "a typed id deals that puzzle" "$(call status | cut -d' ' -f1)" "sq6x12-easy-41"

# Options and the shelf are kept: the timer and mistakes on, every cross
# filled in, one saved puzzle (the 7 × 7 saved above) and this one's clock.
# The pantry has the puzzle New puzzle would deal next, made meanwhile.
call press "t a e h h h" >/dev/null
for _ in {1..80}; do [[ $(jq -r '.pantry.id' "$work/state/davidp314.slitherlink/state.json" 2>/dev/null) == sq7x6-medium-2 ]] && break; sleep 0.25; done
sleep 1.3
file="$work/state/davidp314.slitherlink/state.json"
check "the options are written" "$(jq -c '.settings' "$file")" '{"autoX":"all","mistakes":true,"timer":true,"sound":false}'
check "the saved puzzle is written" "$(jq -r '[.saved[].puzzle.id] | join(" ")' "$file")" "sq7x7-medium-1"
check "a typed id does not use up a number" "$(jq -c '.seeds' "$file")" '{"7x7:medium":2,"5x5:hard":2,"7x6:medium":2}'
check "the clock is written" "$(jq -r '.current.elapsed > 200 and .current.elapsed < 60000' "$file")" "true"
check "the pantry is stocked with the next puzzle" "$(jq -r '.pantry.id' "$file")" "sq7x6-medium-2"
stop
start || { echo "FAIL  the panel did not come back a second time"; exit 1; }
# The saved puzzle, dealt from the shelf (the bottom row of the sheet).
call press "n Down Down Down Down Return" >/dev/null
check "a saved puzzle is dealt from the shelf" "$(call status)" "sq7x7-medium-1 3/18"
call press "s" >/dev/null
sleep 1.2
check "s takes it off the shelf, and the options came back" "$(jq -c '[(.saved | length), .settings.timer, .settings.autoX, .settings.mistakes]' "$file")" '[0,true,"all",true]'
# The pantry came back with the file, so the next puzzle is there at once.
check "New puzzle deals from the pantry without a wait" "$(call press "n Return" | cut -d' ' -f1)" "sq7x6-medium-2"
stop

# A damaged file is a first run, not a crash.
echo '{"v":1,"settings":{"autoX":"<b>","sound":1},"saved":[{"puzzle":"<img src=x>"},7],"pantry":{"grid":{"kind":"square","rows":7,"cols":7},"clues":"<img src=x>"},"current":{"elapsed":"x","puzzle":{"grid":{"kind":"square","rows":7,"cols":7},"clues":"<img src=x>","answer":"01"}},"seeds":{"__proto__":5}}' >|"$work/state/davidp314.slitherlink/state.json"
start || { echo "FAIL  a damaged state file stopped the panel"; exit 1; }
check "a damaged state file deals afresh" "$(call status)" "sq7x7-medium-1 3/18"
stop

# A file too big to be a saved game is read no further than the limit: the
# panel deals afresh, says so, and the next save writes over it.
head -c 9000000 /dev/zero | tr '\0' ' ' >|"$file"
start || { echo "FAIL  an oversized state file stopped the panel"; exit 1; }
check "an oversized state file deals afresh" "$(call status)" "sq7x7-medium-1 3/18"
check "and is not read" "$(grep -c "too big to be a saved game" "$work/log")" "1"
call press "h h h" >/dev/null
sleep 1.3
check "the next save writes over it" "$(( $(stat -c %s "$file") < 100000 )) $(jq -r '.v' "$file" 2>/dev/null)" "1 1"
stop

# Something that is not a file at all (a pipe nobody writes to) does not
# hold the panel up for good: it gives up and deals afresh, and what it
# could not read it does not touch: nothing is written, moved or removed.
rm -f "$file"; mkfifo "$file"
start || { echo "FAIL  a pipe for a state file stopped the panel"; exit 1; }
check "a pipe for a state file deals afresh" "$(call status)" "sq7x7-medium-1 3/18"
call press "h h h" >/dev/null
sleep 1.3
check "what could not be read is left exactly as it was" "$([[ -p $file ]] && ls "$(dirname "$file")" | tr '\n' ' ')" "state.json "
stop
rm -f "$file"

# Closing the shell while both threads are making puzzles is not a crash.
start || { echo "FAIL  the panel did not come back a third time"; exit 1; }
call deal "sq15x15-hard-3" >/dev/null
sleep 0.4
stop
check "the shell stops in the middle of a deal without a crash" "$(grep -ciE "segfault|core dumped|crash" "$work/log")" "0"
start || { echo "FAIL  the panel did not come back after stopping mid-deal"; exit 1; }
check "and the game is as it was" "$(call status | cut -d' ' -f1)" "sq7x7-medium-1"
stop

problems=$(grep -E "WARN|ERROR" "$work/log" | grep -F "$plugin" | grep -vF -e "too big to be a saved game" -e "could not be read in time" | sed -E 's/^ *(WARN|ERROR)[^:]*: //' | sort -u)
if [[ -n $problems ]]; then echo "FAIL  QML warnings:"; echo "$problems"; failures=$((failures + 1)); else echo "ok    no QML warnings"; fi
exit $(( failures > 0 ))
