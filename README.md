# Slitherlink

Slitherlink (Loop the Loop, Fences) for the [Omarchy](https://omarchy.org)
shell. Draw one closed loop along the edges between the dots so that every
number counts how many of its own cell's four sides the loop uses. The loop
never crosses itself and never branches.

![Slitherlink, part-way through a 10 × 10 Hard, with a few cells painted and a hint explaining itself](preview.png)

- Any board from 5 × 5 to 15 × 15, square or not, in four difficulties.
- Every puzzle is generated on the spot and proven to have exactly one answer.
  The difficulty is measured, not guessed: it is the kind of reasoning the
  solver needed. A puzzle is its size, difficulty and number: "10 × 10 · Hard ·
  no. 12" is the same puzzle on every machine, and typing its id
  (`sq10x10-hard-12`) deals it.
- **Hint** is three presses: where to look, then why, then the move itself as
  one ordinary undoable step. The reasons are the ones a solver uses: a rule
  at a clue or a dot, one of 29 named patterns ("Threes side by side"), or a
  supposition that runs into a contradiction. If the board already disagrees
  with the answer, Hint says so instead, and offers to go back to before the
  mistake.
- **Check** says whether everything so far is in the answer, and on a second
  press shows the oldest mark that is not.
- **Paint**: the loop is the border between its inside and its outside, so a
  cell can be painted either. Where an inside cell meets an outside one a line
  is implied, and between two of a kind, a cross.
- **What if** opens a second, dashed ink for trying something out: `ctrl` and
  a click supposes that line or cross and follows on from it. Keep the marks
  or abandon them; either is one undo step. `o` abandons a
  what-if and marks the opposite of its first mark, which is what a
  contradiction proves; when a what-if breaks a rule the game says so and
  offers the same.
- Undo is unlimited and survives closing the window, as does the game.
- **Fill in crosses** (`a`): round every 0 from the start, or wherever one
  glance settles it, or not at all.
- **Save** keeps a puzzle, as dealt, on a shelf under New puzzle, to play
  again or hand to someone as an id.
- **Show mistakes** (`e`, off until asked for) marks a clue that can no longer
  be met, a loop closed too soon, and paint that disagrees with a mark.
- A timer and sound, both off until asked for. The timer counts only while
  the window is open on an unsolved puzzle.
- An ordinary window, not an overlay: Hyprland tiles, floats and closes it like
  any other, and the board fits whatever size it is given.
- Drawn entirely from the theme's colours, and playable without the mouse.

It runs no background process, makes no network request, and costs the shell
nothing while its window is closed. With the timer hidden nothing ticks, and
with sound off no audio stream is opened. While the window is open, the next
puzzle is made on a thread of its own so that New puzzle rarely has to wait.

## Install

```
omarchy plugin add https://github.com/davidp314/omarchy-slitherlink --enable
```

To update later: `omarchy plugin update davidp314.slitherlink`.

To remove it: `omarchy plugin remove davidp314.slitherlink`. Your game,
options and saved puzzles are in `~/.local/state/davidp314.slitherlink/`;
delete that folder too if you want nothing left behind. The plugin writes
nowhere else and needs nothing beyond what Omarchy ships.

Then open it from its bar icon, or bind a key to

```
omarchy-shell shell toggle davidp314.slitherlink
```

Built and tested on Omarchy 4.6.1.

## Playing

| | |
|---|---|
| click an edge | draw a line there, or take it off |
| right click an edge | mark a cross ("no line here"), or take it off |
| click inside a cell | paint it inside the loop, then outside, then clear (right click goes the other way round) |
| drag | carry the same mark along every edge, or the same paint over every cell, the pointer passes; one undo step |
| `ctrl` + click | the same click, as the first mark of a what-if |
| arrows | move from cell to cell |
| `shift` + arrow | a line on that side of the cell, or none |
| `ctrl` + arrow | a cross on that side, or none |
| `space` · `shift space` | paint the cell: inside, outside, clear · the other way round |
| `z` · `shift z` | undo · redo |
| `h` | hint |
| `c` | check |
| `b` · `shift b` | what-if: open, or keep · abandon |
| `o` | abandon the what-if and mark the opposite of its first mark |
| `r` | go back to before a mistake, when Hint or Check offers it |
| `s` | save this puzzle to the shelf, or take it off |
| `n` | new puzzle: pick a size, type an id (`tab`), or choose a saved one |
| `a` · `e` · `t` · `m` | fill in crosses · show mistakes · timer · sound |
| `?` | how to play, the keys, and the options |
| `esc` | close a sheet, dismiss a hint, put the cursor away |

A clue that has its lines steps back, in weight as well as colour, so the
board never says anything by colour alone: a cell painted outside has a frame
where one painted inside has a wash, a line implied by paint is thinner than
one drawn, and a what-if's marks are dashed. A clue with too many lines, or a
dot where three lines meet, is ringed in the theme's urgent colour at once;
nothing else is marked wrong until you ask, with Hint, Check, or the show
mistakes option.

In the New puzzle sheet, up and down choose a row (size, rows, columns,
difficulty, saved puzzles), left and right change it, and enter deals. Expert
is offered from 49 cells up: smaller boards almost never need it.

The game, the options and the saved puzzles are kept in
`~/.local/state/davidp314.slitherlink/state.json`.

### From a script

```
omarchy-shell davidp314.slitherlink status                 # sq10x10-hard-12 18/39
omarchy-shell davidp314.slitherlink press "Down Shift+Right h h h"
omarchy-shell davidp314.slitherlink deal sq10x10-hard-12   # that puzzle, by its id
```

`press` takes the same keys the window does, which is how the tests play.

## How it is built

```
manifest.json
Panel.qml        the window and the saved-game file; what the shell loads
BarWidget.qml    the bar icon
Game.qml         the game: keys, clicks, hints, sheets, everything on the page
ui/              Board, the New puzzle and Help sheets, and the small parts
                 they are drawn with
sounds/          three short sounds, synthesised by tools/make-sounds.py
logic/           session.mjs (moves, undo, what-if, disk format) and
                 view.mjs (what to draw, where a click lands); no QML
engine/          the puzzle engine: grid, solver, generator, hints, patterns,
                 and SPEC.md, the contract its tests hold it to
i18n/en.json     every string the plugin shows
tools/           look.sh, make-sounds.py
tests/
```

The engine is plain JavaScript with no QML in it, so Node can run and test it.
It began in a Slither Link web app and was written for browsers; three things
had to change for Qt's JavaScript engine, and they matter to anyone bringing
JavaScript into a shell plugin:

- Qt's engine cannot parse object spread (`{ ...a, ...b }`), nor a `catch`
  with no binding (`catch { }`).
- A `WeakMap` in the solver of this engine's sibling,
  [Hashi](https://github.com/davidp314/omarchy-hashi), crashed Qt 6.12
  outright. A crash inside a plugin is a crash of the whole shell (bar,
  notifications and lock screen), so the two here were taken out before they
  ever ran in it, and a test keeps weak collections out for good.
- It is slower: making a puzzle takes about twenty times as long as in Node.
  That is why the sizes stop at 15 × 15 (a 15 × 15 Hard takes around twelve
  seconds; the engine itself goes to 30 × 30), and why the next puzzle is
  made ahead of time.

Puzzles are generated in a `WorkerScript`, off the thread that draws the bar.
The engine also knows honeycomb, octagon and Cairo boards; this version deals
only squares.

What is read back from the state file is validated before it is used (a
puzzle must be a square board of a size the game deals, whose stored answer
is one loop meeting every clue), every `Text` is plain text, and no value
from the file reaches a shell command.

The hint sentences come from the engine and are in English only; the rest of
the interface is translatable (`i18n/`), and falls back to English.

## Working on it

```
tests/run.sh
```

runs everything, none of it touching the running shell or the real saved game:

- `node --test`: the engine's own tests against `engine/SPEC.md`, the tests
  of `logic/`, and the rules above;
- a long scripted game (twelve puzzles generated, solved by hints, branched,
  undone, saved and restored) run in Node and in Qt's JavaScript engine, the
  two transcripts compared line for line;
- `Panel.qml` opened in an offscreen shell of its own and played over IPC,
  closed and reopened, handed a damaged state file, and stopped in the middle
  of a deal;
- real mouse and key events on the board.

`tools/look.sh` renders the game offscreen to a PNG, in any theme and window
size, after any sequence of moves:

```
tools/look.sh --theme catppuccin-latte --size 1100x700 \
  --do 'game.pressHint(); game.pressHint()' --out /tmp/slitherlink.png
```

To run a working copy in the shell, link it into the plugins directory
(`ln -s "$PWD" ~/.config/omarchy/plugins/davidp314.slitherlink`, then
`omarchy plugin enable davidp314.slitherlink`). To see an edit in the running
shell, restart it with `omarchy-restart-shell`. On Omarchy 4.6.1 neither
saving a file nor `omarchy-shell shell reloadPlugins` is enough: the shell
reloads the plugin from the code it already has in memory
([omacom/omarchy#6981](https://github.com/omacom/omarchy/issues/6981)). The
tests and `tools/look.sh` each start a shell of their own, so they always run
what is on disk.

## Feedback

Bugs and suggestions are welcome as
[issues](https://github.com/davidp314/omarchy-slitherlink/issues). For a bug,
the puzzle's id (it is in the header, e.g. "10 × 10 · Hard · no. 12" is
`sq10x10-hard-12`) and what you did are usually enough to reproduce it. Pull
requests are welcome too; `tests/run.sh` should pass.

## Licence

MIT.
