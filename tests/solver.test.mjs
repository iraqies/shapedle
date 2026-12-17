import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../words.js');
require('../presets.js');
const S = require('../solver.js');
const { guesses, common } = globalThis.WORDLE_WORDS;
const presets = globalThis.SHAPEDLE_PRESETS;

test('scoreGuess handles repeated letters', () => {
  assert.deepEqual(S.scoreGuess('speed', 'abide'), [0, 0, 1, 0, 1]);
  assert.deepEqual(S.scoreGuess('eerie', 'crane'), [0, 0, 1, 0, 2]);
  assert.deepEqual(S.scoreGuess('crane', 'crane'), [2, 2, 2, 2, 2]);
  assert.equal(S.keyOf([2, 2, 2, 2, 2]), S.ALL_GREEN);
});

test('fast scoring matches the reference scoring', () => {
  const G = S.encodeAll(guesses);
  for (let n = 0; n < 300; n++) {
    const ans = common[(n * 7919) % common.length];
    const a = S.encode(ans);
    for (let i = 0; i < guesses.length; i += 37) {
      assert.equal(S.scoreKey(G, i * 5, a), S.keyOf(S.scoreGuess(guesses[i], ans)), `${guesses[i]} vs ${ans}`);
    }
  }
});

test('patternOf inverts keyOf', () => {
  for (let k = 0; k < S.NUM_KEYS; k++) assert.equal(S.keyOf(S.patternOf(k)), k);
});

test('validate: only row 6 may be all green, rows fill from the top', () => {
  const g = (rows) => rows.map((r) => [...r].map((c) => (c === '-' ? -1 : Number(c))));
  assert.equal(S.validate(g(['00000', '00000', '00000', '00000', '00000', '22222'])).length, 0);
  assert.equal(S.validate(g(['22222', '00000', '-----', '-----', '-----', '-----']))[0].code, 'early-win');
  assert.equal(S.validate(g(['00000', '-----', '01100', '-----', '-----', '-----']))[0].code, 'gap');
  assert.equal(S.validate(g(['00-00', '-----', '-----', '-----', '-----', '-----']))[0].code, 'partial');
  assert.equal(S.validate(g(['00000', '00000', '-----', '-----', '-----', '-----'])).length, 0);
});

test('solve returns words that really produce each row, all distinct, answer on row 6', () => {
  let solvedShapes = 0;
  for (let n = 0; n < 150; n++) {
    const ans = common[(n * 15) % common.length];
    const index = S.buildIndex(ans, guesses, common);
    for (const p of presets) {
      const sol = S.solve(ans, p.grid, index, { rng: () => 0.5, repeat: false });
      if (!sol.ok) continue;
      solvedShapes++;
      const seen = new Set();
      sol.rows.forEach((rw, r) => {
        assert.deepEqual(S.scoreGuess(rw.word, ans), p.grid[r], `${p.id} row ${r + 1} ${rw.word} vs ${ans}`);
        if (!rw.duplicate) assert.ok(!seen.has(rw.word));
        seen.add(rw.word);
      });
      assert.equal(sol.rows[5].word, ans);
    }
  }
  assert.ok(solvedShapes > 0, 'expected at least one solvable shape');
});

test('repeat mode: rows with the same pattern share a word (checkerboard needs only two words)', () => {
  const checker = presets.find((x) => x.id === 'checker').grid;
  let tested = 0;
  for (const ans of common.slice(0, 400)) {
    const index = S.buildIndex(ans, guesses, common);
    const sol = S.solve(ans, checker, index, { rng: () => 0.3 });
    if (sol.issues.length) continue;
    tested++;
    const w = sol.words;
    assert.equal(w[0], w[2]);
    assert.equal(w[2], w[4]);
    assert.equal(w[1], w[3]);
    assert.notEqual(w[0], w[1]);
    assert.equal(w[5], ans);
    assert.equal(sol.warnings.length, 0);
    w.forEach((word, r) => assert.deepEqual(S.scoreGuess(word, ans), checker[r]));
  }
  assert.ok(tested > 100, `only ${tested} answers could draw the checkerboard`);
});

test('repeat mode widens what the finder accepts; non-repeat needs distinct words', () => {
  const G = S.encodeAll(guesses);
  const frame = presets.find((x) => x.id === 'frame').grid; // rows 2-4 identical
  const rep = S.makeFinder(frame, G, guesses.length, { repeat: true });
  const uniq = S.makeFinder(frame, G, guesses.length, { repeat: false });
  let a = 0;
  let b = 0;
  for (const ans of common.slice(0, 300)) {
    const r = rep.check(ans);
    const u = uniq.check(ans);
    if (u) assert.ok(r, 'distinct-word solutions are also valid with repeats');
    if (r) a++;
    if (u) b++;
  }
  assert.ok(a > b, `repeat ${a} should exceed distinct ${b}`);
});

test('fitGrid always produces a solvable shape for ordinary answers', () => {
  for (const ans of ['crane', 'least', 'stare', 'fjord', 'abide']) {
    const index = S.buildIndex(ans, guesses, common);
    for (const p of presets) {
      const fit = S.fitGrid(p.grid, index);
      const sol = S.solve(ans, fit.grid, index, { rng: () => 0.1 });
      assert.equal(sol.issues.length, 0, `${p.id} fitted for ${ans}: ${JSON.stringify(sol.issues)}`);
      assert.equal(fit.grid[5].every((v) => v === 2), true);
      for (let r = 0; r < 5; r++) assert.equal(fit.grid[r].every((v) => v === 2), false);
    }
  }
});

test('makeFinder agrees with solve', () => {
  const G = S.encodeAll(guesses);
  const p = presets.find((x) => x.id === 'diamond');
  const finder = S.makeFinder(p.grid, G, guesses.length);
  assert.ok(finder);
  for (const ans of common.slice(0, 120)) {
    const index = S.buildIndex(ans, guesses, common);
    const sol = S.solve(ans, p.grid, index);
    assert.equal(finder.check(ans), sol.issues.length === 0, ans);
  }
  const bad = presets.find((x) => x.id === 'heart').grid.map((r) => r.slice());
  bad[0] = [2, 2, 2, 2, 2];
  assert.equal(S.makeFinder(bad, G, guesses.length), null);
});
