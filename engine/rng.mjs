// Slither Link: seeded randomness. Pure — CLAUDE.md's one architecture rule.
//
// Every random choice in the generator comes from here, seeded, so that
// `generate({grid, difficulty, seed})` is a function of its arguments and
// nothing else. Never Math.random: an iPad that reloads mid-puzzle has to
// rebuild the same puzzle from its id, and `npm test` has to fail for a real
// reason rather than an unlucky one.
//
// test/purity.test.js reads this file — add it to that file's PURE list.

/**
 * mulberry32 — the same 32-bit PRNG the sibling games use. Returns a function
 * giving the next float in [0, 1).
 *
 * @param {number} seed any integer; only the low 32 bits matter
 * @returns {() => number}
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * FNV-1a over a string, so that 'loop:1' and 'loop:2' land far apart in the
 * seed space instead of producing near-identical streams. The generator uses
 * it to derive one sub-seed per attempt (SPEC §5.3).
 *
 * @param {string} str
 * @returns {number} a uint32
 */
export function hashSeed(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Derive a sub-seed from a seed and a label. `subSeed(4821, 'loop', 3)` is the
 * seed for attempt 3's loop: stable, and unrelated to attempt 2's.
 *
 * @param {number} seed
 * @param {string} label
 * @param {number} [n]
 * @returns {number} a uint32
 */
export function subSeed(seed, label, n = 0) {
  return hashSeed(`${seed >>> 0}:${label}:${n}`);
}

/**
 * Fisher–Yates, in place, from a seeded generator. Returns the same array so
 * it reads as an expression.
 *
 * @template T
 * @param {T[]} array mutated in place
 * @param {() => number} rng
 * @returns {T[]} the same array
 */
export function shuffle(array, rng) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = array[i];
    array[i] = array[j];
    array[j] = t;
  }
  return array;
}

/**
 * A random integer in [0, n).
 *
 * @param {() => number} rng
 * @param {number} n
 * @returns {number}
 */
export function randInt(rng, n) {
  return Math.floor(rng() * n);
}

/**
 * `[0, 1, 2, … n−1]` shuffled — the order the generator visits faces in.
 *
 * @param {number} n
 * @param {() => number} rng
 * @returns {number[]}
 */
export function shuffledRange(n, rng) {
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = i;
  return shuffle(out, rng);
}
