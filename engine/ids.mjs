// Slither Link: puzzle ids. SPEC.md §6 is the contract.
//
// Pure — no DOM, no timers, no ambient randomness, no clock.
//
// An id names a puzzle completely: the grid, the difficulty and the seed are
// all `generate` needs, and it is deterministic, so `sq7x7-hard-4821` is the
// same puzzle on any device, for ever. That makes the id the share format,
// the replay format and the gallery's key, and it is the one thing the player ever
// types — so parsing forgives capitals, stray spaces and the en-dash an iPad
// keyboard likes to substitute, and refuses everything else loudly.

/** The four difficulty labels, in order (SPEC §5). */
export const DIFFICULTIES = Object.freeze(['easy', 'medium', 'hard', 'expert']);

/** Difficulty → solver tier (SPEC §4: Easy 1, Medium 2, Hard 3, Expert 4). */
export const TIER_OF = Object.freeze({ easy: 1, medium: 2, hard: 3, expert: 4 });

/** The sizes the New Puzzle sheet offers (SPEC §1). Oct and cairo count rows and cols. */
export const PLAYABLE = Object.freeze({
  square: Object.freeze({ min: 5, max: 30 }),
  hex: Object.freeze({ min: 2, max: 7 }),
  oct: Object.freeze({ min: 4, max: 15 }),
  cairo: Object.freeze({ min: 4, max: 15 }),
});

/** Sizes `parseId` will read — wider than PLAYABLE, for debug.html and tests. */
const PARSE_LIMITS = Object.freeze({
  square: Object.freeze({ min: 1, max: 99 }),
  hex: Object.freeze({ min: 0, max: 20 }),
  oct: Object.freeze({ min: 1, max: 99 }),
  cairo: Object.freeze({ min: 1, max: 99 }),
});

/**
 * The rows × cols grids and the two letters their ids start with (SPEC §6).
 * Hex is the odd one out, with a radius, and is handled on its own.
 */
const RC_PREFIX = Object.freeze({ square: 'sq', oct: 'oc', cairo: 'ca' });
const RC_KIND = Object.freeze({ sq: 'square', oc: 'oct', ca: 'cairo' });

/** The board forms, for the error that has to list them. */
const BOARD_FORMS = 'sq<rows>x<cols>, hx<radius>, oc<rows>x<cols> or ca<rows>x<cols>';

/**
 * The solver tier a difficulty asks for.
 *
 * @param {string} difficulty
 * @returns {1|2|3|4}
 */
export function tierOf(difficulty) {
  const tier = TIER_OF[difficulty];
  if (!tier) throw new Error(`unknown difficulty ${JSON.stringify(difficulty)}`);
  return tier;
}

/**
 * The difficulty a tier corresponds to.
 *
 * @param {number} tier 1…4
 * @returns {string}
 */
export function difficultyOfTier(tier) {
  const name = DIFFICULTIES[tier - 1];
  if (!name) throw new Error(`no difficulty for tier ${tier}`);
  return name;
}

/** The board part of an id: `sq7x7`, `hx3`, `oc5x6` or `ca5x5`. */
function formatBoard(grid) {
  if (!grid || typeof grid !== 'object') throw new Error('formatId: the puzzle has no grid');
  const prefix = Object.prototype.hasOwnProperty.call(RC_PREFIX, grid.kind) ? RC_PREFIX[grid.kind] : null;
  if (prefix) {
    const { rows, cols } = grid;
    for (const [name, n] of [['rows', rows], ['cols', cols]]) {
      if (!Number.isInteger(n) || n < 1) throw new Error(`formatId: ${name} must be a positive integer, got ${n}`);
    }
    return `${prefix}${rows}x${cols}`;
  }
  if (grid.kind === 'hex') {
    const { radius } = grid;
    if (!Number.isInteger(radius) || radius < 0) {
      throw new Error(`formatId: radius must be a non-negative integer, got ${radius}`);
    }
    return `hx${radius}`;
  }
  throw new Error(`formatId: unknown grid kind ${JSON.stringify(grid && grid.kind)}`);
}

/**
 * The id of a puzzle (SPEC §6) — `sq7x7-hard-4821`, `hx3-medium-118`,
 * `oc5x6-expert-2`, `ca5x5-easy-40`.
 *
 * @param {{grid: object, difficulty: string, seed: number}} puzzle
 * @returns {string}
 */
export function formatId(puzzle) {
  if (!puzzle || typeof puzzle !== 'object') throw new Error('formatId: needs a puzzle');
  const board = formatBoard(puzzle.grid);
  if (!TIER_OF[puzzle.difficulty]) {
    throw new Error(`formatId: unknown difficulty ${JSON.stringify(puzzle.difficulty)}`);
  }
  const { seed } = puzzle;
  if (!Number.isSafeInteger(seed) || seed < 0) {
    throw new Error(`formatId: seed must be a non-negative integer, got ${seed}`);
  }
  return `${board}-${puzzle.difficulty}-${seed}`;
}

/**
 * Read an id (SPEC §6). Throws with a readable reason; `tryParseId` is the
 * quiet version.
 *
 * @param {string} id
 * @returns {{grid: object, difficulty: string, seed: number}}
 */
export function parseId(id) {
  if (typeof id !== 'string') throw new Error('parseId: an id is a string');
  const clean = id.trim().toLowerCase().replace(/[‒–—―−]/g, '-');
  const parts = clean.split('-');
  if (parts.length !== 3) {
    throw new Error(`parseId: ${JSON.stringify(id)} is not board-difficulty-seed, e.g. sq7x7-hard-4821, hx3-medium-118 or oc5x6-easy-2`);
  }
  const [board, difficulty, seedText] = parts;

  let grid;
  const rc = /^(sq|oc|ca)(\d+)x(\d+)$/.exec(board);
  const hx = /^hx(\d+)$/.exec(board);
  if (rc) {
    const kind = RC_KIND[rc[1]];
    const rows = Number(rc[2]);
    const cols = Number(rc[3]);
    const { min, max } = PARSE_LIMITS[kind];
    if (rows < min || rows > max || cols < min || cols > max) {
      throw new Error(`parseId: ${aBoard(kind)} is ${min}…${max} rows and cols, got ${rows}×${cols}`);
    }
    grid = { kind, rows, cols };
  } else if (hx) {
    const radius = Number(hx[1]);
    const { min, max } = PARSE_LIMITS.hex;
    if (radius < min || radius > max) {
      throw new Error(`parseId: a hex board is radius ${min}…${max}, got ${radius}`);
    }
    grid = { kind: 'hex', radius };
  } else {
    throw new Error(`parseId: ${JSON.stringify(board)} is not a board — ${BOARD_FORMS}`);
  }

  if (!TIER_OF[difficulty]) {
    throw new Error(`parseId: ${JSON.stringify(difficulty)} is not a difficulty (${DIFFICULTIES.join(', ')})`);
  }
  if (!/^\d+$/.test(seedText)) {
    throw new Error(`parseId: ${JSON.stringify(seedText)} is not a seed — a non-negative whole number`);
  }
  const seed = Number(seedText);
  if (!Number.isSafeInteger(seed)) throw new Error(`parseId: seed ${seedText} is too big`);

  return { grid, difficulty, seed };
}

/** "a square board", "an oct board", "a cairo board" — for the size errors. */
function aBoard(kind) {
  return kind === 'oct' ? 'an oct board' : `a ${kind} board`;
}

/**
 * `parseId` without the throw.
 *
 * @param {string} id
 * @returns {{grid: object, difficulty: string, seed: number}|null}
 */
export function tryParseId(id) {
  try {
    return parseId(id);
  } catch (e) {
    return null;
  }
}

/**
 * Would `parseId` read this?
 *
 * @param {string} id
 * @returns {boolean}
 */
export function isId(id) {
  return tryParseId(id) !== null;
}

/**
 * Is this a size the app offers (SPEC §1)? Returns null when it is, or a
 * sentence naming the limit when it is not — the New Puzzle sheet shows it.
 *
 * @param {object} grid a grid spec
 * @returns {string|null}
 */
export function checkPlayable(grid) {
  if (!grid || typeof grid !== 'object') return 'no grid';
  if (Object.prototype.hasOwnProperty.call(RC_PREFIX, grid.kind)) {
    const { min, max } = PLAYABLE[grid.kind];
    for (const [name, n] of [['rows', grid.rows], ['cols', grid.cols]]) {
      if (!Number.isInteger(n) || n < min || n > max) {
        return `${name} must be between ${min} and ${max}`;
      }
    }
    return null;
  }
  if (grid.kind === 'hex') {
    const { min, max } = PLAYABLE.hex;
    if (!Number.isInteger(grid.radius) || grid.radius < min || grid.radius > max) {
      return `radius must be between ${min} and ${max}`;
    }
    return null;
  }
  return `unknown grid kind ${JSON.stringify(grid.kind)}`;
}
