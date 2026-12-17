# Shapedle

Wordle, but instead of solving the word you **draw a shape** with your guesses.

Pick a shape (heart, star, smiley...) or paint your own on the 6x5 board. Enter the day's Wordle answer and Shapedle searches the Wordle word list for real guesses whose tile colors (gray / yellow / green) draw that shape, one word per row.

## Features

- Dark, Wordle-style UI that works on phones, tablets and desktops (touch drag-painting, keyboard support, high-contrast colors).
- Today's word from the NYT puzzle endpoint, or type any 5-letter word. Today's word is blurred until you tap Show.
- 29 starter shapes (hearts, animals, objects, symbols...), ranked by how well today's word can draw them ("Exact fit" or "N tiles off"). Add your own in `presets.js`.
- **Auto-fit**: nudges a shape's tiles to the closest drawing the word can actually make.
- **Custom shape editor**: brushes, drag to paint, mirror mode.
- **Find words**: searches every Wordle answer for the ones that can draw your exact shape (runs in a Web Worker).
- Tap any word in a row to swap it, or shuffle for a new set.
- Copy as emoji, save as PNG, copy the words, or copy a link to the shape (the link contains the shape only, never the answer).

## Rules

- Only **row 6** may be all green. An all-green row means the answer was found, so it ends the game; row 6 is the answer itself.
- Rows are played top to bottom, so empty rows can only be at the bottom.
- The same word can be used on several rows. Rows with the same pattern share a word by default, so a checkerboard only needs two words. Turn **Repeat words** off to prefer different words.

## Run it

No build step. Serve the folder with any static server:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Deploy to GitHub Pages: repo Settings > Pages > deploy from branch `main`, folder `/ (root)`.

## Tests

```sh
node --test tests/solver.test.mjs
```

## Notes on today's word

The page requests `https://www.nytimes.com/svc/wordle/v2/YYYY-MM-DD.json`. This is an unofficial endpoint, and browsers may block it with CORS. If so, `app.js` tries two public CORS proxies (see `PROXIES`) and finally falls back to manual entry. If you want a reliable setup, host a tiny proxy of your own and point `TODAY_URL` at it.

## Files

| File | Purpose |
| --- | --- |
| `solver.js` | Scoring, word index, row solver, fitting and shape-finder (pure functions, also used by the tests) |
| `words.js` | Wordle guess list and original answer list |
| `presets.js` | Starter shapes |
| `app.js`, `index.html`, `styles.css` | The page |
| `worker.js` | Background "Find words" search |
