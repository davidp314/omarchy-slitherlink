// Slither Link: the field guide's patterns. SPEC.md §9 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock. Imports the grid,
// the engine and the seeded generator (for the drill, §9.6) and nothing else,
// and does not touch grading: difficulty is still the solver tier of §4, and
// the solver knows nothing of patterns.
//
// A pattern is a picture. Each template is drawn on the *doubled lattice* of
// the square grid, where character (x, y) is a dot when both are even, a cell
// when both are odd, and an edge otherwise — so a template can be read by eye
// and checked against the book, which is the best defence a catalogue has
// against a typo. The legend:
//
//   cell:  0–3 a clue   # a cell that must lie off the board   space: anything
//   edge:  - | a given LINE   x a given CROSS                (the premise)
//          = ! a forced LINE  X a forced CROSS               (the conclusion)
//   dot:   + or space
//
// The `#` cells are the whole of the corner and border anchoring: on a
// rectangle, "the cell above is off the board" is exactly "this cell is in the
// top row". The first clue in reading order is the anchor, the cell a hint
// haloes, so each picture is drawn with the cell the deduction is about first.
//
// Every template is proved, not trusted: test/patterns.test.js reads the same
// pictures with its own parser and enumerates every local assignment of marks
// round each one (SPEC §9.2) — both that every mark drawn is forced and that
// every mark forced near the clues is drawn, crosses as much as lines.

import { makeGrid } from './grid.mjs';
import { UNKNOWN, LINE, CROSS, NO_CLUE } from './engine.mjs';
import { mulberry32, shuffle, randInt } from './rng.mjs';

// ---------------------------------------------------------------------------
// The catalogue (SPEC §9.1), in book order
// ---------------------------------------------------------------------------

const CATALOGUE = [
  {
    id: 'corner-three',
    name: 'Three in the corner',
    kind: 'clues',
    text: 'Both edges at the corner are lines.',
    pictures: [[
      '+ + +',
      '   # ',
      '+ +=+',
      ' #!3 ',
      '+ + +',
    ]],
  },
  {
    id: 'corner-one',
    name: 'One in the corner',
    kind: 'clues',
    text: 'Both edges at the corner are crosses.',
    pictures: [[
      '+ + +',
      '   # ',
      '+ +X+',
      ' #X1 ',
      '+ + +',
    ]],
  },
  {
    id: 'corner-two',
    name: 'Two in the corner',
    kind: 'clues',
    text: 'The border edge beyond the 2 on each side is a line.',
    pictures: [[
      '+ + + +',
      '   #   ',
      '+ + +=+',
      ' # 2   ',
      '+ + + +',
      '  !    ',
      '+ + + +',
    ]],
  },
  {
    id: 'zero-three',
    name: 'Three beside a zero',
    kind: 'clues',
    text: 'The 3’s other three sides are lines, and so are the two edges continuing the shared side; the edges off the 3’s far corners are crosses.',
    pictures: [[
      '+ + + +',
      '  X !  ',
      '+X+=+X+',
      '  !3X0X',
      '+X+=+X+',
      '  X !  ',
      '+ + + +',
    ]],
  },
  {
    id: 'zero-three-diagonal',
    name: 'Three touching a zero’s corner',
    kind: 'clues',
    text: 'The 3’s two sides at the shared dot are lines.',
    pictures: [[
      '+ + +',
      ' 3!  ',
      '+=+X+',
      '  X0X',
      '+ +X+',
    ]],
  },
  {
    id: 'adjacent-threes',
    name: 'Threes side by side',
    kind: 'clues',
    text: 'The shared side and the two parallel to it are lines; the two edges continuing the shared side are crosses.',
    pictures: [[
      '+ + +',
      '  X  ',
      '+ + +',
      '!3!3!',
      '+ + +',
      '  X  ',
      '+ + +',
    ]],
  },
  {
    id: 'diagonal-threes',
    name: 'Threes corner to corner',
    kind: 'clues',
    text: 'Each 3 takes both sides at its far corner, and the two edges leading off that corner are crosses.',
    pictures: [[
      '+ + + + +',
      '  X      ',
      '+X+=+ + +',
      '  !3     ',
      '+ + + + +',
      '     3!  ',
      '+ + +=+X+',
      '      X  ',
      '+ + + + +',
    ]],
  },
  {
    id: 'diagonal-threes-two',
    name: 'Threes with twos between',
    kind: 'clues',
    text: 'Twos on the diagonal between the 3s change nothing: each 3 takes both sides at its far corner, and the edges leading off that corner are crosses.',
    pictures: [
      [
        '+ + + + + +',
        '  X        ',
        '+X+=+ + + +',
        '  !3       ',
        '+ + + + + +',
        '     2     ',
        '+ + + + + +',
        '       3!  ',
        '+ + + +=+X+',
        '        X  ',
        '+ + + + + +',
      ],
      [
        '+ + + + + + +',
        '  X          ',
        '+X+=+ + + + +',
        '  !3         ',
        '+ + + + + + +',
        '     2       ',
        '+ + + + + + +',
        '       2     ',
        '+ + + + + + +',
        '         3!  ',
        '+ + + + +=+X+',
        '          X  ',
        '+ + + + + + +',
      ],
    ],
  },
  {
    id: 'border-ones',
    name: 'Ones along the border',
    kind: 'clues',
    text: 'The edge between the two 1s is a cross.',
    pictures: [[
      '+ + +',
      ' #   ',
      '+ + +',
      ' 1X1 ',
      '+ + +',
    ]],
  },
  {
    id: 'border-one-three',
    name: 'One beside a three on the border',
    kind: 'clues',
    text: 'The 3’s border side is a line, and the 1’s two sides away from the border and the 3 are crosses.',
    pictures: [[
      '+ + +',
      ' #   ',
      '+ +=+',
      'X1 3 ',
      '+X+ +',
    ]],
  },
  {
    id: 'border-one-two-three',
    name: 'One, two, three along the border',
    kind: 'clues',
    text: 'The 3’s far side is a line.',
    pictures: [[
      '+ + + +',
      ' #     ',
      '+ + + +',
      ' 1 2 3!',
      '+ + + +',
    ]],
  },
  {
    id: 'three-two-ones',
    name: 'Ones round a three’s corner',
    kind: 'clues',
    text: 'Each 1’s two sides away from the dot all three cells share are crosses.',
    pictures: [[
      '+ +X+',
      ' 3 1X',
      '+ + +',
      'X1   ',
      '+X+ +',
    ]],
  },
  // The second chapter, from Bram de Laat's pattern guide (Para's Puzzle Site,
  // 2011), each re-derived with the §9.2 proof rather than copied (2026-10-15).
  {
    id: 'ones-between-threes',
    name: 'Ones between threes',
    kind: 'clues',
    text: 'Each 3’s side in line with the 1s’ shared edge is a line, and each 1’s side opposite that edge is a cross.',
    pictures: [
      [
        '+ +X+ +',
        '   1 3 ',
        '+=+ +=+',
        ' 3 1   ',
        '+ +X+ +',
      ],
      [
        '+ +X+ +',
        '   1   ',
        '+=+ +=+',
        ' 3 1 3 ',
        '+ +X+ +',
      ],
    ],
  },
  {
    id: 'border-two-one-three',
    name: 'Two and one on the border, three inside',
    kind: 'clues',
    text: 'The 3 takes both sides at its far corner, the edges off that corner are crosses, and the border edge beyond the 2 is a line.',
    pictures: [[
      '+ + + + +',
      '   #     ',
      '+=+ + + +',
      '   2 1   ',
      '+ + + + +',
      '     3!  ',
      '+ + +=+X+',
      '      X  ',
      '+ + + + +',
    ]],
  },
  {
    id: 'corner-ones',
    name: 'Ones either side of the corner',
    kind: 'clues',
    text: 'Both sides the corner cell shares with the 1s are crosses.',
    pictures: [[
      '+ + + +',
      '     # ',
      '+ + + +',
      '    X1 ',
      '+ +X+ +',
      ' # 1   ',
      '+ + + +',
    ]],
  },
  {
    id: 'corner-one-three',
    name: 'One and three either side of the corner',
    kind: 'clues',
    text: 'The 3’s side against the corner cell is a line; the 1’s is a cross.',
    pictures: [[
      '+ + + +',
      '     # ',
      '+ + + +',
      '    !3 ',
      '+ +X+ +',
      ' # 1   ',
      '+ + + +',
    ]],
  },
  {
    id: 'corner-two-three',
    name: 'Two and three either side of the corner',
    kind: 'clues',
    text: 'The 3’s side away from the corner is a line.',
    pictures: [[
      '+ + + +',
      '     # ',
      '+ + + +',
      '     3!',
      '+ + + +',
      ' # 2   ',
      '+ + + +',
    ]],
  },
  {
    id: 'corner-two-three-two',
    name: 'Two, three, two round the corner',
    kind: 'clues',
    text: 'Both edges at the corner are lines, and so is the border edge beyond each 2.',
    pictures: [[
      '+ + + + +',
      '     #   ',
      '+ +=+ +=+',
      '  !  2   ',
      '+ + + + +',
      ' # 2 3   ',
      '+ + + + +',
      '  !      ',
      '+ + + + +',
    ]],
  },
  // Two more from the same guide, decided with the user later the same day.
  // The first contains corner-two, whose lines it lists among its own: every
  // forced mark counts (SPEC §9.3), so its lesson shows that card too.
  {
    id: 'corner-two-three-beside',
    name: 'Two in the corner, three beside',
    kind: 'clues',
    text: 'The 2 in the corner gives its two lines; the 3 adds its far side, and the border edge beyond the 3 is a cross.',
    pictures: [[
      '+ + + + +',
      '   #     ',
      '+ + +=+X+',
      ' # 2 3!  ',
      '+ + + + +',
      '  !      ',
      '+ + + + +',
    ]],
  },
  // The guide's "odd 2's corner" at length 3: the run cuts across the corner
  // from border to border (length 1 is corner-two). Its argument is a parity
  // at the board's corner dot, so its proof takes one more ring of paper.
  {
    id: 'corner-twos-odd',
    name: 'Three twos across the corner',
    kind: 'clues',
    text: 'The border edge beyond the 2 at each end is a line.',
    pictures: [[
      '+ + + + + +',
      '       #   ',
      '+ + + + +=+',
      '       2   ',
      '+ + + + + +',
      '     2     ',
      '+ + + + + +',
      ' # 2       ',
      '+ + + + + +',
      '  !        ',
      '+ + + + + +',
    ]],
  },
  {
    id: 'line-into-three',
    name: 'A line meets a three',
    kind: 'arrival',
    text: 'The other edge leaving that dot is a cross, and the 3’s two far sides are lines, with crosses leading off its far corner.',
    pictures: [[
      '+ + + +',
      '  |    ',
      '+X+ + +',
      '   3!  ',
      '+ +=+X+',
      '    X  ',
      '+ + + +',
    ]],
  },
  {
    id: 'line-into-one',
    name: 'A line meets a one',
    kind: 'arrival',
    text: 'The 1’s two sides away from that dot are crosses.',
    pictures: [[
      '+ + +',
      '  |  ',
      '+x+ +',
      '   1X',
      '+ +X+',
    ]],
  },
  {
    id: 'three-closed-corner',
    name: 'A three with a closed corner',
    kind: 'arrival',
    text: 'Both edges leading off one of its corners are crosses, so the 3’s two sides at that corner are lines.',
    pictures: [[
      '+ + +',
      '  x  ',
      '+x+=+',
      '  !3 ',
      '+ + +',
    ]],
  },
  {
    id: 'one-closed-corner',
    name: 'A one with a closed corner',
    kind: 'arrival',
    text: 'Both edges leading off one of its corners are crosses, so the 1’s two sides at that corner are crosses too.',
    pictures: [[
      '+ + +',
      '  x  ',
      '+x+X+',
      '  X1 ',
      '+ + +',
    ]],
  },
  // The second chapter's arrival patterns, from the same guide.
  {
    id: 'one-three-cross',
    name: 'A one beside a three, a cross off their corner',
    kind: 'arrival',
    text: 'The 3’s side at the crossed dot is a line, and the 1’s two sides away from that dot are crosses.',
    pictures: [[
      '+ + +',
      '  !3 ',
      '+x+ +',
      '   1X',
      '+ +X+',
    ]],
  },
  {
    id: 'two-one-three-cross',
    name: 'A two and a one at a crossed dot, a three beyond',
    kind: 'arrival',
    text: 'The 3 takes both sides at its far corner, and the edges leading off that corner are crosses.',
    pictures: [[
      '+ + + +',
      '  x    ',
      '+ + + +',
      ' 2 1   ',
      '+ + + +',
      '   3!  ',
      '+ +=+X+',
      '    X  ',
      '+ + + +',
    ]],
  },
  {
    id: 'three-two-closed-corner',
    name: 'A three beside a two with a closed corner',
    kind: 'arrival',
    text: 'The 3 takes both sides at its corner furthest from the closed one; the edges off that corner are crosses, and so is the edge continuing the shared side.',
    pictures: [[
      '+ + + + +',
      '  !3 2   ',
      '+X+=+ +x+',
      '  X X x  ',
      '+ + + + +',
    ]],
  },
  {
    id: 'u-turn-three',
    name: 'A three facing two closed corners',
    kind: 'arrival',
    text: 'The cell between the 3 and the two closed corners has crosses on its three other sides.',
    pictures: [[
      '+ + + +',
      '    x  ',
      '+ +X+x+',
      ' 3  X  ',
      '+ +X+x+',
      '    x  ',
      '+ + + +',
    ]],
  },
  // And one more arrival, decided the same day: line-into-three with a 2
  // passing it along.
  {
    id: 'line-into-two-three',
    name: 'A line meets a two with a three beyond',
    kind: 'arrival',
    text: 'The other edge leaving that dot is a cross, and the 3 takes both sides at its far corner, with crosses leading off it.',
    pictures: [[
      '+ + + + +',
      '  |      ',
      '+X+ + + +',
      '   2     ',
      '+ + + + +',
      '     3!  ',
      '+ + +=+X+',
      '      X  ',
      '+ + + + +',
    ]],
  },
];

// ---------------------------------------------------------------------------
// Reading a picture
// ---------------------------------------------------------------------------

/**
 * A picture → its parts, in doubled-lattice coordinates. Throws on any
 * character outside the legend, or a mark in the wrong place for its kind,
 * so a mistyped template fails at load rather than matching nonsense.
 */
function readPicture(rows, id) {
  const clues = [];
  const off = [];
  const given = [];
  const marks = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === ' ') continue;
      const xOdd = x % 2 === 1;
      const yOdd = y % 2 === 1;
      const bad = () => new Error(`patterns: ${id} has ${JSON.stringify(ch)} at (${x}, ${y})`);
      if (xOdd && yOdd) {
        if (ch === '#') off.push({ x, y });
        else if (ch >= '0' && ch <= '3') clues.push({ x, y, n: Number(ch) });
        else throw bad();
      } else if (!xOdd && !yOdd) {
        if (ch !== '+') throw bad();
      } else {
        // An edge: horizontal on an even row, vertical on an odd one.
        const horizontal = xOdd;
        if (ch === (horizontal ? '-' : '|')) given.push({ x, y, mark: LINE });
        else if (ch === 'x') given.push({ x, y, mark: CROSS });
        else if (ch === (horizontal ? '=' : '!')) marks.push({ x, y, mark: LINE });
        else if (ch === 'X') marks.push({ x, y, mark: CROSS });
        else throw bad();
      }
    }
  });
  if (clues.length === 0 || marks.length === 0) throw new Error(`patterns: ${id} needs a clue and a conclusion`);
  return { clues, off, given, marks };
}

/** The eight symmetries of the square lattice, about the origin. */
const SYMMETRIES = [
  (x, y) => [x, y], (x, y) => [-x, y], (x, y) => [x, -y], (x, y) => [-x, -y],
  (x, y) => [y, x], (x, y) => [-y, x], (x, y) => [y, -x], (x, y) => [-y, -x],
];

/**
 * One template under all eight symmetries, each re-expressed relative to its
 * anchor (the first clue), so a placement is "put the anchor on face f".
 * Symmetric images that coincide are kept once.
 */
function orientations(pic) {
  const out = [];
  const seen = new Set();
  for (const sym of SYMMETRIES) {
    const [ax, ay] = sym(pic.clues[0].x, pic.clues[0].y);
    const move = (p) => {
      const [x, y] = sym(p.x, p.y);
      return Object.assign({}, p, { x: x - ax, y: y - ay });
    };
    const o = {
      clues: pic.clues.map(move),
      off: pic.off.map(move),
      given: pic.given.map(move),
      marks: pic.marks.map(move),
    };
    const key = JSON.stringify([
      o.clues.map((p) => [p.x, p.y, p.n]).sort(),
      o.off.map((p) => [p.x, p.y]).sort(),
      o.given.map((p) => [p.x, p.y, p.mark]).sort(),
      o.marks.map((p) => [p.x, p.y, p.mark]).sort(),
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(o);
  }
  return out;
}

/** Private per pattern: the parsed pictures and their orientations. */
const TEMPLATES = new Map();

/**
 * The public catalogue (SPEC §9.1). `pictures` is published too — it is the
 * template, read-only, and it is what the soundness proof reads.
 */
export const PATTERNS = Object.freeze(CATALOGUE.map((p) => {
  const pics = p.pictures.map((rows) => readPicture(rows, p.id));
  TEMPLATES.set(p.id, { pics, orients: pics.map(orientations) });
  return Object.freeze({
    id: p.id,
    name: p.name,
    text: p.text,
    kind: p.kind,
    grid: 'square',
    pictures: Object.freeze(p.pictures.map((rows) => Object.freeze([...rows]))),
  });
}));

const BY_ID = new Map(PATTERNS.map((p) => [p.id, p]));

/** The pattern with this id, or null. */
export function patternById(id) {
  return BY_ID.get(id) ?? null;
}

// ---------------------------------------------------------------------------
// The board, on the doubled lattice
// ---------------------------------------------------------------------------

/** Per square grid: its size and edge ids by dot pair, built once. */
// One slot, not a WeakMap (tests/engine-rules.test.mjs).
let lookupGrid = null;
let lookupOut = null;

function lookupFor(grid) {
  if (lookupGrid === grid) return lookupOut;
  let lk;
  const { rows, cols } = grid.spec;
  const byPair = new Map();
  grid.edges.forEach((ed, e) => byPair.set(ed.a * grid.vertices.length + ed.b, e));
  lk = { rows, cols, byPair, nv: grid.vertices.length };
  lookupGrid = grid;
  lookupOut = lk;
  return lk;
}

/** Doubled point → face id, or −1 off the board. */
function faceAt(lk, x, y) {
  const c = (x - 1) / 2;
  const r = (y - 1) / 2;
  if (r < 0 || r >= lk.rows || c < 0 || c >= lk.cols) return -1;
  return r * lk.cols + c;
}

/**
 * Doubled point → edge id, or −1 off the board. Square vertex ids are
 * row-major, `row·(cols+1) + col` (SPEC §2), and an edge is found by its two
 * dots, so nothing here depends on how `grid.js` happens to number edges.
 */
function edgeAt(lk, x, y) {
  let ax;
  let ay;
  let bx;
  let by;
  if (x % 2 !== 0) {
    ax = (x - 1) / 2; bx = ax + 1; ay = y / 2; by = ay;
  } else {
    ax = x / 2; bx = ax; ay = (y - 1) / 2; by = ay + 1;
  }
  if (ax < 0 || bx > lk.cols || ay < 0 || by > lk.rows) return -1;
  const a = ay * (lk.cols + 1) + ax;
  const b = by * (lk.cols + 1) + bx;
  const e = lk.byPair.get(a * lk.nv + b);
  return e === undefined ? -1 : e;
}

// ---------------------------------------------------------------------------
// Matching (SPEC §9.3)
// ---------------------------------------------------------------------------

/**
 * One orientation of one template with its anchor on face (r, c): the
 * instance, or null when the placement is ruled out. The off-board rules of
 * §9.1: a given off the board counts as a CROSS, a forced CROSS off the board
 * is dropped, a forced LINE off the board rules the placement out — and an
 * arrival instance needs at least one given that is a real edge.
 */
function tryPlace(lk, o, kind, clues, edges, r, c) {
  const tx = 2 * c + 1;
  const ty = 2 * r + 1;
  const faces = [];
  for (const q of o.clues) {
    const f = faceAt(lk, q.x + tx, q.y + ty);
    if (f < 0 || clues[f] !== q.n) return null;
    faces.push(f);
  }
  for (const q of o.off) if (faceAt(lk, q.x + tx, q.y + ty) >= 0) return null;
  const given = [];
  for (const q of o.given) {
    const e = edgeAt(lk, q.x + tx, q.y + ty);
    if (e < 0) {
      if (q.mark !== CROSS) return null;
    } else {
      if (edges[e] !== q.mark) return null;
      given.push({ e, mark: q.mark });
    }
  }
  if (kind === 'arrival' && given.length === 0) return null;
  const marks = [];
  for (const q of o.marks) {
    const e = edgeAt(lk, q.x + tx, q.y + ty);
    if (e < 0) {
      if (q.mark === LINE) return null;
    } else marks.push({ e, mark: q.mark });
  }
  return { faces, given, marks };
}

const byEdge = (p, q) => (p.e - q.e) || (p.mark - q.mark);

/**
 * Every placement of every pattern on this board (SPEC §9.3): clues match
 * `clues` exactly, givens hold on `edges`. Each instance carries the **whole**
 * conclusion, whether or not those marks are on the board yet. Catalogue
 * order, then anchor face; a placement reached by two symmetries once.
 *
 * @param {object} grid
 * @param {ArrayLike<number>} clues −1 for no clue
 * @param {ArrayLike<number>} edges marks (callers pass effective edges)
 * @returns {{id: string, faces: number[], given: {e:number, mark:number}[],
 *            edges: {e:number, mark:number}[]}[]}
 */
export function findPatterns(grid, clues, edges) {
  if (!grid || grid.kind !== 'square') return [];
  const lk = lookupFor(grid);
  const out = [];
  for (const p of PATTERNS) {
    const { orients } = TEMPLATES.get(p.id);
    const seen = new Set();
    for (let f = 0; f < grid.faces.length; f++) {
      const n = clues[f];
      if (n === NO_CLUE || n === undefined) continue;
      const r = Math.floor(f / lk.cols);
      const c = f - r * lk.cols;
      for (let v = 0; v < orients.length; v++) {
        for (const o of orients[v]) {
          if (o.clues[0].n !== n) break; // every orientation shares its anchor's clue
          const hit = tryPlace(lk, o, p.kind, clues, edges, r, c);
          if (!hit) continue;
          const rest = hit.faces.slice(1).sort((a, b) => a - b);
          const given = hit.given.sort(byEdge);
          const marks = hit.marks.sort(byEdge);
          const key = JSON.stringify([v, [hit.faces[0], ...rest].sort((a, b) => a - b), given, marks]);
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ id: p.id, faces: [hit.faces[0], ...rest], given, edges: marks });
        }
      }
    }
  }
  return out;
}

/**
 * Is every one of these marks on `edges`? Every forced mark counts, the
 * crosses as much as the lines (SPEC §9.3, decided with the user 2026-10-03):
 * a cross is half of what most of these patterns say.
 */
function allOn(marks, edges) {
  for (const { e, mark } of marks) if (edges[e] !== mark) return false;
  return true;
}

/**
 * The patterns completed by one move (SPEC §9.3): the ids, unique and in
 * catalogue order, of every instance found on `before` whose marks are not
 * all on `before` and are all on `after`.
 *
 * @returns {string[]}
 */
export function spotted(grid, clues, before, after) {
  const ids = [];
  for (const inst of findPatterns(grid, clues, before)) {
    if (ids.indexOf(inst.id) >= 0) continue;
    if (!allOn(inst.edges, before) && allOn(inst.edges, after)) ids.push(inst.id);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Lessons (SPEC §9.3)
// ---------------------------------------------------------------------------

/** Lesson boards are never smaller than this on a side, so a corner reads as a corner. */
const LESSON_MIN = 3;

const evenFloor = (v) => (v % 2 === 0 ? v : v - 1);
const evenCeil = (v) => (v % 2 === 0 ? v : v + 1);

/** A parsed picture under one symmetry, about the origin. The clues keep their order, so the anchor stays first. */
function transformed(pic, sym) {
  const move = (p) => {
    const [x, y] = sym(p.x, p.y);
    return Object.assign({}, p, { x, y });
  };
  return {
    clues: pic.clues.map(move),
    off: pic.off.map(move),
    given: pic.given.map(move),
    marks: pic.marks.map(move),
  };
}

/**
 * The lesson board for a pattern (SPEC §9.3): one of its templates under one
 * of the eight symmetries — by default the first, upright — on a small
 * square board: the template's clues and nothing else, its givens marked,
 * its conclusion as `targets`. The template is turned *before* the frame is
 * laid out, so a `#` anchoring moves with it. On each side the template
 * anchors to (a `#` cell beyond it) the board's frame sits right there; on
 * every other side there is one clear cell beyond the furthest dot the
 * template mentions. Not a puzzle: it has no answer loop. A fresh copy every
 * call.
 *
 * @param {string} id
 * @param {{picture: number, symmetry: number}} [variant] an index into the
 *   pattern's `pictures`, and one into the matcher's eight symmetries
 *   (identity first); throws when either is not a valid index
 * @returns {{id: string, grid: object, clues: Int8Array, edges: Uint8Array,
 *            faces: number[], targets: {e:number, mark:number}[],
 *            variant: {picture: number, symmetry: number}}}
 */
export function lessonFor(id, variant = { picture: 0, symmetry: 0 }) {
  const t = TEMPLATES.get(id);
  if (!t) throw new Error(`lessonFor: no pattern ${JSON.stringify(id)}`);
  const { picture, symmetry } = variant ?? {};
  if (!Number.isInteger(picture) || picture < 0 || picture >= t.pics.length) {
    throw new RangeError(`lessonFor: ${id} has no picture ${JSON.stringify(picture)}`);
  }
  if (!Number.isInteger(symmetry) || symmetry < 0 || symmetry >= SYMMETRIES.length) {
    throw new RangeError(`lessonFor: no symmetry ${JSON.stringify(symmetry)}`);
  }
  const pic = transformed(t.pics[picture], SYMMETRIES[symmetry]);
  const pts = [...pic.clues, ...pic.given, ...pic.marks];
  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxY = Math.max(...pts.map((p) => p.y));

  // The frame, on the doubled lattice: anchored sides first.
  let left = evenFloor(minX) - 2;
  let right = evenCeil(maxX) + 2;
  let top = evenFloor(minY) - 2;
  let bottom = evenCeil(maxY) + 2;
  let anchorLeft = false;
  let anchorTop = false;
  for (const q of pic.off) {
    if (q.x < minX) { left = q.x + 1; anchorLeft = true; }
    if (q.x > maxX) right = q.x - 1;
    if (q.y < minY) { top = q.y + 1; anchorTop = true; }
    if (q.y > maxY) bottom = q.y - 1;
  }
  // Grow a cramped board away from its anchors.
  while ((right - left) / 2 < LESSON_MIN) {
    if (anchorLeft) right += 2;
    else left -= 2;
  }
  while ((bottom - top) / 2 < LESSON_MIN) {
    if (anchorTop) bottom += 2;
    else top -= 2;
  }

  const spec = { kind: 'square', rows: (bottom - top) / 2, cols: (right - left) / 2 };
  const grid = makeGrid(spec);
  const lk = lookupFor(grid);
  const clues = new Int8Array(grid.faces.length).fill(NO_CLUE);
  const faces = pic.clues.map((q) => {
    const f = faceAt(lk, q.x - left, q.y - top);
    clues[f] = q.n;
    return f;
  });
  const edges = new Uint8Array(grid.edges.length);
  for (const q of pic.given) edges[edgeAt(lk, q.x - left, q.y - top)] = q.mark;
  const targets = pic.marks.map((q) => ({ e: edgeAt(lk, q.x - left, q.y - top), mark: q.mark })).sort(byEdge);
  for (const m of targets) if (m.e < 0) throw new Error(`lessonFor: ${id} does not fit its board`);
  return {
    id,
    grid: spec,
    clues,
    edges,
    faces: [faces[0], ...faces.slice(1).sort((a, b) => a - b)],
    targets,
    variant: { picture, symmetry },
  };
}

/** Element by element, for two typed arrays. */
function sameArray(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Two lesson boards are the same when their size, clues, givens and targets
 * coincide (SPEC §9.3). Which clue is the anchor is not part of the board.
 */
function sameBoard(a, b) {
  return a.grid.rows === b.grid.rows && a.grid.cols === b.grid.cols
    && sameArray(a.clues, b.clues) && sameArray(a.edges, b.edges)
    && a.targets.length === b.targets.length
    && a.targets.every((m, i) => m.e === b.targets[i].e && m.mark === b.targets[i].mark);
}

/** Per pattern id: its distinct variants, worked out once (they never change). */
const VARIANTS = new Map();

/**
 * Every distinct lesson board of a pattern (SPEC §9.3): the first
 * (picture, symmetry) pair to make each board, upright `{0, 0}` first, then
 * by picture, then by symmetry. A symmetric template has fewer than eight
 * per picture: *Three in the corner* has four, one per corner. Built and
 * compared outright — sixteen lessons at most — and kept, since a drill asks
 * for every pattern's list. Fresh objects every call.
 *
 * @param {string} id
 * @returns {{picture: number, symmetry: number}[]}
 */
export function lessonVariants(id) {
  const t = TEMPLATES.get(id);
  if (!t) throw new Error(`lessonVariants: no pattern ${JSON.stringify(id)}`);
  let list = VARIANTS.get(id);
  if (!list) {
    list = [];
    const boards = [];
    for (let picture = 0; picture < t.pics.length; picture++) {
      for (let symmetry = 0; symmetry < SYMMETRIES.length; symmetry++) {
        const lesson = lessonFor(id, { picture, symmetry });
        if (boards.some((b) => sameBoard(b, lesson))) continue;
        boards.push(lesson);
        list.push({ picture, symmetry });
      }
    }
    VARIANTS.set(id, list);
  }
  return list.map(({ picture, symmetry }) => ({ picture, symmetry }));
}

// ---------------------------------------------------------------------------
// The drill (SPEC §9.6)
// ---------------------------------------------------------------------------

/**
 * A drill (SPEC §9.6): the cards in a seeded order, one entry per id, each
 * with a variant drawn uniformly from `lessonVariants(id)` by the same
 * generator, so she learns the shape and not the picture. Same `ids` and
 * `seed`, same drill. `ids` is not touched; the result is fresh.
 *
 * @param {string[]} ids pattern ids; an unknown one throws
 * @param {number} seed any uint32
 * @returns {{id: string, picture: number, symmetry: number}[]}
 */
export function drill(ids, seed) {
  for (const id of ids) {
    if (!TEMPLATES.has(id)) throw new Error(`drill: no pattern ${JSON.stringify(id)}`);
  }
  const rng = mulberry32(seed);
  const order = shuffle([...ids], rng);
  return order.map((id) => {
    const variants = lessonVariants(id);
    const { picture, symmetry } = variants[randInt(rng, variants.length)];
    return { id, picture, symmetry };
  });
}

/**
 * How far along a lesson is (SPEC §9.3). `screen` is what is on screen, the
 * helper's crosses included; `own` is her marks alone (default: the same).
 *
 * - `'done'`: **exactly** the forced marks — every target is on `screen`,
 *   and nothing of hers lies anywhere but on a given or a target. A cross
 *   only the helper drew is never a stray: it is not hers to remove.
 * - `'extra'`: every target is on, but there is a stray mark of hers.
 * - `'lines'`: every forced line is on, no forced cross carries a line, and
 *   crosses are still missing — the moment to say so, since a solver who
 *   thinks in lines would otherwise stop there and wonder.
 * - `'open'`: anything else.
 *
 * @returns {'open'|'lines'|'extra'|'done'}
 */
export function lessonStage(lesson, screen, own = screen) {
  if (allOn(lesson.targets, screen)) {
    const wanted = new Set(lesson.targets.map((t) => t.e));
    for (let e = 0; e < own.length; e++) {
      if (own[e] !== UNKNOWN && lesson.edges[e] === UNKNOWN && !wanted.has(e)) return 'extra';
    }
    return 'done';
  }
  let lines = 0;
  for (const { e, mark } of lesson.targets) {
    if (mark === LINE) {
      if (screen[e] !== LINE) return 'open';
      lines += 1;
    } else if (screen[e] === LINE) return 'open';
  }
  return lines > 0 ? 'lines' : 'open';
}

/** Is the lesson finished: exactly the forced marks, no more and no fewer? */
export function lessonDone(lesson, screen, own = screen) {
  return lessonStage(lesson, screen, own) === 'done';
}
