/* Background search: which Wordle answers can draw the shape in `grid`? */
importScripts('words.js', 'solver.js');

self.onmessage = (e) => {
  const S = self.Shapedle;
  const { guesses, common } = self.WORDLE_WORDS;
  const finder = S.makeFinder(e.data.grid, S.encodeAll(guesses), guesses.length, { repeat: e.data.repeat !== false });
  const hits = [];
  if (finder) {
    for (let i = 0; i < common.length; i++) {
      if (finder.check(common[i])) hits.push(common[i]);
      if (i % 60 === 59) self.postMessage({ type: 'progress', done: i + 1, hits: hits.length });
    }
  }
  self.postMessage({ type: 'done', words: hits });
};
