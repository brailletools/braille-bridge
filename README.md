# @brailletools/braille-bridge

JavaScript library and CLI for converting Braille Readiness Format (BRF) files to LaTeX,
Markdown, or (via [Pandoc](https://pandoc.org/)) any other format Pandoc can write —
and for building a live-synced braille⟷LaTeX/Markdown editor (see `DualDocument` below).
Supports Nemeth math notation and UEB text via [liblouis](https://github.com/liblouis/liblouis.js).

## Install

```bash
npm install @brailletools/braille-bridge
```

`configure()` (browser-side back-translation, see below) needs `liblouis.EasyApiAsync`
loaded as a global via a `<script>` tag; braille-bridge has no npm dependency for that.

This package depends on [`pandoc-wasm`](https://github.com/pandoc/pandoc-wasm) (~56MB
unpacked) for `convertText()`/`convertToBinaryFormat()`/`convertFromBinaryFormat()` and
for the CLI's non-`latex`/`markdown` `--format` values — that's a one-time install-time
disk cost, not a runtime download cost: in Node it reads its wasm binary straight from
disk, and in a browser bundler it's only fetched over the network the first time one of
those functions is actually called (see [`src/pandoc.js`](./src/pandoc.js)'s doc comment —
a bundler that respects lazy `import()` code-splitting, e.g. Vite, will never fetch it for
a consumer that never calls those functions at all).

### Nemeth only

If you only need Nemeth, import from `@brailletools/braille-bridge/nemeth`:

```js
import { latex_to_nemeth, nemeth_to_latex, ascii2Braille, UnsupportedLatexError } from '@brailletools/braille-bridge/nemeth';

ascii2Braille(latex_to_nemeth('\\frac{a}{b}')); // '⠹⠁⠌⠃⠼'
```

This entry point loads neither pandoc-wasm nor liblouis and needs no `configure()`: the Nemeth
translator is plain JavaScript. It works in plain Node (no Pandoc or liblouis installed) and in any
browser bundler (Vite, webpack, esbuild); bundled and minified it is about 42 kB, 14 kB gzipped. A
test checks that it never imports the rest of the package.

## API

### `configure({ liblouisCapiUrl, liblouisEasyApiUrl, liblouisTablesUrl? })`

Must be called once before `DualDocument.fromBraille()`/`fromMarkdown()` (or any other
translation in this package that doesn't supply its own `translate`/`translateForward`
override). Provides the URLs to the liblouis WebAssembly build. Requires
`liblouis.EasyApiAsync` to already be available as a global — load the vendored
`easy-api.js` via a `<script>` tag before calling `configure()`; braille-bridge doesn't fetch
or inject that script itself (see [Usage in SvelteKit / browser](#usage-in-sveltekit--browser)
below). `liblouisTablesUrl` is only needed for a "no-tables" build (tables loaded on demand
rather than compiled in).

### `whenReady()`

Resolves once `configure()` has finished setting up the liblouis backend (or rejects if
setup failed). Exposed separately for callers that want to gate UI state (e.g. a loading
indicator) on readiness without triggering a load.

### `lex(text, { linesAreParagraphs? })`

The BRF tokenizer — parses braille (ASCII/NABCC) text into the token
tree `DualDocument` and `Element.to_latex()`/`to_markdown()` operate
on. Exposed for callers who want the parsed token tree directly,
without going through `DualDocument`.

**Paragraphs.** By default a paragraph is ended by a
blank line, so a single newline is just a wrapped line — correct for
hard-wrapped BRFs. Pass `{ linesAreParagraphs: true }` for files where
every line is its own paragraph (e.g. one answer per line): the
separator is then a single newline, so no blank lines are needed to
get paragraph breaks in the LaTeX/Markdown. A blank line becomes an
empty paragraph, which keeps the braille text round-tripping exactly.
The chosen separator is stored on the tree
(`tree.paragraphSeparator`).

**ASCII-braille aliases.** `~` and DEL (`0x7f`) are the same cells as
`^` and `_` (like `a–z` alias `A–Z`), and some BRF writers emit them.
`lex()` treats them as `^`/`_` so Nemeth spans and typeform markers
are recognized either way (a 1-for-1 substitution, so offsets are
unchanged; the lexed tree holds the canonical `^`/`_`). Assumes
standard ASCII braille — not verified against NABCC.

Recognizes two families of inline markers:

- **Nemeth math**: `_%...text..._:` marks an inline or multi-line Nemeth math block.
- **UEB typeform indicators** (bold/italic/underline) — the real Unified English Braille
  scheme, not an ad hoc convention. Each typeform has a one-character prefix (bold `^`,
  italic `.`, underline `_`) and a one-character scope suffix:

  | | single symbol | word | passage begin | passage end (terminator) |
  |---|---|---|---|---|
  | Bold | `^2` | `^1` | `^7` | `^'` |
  | Italic | `.2` | `.1` | `.7` | `.'` |
  | Underline | `_2` | `_1` | `_7` | `_'` |

  **Symbol** scope applies to exactly the next character (e.g. `big^2Ddog` bolds only
  the `D`). **Word** scope applies to the next word and needs no closing marker — it
  auto-closes at the next space (e.g. `^1WORD rest` bolds only `WORD`). **Passage**
  scope is an explicit open/close pair that can span any number of words (e.g.
  `^7several bold words^'`); the terminator is placed unspaced immediately after the
  last word. These verified against the actual braille dot patterns (bold = dots-45,
  italic = dots-46, underline = dots-456; symbol = dots-23, word = dot-2, passage-begin
  = dots-2356, terminator = dot-3) — not liblouis's own back-translation, which doesn't
  interpret these as formatting on its own; `lex()` recognizes and strips them itself.

### `fromMarkdown(text, { table?, translateForward?, linesAreParagraphs? })`

The reverse direction: parses Markdown source into the same token tree shape `lex()`
builds from braille, forward-translating recognized prose, emphasis (`**bold**`,
`*italic*`, `[underline]{.underline}`, nested in any combination), math and headings
(`#`, `##`, `###`) into braille-ASCII as it goes. Backslash escapes (`\*`) are resolved.
Unrecognized constructs (tables, level 4+ headings, lists braille can't show, etc.) are never dropped — their
raw source is translated like ordinary prose and the enclosing paragraph is flagged (see
`DualDocument.errors` below). So is a heading that braille's layout can't show (see
[Headings](#headings)), which is written as ordinary text. Used internally by
`DualDocument.fromMarkdown()`. With `linesAreParagraphs`, the derived braille paragraphs are
joined with a single newline (see `lex()`), and soft line wraps inside a Markdown paragraph
become spaces so they can't be mistaken for paragraph breaks.

### Headings

Braille shows headings by layout alone. Following BANA *Braille Formats* (2016), on
40-cell lines:

| Level | Braille | LaTeX | Markdown |
|---|---|---|---|
| 1 | centered, at least 3 blank cells each side, blank lines around it (§4.4) | `\section*{}` | `#` |
| 2 | blocked in cell 5, blank line before, text on the next line (§4.5) | `\subsection*{}` | `##` |
| 3 | blocked in cell 7, after a blank line or a cell-5 heading (§4.6) | `\subsubsection*{}` | `###` |

The same layouts are used for other things, so reading braille is deliberately conservative.
A paragraph is read as holding a heading only if, in addition: the heading lines contain
letters and no math, columns, guide dots or tabs; they don't end like a sentence (nor, for
levels 2 and 3, a colon); a centered heading is at most 3 lines, balanced to within a cell;
a level 2 or 3 heading is at most 2 lines, is followed by text beginning in cell 1 or 3 (one
typed or imported in print with nothing under it yet is still written, but reads as ordinary
text if the braille is loaded again before text is added), and
the line break before that text was not forced by the 40-cell width (otherwise it is a
paragraph with a cell-5 margin). Real headings that fail one of these tests stay ordinary
text; loading never changes the braille. No headings are read or written with
`linesAreParagraphs`. Level mapping assumes three print levels; extra centered levels
(§4.2.1) can't be told apart.

### Lists

Following BANA *Braille Formats* (2016) §8, bulleted lists (primary bullet `_4`, nested
levels two cells further right each, all runovers two cells past the deepest level, §8.5.1)
become `itemize` / `-`, and numbered lists (`#a4`, `#b4`, ..., runovers in cell 3, §8.3.1)
become `enumerate` / `1.` — and back. A paragraph is read as a list only if the list is all of
it (after any headings); a numbered list also needs at least two items, numbered from 1, in one
level. So a single numbered line, numbering from elsewhere, and numbered worksheet questions
separated by blank lines stay ordinary text. Lists without bullets or numbers (and poetry,
which shares their layout) are not read, and no lists are read or written with
`linesAreParagraphs`. In Markdown, as in Pandoc, a list needs a blank line before it; lines
beginning `- ` or `1. ` right after text are part of that text. Editing a list item re-sets only that item; adding or removing numbered
items renumbers the rest. Custom labels, nested numbered lists, mixed kinds and multi-paragraph
items are not supported: pane edits that need them are refused, and imported ones are kept as
text and flagged.

### `wrapLatexDocument(body, { title?, author?, lang?, accessible? })`

Wraps converted LaTeX in a complete, compilable document — the one template shared by the
CLI's `--full-doc` and the web editor's LaTeX download. By default (`accessible: true`) it
requests a **tagged, PDF/UA-2 PDF**:

```latex
\DocumentMetadata{lang=en-US, pdfversion=2.0, pdfstandard=ua-2,
                  tagging=on, tagging-setup={math/setup=mathml-SE}}
\documentclass[fleqn]{article}   % + amsmath, amssymb, hyperref
\hypersetup{pdftitle={…}}
```

`tagging=on` builds the structure tree (screen readers need it, plus the document language and
title, with math exposed as MathML); `pdfstandard=ua-2` alone only *claims* conformance.
`title` defaults to "Untitled document" (PDF/UA requires one; no visible title page is added),
`lang` to `en-US`; both are escaped/validated before being written into the preamble.

- **Needs TeX Live / MiKTeX 2025 or later.** On older distributions `\DocumentMetadata`
  fails — pass `{ accessible: false }` (CLI: `--no-tagging`) for the legacy preamble.
- Checked on TeX Live 2026 with both `pdflatex` and `lualatex`, including Nemeth-derived math.
  Known limitation: under `lualatex` with tagging, a hand-written `\begin{equation}` combined
  with the `fleqn` option fails with a LuaTeX error; `pdflatex` is fine, and everything
  braille-bridge itself emits (`$…$`, `$$…$$`, `\textbf`, `\textit`) works on both.
- This produces the tags; it doesn't *validate* the PDF. Check the result with
  [veraPDF](https://verapdf.org/) or PAC before claiming conformance. The output is flat
  paragraphs and math — tables and other structures aren't emitted.

**Long equations — `longEquations: 'wrap' | 'none'` (default `'wrap'`;
CLI: `--no-break-equations`).** A plain `$$…$$` display never breaks,
so an equation of unknown length can run off the page. By default each
display is therefore rewritten to a paragraph holding
`\noindent$\displaystyle …$`, which TeX breaks after binary operators
and relations on its own. It works with the tagged PDF/UA preamble and
without it, and latex.js (the web editor's HTML preview) parses it.
Inline `$…$`, escaped `\$` and empty `$$ $$` are left alone. Pass
`'none'` (or `false`) to keep `$$…$$`.

`breqn`'s `dmath*` has nicer layout but is deliberately not used: with any `tagging=on` it stops with
`File ended while scanning use of \__math_grab_dollar_delim:w` (both engines; independent of the
MathML setup, `amsmath` and `hyperref`), and latex.js rejects it (`unknown environment: dmath`).

### `ascii2Braille(str)` / `braille2Ascii(str)`

Convert between ASCII Braille notation and Unicode Braille characters.

### `nemeth_to_latex(str)`

Convert a line of Nemeth Braille (ASCII or Unicode) to a LaTeX math string.

Translation is done by a parser written from the [BANA 2022 Nemeth Code](https://brailleauthority.org/sites/default/files/2024-02/Nemeth_2022.pdf)
(`src/nemeth/`). Covered: numerals and numeric subscripts, English/Greek/German letters and
typeforms, simple/complex/hypercomplex/mixed fractions, superscripts and subscripts (including
simultaneous and left scripts), radicals, modified expressions (bars, vectors, hats, ...),
binomials, grouping, function names, and the operator, comparison (with negation), arrow, shape,
set and logic symbols in the code's symbol index.

Nothing is guessed. A cell the parser does not understand appears where it occurs as
`\text{[?56]}` (its dot numbers); other problems, such as a fraction that is never closed, add
`\text{[?]}` after the line. The details are reported with `console.warn`.
`latex_to_nemeth()` turns a `\text{[?56]}` mark back into that cell, so the rest of the expression
can still be edited; it refuses expressions holding any other mark.

### `nemeth_display_lines(str)`

Split a multi-line Nemeth block into display-math chunks. Consecutive rows wrapped in enlarged
brackets or bars become one `bmatrix`/`pmatrix`/`vmatrix`/`Vmatrix` (Nemeth rule 25.8); every other
line is one chunk.

### `latex_to_nemeth(str)`

The reverse of `nemeth_to_latex()`: converts a LaTeX math expression (no surrounding
`$`/`$$` delimiters) to Nemeth Braille (ASCII, uppercase letters). Unlike `nemeth_to_latex()`,
this does **not** tolerate incomplete/unbalanced LaTeX and does **not** fall back to passing
input through unchanged — it throws on invalid input **or on LaTeX it does not support yet**,
so callers can distinguish "no translation available" from "here's a (possibly wrong) result."

It is written from the Nemeth Code's rules: level indicators and baseline returns,
numeric-indicator placement, the English-letter indicator and its exemptions, fraction depth,
mixed numbers, modifiers and limits (`"lim%x $o #0]`), radicals, binomials, typeforms, spacing around
functions/operations/comparisons, matrices, and the line environments (`equation`, `align`,
`aligned`, `gather`, `gathered`, `multline`, `split`, `flalign`, `eqnarray`), which become one
braille line per row with alignment marks and equation numbering dropped. A matrix or line
environment is returned with a leading and trailing newline, so `'_%' + result + '_:'` has the
layout the code prescribes.

#### Supported LaTeX

[docs/supported-latex.md](docs/supported-latex.md) lists every command and environment it converts,
with an example of each, and the common ones (from MathJax's base and AMS packages) that it does
not. That page is generated by asking the translator, and a test fails if it falls out of date.

#### Unsupported input

`latex_to_nemeth()` either returns braille for the whole expression or throws an
`UnsupportedLatexError` (exported from both entry points). It never returns partial or guessed
braille. The error's message starts with `[latex_to_nemeth] Unsupported LaTeX:` and names the
construct, and malformed input (unbalanced braces, a missing argument) throws the same error:

```js
try {
  braille = latex_to_nemeth(tex);
} catch (error) {
  if (!(error instanceof UnsupportedLatexError)) throw error; // a bug, not unsupported input
  braille = null; // show the TeX source, or try another engine
}
```

Not supported yet: `\text{...}` words, `cases`, `array` and plain `matrix` environments, matrices
inside a larger expression, `\cancel`, superposed and five-step-modified comparison signs, words
inside math (`,'of`, `_'s`), and spatial arithmetic.

### `translateForward(text, table?)`

Forward-translates print text to Braille-ASCII using the liblouis backend
configured via `configure()` — the mirror of back-translation. Requires `configure()`
to have been called first. If you need Unicode braille glyphs, pass the result through
`ascii2Braille()`.

`table` is a liblouis table name, chosen per call: `en-ueb-g2.ctb` (contracted UEB, the default)
or `en-ueb-g1.ctb` (uncontracted UEB). Any table in the liblouis build works. With the
`no-tables` build (see below) tables are fetched only when first used, so a reader who never
asks for grade 1 never downloads it.

This translates text only. For text with math in it, use `translateSegments()`.

### `translateSegments(segments, { table?, math?, translateForward? })`

Translates print that is already split into text and math: UEB for the text, Nemeth for the math,
with the Nemeth switch indicators (`_% ... _:`) around each piece of math. Requires `configure()`
first, because the text goes through liblouis.

```js
const { braille, problems } = await translateSegments(
  [
    { type: 'text', value: 'The area is ' },
    { type: 'math', value: '\\frac{a}{b}' }, // LaTeX, no $ delimiters
    { type: 'text', value: ' square units.' }
  ],
  { table: 'en-ueb-g1.ctb' } // uncontracted; the default is en-ueb-g2.ctb (contracted)
);
// braille:  ',the area is _% ?A/B# _: square units4'   (braille ASCII; ascii2Braille() for Unicode)
// problems: []
```

- **Text next to the math** is translated together with what it touches, so contractions and
  punctuation beside the math come out as in running text (`squ>e` in grade 2, `_:4` for a full
  stop after the math). The braille is the same as `fromMarkdown()` writes for the same sentence.
- **Nothing in a text segment is read as Markdown**: `*`, `_`, `#` and `$` are just characters.
- **Math it can't convert doesn't stop the rest.** That segment's TeX source is written as text
  between `$` signs and listed in `problems` as `{ index, message }`, where `index` is the
  segment's position, so you can show the TeX instead or try another engine for that formula. A
  text character the table has no braille for is reported the same way.
- `math` is the braille code for the math; only `'nemeth'` so far (UEB math is
  [issue #46](https://github.com/brailletools/braille-bridge/issues/46)). A math segment can say
  `format: 'latex'`, the only format so far.
- Malformed `segments` (not an array, an unknown `type`, a missing `value`) throws a `TypeError`.

### `convertText(text, from, to, extraOptions?)`

Converts text from one [Pandoc reader format](https://pandoc.org/MANUAL.html#general-options)
to another Pandoc writer format (e.g. `'latex'` → `'markdown'`, or `'markdown'` → `'rst'`).
Not for formats that need binary input/output (Word, ODT — see below). `extraOptions` is
merged verbatim into Pandoc's own options object — e.g. `{ standalone: true }` to wrap the
output as a complete document instead of a body fragment. Lazily loads `pandoc-wasm` on
first call (see the note in Install above).

### `convertToBinaryFormat(text, from, to, extraOptions?)`

Converts text to a binary-format document (Word `.docx`, ODT, …) via Pandoc, returning a
`Blob`. Any Pandoc writer name is accepted.

### `convertFromBinaryFormat(data, from, to, extraOptions?)`

Converts a binary-format document (`Blob`/`ArrayBuffer` — e.g. an uploaded `.docx` file) to
text via Pandoc. Any Pandoc reader name is accepted.

### `DualDocument`

A canonical braille⟷LaTeX/Markdown document model for building a side-by-side editor
where braille and one other format are directly editable and stay in sync at
paragraph/equation granularity (not full-document, not character-by-character). Wraps
the same `lex()`/`to_latex()`/`to_markdown()` tree.

```js
import { DualDocument } from '@brailletools/braille-bridge';

const doc = await DualDocument.fromBraille(brfText, { table: 'en-ueb-g2.ctb' });
doc.brailleText; // current braille source
doc.latexText;   // current generated LaTeX (kept eagerly in sync)
await doc.renderMarkdown(); // current generated Markdown (rendered on demand, not kept eagerly in sync)

// Apply an edit made in the braille pane (full new value + caret offset):
const { latexText, latexCursor } = await doc.applyBrailleEdit(newBrailleText, cursorOffset);

// Apply an edit made in the LaTeX pane:
const { brailleText, brailleCursor, nodeError } = await doc.applyLatexEdit(newLatexText, cursorOffset);

// Or, symmetrically, an edit made in the Markdown pane (call renderMarkdown() at
// least once first so its ranges are populated):
const { brailleText: b2, brailleCursor: c2 } = await doc.applyMarkdownEdit(newMarkdownText, cursorOffset);

// Nodes currently out of sync, or flagged at import time (e.g. an unrecognized
// Markdown construct — see fromMarkdown() above):
doc.errors; // [{ nodeId, pane, label, range, brailleRange, message }, ...]
```

`fromBraille()`/`fromMarkdown()` also take `{ linesAreParagraphs: true }` (see `lex()`); the
choice sticks to the document for every later edit, and is readable as `doc.linesAreParagraphs`.
To change it, build a new document from `doc.brailleText`.

**What an edit in the LaTeX or Markdown pane keeps.** Braille for everything that was not
changed — words, spacing, line breaks, indentation, math lines and typeform indicators —
stays byte for byte; only new or changed text is translated. Formatting follows the pane:
`\textbf`, `\textit`/`\emph`, `\underline` and the section commands (or `**`, `*`,
`[...]{.underline}` and `#`) can be added, removed and nested. Newly added formatting is
written with passage indicators. Each line of a multi-line Nemeth block can be edited, added
or removed. An edit that can't be written — another LaTeX command, unbalanced braces,
unfinished math or emphasis, formatting that braille can't show — leaves the braille
unchanged and is listed in `errors`.

A word shown with liblouis's mark for cells it can't translate (`\45/`, which includes the
script and transcriber-defined typeform indicators) can be kept or deleted from these panes,
but not changed.

Text next to math or formatting is translated together with it, so that punctuation and
contractions follow UEB's standing-alone rules. In the LaTeX pane, ``` `` ''```, `---`, `--`
and `~` have their LaTeX meanings; in Markdown, `---` and `--` are dashes, as in Pandoc. A
character the translation table lacks is refused (flagged on import).

Limits: a word that is only partly formatted may be contracted differently from a
transcriber's braille; an edited equation is re-written by `latex_to_nemeth()`, and an
edited matrix has all its rows re-written.

`applyBrailleEdit`/`applyLatexEdit`/`applyMarkdownEdit` all only re-derive the top-level
node(s) (paragraph or equation) actually touched by the edit, splice the result into the
existing text, and return a best-effort proportional cursor position for the other pane
(`mapCursor()` is also exposed directly for mapping an arbitrary offset on demand). On a
translation failure (bad syntax, or an edit spanning more than one paragraph/equation —
there's no LaTeX/Markdown lexer to rediscover new boundaries), the braille pane is left
untouched and the affected node appears in `doc.errors` instead. `fromBraille()`/
`fromMarkdown()` accept the same `translate`/`translateForward` override hooks used
throughout this package, for testing without a live liblouis worker.

---

## Usage in SvelteKit / browser

liblouis's own npm packages (`liblouis`/`liblouis-build`) are unmaintained (years behind current liblouis) and no longer importable as a bundler dependency. Fetch a current browser build instead with
[`@brailletools/liblouis-env-web`](https://github.com/brailletools/liblouis-env/tree/main/js/packages/web),
which writes a `manifest.json` describing what it fetched (filenames and build variant vary by pinned upstream commit — read the manifest rather than hardcoding them), then load the vendored `easy-api.js` as a plain `<script>` so it's available as a global before `configure()` runs — braille-bridge itself has no dependency on `@brailletools/liblouis-env-web` or on any script-loading mechanism; where static assets live and how they're loaded is app-specific, so that step belongs here, in the consuming app:

```json
// package.json
"scripts": {
  "dev":   "liblouis-fetch-web static/liblouis && vite dev",
  "build": "liblouis-fetch-web static/liblouis && vite build"
}
```

```html
<!-- app.html -->
<script src="%sveltekit.assets%/liblouis/easy-api.js"></script>
```

```js
// +page.svelte
import { base } from '$app/paths';
import { configure, whenReady, DualDocument } from '@brailletools/braille-bridge';
import manifest from '../../static/liblouis/manifest.json';

const b = base === '/' ? '' : base;
configure({
  liblouisCapiUrl:    `.${b}/liblouis/${manifest.buildFile}`,
  liblouisEasyApiUrl: `.${b}/liblouis/${manifest.easyApiFile}`,
  // Only needed when manifest.variant === 'no-tables':
  liblouisTablesUrl:  `.${b}/liblouis/${manifest.tablesDir}/`,
});
await whenReady();

const doc = await DualDocument.fromBraille(brfFileContents);
const latex = doc.latexText;
```

### In a static web app

- **Everything is served from your own site.** `liblouis-fetch-web` downloads the liblouis files
  once, at build time, into the folder you name (`static/liblouis` above); readers' browsers load
  them from your origin and never contact GitHub. The files a page needs are the ones
  `manifest.json` names: `easyApiFile`, `buildFile`, and with the `no-tables` variant the
  `tablesDir` folder.
- **Loading.** `configure()` starts loading in the background and returns at once;
  `whenReady()` returns a promise that resolves when liblouis is ready and rejects if it failed.
  Call `configure()` early, show "Loading braille" until `whenReady()` settles, and fall back to
  plain text if it rejects. The Nemeth functions don't need any of this.
- **Content-Security-Policy.** The current liblouis build is plain JavaScript, not WebAssembly, so
  it needs no `'wasm-unsafe-eval'`. `easy-api.js` starts its worker from a `blob:` URL, so allow
  `worker-src 'self' blob:`. (This is from reading the code; we haven't tested it under a strict
  policy yet.)

## Command-line usage

```bash
braille-bridge <file.brf> [--table TABLE | --dictionary TABLE] [--format FORMAT] [--full-doc]
               [--title T] [--author A] [--lang L] [--no-tagging] [--line-paragraphs] [--braille-only] [-o FILE]
```

- `--table TABLE` / `--dictionary TABLE` — liblouis table to translate with (default: `en-ueb-g2.ctb`).
- `--format FORMAT` — output format (default: `latex`). `latex` and `markdown` are hand-rolled
  by this package directly (no Pandoc involved). Any other value is treated as a
  [Pandoc writer name](https://pandoc.org/MANUAL.html#general-options) (e.g. `docx`, `odt`,
  `rst`, `html`, `epub`) — the braille is rendered to Markdown first, then Pandoc converts
  Markdown → `FORMAT`. Binary writers (`docx`, `odt`, `pptx`, `epub`, `epub2`, `epub3`)
  require `-o`, since their output can't sensibly go to stdout.
- `--full-doc` — wrap the output in a complete document instead of just the translated body.
  For `latex` this is [`wrapLatexDocument()`](#wraplatexdocumentbody--title-author-lang-accessible-)'s
  tagged-PDF/UA-2 template (needs TeX Live 2025+ to compile); for `markdown` a YAML frontmatter
  block with `title` and `lang`; for any Pandoc-routed format it maps to Pandoc's own `standalone`
  option.
- `--title TEXT`, `--author TEXT`, `--lang TAG` — document metadata for `--full-doc` (title defaults
  to the input file's name, language to `en-US`).
- `--no-tagging` — with `--full-doc` LaTeX, use the legacy preamble instead of the tagged-PDF one
  (only needed for TeX distributions older than 2025).
- `--line-paragraphs` — treat every line of the BRF as its own paragraph, so no blank lines are
  needed between them (see [`lex()`](#lextext--linesareparagraphs-)). Off by default, since
  hard-wrapped BRFs use single newlines mid-paragraph.
- `--braille-only` — skip text back-translation entirely and always emit Unicode Braille for text sections
  (no external binary needed; Nemeth math is always converted regardless, by the bundled pure-JS Nemeth parser).
- `-o, --output FILE` — write to `FILE` instead of stdout.

Nemeth math sections are converted by the bundled Nemeth parser (pure JS, no
setup required). Text sections are back-translated by shelling out to a `lou_translate` binary,
resolved via [`@brailletools/liblouis-env`](https://github.com/brailletools/liblouis-env/tree/main/js/packages/node)
(checks the `LOU_TRANSLATE_PATH` environment variable, then `PATH`); if none is found, text falls back
to Unicode Braille and a note is printed to stderr. This command never installs anything itself — to
install `lou_translate` in one step, run:

```bash
npx liblouis-fetch
```

Examples:

```bash
braille-bridge "Sample Quiz.brf" --full-doc -o quiz.tex
braille-bridge "Sample Quiz.brf" --full-doc --title "Quiz 1" --lang en-US -o quiz.tex   # then: lualatex quiz.tex
braille-bridge answers.brf --line-paragraphs --format markdown
braille-bridge "Sample Quiz.brf" --dictionary en-ueb-g2.ctb
braille-bridge "Sample Quiz.brf" --format rst
braille-bridge "Sample Quiz.brf" --format docx -o quiz.docx
```

## Contributing and releases

Changes go through pull requests that must pass CI; releases are version tags on `main`. See
[RELEASING.md](RELEASING.md) for the steps.

## License

BSD-3-Clause; see [LICENSE.md](LICENSE.md). liblouis, which you serve alongside it for UEB text,
is LGPL v2.1 or later.

## Credits

- [The Nemeth Braille Code for Mathematics and Science Notation, 2022](https://brailleauthority.org/sites/default/files/2024-02/Nemeth_2022.pdf) (Braille Authority of North America) — the specification the native Nemeth ⇄ LaTeX translators are written from
- [liblouis](https://github.com/liblouis/liblouis.js) — Braille back-translation (LGPL v2.1+)
