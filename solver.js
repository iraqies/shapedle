/* Shapedle solver: pure functions, shared by the page, the worker and the tests.
 *
 * A "grid" is 6 rows x 5 columns of tile states:
 *   -1 = unplayed, 0 = gray (absent), 1 = yellow (present), 2 = green (correct)
 * A pattern is one row; it maps to a base-3 key 0..242 (242 = all green).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Shapedle = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ROWS = 6;
  const COLS = 5;
  const ALL_GREEN = 242; // 2*(81+27+9+3+1)
  const NUM_KEYS = 243;
  const EMPTY = Object.freeze([]);

  function keyOf(pattern) {
    let k = 0;
    for (let i = 0; i < COLS; i++) k = k * 3 + pattern[i];
    return k;
  }

  function patternOf(key) {
    const p = new Array(COLS);
    for (let i = COLS - 1; i >= 0; i--) {
      p[i] = key % 3;
      key = Math.floor(key / 3);
    }
    return p;
  }

  /** Reference Wordle scoring (handles repeated letters). Returns [0|1|2 x5]. */
  function scoreGuess(guess, answer) {
    const res = [0, 0, 0, 0, 0];
    const left = {};
    for (let i = 0; i < COLS; i++) {
      if (guess[i] === answer[i]) res[i] = 2;
      else left[answer[i]] = (left[answer[i]] || 0) + 1;
    }
    for (let i = 0; i < COLS; i++) {
      if (res[i] === 2) continue;
      const c = guess[i];
      if (left[c] > 0) {
        res[i] = 1;
        left[c]--;
      }
    }
    return res;
  }

  // Fast allocation-free scoring on letter codes (a=0 .. z=25); same result as scoreGuess.
  const _cnt = new Int8Array(26);
  const _res = new Uint8Array(5);

  function encode(word) {
    const a = new Uint8Array(5);
    for (let i = 0; i < 5; i++) a[i] = word.charCodeAt(i) - 97;
    return a;
  }

  function encodeAll(words) {
    const G = new Uint8Array(words.length * 5);
    for (let w = 0; w < words.length; w++) {
      const s = words[w];
      for (let i = 0; i < 5; i++) G[w * 5 + i] = s.charCodeAt(i) - 97;
    }
    return G;
  }

  function scoreKey(G, off, a) {
    for (let i = 0; i < 5; i++) {
      if (G[off + i] === a[i]) _res[i] = 2;
      else {
        _res[i] = 0;
        _cnt[a[i]]++;
      }
    }
    for (let i = 0; i < 5; i++) {
      if (_res[i] === 0) {
        const g = G[off + i];
        if (_cnt[g] > 0) {
          _res[i] = 1;
          _cnt[g]--;
        }
      }
    }
    for (let i = 0; i < 5; i++) _cnt[a[i]] = 0;
    return (((_res[0] * 3 + _res[1]) * 3 + _res[2]) * 3 + _res[3]) * 3 + _res[4];
  }

  /** Index every guess by the pattern it produces against `answer`. */
  function buildIndex(answer, guesses, common) {
    const commonSet = common instanceof Set ? common : new Set(common || []);
    const a = encode(answer);
    const G = encodeAll(guesses);
    const map = new Map();
    for (let i = 0; i < guesses.length; i++) {
      const k = scoreKey(G, i * 5, a);
      let list = map.get(k);
      if (!list) map.set(k, (list = []));
      list.push(guesses[i]);
    }
    for (const list of map.values()) {
      list.sort((x, y) => (commonSet.has(y) - commonSet.has(x)) || (x < y ? -1 : x > y ? 1 : 0));
    }
    return { map, common: commonSet, get: (k) => map.get(k) || EMPTY };
  }

  function rowState(cells) {
    let painted = 0;
    for (let i = 0; i < COLS; i++) if (cells[i] >= 0) painted++;
    return painted === 0 ? 'empty' : painted === COLS ? 'full' : 'partial';
  }

  /** Shape-only rules (independent of the answer word). */
  function validate(grid) {
    const issues = [];
    let seenEmpty = false;
    grid.forEach((cells, r) => {
      const st = rowState(cells);
      if (st === 'partial') {
        issues.push({ row: r, code: 'partial', message: `Row ${r + 1} is only partly filled. Fill every tile or clear the row.` });
      }
      if (st === 'empty') seenEmpty = true;
      else if (seenEmpty) {
        issues.push({ row: r, code: 'gap', message: `Row ${r + 1} comes after an empty row. Guesses are played in order, so fill from the top.` });
      }
      if (st === 'full' && r < ROWS - 1 && cells.every((v) => v === 2)) {
        issues.push({ row: r, code: 'early-win', message: `Row ${r + 1} is all green, which would end the game early. Only row 6 can be all green.` });
      }
    });
    return issues;
  }

  /**
   * Pick a real word for every row.
   * opts.pinned: {row: word} chosen by the user (honoured first)
   * opts.keep:   {row: word} previous picks (kept if still valid, so painting doesn't reshuffle)
   * opts.rng:    random function
   */
  function solve(answer, grid, index, opts) {
    opts = opts || {};
    const rng = opts.rng || Math.random;
    const pinned = opts.pinned || {};
    const keep = opts.keep || {};
    const repeat = opts.repeat !== false; // default: the same word may be used on several rows
    const issues = validate(grid);
    const warnings = [];

    const rows = grid.map((cells, r) => {
      const state = rowState(cells);
      const rw = { row: r, state, pattern: cells.slice(), key: -1, candidates: EMPTY, word: null, duplicate: false };
      if (state !== 'full') return rw;
      rw.key = keyOf(cells);
      if (rw.key === ALL_GREEN) rw.candidates = r === ROWS - 1 ? [answer] : EMPTY;
      else rw.candidates = index.get(rw.key);
      return rw;
    });

    const todo = rows
      .filter((rw) => rw.candidates.length)
      .sort((a, b) => a.candidates.length - b.candidates.length || a.row - b.row);
    const used = new Set();

    for (const rw of todo) {
      const w = pinned[rw.row];
      if (w && rw.candidates.includes(w) && !used.has(w)) {
        rw.word = w;
        used.add(w);
      }
    }
    for (const rw of todo) {
      if (rw.word) continue;
      const w = keep[rw.row];
      if (w && rw.candidates.includes(w) && !used.has(w)) {
        rw.word = w;
        used.add(w);
      }
    }
    for (const rw of todo) {
      if (rw.word) continue;
      if (repeat) {
        // identical patterns reuse one word, so a checkerboard only needs two words
        const mate = todo.find((o) => o !== rw && o.key === rw.key && o.word);
        if (mate) {
          rw.word = mate.word;
          continue;
        }
      }
      let pool = rw.candidates.filter((w) => !used.has(w));
      if (!pool.length) {
        pool = rw.candidates;
        rw.duplicate = true;
      }
      const common = pool.filter((w) => index.common.has(w));
      const from = common.length ? common : pool;
      rw.word = from[Math.floor(rng() * from.length)];
      used.add(rw.word);
    }

    rows.forEach((rw) => {
      if (rw.state === 'full' && !rw.candidates.length && !issues.some((i) => i.row === rw.row && i.code === 'early-win')) {
        issues.push({ row: rw.row, code: 'no-word', message: `No Wordle word makes row ${rw.row + 1}'s pattern with this answer.` });
      }
      if (rw.duplicate) {
        warnings.push({ row: rw.row, code: 'duplicate', message: `Row ${rw.row + 1} had to reuse a word because only one word fits.` });
      }
    });

    const played = rows.some((rw) => rw.state !== 'empty');
    return { ok: played && issues.length === 0, rows, issues, warnings, words: rows.map((rw) => rw.word) };
  }

  function cellCost(a, b) {
    if (a === b) return 0;
    if (a === 0 || b === 0) return 2; // ink vs no ink changes the silhouette
    return 1; // yellow <-> green keeps the silhouette
  }

  /** Nudge each unreachable row to the closest pattern this answer can actually make. */
  function fitGrid(grid, index) {
    const keys = [...index.map.keys()].filter((k) => k !== ALL_GREEN);
    const pats = keys.map(patternOf);
    const sizes = keys.map((k) => index.map.get(k).length);
    const out = grid.map((r) => r.slice());
    let changed = 0;
    const rowsChanged = [];
    out.forEach((cells, r) => {
      if (rowState(cells) !== 'full') return;
      const k = keyOf(cells);
      if (k === ALL_GREEN && r === ROWS - 1) return;
      if (k !== ALL_GREEN && index.map.has(k)) return;
      let best = -1;
      let bestCost = Infinity;
      let bestSize = -1;
      for (let i = 0; i < keys.length; i++) {
        let c = 0;
        for (let j = 0; j < COLS; j++) c += cellCost(cells[j], pats[i][j]);
        if (c < bestCost || (c === bestCost && sizes[i] > bestSize)) {
          best = i;
          bestCost = c;
          bestSize = sizes[i];
        }
      }
      if (best < 0) return;
      for (let j = 0; j < COLS; j++) if (cells[j] !== pats[best][j]) changed++;
      out[r] = pats[best].slice();
      rowsChanged.push(r);
    });
    return { grid: out, changed, rowsChanged };
  }

  /**
   * Fast "can this answer draw this shape?" test for scanning many answers.
   * G is encodeAll(guesses). Returns null if the shape can never work.
   */
  function makeFinder(grid, G, n, opts) {
    const repeat = !opts || opts.repeat !== false; // repeated rows can share a word, so one word per pattern is enough
    if (validate(grid).length) return null;
    const need = new Int16Array(NUM_KEYS);
    let played = 0;
    for (const cells of grid) {
      if (rowState(cells) !== 'full') continue;
      played++;
      const k = keyOf(cells);
      if (k !== ALL_GREEN) need[k] = repeat ? 1 : need[k] + 1;
    }
    if (!played) return null;
    const wanted = [];
    for (let k = 0; k < NUM_KEYS; k++) if (need[k]) wanted.push(k);
    const found = new Int16Array(NUM_KEYS);
    return {
      check(word) {
        if (!wanted.length) return true;
        const a = encode(word);
        found.fill(0);
        let satisfied = 0;
        for (let i = 0; i < n; i++) {
          const k = scoreKey(G, i * 5, a);
          const nd = need[k];
          if (nd && found[k] < nd && ++found[k] === nd && ++satisfied === wanted.length) return true;
        }
        return false;
      },
    };
  }

  function toEmoji(grid, empty) {
    const E = ['⬛', '🟨', '🟩'];
    return grid
      .filter((r) => r.some((v) => v >= 0))
      .map((r) => r.map((v) => (v < 0 ? empty || '⬜' : E[v])).join(''))
      .join('\n');
  }

  return {
    ROWS, COLS, ALL_GREEN, NUM_KEYS,
    keyOf, patternOf, scoreGuess, scoreKey, encode, encodeAll,
    buildIndex, rowState, validate, solve, fitGrid, makeFinder, toEmoji,
  };
});
