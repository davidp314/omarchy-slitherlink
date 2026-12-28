// SPEC.md §6 (ids and seeds) is the contract for src/ids.js.
//
// The id is the only text the player ever types into this app, and it is how she
// replays or shares a puzzle. So it round-trips, it forgives capitals and
// stray spaces, and it says what is wrong when it is wrong.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseId, formatId, tryParseId, isId,
  DIFFICULTIES, TIER_OF, tierOf, difficultyOfTier, PLAYABLE, checkPlayable,
} from '../../engine/ids.mjs';

describe('the difficulty table (SPEC §4, §6)', () => {
  test('four difficulties in order', () => {
    assert.deepEqual(DIFFICULTIES, ['easy', 'medium', 'hard', 'expert']);
    assert.ok(Object.isFrozen(DIFFICULTIES));
  });

  test('Easy 1, Medium 2, Hard 3, Expert 4 (SPEC §4)', () => {
    assert.deepEqual(TIER_OF, { easy: 1, medium: 2, hard: 3, expert: 4 });
    assert.equal(tierOf('easy'), 1);
    assert.equal(tierOf('expert'), 4);
    assert.equal(difficultyOfTier(3), 'hard');
    assert.equal(difficultyOfTier(1), 'easy');
  });

  test('the mapping is a bijection', () => {
    for (const d of DIFFICULTIES) assert.equal(difficultyOfTier(tierOf(d)), d);
    for (const t of [1, 2, 3, 4]) assert.equal(tierOf(difficultyOfTier(t)), t);
  });

  test('nonsense is rejected, not guessed at', () => {
    assert.throws(() => tierOf('tricky'), /difficulty/i);
    assert.throws(() => difficultyOfTier(0), /tier/i);
    assert.throws(() => difficultyOfTier(5), /tier/i);
  });
});

describe('parseId (SPEC §6)', () => {
  test('the three examples from the spec', () => {
    assert.deepEqual(parseId('sq7x7-hard-4821'), {
      grid: { kind: 'square', rows: 7, cols: 7 }, difficulty: 'hard', seed: 4821,
    });
    assert.deepEqual(parseId('sq10x15-easy-12'), {
      grid: { kind: 'square', rows: 10, cols: 15 }, difficulty: 'easy', seed: 12,
    });
    assert.deepEqual(parseId('hx3-medium-118'), {
      grid: { kind: 'hex', radius: 3 }, difficulty: 'medium', seed: 118,
    });
  });

  test('oct and cairo boards: oc<rows>x<cols> and ca<rows>x<cols> (SPEC §6)', () => {
    assert.deepEqual(parseId('oc5x6-hard-12'), {
      grid: { kind: 'oct', rows: 5, cols: 6 }, difficulty: 'hard', seed: 12,
    });
    assert.deepEqual(parseId('ca7x5-easy-0'), {
      grid: { kind: 'cairo', rows: 7, cols: 5 }, difficulty: 'easy', seed: 0,
    });
    // forgiving in the same ways as the square form
    assert.deepEqual(parseId(' OC5X6–Hard–12 '), parseId('oc5x6-hard-12'));
    assert.deepEqual(parseId('Ca7x5-EASY-0'), parseId('ca7x5-easy-0'));
  });

  test('oct and cairo parse 1…99 each way, wider than playable, for debug.html', () => {
    assert.deepEqual(parseId('oc1x1-easy-1').grid, { kind: 'oct', rows: 1, cols: 1 });
    assert.deepEqual(parseId('ca99x99-easy-1').grid, { kind: 'cairo', rows: 99, cols: 99 });
    for (const bad of ['oc0x5-easy-1', 'oc5x100-easy-1', 'ca0x0-easy-1', 'ca100x5-easy-1']) {
      assert.throws(() => parseId(bad), /1…99/, bad);
    }
    assert.throws(() => parseId('oc0x5-easy-1'), /oct/i);
    assert.throws(() => parseId('ca100x5-easy-1'), /cairo/i);
  });

  test('rows come before cols', () => {
    const { grid } = parseId('sq10x15-easy-12');
    assert.equal(grid.rows, 10);
    assert.equal(grid.cols, 15);
  });

  test('capitals, spaces and a stray unicode dash are forgiven', () => {
    const want = { grid: { kind: 'square', rows: 7, cols: 7 }, difficulty: 'hard', seed: 4821 };
    assert.deepEqual(parseId('  SQ7X7-HARD-4821 '), want);
    assert.deepEqual(parseId('Sq7x7-Hard-4821'), want);
    assert.deepEqual(parseId('sq7x7–8hard-4821'.replace('–8', '–')), want);
  });

  test('a seed of 0 is a seed', () => {
    assert.deepEqual(parseId('hx2-expert-0').seed, 0);
  });

  test('what it refuses', () => {
    for (const bad of [
      '', 'sq7x7-hard', 'sq7x7-4821', 'sq7x7-hard-4821-extra', 'sq-hard-4821',
      'sq7x-hard-4821', 'sqx7-hard-4821', 'hx-hard-4821', 'tri3-hard-4821',
      'sq7x7-tricky-4821', 'sq7x7-hard-x', 'sq7x7-hard--1', 'sq7x7-hard-4.5',
      'hx3x3-hard-1', 'sq0x7-hard-1', 'hx-1-hard-1',
      'oc5-hard-1', 'oc5x-hard-1', 'ocx5-hard-1', 'ca5-hard-1', 'ca5x5x5-hard-1',
      'oct5x5-hard-1', 'cairo5x5-hard-1', 'oc5x5-tricky-1', 'ca5x5-hard-',
    ]) {
      assert.throws(() => parseId(bad), Error, `parseId accepted ${JSON.stringify(bad)}`);
      assert.equal(tryParseId(bad), null, `tryParseId accepted ${JSON.stringify(bad)}`);
      assert.equal(isId(bad), false);
    }
    assert.throws(() => parseId(null), /id/i);
    assert.throws(() => parseId(7), /id/i);
  });

  test('the error says what it wanted', () => {
    assert.throws(() => parseId('sq7x7-tricky-1'), /difficulty/i);
    assert.throws(() => parseId('nonsense'), /sq|hx/i);
  });

  test('a wrong board names all four forms', () => {
    let message = '';
    try {
      parseId('zz5x5-easy-1');
    } catch (err) {
      message = err.message;
    }
    for (const form of ['sq<rows>x<cols>', 'hx<radius>', 'oc<rows>x<cols>', 'ca<rows>x<cols>']) {
      assert.ok(message.includes(form), `the error does not mention ${form}: ${message}`);
    }
  });

  test('isId and tryParseId are the soft versions', () => {
    assert.equal(isId('sq7x7-hard-4821'), true);
    assert.deepEqual(tryParseId('hx2-easy-9'), parseId('hx2-easy-9'));
  });
});

describe('formatId (SPEC §6)', () => {
  test('is the inverse of parseId', () => {
    for (const id of [
      'sq7x7-hard-4821', 'sq10x15-easy-12', 'hx3-medium-118', 'sq5x5-expert-0', 'hx7-expert-999999',
      'oc5x5-hard-12', 'oc4x15-easy-3', 'oc14x14-expert-0', 'ca5x5-medium-99', 'ca15x4-expert-7', 'ca1x1-easy-0',
    ]) {
      assert.equal(formatId(parseId(id)), id);
      assert.deepEqual(parseId(formatId(parseId(id))), parseId(id));
    }
  });

  test('takes a puzzle, or the same three fields loose', () => {
    const puzzle = { grid: { kind: 'square', rows: 7, cols: 7 }, difficulty: 'hard', seed: 4821, clues: null };
    assert.equal(formatId(puzzle), 'sq7x7-hard-4821');
    assert.equal(formatId({ grid: { kind: 'hex', radius: 2 }, difficulty: 'easy', seed: 3 }), 'hx2-easy-3');
    assert.equal(formatId({ grid: { kind: 'oct', rows: 5, cols: 6 }, difficulty: 'hard', seed: 8 }), 'oc5x6-hard-8');
    assert.equal(formatId({ grid: { kind: 'cairo', cols: 4, rows: 7 }, difficulty: 'medium', seed: 2 }), 'ca7x4-medium-2');
  });

  test('a square board only needs its two numbers, whatever order they came in', () => {
    assert.equal(formatId({ grid: { kind: 'square', cols: 15, rows: 10 }, difficulty: 'easy', seed: 12 }), 'sq10x15-easy-12');
  });

  test('what it refuses', () => {
    assert.throws(() => formatId({ grid: { kind: 'square', rows: 7 }, difficulty: 'hard', seed: 1 }), /cols|rows/i);
    assert.throws(() => formatId({ grid: { kind: 'hex' }, difficulty: 'hard', seed: 1 }), /radius/i);
    assert.throws(() => formatId({ grid: { kind: 'oct', rows: 5 }, difficulty: 'hard', seed: 1 }), /cols/i);
    assert.throws(() => formatId({ grid: { kind: 'cairo', rows: 0, cols: 5 }, difficulty: 'hard', seed: 1 }), /rows/i);
    assert.throws(() => formatId({ grid: { kind: 'cairo', rows: 5, cols: 2.5 }, difficulty: 'hard', seed: 1 }), /cols/i);
    assert.throws(() => formatId({ grid: { kind: 'triangle' }, difficulty: 'hard', seed: 1 }), /kind/i);
    assert.throws(() => formatId({ grid: { kind: 'hex', radius: 2 }, difficulty: 'tricky', seed: 1 }), /difficulty/i);
    assert.throws(() => formatId({ grid: { kind: 'hex', radius: 2 }, difficulty: 'easy', seed: -1 }), /seed/i);
    assert.throws(() => formatId({ grid: { kind: 'hex', radius: 2 }, difficulty: 'easy', seed: 1.5 }), /seed/i);
    assert.throws(() => formatId({ grid: { kind: 'hex', radius: 2 }, difficulty: 'easy' }), /seed/i);
  });
});

describe('playable sizes (SPEC §1)', () => {
  test('the shipped range', () => {
    assert.deepEqual(PLAYABLE.square, { min: 5, max: 30 });
    assert.deepEqual(PLAYABLE.hex, { min: 2, max: 7 });
    assert.deepEqual(PLAYABLE.oct, { min: 4, max: 15 });
    assert.deepEqual(PLAYABLE.cairo, { min: 4, max: 15 });
    assert.ok(Object.isFrozen(PLAYABLE));
    assert.ok(Object.isFrozen(PLAYABLE.oct) && Object.isFrozen(PLAYABLE.cairo));
  });

  test('checkPlayable: oct and cairo are 4…15 rows and cols (SPEC §1, §6)', () => {
    for (const kind of ['oct', 'cairo']) {
      for (const [rows, cols] of [[4, 4], [5, 5], [5, 6], [7, 7], [10, 10], [14, 14], [15, 15], [4, 15]]) {
        assert.equal(checkPlayable({ kind, rows, cols }), null, `${kind} ${rows}×${cols}`);
      }
      assert.equal(checkPlayable({ kind, rows: 3, cols: 5 }), 'rows must be between 4 and 15');
      assert.equal(checkPlayable({ kind, rows: 5, cols: 16 }), 'cols must be between 4 and 15');
      assert.equal(checkPlayable({ kind, rows: 5 }), 'cols must be between 4 and 15');
      assert.equal(checkPlayable({ kind, rows: 5.5, cols: 5 }), 'rows must be between 4 and 15');
    }
  });

  test('checkPlayable passes the presets and names what is out of range', () => {
    for (const spec of [
      { kind: 'square', rows: 5, cols: 5 }, { kind: 'square', rows: 20, cols: 20 },
      { kind: 'square', rows: 10, cols: 15 }, { kind: 'hex', radius: 2 }, { kind: 'hex', radius: 7 },
    ]) {
      assert.equal(checkPlayable(spec), null, JSON.stringify(spec));
    }
    assert.match(checkPlayable({ kind: 'square', rows: 4, cols: 5 }), /5/);
    assert.match(checkPlayable({ kind: 'square', rows: 5, cols: 31 }), /30/);
    assert.match(checkPlayable({ kind: 'hex', radius: 1 }), /2/);
    assert.match(checkPlayable({ kind: 'hex', radius: 8 }), /7/);
  });

  test('parseId is looser than checkPlayable on purpose — the UI decides', () => {
    // debug.html and the tests want a 3×3; the New Puzzle sheet does not.
    assert.deepEqual(parseId('sq3x3-easy-1').grid, { kind: 'square', rows: 3, cols: 3 });
    assert.notEqual(checkPlayable(parseId('sq3x3-easy-1').grid), null);
    assert.deepEqual(parseId('oc2x3-easy-1').grid, { kind: 'oct', rows: 2, cols: 3 });
    assert.notEqual(checkPlayable(parseId('oc2x3-easy-1').grid), null);
    assert.notEqual(checkPlayable(parseId('ca20x20-easy-1').grid), null);
  });
});
