#!/bin/bash

# The mouse, end to end: real press, move and release events aimed at the
# board in an offscreen shell, checked against the game they should produce.
# The default first puzzle (sq7x7-medium-1) is the board; cell f is row
# f / 7, column f % 7, and its sides are north 0, east 1, south 2, west 3.

set -uo pipefail
cd "$(dirname "$0")/.."

got=$(tools/look.sh --out /dev/null \
  --print 'JSON.stringify([[hand.sideId(14,0), hand.sideId(14,1), hand.sideId(14,2), hand.sideId(28,0), hand.sideId(29,0), hand.sideId(30,0), hand.sideId(31,0), hand.sideId(32,0)].map(function(e) { return game.session.state.edges[e] }).join(""), [21,22,23,35,36,37,38].map(function(f) { return game.session.state.paint[f] }).join(""), game.session.undo.length, game.view.lines, game.chart.hoverEdge === hand.sideId(45,1), game.chart.hoverFace])' \
  --do '
    var p = hand.side(14, 0); hand.click(p.x, p.y); hand.click(p.x, p.y); hand.click(p.x, p.y + 20);
    p = hand.side(14, 1); hand.rightClick(p.x - 15, p.y);
    p = hand.side(14, 2); hand.rightClick(p.x, p.y); hand.click(p.x, p.y);
    p = hand.face(21); hand.click(p.x, p.y);
    p = hand.face(22); hand.click(p.x, p.y); hand.click(p.x + 10, p.y - 10);
    p = hand.face(23); hand.rightClick(p.x, p.y);
    var a = hand.side(28, 0); var b = hand.side(31, 0); hand.drag(a.x, a.y, b.x + 20, b.y);
    a = hand.face(35); b = hand.face(37); hand.drag(a.x, a.y, b.x, b.y);
    hand.click(5, 5);
    p = hand.side(45, 1); hand.move(p.x, p.y)' 2>&1)

# Three clicks on the north side of cell 14 leave a line; a right click on
# its east side, a cross; a right click then a click on its south side, a
# line. Cell 21 is clicked inside, 22 twice to outside, 23 right-clicked to
# outside. A drag along the top of cells 28 to 31 draws four lines as one
# step (and stops short of cell 32), and a drag from cell 35 to 37 paints
# three cells as one step. A click off the board does nothing. Twelve undo
# steps in all, and the pointer ends over the east side of cell 45.
want='value: ["12111110","1221110",12,'
failures=0
if grep -qF "$want" <<<"$got" && grep -qE 'value: \[.*,true,-1\]$' <<<"$got"; then
  echo "ok    clicks, right clicks, drags and hover reach the game"
else
  echo "FAIL  the pointer: wanted $want ... true,-1]"
  echo "$got" | sed 's/^/      /'
  failures=1
fi

# Real key events, through the window's focus rather than handleKey(): the
# first arrow puts the cursor on the middle cell (24), shift+arrow draws a
# line on that side of it, ctrl+arrow crosses a side, z takes that back,
# space paints the cell, ? opens the keys and q closes them, n opens the
# sheet and escape closes it, and two presses of h are a hint and its reason.
got=$(tools/look.sh --out /dev/null \
  --print 'JSON.stringify([game.cursor, game.session.undo.length, game.session.redo.length, game.branching, game.sheet, game.hintStage, game.session.state.edges[hand.sideId(24,1)], game.session.state.edges[hand.sideId(24,3)], game.session.state.paint[24]])' \
  --do '
    hand.key(Qt.Key_Down); hand.key(Qt.Key_Right, Qt.ShiftModifier);
    hand.key(Qt.Key_Left, Qt.ControlModifier); hand.key(Qt.Key_Z);
    hand.key(Qt.Key_Space);
    hand.key(Qt.Key_Question, Qt.ShiftModifier); hand.key(Qt.Key_Q);
    hand.key(Qt.Key_N); hand.key(Qt.Key_Escape);
    hand.key(Qt.Key_H); hand.key(Qt.Key_H)' 2>&1)
want='value: [24,2,0,false,"",2,1,0,1]'
if grep -qF "$want" <<<"$got"; then
  echo "ok    real key presses reach the game through the window's focus"
else
  echo "FAIL  the keyboard: wanted $want"
  echo "$got" | sed 's/^/      /'
  failures=1
fi
# Ctrl and a click is the first mark of a what-if. Round the 2 in cell 7
# (row 1, column 0): ctrl+click its north side, click the other three, and
# the what-if has broken a rule; o abandons it and crosses the north side.
got=$(tools/look.sh --out /dev/null \
  --print 'JSON.stringify([game.branching, game.noteKey, [0,1,2,3].map(function(d) { return game.session.state.edges[hand.sideId(7,d)] }).join(""), game.session.undo.length])' \
  --do '
    var p = hand.side(7, 0); hand.ctrlClick(p.x, p.y);
    var open = game.branching && game.session.state.edges[hand.sideId(7,0)] === 1 && game.refuted === null;
    [1,2,3].forEach(function(d) { p = hand.side(7, d); hand.click(p.x, p.y) });
    var offered = JSON.stringify(game.refuted) === JSON.stringify({ edge: hand.sideId(7,0), mark: 2 }) && game.noteKey === "note.refuted";
    if (open && offered) hand.key(Qt.Key_O)' 2>&1)
want='value: [false,"note.opposite","2000",6]'
if grep -qF "$want" <<<"$got"; then
  echo "ok    ctrl+click opens a what-if, a broken rule is noticed, and o marks the opposite"
else
  echo "FAIL  the what-if by ctrl+click: wanted $want"
  echo "$got" | sed 's/^/      /'
  failures=1
fi
# o does not wait for a broken rule: ctrl+right-click supposes a cross on
# the north side of cell 7, one more line goes down, and o puts a line where
# the cross was and takes the other line away. A what-if opened with b and
# nothing in it has no first mark, so o leaves it open and says why.
got=$(tools/look.sh --out /dev/null \
  --print 'JSON.stringify([game.turnable, game.branching, game.noteKey, [0,1].map(function(d) { return game.session.state.edges[hand.sideId(7,d)] }).join("")])' \
  --do '
    var p = hand.side(7, 0); hand.ctrlRightClick(p.x, p.y);
    p = hand.side(7, 1); hand.click(p.x, p.y);
    var quiet = game.refuted === null;
    if (quiet && game.turnable) hand.key(Qt.Key_O);
    var turned = !game.branching && game.noteKey === "note.opposite";
    if (turned) { hand.key(Qt.Key_B); hand.key(Qt.Key_O) }' 2>&1)
want='value: [false,true,"note.noOpposite","10"]'
if grep -qF "$want" <<<"$got"; then
  echo "ok    o turns the first mark round before any rule is broken, and only when there is one"
else
  echo "FAIL  o in a what-if: wanted $want"
  echo "$got" | sed 's/^/      /'
  failures=1
fi
exit $failures
