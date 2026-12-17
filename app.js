(function () {
  'use strict';

  const S = window.Shapedle;
  const { guesses, common } = window.WORDLE_WORDS;
  const PRESETS = window.SHAPEDLE_PRESETS;
  const ROWS = S.ROWS;
  const COLS = S.COLS;
  const NAMES = ['gray', 'yellow', 'green'];

  // Today's word comes from the NYT puzzle endpoint. If the browser blocks it (CORS),
  // we try these public proxies, and finally fall back to typing the word by hand.
  const TODAY_URL = (iso) => `https://www.nytimes.com/svc/wordle/v2/${iso}.json`;
  const PROXIES = [
    (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
    (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  ];

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => [...(root || document).querySelectorAll(sel)];

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids) if (c != null) n.append(c);
    return n;
  }

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* private mode */ } },
  };
  const parseJSON = (s) => { try { return JSON.parse(s); } catch (_) { return null; } };
  const pad2 = (n) => String(n).padStart(2, '0');
  const localISO = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const plural = (n, word, many) => `${n} ${n === 1 ? word : many || word + 's'}`;
  const emptyGrid = () => Array.from({ length: ROWS }, () => Array(COLS).fill(-1));

  const state = {
    answer: '',
    source: '',
    index: null,
    grid: emptyGrid(),
    presetId: null,
    picks: {},
    pinned: {},
    solution: null,
    brush: 0,
    mirror: false,
    autoFit: store.get('shapedle.autofit') !== '0',
    repeat: store.get('shapedle.repeat') !== '0',
    revealed: true,
    feas: {},
    expanded: new Set(),
  };

  const dom = {
    board: $('#board'),
    answer: $('#answer'),
    wordPanel: $('.word-panel'),
    wordStatus: $('#word-status'),
    reveal: $('#btn-reveal'),
    today: $('#btn-today'),
    presets: $('#presets'),
    status: $('#status'),
    finder: $('#finder'),
    results: $('#results'),
    toast: $('#toast'),
    help: $('#help'),
  };

  /* ---------- toast ---------- */
  let toastTimer = 0;
  function toast(msg) {
    dom.toast.textContent = msg;
    dom.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => dom.toast.classList.remove('show'), 2400);
  }

  /* ---------- board ---------- */
  const tiles = [];
  const rowEls = [];
  for (let r = 0; r < ROWS; r++) {
    const row = el('div', { class: 'board-row', role: 'row' });
    tiles[r] = [];
    for (let c = 0; c < COLS; c++) {
      const t = el('button', { class: 'tile', type: 'button', role: 'gridcell', 'data-r': r, 'data-c': c });
      tiles[r][c] = t;
      row.append(t);
    }
    rowEls.push(row);
    dom.board.append(row);
  }

  function renderBoard() {
    const sol = state.solution;
    const badRows = new Set(sol ? sol.issues.map((i) => i.row) : []);
    for (let r = 0; r < ROWS; r++) {
      const word = sol && sol.rows[r].word;
      for (let c = 0; c < COLS; c++) {
        const v = state.grid[r][c];
        const t = tiles[r][c];
        const letter = word ? word[c].toUpperCase() : '';
        t.dataset.state = v < 0 ? 'empty' : NAMES[v];
        if (t.textContent !== letter) t.textContent = letter;
        t.setAttribute('aria-label', `Row ${r + 1}, column ${c + 1}: ${v < 0 ? 'empty' : NAMES[v]}${letter ? `, letter ${letter}` : ''}`);
      }
      rowEls[r].classList.toggle('bad', badRows.has(r));
    }
  }

  /* ---------- painting ---------- */
  let stroke = null;

  function setCell(r, c, v) {
    if (state.grid[r][c] === v) return;
    state.grid[r][c] = v;
    const t = tiles[r][c];
    t.classList.remove('pop');
    void t.offsetWidth;
    t.classList.add('pop');
  }

  function paint(r, c, v) {
    setCell(r, c, v);
    if (state.mirror) setCell(r, COLS - 1 - c, v);
    state.presetId = null;
    scheduleUpdate();
  }

  const tileAt = (e) => {
    const n = document.elementFromPoint(e.clientX, e.clientY);
    return n && n.closest ? n.closest('.tile') : null;
  };

  dom.board.addEventListener('pointerdown', (e) => {
    const t = e.target.closest('.tile');
    if (!t) return;
    e.preventDefault();
    const r = +t.dataset.r;
    const c = +t.dataset.c;
    const cur = state.grid[r][c];
    stroke = { mode: state.brush === -1 || cur === state.brush ? -1 : state.brush, last: r * COLS + c };
    try { dom.board.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    paint(r, c, stroke.mode);
  });
  dom.board.addEventListener('pointermove', (e) => {
    if (!stroke) return;
    const t = tileAt(e);
    if (!t) return;
    const r = +t.dataset.r;
    const c = +t.dataset.c;
    if (r * COLS + c === stroke.last) return;
    stroke.last = r * COLS + c;
    paint(r, c, stroke.mode);
  });
  const endStroke = () => { stroke = null; };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((n) => dom.board.addEventListener(n, endStroke));

  // Keyboard activation (Enter/Space on a focused tile) arrives as a click with detail 0.
  dom.board.addEventListener('click', (e) => {
    if (e.detail !== 0) return;
    const t = e.target.closest('.tile');
    if (!t) return;
    const r = +t.dataset.r;
    const c = +t.dataset.c;
    paint(r, c, state.brush === -1 || state.grid[r][c] === state.brush ? -1 : state.brush);
  });

  /* ---------- brushes / tools ---------- */
  function setBrush(v) {
    state.brush = v;
    $$('.brush').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.brush === v)));
  }
  $$('.brush').forEach((b) => b.addEventListener('click', () => setBrush(+b.dataset.brush)));

  $('#btn-mirror').addEventListener('click', (e) => {
    state.mirror = !state.mirror;
    e.currentTarget.setAttribute('aria-pressed', String(state.mirror));
  });
  const repeatBtn = $('#btn-repeat');
  repeatBtn.setAttribute('aria-pressed', String(state.repeat));
  repeatBtn.addEventListener('click', () => {
    state.repeat = !state.repeat;
    store.set('shapedle.repeat', state.repeat ? '1' : '0');
    repeatBtn.setAttribute('aria-pressed', String(state.repeat));
    state.picks = {};
    state.pinned = {};
    update();
    toast(state.repeat ? 'Rows with the same pattern can reuse a word' : 'Using different words where possible');
  });
  $('#btn-clear').addEventListener('click', () => {
    state.grid = emptyGrid();
    state.presetId = null;
    state.picks = {};
    state.pinned = {};
    update();
  });
  $('#btn-shuffle').addEventListener('click', () => {
    if (!state.index) return toast('Enter the answer word first');
    state.picks = {};
    state.pinned = {};
    update();
  });

  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, dialog') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key >= '1' && e.key <= '3') setBrush(+e.key - 1);
    else if (e.key === '4') setBrush(-1);
    else if (e.key.toLowerCase() === 'm') $('#btn-mirror').click();
  });

  /* ---------- answer word ---------- */
  function applyReveal() {
    const hide = !state.revealed && state.answer.length === 5;
    dom.wordPanel.classList.toggle('masked', hide);
    dom.reveal.textContent = hide ? 'Show' : 'Hide';
    dom.reveal.setAttribute('aria-pressed', String(hide));
  }
  dom.reveal.addEventListener('click', () => {
    state.revealed = !state.revealed;
    applyReveal();
  });

  function renderWordStatus(note, warn) {
    const w = state.answer;
    let msg = '';
    if (note) msg = note;
    else if (!w) msg = 'Type the 5-letter answer, or tap Today’s word.';
    else if (w.length < 5) msg = `${plural(5 - w.length, 'more letter')} to go.`;
    else if (state.source === 'today') msg = `Today’s Wordle · ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
    else if (!guesses.includes(w)) msg = 'Not in the Wordle word list, but it still works as an answer.';
    else msg = 'Custom answer word.';
    dom.wordStatus.textContent = msg;
    dom.wordStatus.classList.toggle('warn', !!warn);
  }

  // When the answer changes, a preset shape is refitted from its original design.
  function syncPresetGrid() {
    if (!state.presetId) return;
    const p = PRESETS.find((x) => x.id === state.presetId);
    if (!p) return;
    state.grid = p.grid.map((r) => r.slice());
    if (state.autoFit && state.index) state.grid = S.fitGrid(state.grid, state.index).grid;
  }

  function setAnswer(raw, source) {
    const w = String(raw || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 5);
    state.answer = w;
    state.source = source || 'manual';
    if (dom.answer.value.toLowerCase() !== w) dom.answer.value = w.toUpperCase();
    state.index = w.length === 5 ? S.buildIndex(w, guesses, common) : null;
    state.feas = {};
    if (state.index) PRESETS.forEach((p) => { state.feas[p.id] = { off: S.fitGrid(p.grid, state.index).changed }; });
    state.picks = {};
    state.pinned = {};
    syncPresetGrid();
    applyReveal();
    renderWordStatus();
    renderPresets();
    update();
  }

  function rememberManual() {
    if (state.answer.length === 5) store.set('shapedle.manual', JSON.stringify({ date: localISO(), word: state.answer }));
  }

  dom.answer.addEventListener('input', () => {
    state.revealed = true;
    setAnswer(dom.answer.value, 'manual');
    rememberManual();
  });

  async function getTodayWord() {
    const url = TODAY_URL(localISO());
    for (const u of [url, ...PROXIES.map((p) => p(url))]) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      try {
        const res = await fetch(u, { signal: ctrl.signal, cache: 'no-store' });
        if (!res.ok) continue;
        const data = await res.json();
        const w = String(data.solution || '').toLowerCase();
        if (/^[a-z]{5}$/.test(w)) return w;
      } catch (_) { /* try the next route */ } finally { clearTimeout(timer); }
    }
    throw new Error('Wordle API unavailable');
  }

  async function fetchToday(silent) {
    dom.today.disabled = true;
    renderWordStatus('Fetching today’s word…');
    try {
      const w = await getTodayWord();
      if (silent && state.answer.length === 5) { renderWordStatus(); return; } // the user already typed one
      store.set('shapedle.today', JSON.stringify({ date: localISO(), word: w }));
      store.set('shapedle.manual', '');
      state.revealed = false; // keep today's answer spoiler-safe until you tap Show
      setAnswer(w, 'today');
      if (!silent) toast('Got today’s word');
    } catch (_) {
      if (state.answer.length === 5) renderWordStatus();
      else renderWordStatus('Couldn’t reach the Wordle API. Type the word instead.', true);
      if (!silent) dom.answer.focus();
    } finally {
      dom.today.disabled = false;
    }
  }
  dom.today.addEventListener('click', () => fetchToday(false));

  /* ---------- presets ---------- */
  function applyPreset(p) {
    state.presetId = p.id;
    state.picks = {};
    state.pinned = {};
    state.grid = p.grid.map((r) => r.slice());
    if (state.autoFit && state.index) {
      const f = S.fitGrid(state.grid, state.index);
      state.grid = f.grid;
      if (f.changed) toast(`Adjusted ${plural(f.changed, 'tile')} so this word can draw it`);
    }
    update();
  }

  function miniGrid(grid) {
    const m = el('span', { class: 'mini', 'aria-hidden': 'true' });
    grid.forEach((row) => row.forEach((v) => m.append(el('i', { 'data-s': v < 0 ? 'e' : v }))));
    return m;
  }

  function renderPresets() {
    dom.presets.textContent = '';
    const items = PRESETS.map((p, i) => ({ p, i, f: state.feas[p.id] }));
    if (state.index) items.sort((a, b) => a.f.off - b.f.off || a.i - b.i);
    items.forEach(({ p, f }, idx) => {
      const badge = !f ? '' : f.off === 0 ? 'Exact fit' : `${plural(f.off, 'tile')} off`;
      dom.presets.append(
        el('button', { class: 'preset' + (idx >= COLLAPSED_SHAPES ? ' extra' : ''), type: 'button', onclick: () => applyPreset(p) },
          miniGrid(p.grid),
          el('span', { class: 'preset-name', text: p.name }),
          el('span', { class: 'badge' + (f && f.off === 0 ? ' ok' : ''), text: badge })));
    });
    renderMoreShapes();
  }

  // On wide screens the shape list shows two rows until expanded (phones scroll sideways instead).
  const COLLAPSED_SHAPES = 8;
  const moreBtn = $('#btn-more-shapes');
  function renderMoreShapes() {
    const collapsed = dom.presets.classList.contains('collapsed');
    moreBtn.textContent = collapsed ? `Show all ${PRESETS.length} shapes` : 'Show fewer shapes';
    moreBtn.setAttribute('aria-expanded', String(!collapsed));
  }
  moreBtn.addEventListener('click', () => {
    dom.presets.classList.toggle('collapsed');
    renderMoreShapes();
  });

  $('#btn-surprise').addEventListener('click', () => {
    let pool = PRESETS;
    if (state.index) {
      const exact = PRESETS.filter((p) => state.feas[p.id].off === 0);
      if (exact.length) pool = exact;
    }
    applyPreset(pool[Math.floor(Math.random() * pool.length)]);
  });

  const autofitBtn = $('#btn-autofit');
  autofitBtn.setAttribute('aria-pressed', String(state.autoFit));
  autofitBtn.addEventListener('click', () => {
    state.autoFit = !state.autoFit;
    store.set('shapedle.autofit', state.autoFit ? '1' : '0');
    autofitBtn.setAttribute('aria-pressed', String(state.autoFit));
    syncPresetGrid();
    update();
  });

  /* ---------- solving + rendering ---------- */
  function solveNow() {
    if (!state.index) {
      state.solution = null;
      return;
    }
    state.solution = S.solve(state.answer, state.grid, state.index, { keep: state.picks, pinned: state.pinned, repeat: state.repeat });
    state.picks = {};
    const stillPinned = {};
    state.solution.rows.forEach((rw) => {
      if (!rw.word) return;
      state.picks[rw.row] = rw.word;
      if (state.pinned[rw.row] === rw.word) stillPinned[rw.row] = rw.word;
    });
    state.pinned = stillPinned;
  }

  let raf = 0;
  function scheduleUpdate() {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; update(); });
  }

  function update() {
    solveNow();
    renderBoard();
    renderStatus();
    renderResults();
    syncHash();
  }

  function fitNow() {
    const f = S.fitGrid(state.grid, state.index);
    state.grid = f.grid;
    update();
    toast(f.changed ? `Adjusted ${plural(f.changed, 'tile')}` : 'Nothing to adjust');
  }

  function renderStatus() {
    const box = dom.status;
    box.textContent = '';
    box.className = 'status';
    const painted = state.grid.some((r) => r.some((v) => v >= 0));
    const sol = state.solution;
    if (!painted) {
      box.textContent = 'Pick a shape or paint tiles on the board to start.';
      return;
    }
    if (!sol) {
      box.textContent = 'Enter the 5-letter answer (or tap Today’s word) to find real guesses. Or tap Find words to see which answers can draw this shape.';
      return;
    }
    if (sol.issues.length) {
      box.classList.add('warn');
      const msgs = [...new Set(sol.issues.map((i) => i.message))];
      const ul = el('ul');
      msgs.slice(0, 4).forEach((m) => ul.append(el('li', { text: m })));
      if (msgs.length > 4) ul.append(el('li', { text: `…and ${msgs.length - 4} more.` }));
      box.append(ul);
      if (sol.issues.some((i) => i.code === 'no-word' || i.code === 'early-win')) {
        box.append(el('button', { class: 'btn', type: 'button', text: 'Fit to this word', onclick: fitNow }));
      }
      return;
    }
    box.classList.add('good');
    box.append(el('span', { text: `Solved: ${plural(sol.rows.filter((r) => r.word).length, 'guess', 'guesses')} draw this shape.` }));
    if (sol.warnings.length) box.append(el('div', { class: 'hint', text: sol.warnings.map((w) => w.message).join(' ') }));
  }

  function wordChip(w, selected, onclick) {
    return el('button', { class: 'wordchip' + (selected ? ' sel' : ''), type: 'button', text: w, onclick });
  }

  function renderResults() {
    const ol = dom.results;
    ol.textContent = '';
    const sol = state.solution;
    const note = (t) => ol.append(el('li', { class: 'empty-note', text: t }));
    if (!sol) {
      note(state.grid.some((r) => r.some((v) => v >= 0))
        ? 'Enter the answer word to see real guesses for each row.'
        : 'Draw a shape to get started.');
      return;
    }
    let shown = 0;
    sol.rows.forEach((rw) => {
      if (rw.state === 'empty') return;
      shown++;
      const n = rw.candidates.length;
      let count;
      if (rw.state === 'partial') count = 'incomplete';
      else if (rw.key === S.ALL_GREEN) count = rw.row === ROWS - 1 ? 'the answer' : 'not allowed';
      else count = n === 0 ? 'no word fits' : plural(n, 'option');
      const bad = rw.state === 'partial' || (rw.state === 'full' && n === 0);
      const mini = el('span', { class: 'mini row', 'aria-hidden': 'true' });
      rw.pattern.forEach((v) => mini.append(el('i', { 'data-s': v < 0 ? 'e' : v })));
      const li = el('li', { class: 'res' + (bad ? ' bad' : '') },
        el('div', { class: 'res-head' },
          el('span', { class: 'res-num', text: String(rw.row + 1) }),
          mini,
          el('strong', { class: 'res-word', text: rw.word ? rw.word.toUpperCase() : '–––––' }),
          el('span', { class: 'res-count', text: count })));
      if (n > 1) {
        const expanded = state.expanded.has(rw.row);
        const limit = expanded ? 300 : 12;
        const wrap = el('div', { class: 'wordchips' });
        rw.candidates.slice(0, limit).forEach((w) => wrap.append(wordChip(w, w === rw.word, () => {
          state.pinned[rw.row] = w;
          update();
        })));
        if (n > limit) {
          wrap.append(el('button', { class: 'wordchip more', type: 'button', text: `+${n - limit} more`, onclick: () => { state.expanded.add(rw.row); renderResults(); } }));
        } else if (expanded && n > 12) {
          wrap.append(el('button', { class: 'wordchip more', type: 'button', text: 'Show fewer', onclick: () => { state.expanded.delete(rw.row); renderResults(); } }));
        }
        li.append(wrap);
      }
      ol.append(li);
    });
    if (!shown) note('Draw a shape to get started.');
  }

  /* ---------- finder: which answers can draw this exact shape? ---------- */
  let finderJob = null;

  function cancelFinder() {
    if (!finderJob) return;
    finderJob.cancelled = true;
    if (finderJob.worker) finderJob.worker.terminate();
    finderJob = null;
  }

  function runFinder() {
    const painted = state.grid.some((r) => r.some((v) => v >= 0));
    if (!painted) return toast('Pick or draw a shape first');
    const issues = S.validate(state.grid);
    if (issues.length) return toast(issues[0].message);
    cancelFinder();

    const job = { cancelled: false, worker: null };
    finderJob = job;
    const prog = el('progress', { max: common.length, value: 0 });
    const info = el('p', { class: 'hint', text: 'Searching the Wordle answers…' });
    const chips = el('div', { class: 'wordchips' });
    dom.finder.hidden = false;
    dom.finder.textContent = '';
    dom.finder.append(el('h2', { text: 'Words that can draw this shape' }), prog, info, chips);

    const onProgress = (done, hits) => {
      if (job.cancelled) return;
      prog.value = done;
      info.textContent = `Checked ${done} of ${common.length} answers · ${hits} found`;
    };
    const onDone = (words) => {
      if (job.cancelled) return;
      finderJob = null;
      prog.remove();
      info.textContent = words.length
        ? `${plural(words.length, 'Wordle answer')} can draw this exact shape. Tap one to use it.`
        : 'No Wordle answer can draw this exact shape. Change a few tiles, or pick a word and use Fit to this word.';
      words.slice(0, 120).forEach((w) => chips.append(wordChip(w, w === state.answer, () => {
        state.revealed = true;
        setAnswer(w, 'manual');
        rememberManual();
        toast(`Answer set to ${w.toUpperCase()}`);
      })));
      if (words.length > 120) chips.append(el('span', { class: 'hint', text: `+${words.length - 120} more` }));
    };

    const grid = state.grid.map((r) => r.slice());
    const repeat = state.repeat;
    const fallback = () => {
      if (job.cancelled) return;
      const finder = S.makeFinder(grid, S.encodeAll(guesses), guesses.length, { repeat });
      const hits = [];
      let i = 0;
      (function step() {
        if (job.cancelled) return;
        const end = Math.min(i + 25, common.length);
        for (; i < end; i++) if (finder.check(common[i])) hits.push(common[i]);
        onProgress(i, hits.length);
        if (i < common.length) setTimeout(step, 0);
        else onDone(hits);
      })();
    };

    try {
      const worker = new Worker('worker.js');
      job.worker = worker;
      worker.onmessage = (e) => {
        if (e.data.type === 'progress') onProgress(e.data.done, e.data.hits);
        else { worker.terminate(); onDone(e.data.words); }
      };
      worker.onerror = () => { worker.terminate(); job.worker = null; fallback(); };
      worker.postMessage({ grid, repeat });
    } catch (_) {
      fallback();
    }
  }
  $('#btn-find').addEventListener('click', runFinder);

  /* ---------- sharing ---------- */
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const ta = el('textarea', { 'aria-hidden': 'true' });
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;top:0';
      document.body.append(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_e) { /* ignore */ }
      ta.remove();
      return ok;
    }
  }

  const hasShape = () => state.grid.some((r) => r.some((v) => v >= 0));

  $('#btn-copy-emoji').addEventListener('click', async () => {
    if (!hasShape()) return toast('Nothing to copy yet');
    const date = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    toast((await copyText(`Shapedle ${date}\n\n${S.toEmoji(state.grid)}`)) ? 'Emoji copied' : 'Couldn’t copy');
  });

  $('#btn-copy-words').addEventListener('click', async () => {
    const sol = state.solution;
    if (!sol || !sol.words.some(Boolean)) return toast('No words to copy yet');
    toast((await copyText(sol.words.filter(Boolean).map((w) => w.toUpperCase()).join('\n'))) ? 'Words copied (spoiler: includes the answer)' : 'Couldn’t copy');
  });

  const encodeGrid = (g) => g.map((r) => r.map((v) => (v < 0 ? '-' : String(v))).join('')).join('');
  function decodeGrid(s) {
    if (!/^[-012]{30}$/.test(s)) return null;
    return Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLS }, (_, c) => {
      const ch = s[r * COLS + c];
      return ch === '-' ? -1 : Number(ch);
    }));
  }

  function syncHash() {
    try {
      const h = hasShape() ? `#s=${encodeGrid(state.grid)}` : '';
      history.replaceState(null, '', location.pathname + location.search + h);
    } catch (_) { /* file:// or sandboxed */ }
  }

  $('#btn-link').addEventListener('click', async () => {
    if (!hasShape()) return toast('Draw a shape first');
    const url = `${location.origin}${location.pathname}#s=${encodeGrid(state.grid)}`;
    toast((await copyText(url)) ? 'Link copied (shape only, no answer)' : 'Couldn’t copy');
  });

  $('#btn-png').addEventListener('click', () => {
    if (!hasShape()) return toast('Draw a shape first');
    const css = getComputedStyle(document.documentElement);
    const col = [css.getPropertyValue('--absent').trim(), css.getPropertyValue('--present').trim(), css.getPropertyValue('--correct').trim()];
    const rows = state.grid.filter((r) => r.some((v) => v >= 0));
    const cell = 96;
    const gap = 10;
    const padX = 48;
    const top = 100;
    const bottom = 64;
    const w = padX * 2 + COLS * cell + (COLS - 1) * gap;
    const h = top + rows.length * cell + (rows.length - 1) * gap + bottom;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d');
    g.fillStyle = '#121213';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#ffffff';
    g.textAlign = 'center';
    g.font = '800 40px "Helvetica Neue", Arial, sans-serif';
    g.fillText('SHAPEDLE', w / 2, 62);
    rows.forEach((row, r) => row.forEach((v, c) => {
      const x = padX + c * (cell + gap);
      const y = top + r * (cell + gap);
      g.beginPath();
      if (g.roundRect) g.roundRect(x, y, cell, cell, 8);
      else g.rect(x, y, cell, cell);
      if (v < 0) {
        g.strokeStyle = '#3a3a3c';
        g.lineWidth = 3;
        g.stroke();
      } else {
        g.fillStyle = col[v];
        g.fill();
      }
    }));
    g.fillStyle = '#818384';
    g.font = '600 22px "Helvetica Neue", Arial, sans-serif';
    g.fillText(new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }), w / 2, h - 24);
    canvas.toBlob(async (blob) => {
      if (!blob) return toast('Couldn’t make the image');
      const file = new File([blob], 'shapedle.png', { type: 'image/png' });
      try {
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file] });
          return;
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: 'shapedle.png' });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }, 'image/png');
  });

  /* ---------- header buttons ---------- */
  $('#btn-help').addEventListener('click', () => {
    if (dom.help.showModal) dom.help.showModal();
    else dom.help.setAttribute('open', '');
  });

  const contrastBtn = $('#btn-contrast');
  function applyContrast(on) {
    document.documentElement.classList.toggle('contrast', on);
    contrastBtn.setAttribute('aria-pressed', String(on));
  }
  contrastBtn.addEventListener('click', () => {
    const on = !document.documentElement.classList.contains('contrast');
    applyContrast(on);
    store.set('shapedle.contrast', on ? '1' : '0');
  });

  /* ---------- start ---------- */
  applyContrast(store.get('shapedle.contrast') === '1');
  const fromHash = decodeGrid((location.hash.match(/s=([-012]{30})/) || [])[1] || '');
  if (fromHash) state.grid = fromHash;

  renderPresets();
  renderWordStatus();
  update();

  const today = localISO();
  const manual = parseJSON(store.get('shapedle.manual'));
  const cached = parseJSON(store.get('shapedle.today'));
  if (manual && manual.date === today && /^[a-z]{5}$/.test(manual.word)) {
    setAnswer(manual.word, 'manual');
  } else if (cached && cached.date === today && /^[a-z]{5}$/.test(cached.word)) {
    state.revealed = false;
    setAnswer(cached.word, 'today');
  } else {
    fetchToday(true);
  }
})();
