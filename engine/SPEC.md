# The Slitherlink engine: rules contract and API

**This file is binding on everything in `engine/`** except `gen-worker.mjs`:
`grid.mjs`, `engine.mjs`, `solver.mjs`, `generator.mjs`, `hint.mjs`,
`patterns.mjs`, `ids.mjs` and `rng.mjs`. The tests in `tests/engine/` cite
its section numbers. Where a change finds a better answer than this file,
change the file in the same commit and say why: the numbers here are
measured, not argued, and a change to the solver or generator should measure
them again.

The engine began in a Slither Link web app and was moved here whole, with its
tests, and this file still speaks of that app. `src/x.js` is `engine/x.mjs`
here and `test/` is `tests/engine/`. `main.js`, `ui.js`, the "debug page",
`gen-client.js`, `tools/bench.js`, the settings store and the field guide's
lessons and drill (§9.3 onwards) are parts of the web app that did not come
along; the plugin's own counterparts are `Game.qml` and `logic/`. The app
plays four grids and the engine still builds all four; the plugin deals the
square one only, 5 to 15 a side (`logic/session.mjs`). The measurements
quoted were taken in Node; Qt's JavaScript engine, which is what runs this
inside the shell, is roughly twenty times slower at generating and gives the
same answers (`tests/transcript.mjs` compares the two line for line).

Three rules the shell adds, enforced by `tests/engine-rules.test.mjs` or by
the transcript: no object spread and no `catch` without a binding (Qt's
engine cannot parse either), and no weak collections (a `WeakMap` in the
solver crashed Qt 6.12, and a crash here is a crash of the whole shell), so
the two per-grid caches hold one grid each.

---

## 1. The puzzle

A Slitherlink: a grid of cells with dots at the corners. Some cells carry a
clue, the number of that cell's edges that are part of the loop. The solver
draws one single closed loop along the edges so that every clue is met. The
loop never crosses or branches (every vertex has 0 or 2 loop edges) and there
is exactly one loop. A finished puzzle has a unique answer.

Four grids ship:

| grid | cells | clue range | size parameter |
|---|---|---|---|
| `square` | rows × cols of squares | 0–3 | `rows`, `cols` (5–30 each; presets 5, 7, 10, 15, 20) |
| `hex` | a hexagonal board of pointy-top hexagons | 0–5 (a 6 is a lone cell, never generated) | `radius` = rings around the centre (2–7; presets 2, 3, 4, 5, 7) |
| `oct` | rows × cols of regular octagons with a square in every gap between four — the 4.8.8 tiling, the bathroom floor | 0–7 on an octagon, 0–3 on a square | `rows`, `cols` count octagons (4–15 each; presets 4, 5, 7, 10, 14); (rows−1)(cols−1) squares come with them |
| `cairo` | rows × cols lattice cells, two equilateral Cairo pentagons each — the basketweave | 0–4 | `rows`, `cols` (4–15 each; presets 4, 5, 7, 10, 14); 2·rows·cols cells |

A clue's range is one less than its own cell's edge count, so on a mixed
grid it is per cell, never per grid. Everything below the topology is
grid-agnostic: the engine, solver, generator and hint only ever ask which
edges bound a face, which meet at a vertex, and what lies across an edge.

Why these two (decided 2026-09-24, with the user): `oct` is every vertex
degree 3 — the crisp "zero or two of three" logic of the honeycomb — with two
clue textures, squares that force and octagons that ask how the loop gets
round. `cairo` is one cell shape throughout, two thirds of its vertices
degree 3 and one third degree 4, and no straight corridor anywhere, so the
loop comes out organic. The rest of the Archimedean tilings were passed over
for triangle-heavy clues (0–2 carries little) or for dodecagons that dwarf
their neighbours.

---

## 2. Topology (`src/grid.js`)

`makeGrid(spec)` with `spec = {kind:'square', rows, cols}`,
`{kind:'hex', radius}`, `{kind:'oct', rows, cols}` or
`{kind:'cairo', rows, cols}` returns a frozen **grid**:

```js
{
  kind, spec,
  pitch,                           // the world-unit size of one cell's footprint — see the units below
  vertices: [{x, y}],              // world units, for rendering; never used by logic
  edges:    [{a, b, faces:[f…]}],  // a,b vertex ids; faces: 1 (border) or 2 cell ids
  faces:    [{cx, cy, inradius, edges:[e…], vertices:[v…], neighbours:[f|null…]}],
  vertexEdges: [[e…]],             // edges at each vertex (2–3 on hex and oct, 2–4 on square and cairo)
  bounds: {w, h},                  // world extent for the viewBox
}
```

Ids are array indices. `faces[i].neighbours[k]` is the face across
`faces[i].edges[k]`, or `null` at the border; `faces[i].edges[k]` joins
`faces[i].vertices[k]` to `vertices[k+1]`. Square faces and vertices are
row-major; hex, oct and cairo faces run top-to-bottom then left-to-right;
edges are sorted by their vertex pair. `cx, cy` is the mean of the face's
corners and `inradius` the distance from it to the nearest of the face's
edges — what the UI sizes a ring or a glyph on a cell by, since on a mixed
grid a square is a third the size of its octagon. Faces also carry the
metadata `DESIGN.md`'s wash formula reads: `row`/`col` on square, `q`/`r` on
hex, `shape` (`'octagon'` | `'square'`) plus `row`/`col` on oct, `half`
(0 | 1) plus `row`/`col` on cairo; and on oct and cairo a precomputed
`wash` (0–3, see DESIGN.md "Washes").

`grid.js` also exports `SQUARE_CELL`, `HEX_CIRCUMRADIUS`, `OCT_SIDE`,
`CAIRO_PITCH`, `MARGIN`, `maxFaceEdges(grid)`, `faceCount(spec)` (the
closed-form cell count, without building anything) and re-exports
`src/rng.js` (`mulberry32`, `hashSeed`, `subSeed`, `shuffle`, `randInt`,
`shuffledRange`). The grid is deep-frozen. `bounds` includes a margin of 50
all round. `test/grid.test.js` checks Euler's formula (`V − E + F = 1`
counting only cells), that every edge has 1 or 2 faces, and the closed-form
counts below.

World units, chosen so a cell covers about 10 000 square units on every grid
and the ink, dots and clue glyphs keep one weight across grids:

- **square**: a cell is 100 wide (`pitch` 100).
- **hex**: circumradius 58, so side 58 and width ≈ 100 (`pitch` 116, the
  height).
- **oct**: every edge is `OCT_SIDE` = 60; an octagon is then
  60·(1 + √2) ≈ 144.9 across flat-to-flat, which is the `pitch`. Octagon
  (row, col) is centred at (col·pitch, row·pitch) before the margin shift,
  with corners (±30, ±72.4) and (±72.4, ±30). The square between octagons
  (r, c), (r, c+1), (r+1, c), (r+1, c+1) — `shape: 'square'`, carrying that
  first octagon's `row`/`col` — is centred at ((c+½)·pitch, (r+½)·pitch) and
  is a diamond: corners (0, ±42.4), (±42.4, 0), where 42.4 = 60/√2. Its
  inradius is 30, the octagon's 72.4. Neighbouring octagons in a row or
  column share a flat edge; the diamonds fill the diagonal gaps, so the
  outline of the board is the octagons' flat edges with a V-notch between
  each pair. Counts: F = rc + (r−1)(c−1), E = 6rc + r + c, V = 4rc + 2r + 2c.
  Every vertex has degree 3 inside and 2 or 3 on the border.
- **cairo**: the degree-4 vertices form a square lattice of pitch
  `CAIRO_PITCH` = 140; every edge is s = 2·140/(1 + √7) ≈ 76.8, so the
  pentagons are equilateral (angles 90°, 114.3°, 131.4°, 114.3°, 90° — the
  two right angles are not adjacent). Lattice vertex (m, n) is at
  (m·140, n·140). Each lattice cell (m, n), 0 ≤ m < cols, 0 ≤ n < rows,
  holds one edge of length s through its centre — the "dumbbell" — lying
  along x when m + n is even and along y when odd; each dumbbell end joins
  the two lattice vertices on its side of the cell, at distance s by
  construction (140 = s·(1 + √7)/2). Every pentagon is one dumbbell plus
  the two lattice vertices at one end of it plus the near end of the
  neighbouring cell's perpendicular dumbbell: for an even cell, its top and
  bottom pentagons (`half` 0 and 1); for an odd cell, its left and right.
  So a board is exactly 2·rows·cols pentagons, `row`/`col` naming the cell,
  and at the border the neighbouring cell's dumbbell end becomes a tip that
  sticks out past the lattice rectangle — a jagged edge, as a Cairo board
  should have. Degrees: lattice vertices 4 inside, dumbbell ends 3 inside,
  2–3 on the border. `cx, cy` is the mean of the five corners; the inradius
  is (280 − s/2)/5 ≈ 48.3, the dumbbell being the nearest edge. Counts:
  F = 2rc, E = 5rc + 2r + 2c, V = 3rc + 2r + 2c + 1, with 4(r + c) border
  edges and r + c tips. `pitch` is 140, the lattice spacing; neighbouring
  pentagon centres are about 97 apart.

`pitch`, then, is the length of one cell's footprint on each grid — 100,
116, 144.9, 140 — a scale for things sized to a cell, not a centre-to-centre
distance (hex centres are 100.5 apart, cairo's 97).

Corner points are built on integer lattice coordinates and deduplicated by
those, never by floating-point position, so a corner shared by three or four
cells is one vertex whichever cell names it (`grid.js` explains the
T-junction bug that rule prevents). The lattices: square (col, row); hex the
(i, j) of `grid.js`; oct `i = 3·col + t` with x offsets [−30, 30, 72.4] for
t = 0, 1, 2, and the same for rows; cairo `i = 4·m + t` with x offsets
[0, 140/2 − s/2, 140/2, 140/2 + s/2].

---

## 3. State (`src/engine.js`)

```js
const UNKNOWN = 0, LINE = 1, CROSS = 2;      // edge marks
const NONE = 0, INSIDE = 1, OUTSIDE = 2;     // face paint

puzzle = { grid: spec, clues: Int8Array(faces)  /* -1 = no clue */, id, seed,
           difficulty, loop: [edgeId…] /* the answer, kept for "reveal" and tests */ }
state  = { edges: Uint8Array(E), paint: Uint8Array(F) }
```

- `newState(grid)` → all UNKNOWN / NONE.
- `setEdge(state, e, mark)` / `setPaint(state, f, paint)` return a **new**
  state (typed arrays copied). Never mutate.
- `cycleEdge(state, e)` → UNKNOWN → LINE → CROSS → UNKNOWN.
  `cyclePaint(state, f)` → NONE → INSIDE → OUTSIDE → NONE.
- **Paint implies edges (§3.1).** `effectiveEdges(grid, state)` returns a
  Uint8Array where an edge the player marked keeps its mark, and an UNKNOWN
  edge between two painted faces becomes LINE if their paints differ and
  CROSS if they match. Off the board counts as OUTSIDE, so an INSIDE face on
  the border implies LINE on its border edges.
- `isSolved(grid, puzzle, state)` uses `effectiveEdges`: every clue met, every
  vertex has 0 or 2 LINE edges, at least one LINE edge, and all LINE edges form
  **one** connected loop. Crosses and paint are otherwise ignored: a wrong
  paint that the player then over-rode with an explicit edge does not block
  the win. **The win is "is a valid loop meeting the clues", never "equals the
  stored loop"** — with a unique puzzle they coincide, but the test is the
  rules.
- `errors(grid, puzzle, state)` → `{ clues:[f…], vertices:[v…], loops:[[e…]…], paint:[f…] }`
  for live error marking (*Show mistakes as I go*; Check uses §7.7): a clue with more LINEs than
  its number, or too few LINEs to ever reach it (LINE + UNKNOWN < clue); a
  vertex with 3+ LINEs; a closed loop while the puzzle is not solved; a face
  whose paint contradicts an **explicit** edge (two INSIDE faces with a LINE
  between, or differing paints with a CROSS) — an implied mark comes from the
  paint and so cannot contradict it; every painted face of the offending edge
  is reported. Uses `effectiveEdges`.
- `NO_CLUE = -1`, `maxClue(grid)` — the largest clue any cell of the grid
  can carry, one less than its most-sided cell: 3 on square, 5 on hex, 7 on
  oct, 4 on cairo. On a mixed grid it is an upper bound, not a per-cell
  fact; a cell's own limit is `face.edges.length − 1`. `setEdge` /
  `setPaint` throw on a bad id or mark.
- **An implied mark is one where `effectiveEdges(grid, state)[e] !==
  state.edges[e]`.** That is the whole implied/explicit distinction the UI
  draws.
- Cost, measured: `effectiveEdges` 26 µs, `isSolved` 123 µs, `errors` 439 µs
  on 20×20. All fine on every pointer move.
- `progress(grid, puzzle, state)` → `{ cluesMet, cluesTotal }` for the UI only.
- `autoCrosses(grid, puzzle, eff, level)` → a Uint8Array flag per edge, the
  crosses the board offers to fill in for the player (§3.2). `level` is
  `AUTO_OFF` / `AUTO_ZEROS` / `AUTO_ALL`. Reads a set of effective marks and
  writes nothing: a derived overlay, not state.

### 3.1 Why paint is first-class

Experienced solvers shade inside/outside because the loop *is* the boundary
between them. Painting is therefore a real solving move and the engine
derives edges from it. It is also the colouring the app's first player asked for: an INSIDE
face is drawn in the puzzle's watercolour palette from the moment it is
painted, and on the win the whole inside is flooded.

### 3.2 Auto-crosses are one step, never a fixpoint

`autoCrosses` is solver.js's tier-1 **cross** rules (`faceRule` where a clue
is already met, `vertexRule` for a corner with two lines or with none and one
way left), applied **once**, to the marks the player has made and what her
paint implies. No cross it derives is fed back as input to another rule, and
tier 2's `loopSweep` is not offered at all.

That restriction is the whole design. Difficulty here is defined as which
solver tier a puzzle needs (§4), so tier 1 run to a fixpoint would solve any
Easy board from blank — a helper, not a puzzle. `loopSweep` is excluded for a
different reason: it needs union-find reasoning, it is not a glance-level
deduction, and on a hard board it is the interesting move.

The two levels are nested, not independent: a 0 clue is a clue satisfied from
move zero, so `zeros` is the face rule restricted to those. Hence one
three-way setting rather than two switches.

Nothing is stored. The marks appear and vanish with their justification, so
undo needs no knowledge of them and the setting can be changed mid-puzzle.

`zeros` is the default (`defaultStore().settings.autoX`): the X's around the
0s are the one deduction nobody wants to make by hand, and they are there
from move zero on every board.

### 3.3 A branch is a snapshot — built 2026-09-22

The player wants to draw "hypothetical lines": suppose this edge is a line and
follow it, in a second ink, then keep the result or throw it away. The
model is **one snapshot, no second kind of mark.**

- `current.branch` is `null` or an engine state (§3), the board as it was
  when the branch was opened. Marks are made exactly as usual; a mark is a
  *branch mark* when `effectiveEdges(grid, state)[e] !==
  effectiveEdges(grid, branch)[e]` (and a paint is when `state.paint[f] !==
  branch.paint[f]`). Derived on every redraw, never stored per edge — the same
  idea as implied marks and helper crosses.
- `branchMarks(grid, branch, state)` → `{ edges: Uint8Array(E) flag, paint:
  Uint8Array(F) flag }`, pure, in `engine.js`. Null branch → all zero.
- `branchFirst(grid, branch, state, history)` → `{ edges: number[], faces:
  number[] }`, pure, in `hint.js`: the visible branch marks tied at the oldest
  date, dated from the undo stack exactly as §7.2 dates a mistake (so §7.6's
  anchor is always among them). The board bands them (DESIGN "The branch").
- **Keep** sets `branch = null`. **Abandon** sets `state = branch` and
  `branch = null`. Both are one undo step. **The snapshot is part of the
  undoable state:** every undo/redo entry carries `{ state, branch, gesture }`,
  so Undo after Abandon brings the branch back open, and Undo past the
  opening closes it. Serialised in `slither.v1` beside `state`
  (`branch: null` for old stores, via the `defaultStore()` spread).
- One level. Opening a branch while one is open is not offered (the button
  reads *Keep* then).
- `isSolved` ignores the branch: a loop closed inside a branch is the
  answer, and the win keeps it (`branch = null`) before the animation.
- *Start over* is hidden while a branch is open; *Check* works as anywhere (§7.7).
- A branch is discarded with its puzzle; it never outlives *New puzzle*.

Why a snapshot: it adds no state to the engine's marks, needs no new rules
in the solver, and the hint (§7.6) can reason about it with the tools it
already has. A branch is the player doing tier 2 (§4) by hand.

---

## 4. Solver (`src/solver.js`)

`solve(grid, clues, opts)` → `{ status: 'solved'|'unsolved'|'contradiction',
edges: Uint8Array, tier, steps }`. Works on edge marks only. `opts.edges`
is a partial mark array to start from (what a hint would use). Tiers, each
including the ones before:

| tier | name | what it does |
|---|---|---|
| 1 | `basic` | Propagate to a fixed point: clue 0 → all CROSS; clue with LINE count = clue → rest CROSS; clue with LINE + UNKNOWN = clue → rest LINE; vertex with 2 LINEs → rest CROSS; vertex with 1 LINE and exactly 1 UNKNOWN → LINE; vertex with 1 LINE and 0 UNKNOWN → contradiction; vertex with 0 LINEs and 1 UNKNOWN → CROSS; an UNKNOWN edge that would close a loop while any clue would still be unmet *after it*, or while any LINE lies outside that loop → CROSS. |
| 2 | `trial` | For each UNKNOWN edge: assume LINE, propagate at tier 1; if contradiction, mark CROSS. Same for CROSS. Repeat with tier 1 until nothing changes. |
| 3 | `either` | Tier 2, plus: if both branches agree on some *other* edge, that edge takes that mark. And a nested trial of depth 2 for edges near unmet clues. |
| 4 | `search` | Backtracking over UNKNOWN edges, tier-1 propagation at each node, counting solutions up to `opts.maxSolutions` (default 2). |

`grade(grid, clues)` → the lowest tier that reaches `solved`, or `null` if
tier 4 finds ≠ 1 solutions or exhausts its node ceiling (it never claims
uniqueness it did not prove). `gradeDetailed` adds the metrics.
`searchSolutions(grid, clues, {limit, prepare, maxNodes})` is the detailed
tier-4 entry; `prepare` (default 1) runs tiers up to that number before
branching — sound, since tiers 1–3 only deduce marks true in every solution,
and it is what makes uniqueness on 15×15+ tractable (hundreds of nodes
instead of >200 000). Tier 3's depth-2 trial is budgeted at 8 inner trials
per edge. `countSolutions(grid, clues, limit)` is tier 4
alone and is the uniqueness oracle. Difficulty labels map to tiers:
**Easy 1, Medium 2, Hard 3, Expert 4** (Expert = unique but needs search).

Determinism: the solver takes no randomness. Edge iteration order is by id.

---

## 5. Generator (`src/generator.js`)

`generate({grid: spec, difficulty, seed})` → a `puzzle` (§3), deterministic
in its arguments. `puzzle.id` is `sq7x7-hard-4821`, `sq10x15-easy-12`,
`hx3-medium-118` (`seed` is a non-negative integer; the label uses it).

1. **Loop.** Grow a region of faces from a random start using the seeded
   `mulberry32` until it holds 40–65 % of the faces, then run a few hundred
   random add/remove flips, always keeping the region **simply connected**
   (one component, no holes) and its boundary **a single simple loop**: every
   vertex touched by the boundary has exactly 2 boundary edges. On the square
   grid this forbids two region cells meeting only at a corner. Reject and
   retry if it fails. The loop is the boundary edge set.
2. **Clues.** Full clues from the loop. Then visit faces in seeded random
   order (**one pass**, at the target tier — a cheap-to-expensive ladder
   squashes the bands) and delete a clue if the puzzle stays solvable at or
   below the target tier; tier soundness makes that imply uniqueness. For
   Expert, delete while unique (tier 4 with `prepare: 2`, 20 000-node cap
   per test). One pass is a true minimum: removing a clue only makes a
   board harder.
3. **Grade.** `grade()` the result. If it is below the target (the puzzle came
   out easier than asked), retry with the next loop (`seed`-derived
   sub-seeds, so still deterministic). Up to 12 attempts (3 for Expert above
   120 faces, where one attempt costs 10–25 s); then return the closest with
   `puzzle.gradedAs` set honestly. `generate` throws rather than return a
   puzzle nobody graded.
4. Return `{grid, clues, loop, id, seed, difficulty, gradedAs, attempts,
   metrics}` where `metrics` = `{tier, uniquenessFrom, steps, work, nodes,
   clueCount, clueDensity, clueHistogram, zeroClues, maxClues,
   maxClueAdjacencies, loopLength, regionSize, attempts, thinTests,
   thinHardTests, thinCapped}`, all measured from the solve.

### 5.1 Expert is scarce on small boards — by nature, not by bug

A uniqueness-minimal 5×5 is tier 2 in ~80 % of cases, tier 3 in ~17 %,
tier 4 in ~3 %; hex radius 2 is similar. So Expert on 5×5 or hex r2 comes
back `gradedAs: 'hard'` most of the time, and 7×7 / hex r3 reach Expert
about 85 % of the time. **The UI hides Expert below 7×7 and hex radius 3, and
the header always shows `gradedAs`**, never the request. Do not weaken tier 3
to manufacture Expert puzzles; a tier-4 board is different in kind. The gate
is a measured cell count per grid: square 49 cells (7×7); hex radius 3 (37
cells); oct 41 cells (5×5, which reached Expert 20/20 on 2026-09-24, while
4×4 managed about 65 %); cairo 49 cells (5×5 is 50; 4×4 managed 60 %).
`main.js`'s `expertAllowed(spec)` is that rule on `faceCount(spec)` and
nothing else. Measured the same day, seeds 0–19: oct 5×5, oct 7×7, cairo
5×5 and cairo 7×7 reach every requested tier 20/20; oct Easy misses on
small boards about 2 % of seeds (a full-clue board with no 0 that tier 1
cannot start on), and comes back labelled Medium, honestly.

Requirements checked by `test/generator.test.js`: same args → identical
puzzle; the loop satisfies every clue; `countSolutions` is 1; `grade`
equals the requested tier on 5×5 and 7×7 for every difficulty, and on
oct 5×5 / cairo 5×5 for Easy–Hard; no clue equals its own cell's edge count
on any grid (the lone-cell check is per face); 0-clues allowed everywhere.
`metrics.clueHistogram` is indexed by clue value up to `maxClue(grid)`, and
`maxClues` / `maxClueAdjacencies` count cells at *their own* maximum
(a 3 on an oct square, a 7 on an octagon). `tools/bench.js` prints
generation time per size and difficulty for all four grids and is run
before any change to the solver.

Performance targets (Node, single thread): 7×7 any tier < 300 ms, 10×10 hard
< 2 s, 15×15 hard < 8 s, 20×20 hard < 30 s. Measured 2026-09-16 (median of
3): 192 ms, 325 ms, 1.7 s, 6.5 s (worst seed 24.9 s). Oct and cairo,
measured 2026-09-24 (median of 3, hard): oct 7×7 0.24 s, 10×10 1.3 s, 14×14
14.6 s, 15×15 20 s; cairo 7×7 0.15 s, 10×10 2.1 s, 14×14 7.2 s, 15×15
15.5 s. Oct Hard costs the most per cell of any grid, and oct 15×15 Hard is
the one board that may pass 30 s on an iPad; the pantry hides it. Above 120
cells the thinning cap bites, so Expert on the big boards ships with more
clues than Hard, still graded by the solver. In the app the worker generates
the *next* puzzle for the current settings while the current one is played
(the pantry), so the wait is usually zero.

---

## 6. Ids and seeds

`parseId('sq7x7-hard-4821')` → `{grid:{kind:'square',rows:7,cols:7},
difficulty:'hard', seed:4821}`; `formatId` is its inverse. The board part
is `sq<rows>x<cols>`, `hx<radius>`, `oc<rows>x<cols>` or `ca<rows>x<cols>`.
`parseId` forgives capitals, spaces and an iPad's en-dash, and accepts 1–99
/ radius 0–20 so `debug.html` can use tiny boards; `checkPlayable(spec)` is
the 5–30 / radius 2–7 / oct and cairo 4–15 gate for the New Puzzle sheet
and returns a sentence to show.
Also `tryParseId`, `isId`, `DIFFICULTIES`, `TIER_OF`, `tierOf`,
`difficultyOfTier`, `PLAYABLE`. The player can type an id into New Puzzle to replay
or share one.

New Puzzle takes its seed from a counter per board size and difficulty
(`store.seeds`, starting at 1), so every install walks the same sequence:
"no. 6" is the same puzzle on every iPad. This is deliberate. It lets
players compare puzzles without a sharing feature, so don't randomise the
starting seed per install.

### 6.1 Fixed puzzles

The web app also has a few hand-drawn puzzles named by a word.
They did not come along: every puzzle here is generated.

---

## 7. Hints (`src/hint.js`)

Pure. Imports `engine.js`, `solver.js` and `patterns.js` (§9) only; on `test/purity.test.js`'s
list. One entry:

```js
hint(grid, puzzle, state, history, opts) → Hint | null
```

- `history` is the undo stack's states, oldest first (`cur.undo.map(u => u.state)`),
  so the hint can date a mark; it may be empty or left out. `opts.autoX` is the
  *Fill in the X's* level (§3.2), `opts.branch` the branch snapshot (§7.6).
  Returns `null` when the board is solved.
- Works on `effectiveEdges(grid, state)`: what she marked plus what her paint
  implies. Never mutates anything. Deterministic; no randomness.
- A puzzle with no `loop` throws. §7.2 is built on comparing the board to the
  answer, and a hint that quietly skipped that check would offer deductions
  from a board nobody had checked — the one thing this section exists to stop.
- `hintText` is a function of the hint and the puzzle alone, so the UI can
  redraw a sentence without recomputing the hint.

### 7.1 The result

```js
{ kind: 'mistake' | 'rule' | 'pattern' | 'trial' | 'reveal',
  rule,                    // 'rule': which tier-1 rule, see 7.3; 'pattern': the pattern's id, §9
  tier,                    // 1 for 'rule', 2 for 'pattern' and 'trial', 3 or 4 for 'reveal', 0 for 'mistake'
  scope,                   // 'board', or 'branch' on the one hint that condemns a branch (7.6)
  abandon,                 // true only on that hint: the cure is to abandon the branch
  anchor: { face: f } | { vertex: v } | { edge: e },   // what to halo
  edges: [{ e, mark }],    // the marks stage 3 places, LINE or CROSS (on a mistake: the right mark, never placed)
  paint: [{ f, paint }],   // 'mistake' only, when the wrong mark is a paint
  movesAgo,                // 'mistake' only
  text }                   // one sentence, see 7.4
```

**Every field is always present.** `rule` and `movesAgo` are `null` where they
do not apply, and `edges` and `paint` are always arrays, empty where they do
not apply — `main.js` walks both on every hint, and a shape that changed with
the kind would be a bug waiting for the first paint mistake. `scope` is
`'board'` and `abandon` `false` on every hint but the branch mistake of §7.6,
so a caller that knows nothing about branches reads the same shape.

A hint is **one rule firing, not one edge**: a 3 with a cross already gives
three lines in one hint.

### 7.2 Mistakes come first

Before deducing anything, compare the effective edges to `puzzle.loop`: an
edge is wrong if it is not UNKNOWN and disagrees with the loop (in the loop →
LINE, else CROSS). If any is wrong the hint is `kind: 'mistake'` and no
deduction is offered — a deduction from a wrong board is worse than none, and
*Check* cannot see a rule-abiding guess; only the loop can.

- The **oldest** wrong mark is chosen. A mark's age is when its current value
  was set: the last index in `history` where it differed, plus one (0 if it
  never differed). `movesAgo = history.length − setAt`, so the move that
  produced the current state is 0 and the one before it 1. Oldest wins because
  a dependent mark is always younger than what it was deduced from; ties —
  only reachable for marks already down when the history began — go to an
  explicit edge before a paint, then to the lower id.
- If the wrong effective edge is explicit (`state.edges[e] !== UNKNOWN`) the
  anchor is `{edge: e}` and `edges` holds the loop's mark for it. Otherwise it
  came from paint: the anchor is the face of that edge whose paint disagrees
  with the loop's inside set (INSIDE off the loop's inside, OUTSIDE on it;
  off-board counts as OUTSIDE), `paint` holds the correct paint, `edges` is
  empty, and the age is the paint's. Exactly one of the two faces can be that
  face: the implied mark reads the *difference* between the two paints, so if
  both were wrong they would imply the same mark and the edge would not be
  wrong at all. Paint that no longer changes any effective edge is ignored:
  she has overridden it.
- **There is no stage 3 for a mistake: Hint never fixes it** (changed
  2026-10-03, v16, at the user's request; until then stage 3 set the one mark
  right). Being told a mark is wrong already says what it should be, but the player
  wants to *prove* it — branch on it and find the contradiction — and a
  corrected mark leaves nothing to prove. So the Hint button stays at stage 2
  until the board changes; she fixes the mark, rewinds, or branches.
- **Rewind is offered beside it, never forced** (added 2026-09-26, v15, at
  the user's request). At stage 2 of a `scope: 'board'` mistake the note
  offers *Go back to before it*: `movesAgo + 1` Undos at once
  (`rewindSteps`, `rewind` in `main.js`), landing on the board just before
  the wrong mark went down. It is Undo, not a new kind of move: the entries
  go onto redo, so Redo walks the moves back one at a time. Not offered when
  `movesAgo` is 0 (Undo is that already), for a branch mistake (*Abandon*
  on the rail already goes back), or when the mark predates the undo stack.

### 7.3 Deductions, cheapest first

Only when the board is clean.

1. **Tier 1, one step.** Every tier-1 rule that fires *now* on the effective
   edges (the same rules as `solve`'s `basic` tier; if none fires now, the
   fixpoint would make no progress either). Rule names and anchors:
   `zero` (face: a 0), `clue-full` (face: LINE count = clue → rest CROSS),
   `clue-needs-all` (face: LINE + UNKNOWN = clue → rest LINE), `corner-two`
   (vertex: 2 lines → rest CROSS), `corner-one` (vertex: 1 line, 1 unknown →
   LINE), `corner-dead` (vertex: 0 lines, 1 unknown → CROSS), `loop-close`
   (edge: joining two ends of the same open path would close the loop while a
   clue is unmet or a line is stranded → CROSS).
   Ordering among the rules that fire:
   - drop any rule whose marks are **all** already shown by the helper at
     `opts.autoX` (`autoCrosses`) — those are on screen;
   - prefer a rule that places at least one LINE over one that places only
     crosses;
   - then the nearest to her last move (the centroid of the edges and faces
     that differ between `history`'s top and `state`; on an empty history, the
     board centre), measured between anchor and last-move centres;
   - then lowest anchor id, then the rule's own order in the list above.

   When that first step drops **every** rule — at `all` the helper draws every
   tier-1 cross, so it happens — the crosses she can see are taken as read and
   the same scan runs again on top of them, until a rule turns up with
   something new to place or nothing fires at all. Falling straight through to
   stage 2 instead would explain that "no single rule settles this" about an
   edge a single rule settles; and the rule that does turn up is true of the
   board *as she sees it*, since the marks it reasons from are the ones drawn
   on screen.
1a. **A named pattern (§9) — decided 2026-10-03.** No tier-1 rule has
   anything new to place. `findPatterns` runs on the same edges stage 2 would
   start from (the effective edges, with any helper crosses stage 1 took as
   read); an instance qualifies when at least one of its marks is not on
   those edges yet. Order: nearest to her last move (the anchor is the
   instance's first face), then catalogue order, then anchor id. The hint is
   `kind: 'pattern'`, `rule` the pattern's id, `tier: 2`,
   `anchor: {face}`, `edges` the instance's marks **not already on the
   board**. An instance any of whose marks disagrees with `puzzle.loop` is
   dropped — that is §9.2's one degenerate case, a guard and not a peek: the
   hint still reasons from the pattern alone. A pattern is a trial somebody
   already ran and named, so it goes before the anonymous one.
2. **Tier 2, one trial.** No tier-1 rule fires and no pattern has anything
   new. Run `solve` at `maxTier: 2`
   from the effective edges; every edge it settled that the tier-1 fixpoint
   does *not* already reach is a candidate. Order the candidates by distance
   to her last move, then id, and for each verify with a **single** tier-1
   trial from the *current* state (assume the opposite mark; a contradiction
   proves it). The first that verifies is the hint — at least one always does,
   since tier 2's first deduction is exactly such a trial. `anchor: {edge: e}`,
   `edges: [{e, mark}]`, `tier: 2`.

   The candidate/verify split is the whole point: tier 2 settles its later
   edges from a board already carrying its earlier deductions, so "tier 2
   settled it" is *not* the claim the sentence makes. Excluding the tier-1
   fixpoint matters for the same reason — after stage 1 has taken the helper's
   crosses as read, the fixpoint can be ahead of the board, and those edges
   are tier-1 news wearing a tier-2 sentence.
3. **Reveal.** Tier 2 settles nothing. One edge from `puzzle.loop`, the
   UNKNOWN edge nearest her last move, preferring an edge of an unmet clue.
   `tier` is the puzzle's `gradedAs` tier (3 or 4). Honest text: no short
   rule reaches this.

Nothing is stored; the hint is recomputed on every press.

### 7.4 Text

`text` is one plain sentence, ready to show. `hintText(h, puzzle)` builds it
and is exported for the tests. `n` is the clue.

| kind / rule | sentence |
|---|---|
| zero | A 0 has no lines, so every side of it is a cross. |
| clue-full | This *n* already has its *n* lines, so its other sides are crosses. (For a 1: "its line".) |
| clue-needs-all | This *n* needs *k* more line(s) and has only *k* side(s) open, so they are all lines. ("needs *n* lines" when it has none yet; "it is a line" for one, "both are lines" for two.) |
| corner-two | This dot already has two lines, so its other edges are crosses. |
| corner-one | A line cannot stop at a dot, and from this dot there is only one way on. |
| corner-dead | Only one open edge meets this dot, and a line cannot end here, so it is a cross. |
| loop-close | Joining these two ends would close the loop too soon, so this edge is a cross. |
| pattern | *Name.* then the pattern's own `text` (§9.1) — e.g. "Threes side by side. The shared edge and the two parallel to it are lines; …" |
| trial | No single rule settles this. Suppose this edge is a *line/cross* and follow it: it runs into a contradiction, so it is a *cross/line*. (The mark named first is the one the hint **refutes** — the opposite of the one it places.) |
| reveal | No short rule reaches this. In the answer this edge is a *line/cross*. |
| mistake, edge | This *line/cross* is the oldest mark that is not in the answer. It went down *k* moves ago. |
| mistake, paint | This cell is painted *inside/outside*, but in the answer it is *outside/inside*. It was painted *k* moves ago. |
| mistake, branch (§7.6) | This what-if cannot be the answer. Its first mark went down *k* moves ago. |

`k` is a count read off the hint, not off the clue: in `clue-needs-all` it is
how many sides are still open (`edges.length`), which equals the clue only
when the cell has no line on it yet; in every `mistake` row it is
`movesAgo` — in the branch row that is the *first branch mark's* date, not the
wrong mark's. For `k` = 0 the last clause is "It was your last move." Every
`(s)` above is resolved by its own count — "its 1 line", "its 2 lines", "1
move ago", "2 moves ago".

For `reveal` and for the edge and paint `mistake` rows the named mark is the
one on the board or the one the hint places (the branch row names no mark at
all: the unit at fault is the hypothesis); for `trial` it is the assumption
that fails, which is the *opposite* of the mark placed. Saying "suppose this is a
line — contradiction — so draw a line" would be the hint contradicting
itself.

### 7.5 Cost

Tier 1 is a scan: microseconds. Tier 2 is one tier-1 `solve`, one tier-2
`solve` and a few trials, tens of milliseconds on 20×20. Runs on the main
thread, on press.

Measured 2026-09-22, walking `sq20x20-hard-7/11/23` from blank to solved by
hint alone (641 presses on seed 7): tier-1 hints median 0.1 ms, max 1.9 ms;
tier-2 hints median 3.6–10 ms, max **20.3 ms**; reveals 1.2 ms. The worst
tier-2 press had 472 candidates to choose between and still spent its time in
the tier-2 `solve`, not in the verifying trials — the nearest candidate
almost always verifies first. `test/hint.test.js` holds the measurement as a
skipped test.

### 7.6 Hints inside a branch — built 2026-09-22

`opts.branch` is `current.branch` (§3.3) or null. With a branch open:

- **The mistake check runs first, as always**, but it looks at *which side
  of the branch* the oldest wrong mark is on.
  - If the oldest wrong mark is a **branch mark**, every branch mark is
    suspect and the unit that is wrong is the branch. The hint is
    `kind: 'mistake'`, `scope: 'branch'`, anchored on the branch's **first**
    mark (the oldest mark that differs from the snapshot — the hypothesis),
    `edges: []`, `paint: []`, `abandon: true`, text: "This what-if cannot be
    the answer. Its first mark went down *k* moves ago." Like every mistake
    it stops at stage 2 (§7.2); abandoning is hers to do, with *Abandon* on
    the rail — finding the contradiction is the point of the branch.
  - If the oldest wrong mark **predates the branch** (it is also wrong in
    the snapshot), it is an ordinary mistake: same result as §7.2.
    Abandoning would not cure it.
- A clean board gets deductions exactly as §7.3; the marks stage 3 places
  are branch marks like any other.
- `scope` is `'board'` on every other hint, and `abandon` is `false`, so old
  callers read the same shape.
- Without a branch, nothing in §7 changes.

Why keep Hint live: being stuck inside a branch is exactly when she wants
help, and a branch is a self-made tier-2 trial — the `trial` hint's own
sentence ("suppose this edge is a line and follow it") is an invitation to
open one.

### 7.7 Check — built 2026-10-03, v16

```js
mistake(grid, puzzle, state, history, opts) → Hint | null
```

The mistake half of `hint` on its own: the same §7.2 / §7.6 mistake hint
`hint` would return, or null when every mark on the board agrees with
`puzzle.loop`. Same arguments, same purity, throws on a puzzle with no loop.
It never runs a trial or a reveal, so it is cheap.

The *Check* button asks it, in two presses (`nextCheckStage` in `main.js`):

1. **Whether.** The margin note says "Something on the board is not in the
   answer. Check again to see the oldest mistake." or "Everything so far is
   in the answer." (or that there is nothing to check yet). No halo, no
   count: a count overstates one bad guess, since every mark deduced from it
   is wrong too.
2. **Where.** On a mistake, exactly Hint's stage 2 for it: the halo, the
   sentence, *Go back to before it*. Further presses do nothing until the
   board changes. Nothing is ever fixed (§7.2).

A Hint that has already haloed a mistake makes Check skip straight to
stage 2. Any move, or a tap on the board, resets both.

Check compares with the answer, so it sees rule-abiding wrong guesses that
`errors` cannot — and since the puzzle has one solution, every rule break
also involves a mark off the answer, so it sees those too. *Show mistakes as
I go* stays on `errors`, rules only: live comparison with the answer would
give the puzzle away.

---

## 8. Invariants the tests hold

- Engine functions never mutate their inputs.
- `isSolved` is true for `puzzle.loop` applied as LINE marks, and false for
  any proper subset of it, and false if any extra LINE is added.
- `effectiveEdges` with no paint equals `state.edges`.
- Two INSIDE faces sharing an edge imply CROSS on it; an INSIDE border face
  implies LINE on its border edges.
- `errors` reports a 3-LINE vertex and an over-full clue; a solved state has
  no errors.
- Solver tiers are monotone: anything tier *n* solves, tier *n+1* solves.
- `hint` on a board that is `puzzle.loop` applied as marks returns null; on a
  blank board it never returns `mistake`; with one wrong mark it returns that
  mark, oldest first among several; its `rule` hints agree with `solve`'s
  tier-1 fixpoint (every mark it places is in the fixpoint's edges); its
  `trial` hints are refuted by a tier-1 trial; its `reveal` hints match the
  loop; and applying hints repeatedly from blank solves every generated puzzle
  without ever placing a mark that disagrees with the loop.
- (Branches, once built:) `branchMarks` with a null branch is all zero; a
  mark equal to the snapshot's is never a branch mark; with a branch open
  whose first mark is off the loop, `hint` returns `scope: 'branch'` with
  `abandon: true` anchored on that first mark, and never a per-edge fix; with
  a wrong mark older than the branch it returns the §7.2 result.
- `mistake` is null on a blank board, on correct marks only and on the
  solved board, and otherwise equals what `hint` returns for the same board;
  `nextHintStage` never takes a mistake past stage 2.
- (Patterns, §9:) every catalogue pattern passes the exhaustive local proof
  of §9.2, and its conclusion is exactly the forced marks of its
  completeness neighbourhood; on generated puzzles of every square preset and difficulty, every
  instance `findPatterns` reports — on the blank board and at every step of
  a hint-driven solve — agrees with `puzzle.loop`; `spotted` is empty when
  `before` equals `after`; every `lessonFor` board contains exactly one
  instance of its own pattern on its given edges and `lessonDone` is false on
  them and true once the targets are placed; `findPatterns` on a non-square
  grid is `[]`.

---

## 9. Patterns (`src/patterns.js`) — decided 2026-10-03

The field guide (DESIGN.md "The field guide") teaches the standard
Slitherlink patterns and lets her collect them. This module is the
catalogue, the matcher and the lessons. Pure; imports `grid.js`,
`engine.js` and `rng.js` (for the drill's shuffle) only; on
`test/purity.test.js`'s list. **It does not touch
grading**: difficulty is still the solver tier of §4, and the solver knows
nothing of patterns. Square grid only in this cut — the other three grids
get chapters later, mined with the solver (ROADMAP).

### 9.1 The catalogue

`PATTERNS` is a frozen array in book order. Each entry:

```js
{ id,            // kebab-case, stable for ever: it is a storage key
  name,          // the card's title, e.g. 'Threes side by side'
  text,          // one short sentence saying what is forced, not why — the hint's voice
  kind,          // 'clues' (visible from the clues alone) | 'arrival' (needs marks on the board)
  grid,          // 'square'
  pictures }      // the template(s), read-only: see below
```

**How a template is written (built 2026-10-03).** Each template is a small
ASCII picture on the *doubled lattice*: character (x, y) is a dot when both
are even, a cell when both are odd, and an edge otherwise. Cells: `0`–`3` a
clue, `#` a cell that must lie **off** the board (that is the whole of the
corner and border anchoring — on a rectangle, "the cell above is off the
board" is exactly "this cell is in the top row"). Edges: `-` `|` a given
LINE, `x` a given CROSS, `=` `!` a forced LINE, `X` a forced CROSS. Dots `+`.
The first clue in reading order is the anchor, the face a hint haloes, so
each picture puts the cell the deduction is about first. `pictures` is
published on the entry (an array: `diagonal-threes-two` has two) because the
soundness proof reads it with its own parser; a picture with a character
outside the legend throws at load.

A template is a few clue cells at relative positions, optional **given**
marks on relative edges (the premise), the **marks** it forces (the
conclusion), and optionally an anchoring to the board's corner or border.
The matcher tries it under all eight symmetries of the square. An edge
that falls off the board counts as a CROSS when it is a given, is dropped
when it is a forced CROSS, and rules the placement out when it is a forced
LINE. An `arrival` instance needs at least one given that is a real mark on
the board, so the board's own corner is never reported as "a closed corner".

**`text` says what, not why (changed 2026-10-15, v23, at the user's
request).** Until then each sentence argued the deduction — "if the 3 left
out its border side it would take …" — and read, two Hint presses in, as a
wall of words. Now it names the forced marks and stops; the halo shows
them, and the reader is left to see why. One sentence, under about thirty
words, in the drill as in the hint.

Twenty-nine patterns: the first cut of thirteen, three found by the search
of §9.5, and thirteen from Para's pattern guide (§9.7). `clues`:

| id | name | forced |
|---|---|---|
| `corner-three` | Three in the corner | both edges at the board's corner are lines |
| `corner-one` | One in the corner | both edges at the board's corner are crosses |
| `corner-two` | Two in the corner | the border edge leading away from the corner cell on each side is a line |
| `zero-three` | Three beside a zero | all four edges of the 0 are crosses; the 3's three free edges are lines, and so are the two edges continuing the shared edge outward, one at each end; the two edges leading off each of the 3's far corners are crosses |
| `zero-three-diagonal` | Three touching a zero's corner | all four edges of the 0 are crosses; the 3's two edges at the shared corner are lines |
| `adjacent-threes` | Threes side by side | the shared edge and the two edges parallel to it are lines; the two edges continuing the shared edge are crosses |
| `diagonal-threes` | Threes corner to corner | each 3's two edges at its far corner are lines, and the two edges leading off that corner are crosses |
| `diagonal-threes-two` | Threes with twos between | the same, lines and crosses, for 3-2-3 and 3-2-2-3 along a diagonal |
| `border-ones` | Ones along the border | two 1s side by side on the border: the edge between them is a cross |
| `border-one-three` | One beside a three on the border | a 1 and a 3 side by side on the border: the 3's border side is a line; the 1's two sides away from the border and the 3 are crosses |
| `border-one-two-three` | One, two, three along the border | 1, 2, 3 in a row on the border: the 3's far side is a line |
| `three-two-ones` | Ones round a three's corner | a 1 on each of two adjacent sides of a 3: the two sides of each 1 away from the dot all three share are crosses |
| `ones-between-threes` | Ones between threes | two 1s side by side, a 3 on the long side of each (same side or opposite, two pictures): each 3's side in line with the 1s' shared edge is a line; each 1's side opposite that edge is a cross |
| `border-two-one-three` | Two and one on the border, three inside | 2 and 1 side by side on the border, the 3 inside under the 1: the 3's two sides at its far corner are lines and the two edges off that corner crosses; the border edge beyond the 2 is a line |
| `corner-ones` | Ones either side of the corner | a 1 on each side of an empty corner cell: both sides the corner cell shares with the 1s are crosses |
| `corner-one-three` | One and three either side of the corner | a 1 and a 3 either side of an empty corner cell: the 3's side against the corner cell is a line, the 1's a cross |
| `corner-two-three` | Two and three either side of the corner | a 2 and a 3 either side of an empty corner cell: the 3's side away from the corner is a line |
| `corner-two-three-two` | Two, three, two round the corner | 2s either side of an empty corner cell and a 3 diagonal to it: both edges at the board's corner are lines, and so is the border edge beyond each 2 |
| `corner-two-three-beside` | Two in the corner, three beside | a 2 in the board's corner, a 3 beside it on the border: the 2's two border lines (it builds on `corner-two`), the 3's far side a line, and the border edge beyond the 3 a cross |
| `corner-twos-odd` | Three twos across the corner | three 2s on the diagonal that cuts across an empty corner cell, border to border: the border edge beyond the 2 at each end is a line (Para's "odd 2s corner"; one 2 is `corner-two`) |

`arrival`:

| id | name | given | forced |
|---|---|---|---|
| `line-into-three` | A line meets a three | a line reaches a corner of the 3 from outside | the 3's two edges away from that corner are lines; the other outside edge at the corner is a cross, and so are the two edges leading off the 3's far corner |
| `line-into-one` | A line meets a one | a line reaches a corner of the 1 from outside and the other outside edge there is a cross | the 1's two edges away from that corner are crosses |
| `three-closed-corner` | A three with a closed corner | both outside edges at a corner of the 3 are crosses | the 3's two edges at that corner are lines |
| `one-closed-corner` | A one with a closed corner | both outside edges at a corner of the 1 are crosses | the 1's two edges at that corner are crosses |
| `one-three-cross` | A one beside a three, a cross off their corner | a 3 beside a 1, and the edge leading off one end of their shared side crossed | the 3's side at that dot is a line; the 1's two sides away from that dot are crosses |
| `two-one-three-cross` | A two and a one at a crossed dot, a three beyond | 2 and 1 side by side, the 3 beside the 1 on the other side, and the edge off the 2's far corner on the 1's side crossed | the 3's two sides at its far corner are lines, the two edges off that corner crosses |
| `three-two-closed-corner` | A three beside a two with a closed corner | a 3 beside a 2, both outside edges at the 2's far corner on one side crossed | the 3's two sides at its corner away from the 2 on the same side are lines; the two edges off that corner, and the edge leading out from that end of the shared side, are crosses |
| `u-turn-three` | A three facing two closed corners | a cell beside a 3 whose two far corners are both closed | the three free sides of that cell are crosses |
| `line-into-two-three` | A line meets a two with a three beyond | a line reaches a corner of a 2 from outside, and a 3 sits diagonally beyond the 2 at its opposite corner | the other outside edge at the 2's corner is a cross; the 3's two edges at its far corner are lines and the two edges off that corner crosses — `line-into-three` with the 2 passing the line along |

A pattern that fails §9.2's proof as written is corrected or dropped, never
shipped on trust; the table is then brought into line. Every conclusion is
also **complete** (§9.2): it lists every mark the pattern forces near its
cells, crosses as much as lines.

### 9.2 Soundness and completeness — proved, not asserted

`test/patterns.test.js` proves every template by **exhaustive local
enumeration**: take the template's neighbourhood (every edge at every vertex
of its cells and of its given and forced edges), and enumerate every
assignment of LINE/CROSS to those edges that keeps the givens, meets the
template's clues, puts 0 or 2 lines at every vertex all of whose edges are in
the neighbourhood, and closes no loop inside the neighbourhood. The forced
marks must hold in every one, and at least one assignment must exist. These
are necessary conditions of every solution, so the conclusion holds in every
puzzle — with one exception, and it is the "closes no loop" clause: a puzzle
whose **whole answer** is a loop inside the pattern's neighbourhood (two 3s
side by side whose answer is the domino round them). The generator never
makes one (§5, `SIZE_RANGE`), and the hint guards against it (§7.3, 1a).
Brute force on purpose: the neighbourhoods are a couple of dozen edges.

**Completeness (decided 2026-10-03).** A lesson and a find need every mark of
the conclusion (§9.3), so a conclusion that leaves out a forced mark asks her
to stop short, and one that lists an unforced mark asks the impossible. The
same test proves each picture *exactly* right. Its **completeness
neighbourhood** is every edge at a corner of one of its clue cells or at an
end of one of its givens; anchored `#` sides are real board edges, as the
picture places them. Enumerate as above over that neighbourhood **grown by
one ring** (every edge at an end of one of its edges), so the 0-or-2 rule
holds at every dot of the neighbourhood itself; the picture's forced marks
must be exactly the neighbourhood edges, givens aside, that take the same
mark in every assignment. Why this neighbourhood: it is what the eye takes
in round the clues — the corners of the cells and the ends of the arriving
line — and a forced mark further out is a consequence of a consequence,
which a card need not carry. Why one ring is wide enough: measured, growing
the region by a second and a third ring forces nothing more in the
neighbourhood for any picture, and the test re-checks the second ring every
run. The placement is the interior one, flush to the frame only on the sides
the picture's `#` cells anchor (a border pattern on a plain stretch of
border, not in a corner).

The first cut failed it in four places, all the same omission — a forced
corner whose two lines turn there closes it, and the two edges leading off
it were not listed: `zero-three` (the 3's two far corners),
`diagonal-threes` and `diagonal-threes-two` (each 3's far corner), and
`line-into-three` (the 3's far corner). Each now carries those crosses.

**Placements no puzzle can meet (2026-10-15).** The border-and-corner
check asks that every placement be sound; for an `arrival` card some
placements have a premise no clean board can show — `three-two-closed-corner`
with the 3 in the board's corner and the 2 along the border, or the 2 in
the corner with its closed corner on the border: sixteen on a 5×5. They
are matched only when a mark of hers is wrong, and a hint or a find needs
a clean board (§7.2, §9.3), so they are harmless; the test pins their
number per card (`IMPOSSIBLE_AT_THE_BORDER`), for arrival cards only, so
a new impossibility cannot slip in unnoticed.

**A wider neighbourhood, per picture (2026-10-15, v24).** The soundness
half reasons inside a neighbourhood of the picture; for
`corner-twos-odd` the argument is a parity count at the board's corner,
one dot beyond it, and the card is unprovable as the proof stood. Widening
every picture by a ring costs over a minute on `diagonal-threes-two`'s
second picture, so the test keeps a table, `PROOF_RINGS`, of the pictures
that need an extra ring (`localProof(grid, faces, given, forced, rings)`),
and asserts each entry is needed — the card must fail with one ring fewer
— so a stale entry fails too. The widened oracle is also checked still to
reject false patterns.

### 9.3 The API

```js
patternById(id) → pattern | null
findPatterns(grid, clues, edges) → [Instance]
spotted(grid, clues, before, after) → [id…]
lessonFor(id, variant = { picture: 0, symmetry: 0 }) → Lesson
lessonVariants(id) → [{ picture, symmetry }]
drill(ids, seed) → [{ id, picture, symmetry }]
lessonDone(lesson, screen, own = screen) → boolean
lessonStage(lesson, screen, own = screen) → 'open' | 'lines' | 'extra' | 'done'
```

- **Instance** = `{ id, faces: [f…], given: [{e, mark}], edges: [{e, mark}] }`
  — the clue cells (the first is the anchor a hint haloes, the rest ascending), the givens that
  are real edges, and the **whole** conclusion, whether or not those marks
  are on the board yet. `findPatterns` returns every placement whose clues
  match `clues` and whose givens hold on `edges` (a Uint8Array of marks;
  callers pass effective edges). Order: catalogue order, then anchor face
  id; a placement reached by two symmetries is reported once. `[]` on a
  grid that is not square. Cost: a scan of the faces — fine on every move.
- **`spotted`** is how a pattern is collected in the wild: the ids (unique,
  catalogue order) of every instance found on `before` whose marks are not
  all on `before` and are all on `after`. **Every forced mark counts, the
  crosses as much as the lines** (decided with the user 2026-10-03, v19,
  after a day of "the lines are enough" as v18): a conclusion lists
  everything the pattern forces — the two zero cards carry the X's round
  their 0 for that reason — and a rule with exceptions for some crosses
  and not others could not be explained on a card. `main.js` calls it on a **player
  move** only — not undo, redo, a hint's stage 3, or a rewind — and passes
  what is on screen both times: effective edges with the helper's crosses
  (§3.2) folded in as CROSS, since a cross she can see is one she need not
  redraw. It cannot know she *reasoned* by the pattern, only that she
  completed it; nothing is at stake, so that is enough. `main.js` records a find only when the board after the move
  is clean (`mistake` returns null, branch included): a pattern completed from
  a wrong guess is not a find.
- **Lesson** = `{ id, grid: spec, clues: Int8Array, edges: Uint8Array,
  faces: [f…], targets: [{e, mark}] }`: a small square board (pattern plus
  at least one cell of clear paper on every side the template does not
  anchor to the border), carrying the template's clues and nothing else,
  its givens already marked in `edges`, and the conclusion as `targets`.
  It is not a puzzle and has no answer loop. `lessonDone(lesson, edges)` is
  true when **exactly** the forced marks are there (asked for by the user
  2026-10-04, v21): every target is on, and nothing of hers lies anywhere
  but on a given or a target. It takes what is on screen and, separately,
  her own marks — `lessonDone(lesson, screen, own)` — so a target cross the
  helper drew counts as on, and a cross only the helper drew is never a
  stray.
  `lessonStage(lesson, screen, own)` → `'open' | 'lines' | 'extra' | 'done'`
  is the same with two more answers, each a moment the lesson's note speaks:
  `'lines'` when every forced line is on, no forced cross carries a line,
  and crosses are all that is missing — a solver who thinks in lines stops
  there (the user did, on *A line meets a three*); and `'extra'` when every
  target is on but a stray mark of hers keeps it from being exact.
  `main.js` passes what is on screen, as for `spotted`, and her effective
  edges as `own`: the lesson board runs the helper at her own *Fill in
  the X's* setting, so the X's round a 0 are drawn for her in a lesson
  exactly when they are in a puzzle. **It asks only when she presses
  *Check*** (changed 2026-10-15, v25, at the user's request): a lesson
  used to finish itself the moment the marks matched, which gave the
  answer away to anyone exploring. `main.js`'s `lessonVerdict` splits
  `'open'` into `'wrong'` (a mark of hers off the givens and targets, or
  the other mark on a target) and `'missing'`, for the note's two
  sentences; `lessonStage` itself is unchanged.
  As built: by default the first picture, upright; the frame sits on each
  anchored side and one clear cell beyond the furthest dot the picture
  mentions on every other side, so no clue and no mark touches an
  unanchored frame; never smaller than 3×3 (grown away from the anchors).
  Boards run 3×3 to 7×7 (the 3-2-3 of `diagonal-threes-two`, whose
  far-corner crosses reach a ring beyond its lines). `targets` is sorted by
  edge id, and every call returns fresh arrays. No lesson board shows any
  other pattern of the catalogue — with one kind of exception, declared
  (2026-10-15, v24): a card that **builds on** an earlier one.
  `corner-two-three-beside` is a 2 in the corner with a 3 beside it, and
  its forced set contains `corner-two`'s two lines; its board shows that
  card because it must. The test's `BUILDS_ON` table lists exactly which
  other cards may appear on which lesson board; each listed card must come
  earlier in the book, must sit inside the card (faces, givens and marks
  among the card's own) and must actually appear, so a stale entry fails.
  On a real board both are reported; a hint offers the earlier card first
  (same anchor, book order breaks the tie) and the later one with only its
  remaining marks.
  **Variants (added 2026-10-15, v22, for the drill of §9.6).** `variant`
  picks the picture (an index into `pictures`) and one of the eight
  symmetries of the square, in the order of the matcher's own list
  (identity first, so `{0, 0}` is the board the cards have always shown).
  The template is transformed *before* the frame is laid out, so a `#`
  anchoring moves with it: *Three in the corner* reflected sits in the
  other corner, with the frame there. The lesson carries `variant` back.
  A bad picture or symmetry index throws.
  `lessonVariants(id)` lists every **distinct** lesson board of a pattern:
  the (picture, symmetry) pairs whose boards differ, upright first, then by
  picture, then by symmetry — a symmetric template has fewer than eight
  per picture: *Threes side by side* has two (lying down and standing up),
  a corner pattern four, and the book has 164 distinct boards in all. Two
  boards are the same when their size, clues, givens and targets coincide.
  Under a variant a board can reach 8×8 (the 3-2-2-3 picture of
  `diagonal-threes-two`, which the upright lesson never shows); the lesson
  sheet fits that.

### 9.4 How often they turn up — measured 2026-10-03

40 generated puzzles each of 7×7 and 10×10 (10 per difficulty, seeds
100–109). *Blank* = instances on the blank board (clue patterns only, by
definition); *hints* = `pattern` hints in a hint-driven solve from blank.
Re-measured after the completeness change (same seeds): blank counts cannot
move (only crosses were added, and an off-board forced cross is dropped, not
disqualifying); hint counts moved by one in two cells, and a solve takes
slightly fewer presses because a pattern hint now places its crosses too.

| id | blank 7×7 | blank 10×10 | hints 7×7 | hints 10×10 |
|---|---|---|---|---|
| corner-three | 12 | 26 | 11 | 17 |
| corner-one | 28 | 6 | 23 | 1 |
| corner-two | 15 | 6 | 8 | 5 |
| zero-three | 9 | 8 | 0 | 0 |
| zero-three-diagonal | 6 | 43 | 2 | 24 |
| adjacent-threes | 11 | 25 | 6 | 14 |
| diagonal-threes | 9 | 13 | 6 | 11 |
| diagonal-threes-two | 0 | 5 | 0 | 4 |
| border-ones | 21 | 23 | 16 | 15 |
| line-into-three | — | — | 8 | 33 |
| line-into-one | — | — | 41 | 63 |
| three-closed-corner | — | — | 11 | 25 |
| one-closed-corner | — | — | 34 | 84 |

Pattern hints were 166 of 3 564 presses on 7×7 (trials 332) and 296 of
6 741 on 10×10 (trials 620): a pattern now explains about a third of what
used to be an anonymous trial. `zero-three` never reaches the hint — the
zero rule and two tier-1 steps already give all of it — but it is a card
and is collected like any other. `diagonal-threes-two` is rare (the
3-2-2-3 variant rarer still); it stays, as a card worth knowing.

**Para's chapter, measured 2026-10-15** (same seeds and method; the old
cards' blank counts are unchanged, their hint counts moved by a few as the
new cards take some stage-1a hints: pattern hints 172 → 188 of 3 540
presses on 7×7, 299 → 319 of 6 716 on 10×10):

| id | blank 7×7 | blank 10×10 | hints 7×7 | hints 10×10 |
|---|---|---|---|---|
| ones-between-threes | 0 | 0 | 0 | 0 |
| border-two-one-three | 1 | 2 | 1 | 1 |
| corner-ones | 2 | 0 | 1 | 0 |
| corner-one-three | 6 | 2 | 4 | 1 |
| corner-two-three | 7 | 8 | 2 | 5 |
| corner-two-three-two | 0 | 0 | 0 | 0 |
| one-three-cross | — | — | 4 | 3 |
| two-one-three-cross | — | — | 1 | 6 |
| three-two-closed-corner | — | — | 7 | 7 |
| u-turn-three | — | — | 0 | 8 |
| corner-two-three-beside | 4 | 3 | 0 | 3 |
| corner-twos-odd | 2 | 0 | 2 | 0 |
| line-into-two-three | — | — | 6 | 17 |

(The last three were added later the same day, v24; with them, pattern
hints are 194 of 3 539 presses on 7×7 and 330 of 6 701 on 10×10.)

On a larger sample (1 200 boards: 7×7, 10×10 and 15×15, seeds 1–100, all
four difficulties) `ones-between-threes` appears 3, 9 and 25 times per
size and `corner-two-three-two` **never**: it occurs in about one
full-clue grid in sixteen, and thinning removes a redundant 2 every time.
It stays as a card she can study and will meet in other people's
puzzles, not as one she will find here. `findPatterns` on a 20×20 went
from 0.32 to 0.52 ms a call.

### 9.5 Mined, not remembered — 2026-10-03

The user asked whether there are 3-2-1 or 2-2-1 patterns. Answered by
exhaustive search with §9.2's enumerator, not from folklore: every pair and
triple of clues from {1, 2, 3} in a 3×3 window, and diagonal chains of four,
in open paper, on the border and in the corner; clue-only, then with a line
or a closed corner arriving (121 029 cases, symmetric duplicates collapsed).
A case counted as new only if it forced a mark its sub-arrangements plus
tier-1 steps do not.

- **Open paper, clues alone: nothing new for 3-2-1 or 2-2-1.**
- **On the border:** four 3-2-1 forms, no 2-2-1 forms.
- **In the corner, or with something arriving:** both exist, mostly rare;
  the arrival ones are diagonal chains in which the 2s relay, the idea
  behind `diagonal-threes-two`.

Three cards came of it — `border-one-three` (a pair, and the commonest thing
found: 17 instances on forty blank 7×7 boards, 9 on forty 10×10),
`border-one-two-three` (4 and 13) and `three-two-ones` (6 and 6). A fourth
candidate, a 2 and a 3 round an empty board corner, was passed over: it
forces a single mark. (Reversed 2026-10-15: it is `corner-two-three`, a
named pattern in Para's guide and among the commonest things on a blank
board, §9.4; one forced line is enough for a card that is known by name.) No 2-2-1 form was common or striking enough. The
mining scripts were throwaway; the search is cheap to rewrite from §9.2.

### 9.6 The drill — decided 2026-10-15

The user asked (2026-10-15) for a quiz: a pattern is shown, she places
exactly the marks it forces, and she chooses which patterns stay in the
rotation as they become second nature. A lesson is already that quiz for
one card (§9.3: exact marks, no fail state, *Show me*), so the drill is the
lesson sheet run over a shuffled set with the name withheld. DESIGN.md
"The field guide" says how it looks. Pure part:

- **`drill(ids, seed)`** → the cards in a seeded order, one entry per id,
  each with a variant drawn (seeded, `mulberry32`) from
  `lessonVariants(id)`, so she learns the shape and not the picture.
  `ids` is what `main.js` passes: every pattern of the catalogue whose
  store entry is not `retired`, in catalogue order. Same `ids` and `seed`,
  same drill; `[]` in, `[]` out. A `seed` is any uint32; `main.js` takes
  one from the clock, since nothing about a drill is ever stored.
- **Retiring** is the store's business, not this module's: `main.js` keeps
  `retired: true` on `store.patterns[id]` (absent means in the drill) and
  the toggle lives in the lesson sheet. A retired card is still a card:
  its lesson opens from the guide as ever, it is still found in the wild,
  and a hint still names it.
- **Finishing a drill card is finishing its lesson**: the same
  `lessonStage`, the same `recordLearned`. Nothing else is recorded — no
  times, no streaks, no scores. The count in the sheet's title is for the
  sitting and dies with it.

### 9.7 Para's chapter — 2026-10-15

The user found Bram de Laat's "Slitherlink pattern guide" (Para's Puzzle
Site, 23 Nov 2011) and asked for its patterns. Each was **re-derived, not
copied**: the complete forced set was computed with §9.2's enumerator from
the clue arrangement alone, compared with the diagram, and admitted only
when the proof accepted it. Ten cards came of fourteen at first, and three
more the same evening (v24) once the user asked whether a single example
would carry each held-back idea (§9.1 lists all thirteen). Of the rest:

- **1-3-1** is `three-two-ones` already (same clues, same four crosses).
- **The 2-3 corner's extension (2-3-1)** forces nothing its parts do not.
- **The odd run of 2s across a corner** (the guide's "Odd 2's corner"):
  length 1 is `corner-two`; length 3 is `corner-twos-odd`, one picture
  standing for the family, admitted once the proof could be widened for
  that picture alone (§9.2 `PROOF_RINGS`). Note the geometry: the run
  cuts *across* an empty corner cell from border to border. Three 2s
  running *out of* the corner cell force only `corner-two`'s two lines,
  and a test records that. Checked against every loop on boards up to
  5×5 (1 222 363 loops): never wrong. Length 5 is not a card.
- **The 3-2 board corner** (a 2 in the corner, a 3 beside it) is
  `corner-two-three-beside`, admitted with the `BUILDS_ON` exception of
  §9.3: it builds on `corner-two`, and says so. Para's other picture of
  it, a 2 cornered by crosses with a 3 beside, is `three-two-closed-corner`.
- **The diagonal-2 "extensions"** — a 2 relaying a line one cell along a
  diagonal — are sound at every fixed length tried (+2 on 1-3-1, 3-1-1-3,
  the 1-3 cross, 2-1-3, the 3-2 closed corner, the U-turn) but rare
  (at most 37 in 1 200 boards) and really one idea, not seven shapes. The
  book holds two examples of it: `diagonal-threes-two` (3-2-3, 3-2-2-3)
  and, from v24, `line-into-two-three`, which is `line-into-three` with a
  2 passing the line along — built with the line alone as premise, since
  the cross at the 2's corner turns out to be forced, as it is on
  `line-into-three`. The rest are deferred with the other non-shape ideas
  (ROADMAP).
- **Two unasked variants** (a 3 over a 2 with a cross; a 3 with a
  diagonal 2 and a cross) are sound arrival shapes, not added.

What the template language could not say, for the record: a cell that
must be **on** the board but carries no clue (`#` only anchors a side
beyond a clue); a parity argument whose dots lie outside the clue cells'
corners; a family of variable length. The first is why the 3-over-1
corner cannot be pinned and the 3-2 board corner cannot exclude its
overlap; the second is the odd-2s failure.
