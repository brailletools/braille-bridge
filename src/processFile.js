// @ts-nocheck
import { nemeth_to_latex, nemeth_display_lines, latex_to_nemeth, ascii2Braille } from './brailleMap.js';
import { escapeLatexProse } from './latexDocument.js';
import { tokens } from './tokens.js';
import { parseMarkdownProse } from './printMarkup.js';
import { translateInContext, lacksCharacter, STAND_IN } from './context.js';
import { findHeadings, layoutHeading } from './headings.js';
import { findList, layoutItem, numberSign } from './lists.js';
import { splitAtHeadings, joinHeadings, peelHeadings, parseListParagraph } from './printBlocks.js';

export { tokens };

let asyncLiblouis = null;
let liblouisReadyPromise = null;

/**
 * Configure the liblouis backend. Must be called before DualDocument.fromBraille()/
 * fromMarkdown() (or any other translation in this package that doesn't supply
 * its own translate/translateForward override).
 *
 * Expects `globalThis.LiblouisEasyApiAsync` to already be available — load the
 * vendored easy-api.js (fetched at build time by @brailletools/liblouis-env-web's
 * `liblouis-fetch-web`) via a plain <script> tag in your app's HTML template
 * before calling configure(). braille-bridge doesn't fetch or inject that script
 * itself: where static assets live and how they're loaded is app-specific (e.g.
 * SvelteKit's app.html), so that's the consuming app's job, not this library's.
 *
 * (easy-api.js's UMD "browser globals" branch sets `globalThis.liblouis` to an
 * *instance* of the sync EasyApi, and the async class as its own top-level global
 * `globalThis.LiblouisEasyApiAsync` — not nested under `liblouis`. See brailletools/braille2latex#16.)
 *
 * @param {object} options
 * @param {string} options.liblouisCapiUrl   - URL to the liblouis build (e.g. build-no-tables-utf32.js)
 * @param {string} options.liblouisEasyApiUrl - URL to easy-api.js
 * @param {string} [options.liblouisTablesUrl] - URL to a tables/ directory, required
 *   when the build behind liblouisCapiUrl doesn't have tables compiled in (e.g. a
 *   "no-tables" build from @brailletools/liblouis-env-web's manifest.json); enables
 *   on-demand table loading instead.
 *
 * Example (SvelteKit):
 *   <!-- app.html -->
 *   <script src="%sveltekit.assets%/liblouis/easy-api.js"></script>
 *
 *   // +page.svelte
 *   import { base } from '$app/paths';
 *   import { configure } from '@brailletools/braille-bridge';
 *   const b = base === '/' ? '' : base;
 *   configure({
 *     liblouisCapiUrl:    `.${b}/liblouis/build-no-tables-utf32.js`,
 *     liblouisEasyApiUrl: `.${b}/liblouis/easy-api.js`,
 *     liblouisTablesUrl:  `.${b}/liblouis/tables`,
 *   });
 */
export function configure({ liblouisCapiUrl, liblouisEasyApiUrl, liblouisTablesUrl }) {
	liblouisReadyPromise = (async () => {
		const EasyApiAsync = globalThis.LiblouisEasyApiAsync;
		if (!EasyApiAsync) {
			throw new Error(
				'[braille-bridge] configure() needs `LiblouisEasyApiAsync` to already be available as a ' +
				'global. Load the vendored easy-api.js (see @brailletools/liblouis-env-web) via a <script> ' +
				'tag before calling configure() — see this package\'s README for a working example.'
			);
		}
		asyncLiblouis = new EasyApiAsync({
			capi:    liblouisCapiUrl,
			easyapi: liblouisEasyApiUrl,
		});
		tableState = newTableState();
		asyncLiblouis.setLogLevel(0);
		if (liblouisTablesUrl) {
			asyncLiblouis.enableOnDemandTableLoading(liblouisTablesUrl);
		}
		await new Promise((resolve, reject) => {
			const timeoutId = setTimeout(() => reject(new Error('liblouis version() timed out')), 10000);
			asyncLiblouis.version(() => { clearTimeout(timeoutId); resolve(); });
		});
	})().catch(error => {
		console.error('[liblouis] Initialization failed', error);
		throw error;
	});
}

/**
 * Resolves once configure() has finished setting up the liblouis backend (or
 * rejects if setup failed). DualDocument.fromBraille()/fromMarkdown() already
 * await this internally before translating — this is exposed separately for
 * callers that want to gate UI state (e.g. a loading indicator) on readiness
 * without triggering a load.
 *
 * @returns {Promise<void>}
 */
export function whenReady() {
	if (!liblouisReadyPromise) throw new Error('Call configure() before whenReady()');
	return liblouisReadyPromise;
}

// Default liblouis table for back-translation if caller does not override
const defaultTable = 'en-ueb-g2.ctb';

// How long to wait for the liblouis worker. The first call for a table also loads it (with
// on-demand loading, over the network), which takes far longer than a translation.
const TRANSLATE_TIMEOUT_MS = 500;
const TABLE_LOAD_TIMEOUT_MS = 30000;
const newTableState = () => ({ loaded: new Set(), pending: 0 }); // pending: loads in progress
let tableState = newTableState();

// One request to the worker: `send(callback)` makes it, `name` is used in errors.
async function callLiblouis(name, table, send) {
	return await new Promise((resolve, reject) => {
		const state = tableState; // configure() starts a new one along with a new worker
		const loading = !state.loaded.has(table);
		// a call queued behind a table load waits for that too
		const limit = loading || state.pending > 0 ? TABLE_LOAD_TIMEOUT_MS : TRANSLATE_TIMEOUT_MS;
		if (loading) state.pending++;
		let pending = loading;
		const settleLoad = () => {
			if (pending) state.pending--;
			pending = false;
		};
		const timeoutId = setTimeout(() => {
			settleLoad();
			reject(new Error(`${name} timeout after ${limit / 1000} seconds`));
		}, limit);

		try {
			send((result) => {
				clearTimeout(timeoutId);
				settleLoad();
				if (result === null || result === undefined) {
					reject(new Error(`${name} returned null or undefined`));
				} else {
					// also after a timeout: a late answer shows the table has loaded
					state.loaded.add(table);
					resolve(result);
				}
			});
		} catch (syncError) {
			clearTimeout(timeoutId);
			settleLoad();
			reject(syncError);
		}
	});
}

// Default translate(unicodeBraille, table) backend: the liblouis WASM Easy API
// configured via configure(). Callers with a different backend (e.g. tests, or
// a non-browser translation source) pass their own translate function to
// to_latex()/DualDocument.fromBraille() instead.
async function defaultLiblouisTranslate(unicodeBraille, table) {
	return await callLiblouis('backTranslateString', table, (callback) =>
		asyncLiblouis.backTranslateString(table, unicodeBraille, callback)
	);
}

// Unique within a single lex() call (reset at the top of lex()). Not stable across
// edits/re-parses — DualDocument (document.js) assigns its own persistent id to
// top-level nodes for that purpose.
let elementIdCounter = 0;

// Forward liblouis translation (print text -> braille), the mirror of
// defaultLiblouisTranslate's back-translation; only the direction changes. Used by
// DualDocument.applyLatexEdit (document.js) to translate an edited prose
// (STRING/BOLD/ITALIC) node's LaTeX text back into braille.
async function defaultLiblouisTranslateForward(text, table) {
	return await callLiblouis('translateString', table, (callback) =>
		asyncLiblouis.translateString(table, text, false, callback)
	);
}

/**
 * Forward-translates print text to braille using the liblouis WASM backend
 * configured via configure(). This returns liblouis's braille output in
 * braille-ASCII (not Unicode braille glyphs); use ascii2Braille() if you need Unicode.
 *
 * @param {string} text
 * @param {string} table
 * @returns {Promise<string>} Braille-ASCII
 */
export async function translateForward(text, table = defaultTable) {
	if (typeof text !== 'string') throw new Error('Input must be a string');
	if (!liblouisReadyPromise) throw new Error('Call configure() before translateForward()');

	await liblouisReadyPromise;
	return await defaultLiblouisTranslateForward(text, table);
}

// ASCII Braille spells some cells two ways: `~` (0x7e) and DEL (0x7f) are the same
// cells as `^` (dots 45) and `_` (dots 456), just like a-z alias A-Z. Many BRF
// writers emit the aliases, but every marker this module matches ("_%", "_:",
// "^7", "._" ...) is spelled with the canonical byte, so without this a Nemeth
// span written "\x7f%...\x7f:" was never recognized and its contents were
// back-translated as text. Only the two aliases that can appear in a marker (or
// in Nemeth content, which is written with "^") are rewritten -- `{ | }` alias
// `[ \ ]`, which no marker uses, so they're left byte-for-byte alone.
// Assumes standard ASCII-braille aliasing; not verified against NABCC, where some
// of these bytes may carry different meanings. A strict 1-for-1 character
// substitution, so every offset into the text (brailleRange, region slices) stays
// valid -- but note the lexed tree holds the rewritten bytes, so untouched text
// round-trips with `_`/`^` rather than the file's original `0x7f`/`~`.
const ASCII_BRAILLE_ALIASES = { '~': '^', '\x7f': '_' };
export function normalizeAsciiBrailleAliases(text) {
	return text.replace(/[~\x7f]/g, ch => ASCII_BRAILLE_ALIASES[ch]);
}

const tokenStrings = {
	[tokens.NEMETHSTART]: '_%',
	[tokens.NEMETHSTOP]: '_:'
};

// Real UEB typeform indicators -- verified against the actual braille dot patterns
// by converting them through this repo's own braille2Ascii(): the first cell
// (which typeform) is bold=dots-45, italic=dots-46, underline=dots-456; the second
// cell (scope) is single-symbol=dots-23, word=dot-2, passage-begin=dots-2356,
// terminator=dot-3. This replaced an earlier ad hoc scheme (`_.`/`_/` toggles for
// bold/italic, no underline at all) that didn't match any real braille standard --
// a real .brf file using proper UEB typeform indicators didn't parse correctly.
const TYPEFORM_PREFIX = {
	[tokens.BOLD]: '^',
	[tokens.ITALIC]: '.',
	[tokens.UNDERLINE]: '_'
};
const SCOPE_SUFFIX = {
	symbol: '2',
	word: '1',
	passageOpen: '7',
	passageClose: "'"
};

// The explicit open/close marker pair for a typeform's passage scope (the only
// scope with an actual closing marker -- symbol/word auto-close, see applyMarker()).
// Shared by MARKERS's construction below and by brailleTextOf() (fromMarkdown's
// reverse direction), which always encodes imported spans as passage scope.
export function passageMarkers(typeform) {
	const prefix = TYPEFORM_PREFIX[typeform];
	return { open: prefix + SCOPE_SUFFIX.passageOpen, close: prefix + SCOPE_SUFFIX.passageClose };
}

// Single source of truth for marker behavior, shared by lex()'s NEMETH-content char
// loop and its word-based char loop below, and by computeTopLevelBrailleSpans
// further down -- each of those previously kept its own near-duplicate
// switch-case/table, which is exactly how BOLD/ITALIC drifted out of sync with
// NEMETHSTART's "close an open STRING first" rule (see applyMarker()'s doc
// comment) and caused bold/italic content to be silently dropped. NEMETHSTART/
// NEMETHSTOP are an open/close pair (start always nests one level deeper, stop
// always closes the nearest NEMETH). Each typeform (BOLD/ITALIC/UNDERLINE) gets
// four markers: 'symbol'/'word' auto-close (no separate closing marker -- see
// applyMarker()), and a passage-scope 'open'/'close' pair that behaves exactly
// like NEMETHSTART/STOP, just keyed per typeform so only a passage-close of the
// *same* typeform closes an open passage span.
export const MARKERS = {
	[tokenStrings[tokens.NEMETHSTART]]: { kind: 'open', span: tokens.NEMETH },
	[tokenStrings[tokens.NEMETHSTOP]]: { kind: 'close', span: tokens.NEMETH }
};
for (const typeform of [tokens.BOLD, tokens.ITALIC, tokens.UNDERLINE]) {
	const prefix = TYPEFORM_PREFIX[typeform];
	MARKERS[prefix + SCOPE_SUFFIX.symbol] = { kind: 'symbol', span: typeform };
	MARKERS[prefix + SCOPE_SUFFIX.word] = { kind: 'word', span: typeform };
	const { open, close } = passageMarkers(typeform);
	MARKERS[open] = { kind: 'open', span: typeform };
	MARKERS[close] = { kind: 'close', span: typeform };
}

// Applies one marker's effect starting from `currentToken`, returning
// `{ token, autoClose }` -- the new current node, and (for 'symbol'/'word' kinds)
// which auto-close rule the caller must apply, since those scopes have no closing
// marker at all: 'symbol' means "consume exactly the next one character, then pop
// back immediately, even mid-word"; 'word' means "pop back once the current word
// is finished, with no marker needed." Both callers below (lex()'s two char loops)
// implement the actual auto-close, since only they know where a "word" or the
// "next character" boundary is; this function only decides what *kind* of
// auto-close is pending.
//
// Any marker first closes an open STRING node -- previously only NEMETHSTART did
// this ("Close STRING token if we're in one"), so a BOLD/ITALIC marker appearing
// after any plain word in the same paragraph nested as a CHILD of the already-open
// STRING instead of a PARA-level sibling. Element.to_latex()/to_markdown()'s
// STRING case only ever renders `this.value` and never recurses into `.children`,
// so that nested span was silently discarded rather than rendered -- this
// symmetric rule is the actual fix, for every marker type, present and future.
function applyMarker(currentToken, marker) {
	switch (marker.kind) {
		case 'open':
			if (currentToken.token === tokens.STRING) currentToken = currentToken.parent;
			return { token: currentToken.push(marker.span), autoClose: null };
		case 'close': {
			// Closes the nearest matching open span. A stray close marker with no matching
			// open (e.g. "abc_:def" with no preceding "_%") is a no-op: STRING must NOT be
			// closed then, or further text in this word would be stranded on the PARA node's
			// own (never-rendered) .value.
			let open = currentToken;
			const inside = []; // spans opened inside it and still open, outermost first
			while (open.parent && open.token !== marker.span) {
				if (TYPEFORM_PREFIX[open.token]) inside.unshift(open);
				open = open.parent;
			}
			if (open.token !== marker.span) return { token: currentToken, autoClose: null };
			// Typeforms may overlap: those still open carry on after this one has closed.
			let token = open.parent;
			const reopened = new Map();
			for (const span of inside) {
				token = token.push(span.token);
				reopened.set(span, token);
			}
			return { token, autoClose: null, reopened };
		}
		case 'symbol':
		case 'word':
			if (currentToken.token === tokens.STRING) currentToken = currentToken.parent;
			return { token: currentToken.push(marker.span), autoClose: marker.kind };
		default:
			return { token: currentToken, autoClose: null };
	}
}

// Given `text` and `contentStart` (the index right after a symbol/word-scope
// opening marker), returns where that span's auto-determined content ends.
// Shared by computeTopLevelBrailleSpans() (the marker-only predictive scanner,
// which scans raw un-split paragraph text) so it determines auto-close boundaries
// identically to lex()'s real parsing -- the same "duplicated logic drifts apart"
// risk that caused the earlier bold/italic content-loss bug (see applyMarker()'s
// doc comment). lex() itself doesn't need to call this for 'word' scope: it
// already processes text one `line.split(' ')` word at a time, which by
// construction contains no spaces, so "auto-close at the end of the word" and
// "auto-close at the next space" are the same boundary there for free.
function findAutoCloseEnd(text, contentStart, kind) {
	if (kind === 'symbol') return Math.min(contentStart + 1, text.length);
	let end = contentStart;
	while (end < text.length && text[end] !== ' ' && text[end] !== '\n') end++;
	return end;
}

// Render mapping for typeform spans (BOLD/ITALIC/UNDERLINE) -- one shared table
// instead of a hardcoded switch-branch per type, so to_latex()/to_markdown() have
// exactly one code path for "a wrapped span." This is deliberate groundwork for a
// planned future spec-table UI (letting participants view/edit this mapping) --
// adding a new typeform there only means adding a table row here, not new
// branches. Markdown's underline uses Pandoc's bracketed-span syntax
// (`[text]{.underline}`) rather than raw `<u>` HTML, since it round-trips cleanly
// through the pandoc-wasm pipeline already used for Word export.
// Escapes the characters of back-translated text that this package would read as Markdown
// markup (and that other Markdown readers would too).
function escapeMarkdownProse(text, inUnderline) {
	// (a backslash before a digit, as in liblouis's marks for unknown cells, is left alone)
	// (two hyphens or more would be read as a dash)
	// (a `-` or `+` before a space at the start would begin a list)
	const escaped = text.replace(/\\(?!\d)|[*$`]|-(?=-)|(?<=-)-|^#(?=#*(?:\s|$))|^[-+](?=\s)/g, '\\$&');
	return inUnderline ? escaped.replace(/[[\]]/g, '\\$&') : escaped;
}

const insideUnderline = (element) =>
	Boolean(element) && (element.token === tokens.UNDERLINE || insideUnderline(element.parent));

const RENDER_SPEC = {
	[tokens.BOLD]: { latex: ['\\textbf{', '}'], markdown: ['**', '**'] },
	[tokens.ITALIC]: { latex: ['\\textit{', '}'], markdown: ['*', '*'] },
	[tokens.UNDERLINE]: { latex: ['\\underline{', '}'], markdown: ['[', ']{.underline}'] }
};

// LaTeX and Markdown for headings of level 1 (centered), 2 (cell-5) and 3 (cell-7).
export const HEADING_COMMANDS = { 1: 'section', 2: 'subsection', 3: 'subsubsection' };

// The elements that hold running text.
const isBlock = (element) => [tokens.PARA, tokens.HEADING, tokens.ITEM].includes(element.token);

// A list element in LaTeX or Markdown, from the rendering of each item's text.
function renderList(list, texts, format) {
	const environment = list.kind === 'bullet' ? 'itemize' : 'enumerate';
	const lines = [];
	let open = 0;
	list.children.forEach((item, i) => {
		const text = texts[i].trim();
		if (format === 'markdown') {
			const marker = list.kind === 'bullet' ? '-' : `${item.number}.`;
			lines.push(`${'  '.repeat(item.level)}${marker} ${text}`);
			return;
		}
		for (; open <= item.level; open++) lines.push(`\\begin{${environment}}`);
		for (; open > item.level + 1; open--) lines.push(`\\end{${environment}}`);
		lines.push(`\\item ${text}`);
	});
	for (; open > 0; open--) lines.push(`\\end{${environment}}`);
	return lines.join('\n');
}

class Element {
	constructor(token, parent = null) {
		this.id = elementIdCounter++;
		this.token = token; // token type stored at this node
		this.value = undefined; // text content for STRING/NEMETH/etc.
		this.children = []; // nested token nodes
		this.parent = parent; // parent node pointer
		// Offsets into the braille source / generated LaTeX or Markdown string.
		// Only populated for top-level (ROOT-child) nodes — see
		// assignTopLevelBrailleRanges() and the ROOT case of to_latex()/
		// to_markdown(). latexRange/markdownRange are populated lazily, only for
		// whichever format was most recently rendered (see DualDocument's
		// renderLatex()/renderMarkdown()/setLiveFormat() in document.js) — this
		// package doesn't keep both eagerly in sync.
		this.brailleRange = null;
		this.latexRange = null;
		this.markdownRange = null;
		// PARA nodes only: true once assignParaChildBrailleRanges() has verified its
		// marker-only boundary scan exactly matches this node's real children (count
		// + token-type-in-order), meaning every child's brailleRange above is safe to
		// use for splicing. Left undefined (falsy) otherwise -- applyLatexEdit treats
		// that as "fall back to regenerating the whole node," never guesses.
		this.childRangesReliable = undefined;
		// Top-level nodes built by fromMarkdown() only: the exact source slice this
		// node was parsed from, verbatim. Not read by anything in this package yet —
		// seeded for a future "ground truth format" feature (see the webeditor
		// plan's "Round-trip fidelity" notes) so re-exporting an imported document
		// won't need to retrofit the import path to recover this later.
		this.importedSource = undefined;
		this.reset_latex();
		this.reset_markdown();
	}

	// The text of an item or heading, rendered.
	async render_inline(format, table, translate) {
		let inner = '';
		for (const child of this.children) inner += await child[`to_${format}`](table, translate);
		return inner;
	}

	// A typeform span holds its text in .value until something is nested in it; from then on
	// its text is held in STRING children, so that everything stays in order.
	push(token) {
		if (TYPEFORM_PREFIX[this.token] && this.value !== undefined) {
			const string = new Element(tokens.STRING, this);
			string.value = this.value;
			this.value = undefined;
			this.children.push(string);
		}
		this.children.push(new Element(token, this));
		return this.children[this.children.length - 1];
	}

	add_character(char) {
		if (TYPEFORM_PREFIX[this.token] && this.children.length > 0) {
			const last = this.children[this.children.length - 1];
			(last.token === tokens.STRING ? last : this.push(tokens.STRING)).add_character(char);
			return;
		}
		if (this.value === undefined) this.value = '';
		this.value += char;
	}

	set_value(value) {
		this.value = value;
	}

	get_value() {
		return this.value || '';
	}

	get_unicode_value() {
		if (!this.value) return '';
		return ascii2Braille(this.value) || '';
	}

	get_token() {
		return this.token;
	}

	check_for_equation() {
		if (this.token === tokens.PARA && this.children.length === 1 && this.children[0].token === tokens.NEMETH) {
			this.token = tokens.EQUATION;
		}
	}

	print(indent = 0) {
		console.info(' '.repeat(indent) + this.token + ':' + this.get_unicode_value() + ':');
		this.children.forEach(child => child.print(indent + 2));
	}

	async add_latex(string) {
		this.latex += string;
	}

	async reset_latex() {
		this.latex = '';
	}

	get_latex() {
		return this.latex;
	}

	async add_markdown(string) {
		this.markdown += string;
	}

	async reset_markdown() {
		this.markdown = '';
	}

	get_markdown() {
		return this.markdown;
	}

	// Back-translates this node's own .value (used by STRING, BOLD, and ITALIC
	// nodes, which all hold their text directly rather than in child nodes).
	// Falls back to the raw ASCII value if conversion or translation fails.
	async translate_value(table, translate) {
		const stringValue = this.get_value();
		const unicodeBraille = ascii2Braille(stringValue);

		if (!unicodeBraille || unicodeBraille.length === 0) {
			console.warn('[processFile] Warning: ascii2Braille returned empty string for:', JSON.stringify(stringValue));
			return stringValue;
		}

		try {
			const [left, right] = this.touching().map(ascii2Braille);
			return await translateInContext(
				unicodeBraille,
				left,
				right,
				(braille) => translate(braille, table),
				ascii2Braille(STAND_IN)
			);
		} catch (error) {
			console.warn('[processFile] Back-translation failed, using fallback:', error.message);
			return stringValue;
		}
	}

	// The braille this element's text is written against, before and after it: the rest of
	// the word (or a stand-in for math) in the neighbouring elements of its paragraph or
	// heading. Empty where there is a space.
	touching() {
		let block = this;
		while (block.parent && !isBlock(block)) block = block.parent;
		const leaves = [];
		const collect = (element) => {
			if (element.token === tokens.NEMETH || element.value) leaves.push(element);
			if (element.token !== tokens.NEMETH) {
				element.children
					.filter((child) => child.token !== tokens.HEADING && child.token !== tokens.LIST)
					.forEach(collect);
			}
		};
		collect(block);
		const at = leaves.indexOf(this);
		const text = this.value ?? '';
		const side = (neighbour, edge, own) => {
			if (!neighbour || own.test(text)) return '';
			return neighbour.token === tokens.NEMETH ? STAND_IN : neighbour.value.match(edge)[0];
		};
		if (at === -1) return ['', ''];
		return [side(leaves[at - 1], /[^ ]*$/, /^ /), side(leaves[at + 1], /^[^ ]*/, / $/)];
	}

	async to_latex(table = defaultTable, translate = defaultLiblouisTranslate) {
		// Walk the tree and build LaTeX using the chosen translation table.
		// translate(unicodeBraille, table) back-translates a STRING node's text;
		// defaults to the liblouis WASM backend set up via configure().
		this.reset_latex();
		switch (this.token) {
			case tokens.ROOT:
				for (const child of this.children) {
					try {
						const startLen = this.latex.length;
						const childLatex = await child.to_latex(table, translate);
						this.add_latex(childLatex);
						child.latexRange = { start: startLen, end: startLen + childLatex.length };
					} catch (error) {
						console.error('[processFile] Error processing ROOT child:', error.message, 'token:', child.token);
						// Continue processing remaining children
					}
				}
				break;
			case tokens.PARA:
				for (const child of this.children) {
					try {
						const childLatex = await child.to_latex(table, translate);
						const startsWithDisplayMath = /^\s*\$\$/.test(childLatex);
						if (startsWithDisplayMath && this.latex.length > 0 && !this.latex.endsWith('\n\n')) {
							// Ensure display math starts on its own line when it follows text
							this.add_latex('\n\n');
						}
						// Node-relative (0-based at this PARA's own latex start), mirroring
						// the ROOT case above one level down — see applyLatexEdit's use of
						// this for splicing only the touched child(ren)'s braille.
						const startLen = this.latex.length;
						this.add_latex(childLatex);
						child.latexRange = { start: startLen, end: startLen + childLatex.length };
						// a heading stands apart from what follows it
						if (child.token === tokens.HEADING && child !== this.children[this.children.length - 1]) {
							this.add_latex('\n\n');
						}
					} catch (error) {
						console.error('[processFile] Error processing PARA child:', error.message, 'token:', child.token);
						// Continue processing remaining children
					}
				}
				this.add_latex('\n\n');
				break;
			case tokens.NEMETH: {
				// Handle multi-line Nemeth blocks as display math
		        const nemethLines = (this.value || '').split('\n');
				if (nemethLines.length > 1) {
					// Multi-line: wrap each line individually in display math
					// Ensure display math starts on its own line when following text
					if (this.latex.length > 0 && !this.latex.endsWith('\n\n')) {
						this.add_latex('\n');
					}
					// matrices/determinants span several lines; everything else is one line each
					nemeth_display_lines(this.value || '').forEach((latex) => {
						this.add_latex('$$' + latex + '$$\n');
					});
				} else {
					// Single line: inline math
					this.add_latex('$' + nemeth_to_latex(this.value || '').trim() + '$');
				}
				break; // inline math from Nemeth
			}
			case tokens.EQUATION:
				// EQUATION contains a single NEMETH child that will add its own $ delimiters
				for (const child of this.children) {
					try {
						this.add_latex(await child.to_latex(table, translate));
					} catch (error) {
						console.error('[processFile] Error processing EQUATION child:', error.message, 'token:', child.token);
						// Continue processing remaining children
					}
				}
				this.add_latex('\n\n');
				break;
			case tokens.BOLD:
			case tokens.ITALIC:
			case tokens.UNDERLINE: {
				const [open, close] = RENDER_SPEC[this.token].latex;
				this.add_latex(open);
				if (this.value) this.add_latex(escapeLatexProse(await this.translate_value(table, translate)));
				for (const child of this.children) {
					try {
						this.add_latex(await child.to_latex(table, translate));
					} catch (error) {
						console.error('[processFile] Error processing', this.token, 'child:', error.message, 'token:', child.token);
						// Continue processing remaining children
					}
				}
				this.add_latex(close);
				break;
			}
			case tokens.HEADING: {
				const inner = await this.render_inline('latex', table, translate);
				this.add_latex(`\\${HEADING_COMMANDS[this.level]}*{${inner.trim()}}`);
				break;
			}
			case tokens.LIST: {
				const texts = [];
				for (const item of this.children) texts.push(await item.render_inline('latex', table, translate));
				this.add_latex(renderList(this, texts, 'latex'));
				break;
			}
			case tokens.STRING:
				if (this.value) this.add_latex(escapeLatexProse(await this.translate_value(table, translate)));
				break;
			default:
				console.info('Unknown token: ' + this.token);
		}
		return this.get_latex();
	}

	// Renders the same tree to Markdown instead of LaTeX. Structurally a sibling
	// of to_latex() above (same walk, same per-node startLen/childLatex-style
	// range bookkeeping) — kept as its own parallel switch rather than a shared
	// abstraction, since the two grammars only really agree on the math
	// delimiters (Pandoc's Markdown math extension uses the identical
	// $...$/$$...$$ syntax we already emit for LaTeX, so nemeth_to_latex() is
	// reused as-is here too).
	async to_markdown(table = defaultTable, translate = defaultLiblouisTranslate) {
		this.reset_markdown();
		switch (this.token) {
			case tokens.ROOT:
				for (const child of this.children) {
					try {
						const startLen = this.markdown.length;
						const childMarkdown = await child.to_markdown(table, translate);
						this.add_markdown(childMarkdown);
						child.markdownRange = { start: startLen, end: startLen + childMarkdown.length };
					} catch (error) {
						console.error('[processFile] Error processing ROOT child:', error.message, 'token:', child.token);
					}
				}
				break;
			case tokens.PARA:
				for (const child of this.children) {
					try {
						const childMarkdown = await child.to_markdown(table, translate);
						const startsWithDisplayMath = /^\s*\$\$/.test(childMarkdown);
						if (startsWithDisplayMath && this.markdown.length > 0 && !this.markdown.endsWith('\n\n')) {
							this.add_markdown('\n\n');
						}
						const startLen = this.markdown.length;
						this.add_markdown(childMarkdown);
						child.markdownRange = { start: startLen, end: startLen + childMarkdown.length };
						if (child.token === tokens.HEADING && child !== this.children[this.children.length - 1]) {
							this.add_markdown('\n\n');
						}
					} catch (error) {
						console.error('[processFile] Error processing PARA child:', error.message, 'token:', child.token);
					}
				}
				this.add_markdown('\n\n');
				break;
			case tokens.NEMETH: {
				const nemethLines = (this.value || '').split('\n');
				if (nemethLines.length > 1) {
					if (this.markdown.length > 0 && !this.markdown.endsWith('\n\n')) {
						this.add_markdown('\n');
					}
					nemeth_display_lines(this.value || '').forEach((md) => {
						this.add_markdown('$$' + md + '$$\n');
					});
				} else {
					this.add_markdown('$' + nemeth_to_latex(this.value || '').trim() + '$');
				}
				break;
			}
			case tokens.EQUATION:
				for (const child of this.children) {
					try {
						this.add_markdown(await child.to_markdown(table, translate));
					} catch (error) {
						console.error('[processFile] Error processing EQUATION child:', error.message, 'token:', child.token);
					}
				}
				this.add_markdown('\n\n');
				break;
			case tokens.BOLD:
			case tokens.ITALIC:
			case tokens.UNDERLINE: {
				const [open, close] = RENDER_SPEC[this.token].markdown;
				let inner = this.value
					? escapeMarkdownProse(await this.translate_value(table, translate), insideUnderline(this))
					: '';
				for (const child of this.children) {
					try {
						inner += await child.to_markdown(table, translate);
					} catch (error) {
						console.error('[processFile] Error processing', this.token, 'child:', error.message, 'token:', child.token);
						// Continue processing remaining children
					}
				}
				// emphasis can't begin or end with a space in Markdown
				const [, before, body, after] = inner.match(/^(\s*)([\s\S]*?)(\s*)$/);
				this.add_markdown(body === '' ? inner : before + open + body + close + after);
				break;
			}
			case tokens.LIST: {
				const texts = [];
				for (const item of this.children) texts.push(await item.render_inline('markdown', table, translate));
				this.add_markdown(renderList(this, texts, 'markdown'));
				break;
			}
			case tokens.HEADING: {
				const inner = await this.render_inline('markdown', table, translate);
				// a `#` at the very end would be read as closing the heading
				this.add_markdown(`${'#'.repeat(this.level)} ${inner.trim().replace(/(\s)(#+)$/, '$1\\$2')}`);
				break;
			}
			case tokens.STRING:
				if (this.value) {
					this.add_markdown(escapeMarkdownProse(await this.translate_value(table, translate), insideUnderline(this)));
				}
				break;
			default:
				console.info('Unknown token: ' + this.token);
		}
		return this.get_markdown();
	}
}

// [start, end) of every Nemeth block that is actually closed (`_%` ... `_:`), including
// nested ones. An opener with no matching close is deliberately not a block, so math that
// is still being typed can't swallow the rest of the document.
function closedNemethSpans(text) {
	const spans = [];
	const open = [];
	for (let i = 0; i < text.length - 1; i++) {
		const marker = MARKERS[text.substring(i, i + 2)];
		if (marker?.span !== tokens.NEMETH) continue;
		if (marker.kind === 'open') open.push(i);
		else if (open.length > 0) spans.push({ start: open.pop(), end: i + 2 });
		i++;
	}
	return spans;
}

// The [start, end) range of each top-level paragraph of normalized braille text: the text
// split at `separator`, except that a closed Nemeth block is never cut apart -- its line
// breaks (blank lines included) are part of the math.
export function paragraphRanges(text, separator) {
	// In start order, so one forward-moving index serves every separator. A nested block
	// starts after, and ends before, the one around it, so it never needs to be consulted.
	const blocks = closedNemethSpans(text).sort((a, b) => a.start - b.start);
	let next = 0; // first block that could still contain a separator
	const ranges = [];
	let start = 0;
	for (let at = text.indexOf(separator); at !== -1; ) {
		while (next < blocks.length && blocks[next].end <= at) next++;
		if (next < blocks.length && at > blocks[next].start) {
			at = text.indexOf(separator, at + 1);
			continue;
		}
		ranges.push({ start, end: at });
		start = at + separator.length;
		at = text.indexOf(separator, start);
	}
	ranges.push({ start, end: text.length });
	return ranges;
}

// Top-level (ROOT-child) node ranges only — the granularity DualDocument's
// paragraph/equation-level sync operates at. Each paragraph is an exact contiguous
// substring of normalizedText (see paragraphRanges(); nothing is lost at this level,
// unlike the word-rejoining lower in the tree), so these offsets are exact, not
// approximate.
function assignTopLevelBrailleRanges(root, normalizedText, separator) {
	paragraphRanges(normalizedText, separator).forEach((range, i) => {
		const node = root.children[i];
		if (node) node.brailleRange = range;
	});
}

// A lightweight, marker-only scan of one paragraph's raw braille text, computing
// the top-level (direct-PARA-child) span boundaries a correctly-formed input
// would produce, WITHOUT re-running lex()'s word-splitting/character-loop logic.
// Returns an ordered, gapless, non-overlapping partition of [0, rawParaText.length):
// [{ type: <Element token>, start, end }, ...].
//
// Driven entirely by the shared MARKERS table (not a second hand-maintained
// marker list) so it can't drift out of sync with lex() the way BOLD/ITALIC did
// before -- see MARKERS's and applyMarker()'s doc comments. 'open'/'close' kinds
// (NEMETH, and each typeform's passage scope) behave like a stack, exactly
// mirroring lex()'s nesting; 'symbol'/'word' kinds have no closing marker, so when
// encountered at the top level (stack empty), their whole extent -- computed via
// the same findAutoCloseEnd() lex() effectively relies on -- becomes ONE top-level
// span in a single step. A symbol/word marker encountered while nested (stack not
// empty) is simply swallowed as part of the enclosing span's content, same as any
// other plain character.
//
// This mirrors lex()'s marker push/pop rules closely enough to get well-formed
// input right, but it is deliberately NOT a full reimplementation of the lexer.
// That's fine: assignParaChildBrailleRanges() below cross-checks this scan's
// output against the real parse tree and discards it on any mismatch, so a wrong
// guess here only costs the fast path for that one paragraph — see
// braille2latex#19.
function computeTopLevelBrailleSpans(rawParaText) {
	const spans = [];
	const stack = []; // entries: the marker's `span` token, innermost last
	let spanStart = 0;
	let spanType = null; // null until the first character of the current span decides it

	const closeSpanIfOpen = (end) => {
		if (spanType !== null && end > spanStart) {
			spans.push({ type: spanType, start: spanStart, end });
		}
		spanType = null;
	};

	let i = 0;
	while (i < rawParaText.length) {
		const two = rawParaText.substring(i, i + 2);
		const marker = MARKERS[two];

		if (marker && (marker.kind === 'symbol' || marker.kind === 'word') && stack.length === 0) {
			closeSpanIfOpen(i);
			const contentEnd = findAutoCloseEnd(rawParaText, i + 2, marker.kind);
			spans.push({ type: marker.span, start: i, end: contentEnd });
			i = contentEnd;
			continue;
		}

		if (marker && marker.kind === 'open') {
			if (stack.length === 0) {
				closeSpanIfOpen(i);
				spanStart = i;
				spanType = marker.span;
			}
			stack.push(marker.span); // always pushes, even nested inside a same-type span
			i += 2;
			continue;
		}

		if (marker && marker.kind === 'close') {
			const open = stack.lastIndexOf(marker.span);
			if (open !== -1) stack.length = open; // else: stray marker, no-op
			i += 2;
			if (stack.length === 0) closeSpanIfOpen(i);
			continue;
		}

		// Plain character (or a symbol/word marker swallowed while nested) — starts
		// a new top-level 'text' (STRING) span if one isn't already open.
		if (stack.length === 0 && spanType === null) {
			spanStart = i;
			spanType = tokens.STRING;
		}
		i += 1;
	}
	closeSpanIfOpen(rawParaText.length);

	return spans;
}

// Runs computeTopLevelBrailleSpans() and cross-checks it against paraNode's real
// children (count + token-type-in-order) before trusting it for anything. On a
// match, stamps each child's brailleRange from the scan and marks the node
// childRangesReliable; on any mismatch, leaves children's brailleRange untouched
// (null) and childRangesReliable false, so applyLatexEdit's PARA branch falls back
// to regenerating the whole node rather than guessing at a wrong splice point.
function assignParaChildBrailleRanges(paraNode, paraRawText) {
	const spans = computeTopLevelBrailleSpans(paraRawText);
	const children = paraNode.children;

	const matches =
		children.length > 0 &&
		spans.length === children.length &&
		spans.every((span, i) => span.type === children[i].token);

	if (!matches) {
		paraNode.childRangesReliable = false;
		return;
	}

	spans.forEach((span, i) => {
		children[i].brailleRange = { start: span.start, end: span.end };
	});
	paraNode.childRangesReliable = true;
}

// Headings and lists are shown in braille by layout (indentation and blank lines), not by
// inline markers like MARKERS above. lex() classifies each paragraph's lines (headings.js,
// lists.js) before reading the words in them.
// Braille paragraph separators. By default a paragraph is a run of lines ended by a
// blank line ('\n\n'), which is right for hard-wrapped BRFs (a single newline is just
// a line wrap). `linesAreParagraphs` is for files where every line is its own
// paragraph (e.g. one answer per line) -- the separator is then a single '\n', so no
// blank lines are needed to get paragraph breaks in the LaTeX/Markdown. The chosen
// separator is stored on the tree (`paragraphSeparator`) because DualDocument's range
// and cursor math, and its incremental re-lexing, all have to agree with it.
export const PARAGRAPH_SEPARATOR = '\n\n';
export const LINE_PARAGRAPH_SEPARATOR = '\n';
export function paragraphSeparatorFor(linesAreParagraphs) {
	return linesAreParagraphs ? LINE_PARAGRAPH_SEPARATOR : PARAGRAPH_SEPARATOR;
}

/**
 * @param {string} text braille (NABCC/ASCII) source
 * @param {{ linesAreParagraphs?: boolean, trailingHeadings?: boolean }} [options]
 *   trailingHeadings: see findHeadings()'s `trailing`.
 */
export function lex(text, { linesAreParagraphs = false, trailingHeadings = false } = {}) {
	if (typeof text !== 'string') throw new Error('Input must be a string');
	const separator = paragraphSeparatorFor(linesAreParagraphs);

	text = normalizeAsciiBrailleAliases(text.replace(/(\r\n|\n|\r)/g, '\n'));
	elementIdCounter = 0;

	const parseTree = new Element(tokens.ROOT);
	parseTree.paragraphSeparator = separator;

	const paragraphs = paragraphRanges(text, separator).map(({ start, end }) => text.slice(start, end));
	paragraphs.forEach(para => {
		const paraNode = parseTree.push(tokens.PARA);
		let currentToken = paraNode;
		// Deferred inter-word/inter-line separator: rather than appending a trailing
		// space immediately (which, for a span that closes back to PARA, would land
		// INSIDE that span's closing marker -- e.g. "\textbf{HELLO }world" instead of
		// the correct "\textbf{HELLO} world"), the space is flushed at the start of
		// whatever comes next, onto whichever node actually receives it. See the
		// flush site below for the one deliberate case (two marker spans back-to-back
		// with nothing but a separator between them) where there's no live node to
		// receive it, and PARA's last child is used as a fallback instead.
		let pendingSpace = false;
		// Word-scope spans still to be closed, outermost first.
		let wordScopes = [];

		const lines = para.split('\n');
		// Headings are told apart by their layout, which needs the blank lines around
		// paragraphs (see headings.js).
		const headings = linesAreParagraphs ? [] : findHeadings(lines, { trailing: trailingHeadings });
		const body = headings.at(-1)?.to ?? 0;
		const list = linesAreParagraphs ? null : findList(lines.slice(body));
		let listNode = null;
		lines.forEach((source, lineIndex) => {
			let line = source;
			const at = list?.items.findIndex((item) => body + item.from === lineIndex) ?? -1;
			if (at !== -1) {
				listNode ??= paraNode.push(tokens.LIST);
				listNode.kind = list.kind;
				currentToken = listNode.push(tokens.ITEM);
				currentToken.level = list.items[at].level;
				currentToken.number = list.items[at].number;
				// the bullet or number is layout, not text
				line = line.slice(list.items[at].prefix);
				pendingSpace = false;
				wordScopes = [];
			}
			const heading = headings.find((h) => h.from === lineIndex);
			if (heading) {
				currentToken = paraNode.push(tokens.HEADING);
				currentToken.level = heading.level;
			}
			// The part of this line that is outside Nemeth math carried over from earlier lines.
			let rest = line;
			// For NEMETH content, don't split by spaces - preserve them
			if (currentToken.token === tokens.NEMETH) {
				let i = 0;
				for (; i < line.length && currentToken.token === tokens.NEMETH; i++) {
					const firsttwo = line.substring(i, i + 2);
					const marker = MARKERS[firsttwo];
					// Only NEMETHSTART/STOP are recognized inside Nemeth content (to
					// support nesting) -- typeform markers are deliberately NOT
					// recognized here. Nemeth math ASCII notation uses the very same
					// "^"/"."/"_" characters for its own purposes (e.g. "^" for
					// exponents: latex_to_nemeth('a^2') produces literal "A^2"), so
					// treating "^2" as a bold-symbol marker inside math would corrupt
					// real exponents. Nemeth content has its own conventions for
					// emphasis, if any -- out of scope here.
					if (marker && marker.span === tokens.NEMETH) {
						const { token } = applyMarker(currentToken, marker);
						currentToken = token;
						i++; // + the loop's own i++ = 2 (marker chars only)
						continue;
					}
					currentToken.add_character(line[i]);
				}
				// Once the math closes, whatever follows on this line is ordinary text.
				rest = line.slice(i);
				if (currentToken.token !== tokens.NEMETH) pendingSpace = rest.startsWith(' ');
			}
			if (currentToken.token !== tokens.NEMETH) {
				// For non-NEMETH content, use word-based processing
				const words = rest.split(' ').filter(Boolean);
				words.forEach((word) => {
					if (!word) return;

					if (isBlock(currentToken)) {
						const firsttwo = word.substring(0, 2);
						// Only create a new STRING token if this word isn't itself a
						// marker, and we're not already in one
						if (!MARKERS[firsttwo] && currentToken.token !== tokens.STRING) {
							currentToken = currentToken.push(tokens.STRING);
						}
					}

					// Flush the pending separator now, onto whatever node is about to
					// receive this word's content: the still-open STRING/BOLD/ITALIC/
					// UNDERLINE/NEMETH from a continuing run (e.g. a single-character
					// word mid-bold-run, or a NEMETH block whose content is line-wrapped
					// across several "words"), or the STRING just pushed above.
					if (pendingSpace) {
						if (
							currentToken.token === tokens.STRING ||
							currentToken.token === tokens.BOLD ||
							currentToken.token === tokens.ITALIC ||
							currentToken.token === tokens.UNDERLINE ||
							currentToken.token === tokens.NEMETH
						) {
							currentToken.add_character(' ');
						} else if (isBlock(currentToken) && currentToken.children.length > 0) {
							const last = currentToken.children[currentToken.children.length - 1];
							// a space after math is text, not part of the math
							(last.token === tokens.NEMETH ? currentToken.push(tokens.STRING) : last).add_character(' ');
						}
						pendingSpace = false;
					}

					for (let i = 0; i < word.length; i++) {
						const firsttwo = word.substring(i, i + 2);
						// Same restriction as the NEMETH-content loop above: a NEMETH block
						// can also open mid-word here (via NEMETHSTART below), and its
						// remaining content -- still scanned by *this* loop for the rest of
						// the current line -- must not have typeform markers recognized in
						// it either, for the same "^2 is a real exponent, not a marker"
						// reason.
						const rawMarker = MARKERS[firsttwo];
						const marker =
							currentToken.token === tokens.NEMETH && rawMarker && rawMarker.span !== tokens.NEMETH
								? undefined
								: rawMarker;
						if (marker) {
							const { token, autoClose, reopened } = applyMarker(currentToken, marker);
							currentToken = token;
							if (reopened) wordScopes = wordScopes.map((span) => reopened.get(span) ?? span);
							if (autoClose === 'word') {
								wordScopes.push(currentToken);
								i++; // + auto = 2 (marker chars only; content follows normally)
								continue;
							}
							if (autoClose === 'symbol') {
								const symbolChar = word[i + 2];
								if (symbolChar !== undefined) currentToken.add_character(symbolChar);
								currentToken = currentToken.parent;
								i += 2; // + auto = 3 (2 marker chars + 1 symbol char)
								continue;
							}
							i++; // + auto = 2 (marker chars only)
							continue;
						}
						// A marker (symbol scope closing, or an explicit passage-close)
						// can pop all the way back to bare PARA mid-word, with more plain
						// characters of this same word still to come -- start a fresh
						// STRING to receive them rather than silently writing into PARA's
						// own (never-rendered) .value.
						if (isBlock(currentToken)) {
							currentToken = currentToken.push(tokens.STRING);
						}
						currentToken.add_character(word[i]);
					}

					// Word scope has no closing marker: it ends with its word (or, if math
					// opened inside it, with the word in which the math closes).
					if (wordScopes.length > 0 && currentToken.token !== tokens.NEMETH) {
						for (let open = currentToken; open; open = open.parent) {
							if (open === wordScopes[0]) currentToken = open.parent;
						}
						wordScopes = [];
					}

					pendingSpace = true;
				});
			}

			// A single '\n' inside a paragraph is a line wrap, not a paragraph break
			// (that's '\n\n', split out above) -- it still stands for whitespace between
			// the last word of this line and the first word of the next, or the last
			// word of one line and the last word of the next line fuse together with
			// no separator at all. NEMETH content preserves the literal newline instead
			// (verbatim rendering of Nemeth math); everything else defers to the same
			// pendingSpace flush the word loop above uses.
			if (lineIndex < lines.length - 1) {
				if (currentToken.token === tokens.NEMETH) {
					currentToken.add_character('\n');
				} else {
					pendingSpace = true;
				}
			}

			// nothing carries on past the end of a heading or a list item
			if (
				headings.some((h) => h.to === lineIndex + 1) ||
				list?.items.some((item) => body + item.to === lineIndex + 1)
			) {
				currentToken = paraNode;
				pendingSpace = false;
				wordScopes = [];
			}
		});

		paraNode.check_for_equation();
		assignParaChildBrailleRanges(paraNode, para);
	});

	assignTopLevelBrailleRanges(parseTree, text, separator);
	parseTree.sourceText = text; // normalized (\n-only) — ranges above are relative to this, not the raw input

	return parseTree;
}

// --- Markdown import (Markdown -> Element tree) -----------------------
//
// The reverse direction of to_markdown(): builds the same tree shape lex()
// produces, but starting from Markdown source instead of NABCC braille text.
// Unlike lex() (pure structural parsing -- the input is already braille, so
// no translation happens until to_latex()/to_markdown() is called later),
// this function actively forward-translates print text to braille-ASCII
// while parsing, since Markdown is print text, not braille.

// The same $...$/$$...$$ math delimiters the LaTeX pane uses -- Pandoc's default
// Markdown math extension uses identical syntax, so braille-bridge speaks one math
// delimiter dialect across both target formats.
// Inline math may wrap onto a following line (never across a blank one), but then, as in
// Pandoc, the `$`s must hug their content and the closing one can't precede a digit --
// otherwise two dollar amounts on neighbouring lines would be read as math.
const MARKDOWN_MATH_RE =
	/\$\$([\s\S]*?)\$\$|\$([^$\n]*|(?!\s)(?:[^$\n]|\n(?!\n))*?(?<!\s)(?=\$(?!\d)))\$/g;
// The same, matching only where it is applied (see parseMarkdownProse()).
const MARKDOWN_MATH_AT_RE = new RegExp(MARKDOWN_MATH_RE.source, 'y');

// Block-level constructs this parser doesn't model structurally: headings,
// lists, blockquotes, code fences/indented code, tables, horizontal rules,
// footnote definitions. A whole paragraph matching one of these shapes isn't
// segmented into bold/italic/math spans -- per the "never strip, translate
// directly" decision, it's forward-translated as one literal run instead,
// and flagged (see flagUnsupported()) so the sync-issues UI surfaces it
// rather than the user losing track of what happened to that paragraph. A
// deliberately coarse heuristic, not a full block-structure parser: good
// enough for the common shapes Pandoc emits converting a real Word/LaTeX
// document, not a guarantee of catching every case.
const MARKDOWN_UNSUPPORTED_BLOCK_RE =
	/^(#{1,6}\s|>|```|~~~|\s{4}\S|[-*+]\s|\d+\.\s|\|.*\|\s*$|-{3,}\s*$|\[\^[^\]]+\]:)/m;

// Flags a top-level node as needing attention without clobbering an earlier
// flag from the same paragraph (first message wins). Errors/status are
// tracked at top-level-node granularity throughout this package (see
// document.js's module doc comment) -- a paragraph with e.g. two
// unparseable math spans still surfaces as one sync issue, not two.
function flagUnsupported(topLevelNode, message) {
	if (topLevelNode.status === 'unsupported' || topLevelNode.status === 'error') return;
	topLevelNode.status = 'unsupported';
	topLevelNode.errorPane = 'markdown';
	topLevelNode.errorMessage = message;
}

// For each piece of text in parsed Markdown, the print it is written against: `[left, right]`
// (see translateInContext()).
function printContexts(nodes) {
	const leaves = [];
	const collect = (list) => list.forEach((node) => (node.children ? collect(node.children) : leaves.push(node)));
	collect(nodes);
	const contexts = new Map();
	leaves.forEach((node, i) => {
		if (node.type !== 'text') return;
		const side = (neighbour, edge, own) => {
			if (!neighbour || own.test(node.text)) return '';
			return neighbour.type === 'math' ? STAND_IN : neighbour.text.match(edge)[0];
		};
		contexts.set(node, [side(leaves[i - 1], /\S*$/, /^\s/), side(leaves[i + 1], /^\S*/, /\s$/)]);
	});
	return contexts;
}

// Adds the elements for parsed Markdown (see printMarkup.js) to `parent`, translating the
// text into braille. `top` is the paragraph, which gets flagged for math or characters that
// can't be translated.
async function addMarkdownNodes(parent, nodes, top, table, forward, contexts = printContexts(nodes)) {
	const translated = async (node) => {
		const [left, right] = contexts.get(node);
		const braille = await translateInContext(node.text, left, right, (text) => forward(text, table));
		if (lacksCharacter(node.text, braille)) {
			flagUnsupported(top, 'A character here has no braille in this table — its code is shown instead.');
		}
		return braille;
	};
	for (const [index, node] of nodes.entries()) {
		if (node.type === 'text') {
			if (node.text.trim() === '') {
				// Whitespace-only run. At the very start/end of the paragraph it's just
				// padding, so drop it; otherwise it can be the only thing separating two
				// words (e.g. "**bold** *italic*"), so keep it as a single space (a space is
				// the same byte in braille ASCII, so no forward-translation is needed).
				const edge = parent === top && (index === 0 || index === nodes.length - 1);
				if (!edge) parent.push(tokens.STRING).set_value(' ');
				continue;
			}
			parent.push(tokens.STRING).set_value(await translated(node));
		} else if (node.type === 'math') {
			const child = parent.push(tokens.NEMETH);
			try {
				child.set_value(latex_to_nemeth(node.body));
			} catch (error) {
				// Invalid/unbalanced math -- same "surface, don't corrupt" policy as
				// the rest of this parser: fall back to translating the raw source
				// (delimiters included) as plain text, flagged for the user.
				child.token = tokens.STRING;
				const dollars = node.display ? '$$' : '$';
				child.set_value(await forward(dollars + node.body + dollars, table));
				flagUnsupported(top, `Couldn't parse this as math (${error.message}) — shown as plain translated text.`);
			}
		} else {
			const child = parent.push(node.type);
			const [only] = node.children;
			// a span of plain text holds it directly, as lex() builds it
			if (node.children.length === 1 && only.type === 'text') child.set_value(await translated(only));
			else await addMarkdownNodes(child, node.children, top, table, forward, contexts);
		}
	}
}

// Builds one PARA Element's children (STRING/BOLD/ITALIC/UNDERLINE/NEMETH, nested as the
// emphasis is, or a single flagged literal child for unrecognized block-level markdown)
// from one blank-line-separated chunk of Markdown source.
async function buildParaFromMarkdown(paraNode, paraSource, table, forward) {
	// A line of math may well start with "+ " or "- ", which isn't a list item.
	if (MARKDOWN_UNSUPPORTED_BLOCK_RE.test(paraSource.replace(MARKDOWN_MATH_RE, 'math'))) {
		const child = paraNode.push(tokens.STRING);
		child.set_value(await forward(paraSource, table));
		flagUnsupported(
			paraNode,
			"This paragraph uses Markdown syntax braille-bridge doesn't parse (e.g. a heading, list, table, or code block) — shown as plain translated text rather than being lost."
		);
		return;
	}

	const nodes = parseMarkdownProse(paraSource, { mathRe: MARKDOWN_MATH_AT_RE, strict: false });
	await addMarkdownNodes(paraNode, nodes, paraNode, table, forward);
}

// Reconstructs the flat, marker-based braille text (the same shape lex()
// parses -- NEMETHSTART/STOP inline, and each typeform's passage-scope open/close
// pair) for a PARA/EQUATION node from its already-translated children. The
// inverse of lex()'s per-word marker scanning, operating on whole children
// instead. Markdown carries no scope information (a **bold** span could be any
// length), so every imported BOLD/ITALIC/UNDERLINE span is deliberately encoded
// as passage scope here regardless of its actual length -- the only scope
// general enough for arbitrary content. This is a documented default, not full
// round-trip fidelity: re-exporting an imported document won't recover whether
// the original braille (if any) had used symbol/word scope instead.
function brailleTextOf(node) {
	switch (node.token) {
		case tokens.PARA:
		case tokens.EQUATION:
			return node.children.map(brailleTextOf).join('');
		case tokens.NEMETH:
			return wrapNemeth(node.get_value());
		case tokens.BOLD:
		case tokens.ITALIC:
		case tokens.UNDERLINE: {
			const { open, close } = passageMarkers(node.token);
			return open + node.get_value() + node.children.map(brailleTextOf).join('') + close;
		}
		case tokens.STRING:
		default:
			return node.get_value();
	}
}

/**
 * Puts the switch indicators around Nemeth braille written from print: `_% ... _:`, with the
 * space after the opening indicator and before the terminator that Nemeth within UEB calls
 * for. Math that already begins or ends with a space or line break (a matrix) gets no more.
 * @param {string} math braille ASCII
 */
export function wrapNemeth(math) {
	const before = /^\s/.test(math) ? '' : ' ';
	const after = /\s$/.test(math) ? '' : ' ';
	return tokenStrings[tokens.NEMETHSTART] + before + math + after + tokenStrings[tokens.NEMETHSTOP];
}

// brailleTextOf() for a paragraph, with its headings and list laid out on their own lines.
function paragraphBrailleOf(node) {
	const parts = [];
	let body = '';
	for (const child of node.children) {
		if (child.token === tokens.HEADING) {
			parts.push(layoutHeading(child.children.map(brailleTextOf).join(''), child.level));
		} else if (child.token === tokens.LIST) {
			const depth = Math.max(...child.children.map((item) => item.level)) + 1;
			for (const item of child.children) {
				const content = item.children.map(brailleTextOf).join('').replace(/\s*\n\s*/g, ' ');
				parts.push(layoutItem(content, { kind: child.kind, level: item.level, number: item.number }, depth));
			}
		} else body += brailleTextOf(child);
	}
	if (parts.length === 0) return body;
	return (body === '' ? parts : [...parts, body]).join('\n');
}

// What a paragraph's headings and list are, for comparing.
const layoutOf = (paraNode) =>
	paraNode.children
		.map((child) => {
			if (child.token === tokens.HEADING) return `h${child.level}`;
			if (child.token === tokens.LIST) return `${child.kind}:${child.children.map((item) => item.level).join('')}`;
			return '';
		})
		.join(' ')
		.trim();

// Headings and lists that braille can't show as such (see headings.js and lists.js) are kept
// as ordinary text, and the paragraph flagged.
function checkImportedLayout(paraNode, linesAreParagraphs) {
	if (!linesAreParagraphs) {
		try {
			const read = lex(paragraphBrailleOf(paraNode), { trailingHeadings: true }).children;
			if (read.length === 1 && layoutOf(read[0]) === layoutOf(paraNode)) return;
		} catch {
			// laid out below as ordinary text
		}
	}
	const children = [];
	const adopt = (element) => {
		element.parent = paraNode;
		children.push(element);
	};
	const addText = (text) => {
		const element = new Element(tokens.STRING, paraNode);
		element.value = text;
		children.push(element);
	};
	paraNode.children.forEach((child, i) => {
		if (i > 0) addText(' ');
		if (child.token === tokens.HEADING) child.children.forEach(adopt);
		else if (child.token === tokens.LIST) {
			child.children.forEach((item, n) => {
				// the bullet or number stays as text, so nothing is lost
				addText(`${n > 0 ? ' ' : ''}${child.kind === 'bullet' ? '_4' : numberSign(item.number)} `);
				item.children.forEach(adopt);
			});
		} else adopt(child);
	});
	paraNode.children = children;
	flagUnsupported(
		paraNode,
		linesAreParagraphs
			? 'Headings and lists are not written in braille when each line is a paragraph — shown as ordinary text.'
			: "This heading or list can't be shown as one in braille — shown as ordinary text."
	);
}

// brailleTextOf() for lines-are-paragraphs mode: soft wraps become spaces so they can't
// be read as paragraph breaks. Line breaks inside a math block stay -- they lay the math
// out, and paragraphRanges() never splits there.
function unwrappedBrailleTextOf(node) {
	if (node.token === tokens.NEMETH) return brailleTextOf(node);
	if (node.token === tokens.STRING) return brailleTextOf(node).replace(/\n+/g, ' ');
	const inner = (node.value ?? '').replace(/\n+/g, ' ') + node.children.map(unwrappedBrailleTextOf).join('');
	if (node.token === tokens.PARA || node.token === tokens.EQUATION) return inner;
	const { open, close } = passageMarkers(node.token);
	return open + inner + close;
}

// Markdown allows blank lines between a list's items; braille doesn't, so such items are
// brought together. Comments (which Pandoc writes between adjacent lists) are dropped.
function joinLooseLists(chunks) {
	const marker = (chunk) => /^ *([-*+](?= )|\d+[.)](?= ))/.exec(chunk)?.[1];
	const result = [];
	let previous = null; // the marker of the list that the last chunk is part of
	let fenced = false; // a code block's lines are kept just as they are
	for (const chunk of chunks) {
		const inCode = fenced;
		if ((chunk.match(/^(?:```|~~~)/gm)?.length ?? 0) % 2) fenced = !fenced;
		if (inCode) {
			previous = null;
			result.push(chunk);
			continue;
		}
		if (/^\s*<!--[\s\S]*?-->\s*$/.test(chunk)) {
			previous = null;
			continue;
		}
		const own = marker(chunk);
		const nested = /^ +[-*+] /.test(chunk);
		if (previous && own && (nested || /\d/.test(own) === /\d/.test(previous))) {
			result[result.length - 1] += `\n${chunk}`;
		} else {
			result.push(chunk);
			previous = own ?? null;
		}
	}
	return result;
}

// The list that a paragraph of imported Markdown is, if it is one braille can show.
function importedList(body) {
	try {
		return parseListParagraph(body, 'markdown');
	} catch {
		return null; // translated as it stands, and flagged
	}
}

async function addMarkdownList(paraNode, list, table, forward) {
	const element = paraNode.push(tokens.LIST);
	element.kind = list.kind;
	for (const [i, { level, text }] of list.items.entries()) {
		const item = element.push(tokens.ITEM);
		item.level = level;
		if (list.kind === 'number') item.number = i + 1;
		// an item's wrapped lines are one line of text
		const joined = text.replace(/\s*\n\s*/g, ' ');
		const nodes = parseMarkdownProse(joined, { mathRe: MARKDOWN_MATH_AT_RE, strict: false });
		await addMarkdownNodes(item, nodes, paraNode, table, forward);
	}
}

/**
 * Translates print that is already split into text and math to braille: UEB for the text, Nemeth
 * for the math, with the Nemeth switch indicators around each piece of math (`_% ... _:`).
 *
 * Each text segment is translated together with what it touches, as fromMarkdown() does, so
 * contractions and punctuation next to the math come out as they would in running text. Unlike
 * fromMarkdown(), nothing in a text segment is read as Markdown: `*`, `_`, `#` and `$` are just
 * characters.
 *
 * Math it can't convert doesn't stop the rest: that segment's TeX source is written as text,
 * between `$` signs, and reported in `problems`, so a caller can show the TeX instead or try
 * another engine. A text character the table has no braille for is reported the same way.
 *
 * Needs configure() (the text goes through liblouis), unless `translateForward` is given.
 *
 * @param {Array<{type: 'text', value: string} | {type: 'math', value: string, format?: 'latex'}>} segments
 *   in reading order. Math is LaTeX without `$` delimiters.
 * @param {{ table?: string, math?: 'nemeth', translateForward?: (text: string, table: string) => Promise<string> }} [options]
 *   table: liblouis table for the text, e.g. `en-ueb-g2.ctb` (contracted, the default) or
 *   `en-ueb-g1.ctb` (uncontracted). math: the braille code for math; only `nemeth` so far.
 * @returns {Promise<{braille: string, problems: Array<{index: number, message: string}>}>}
 *   braille in braille ASCII (use ascii2Braille() for Unicode braille); `index` is the segment's
 *   position in `segments`.
 */
export async function translateSegments(segments, { table = defaultTable, math = 'nemeth', translateForward: forward } = {}) {
	if (!Array.isArray(segments)) throw new TypeError('translateSegments() takes an array of segments');
	segments.forEach((segment, index) => {
		if (!segment || (segment.type !== 'text' && segment.type !== 'math') || typeof segment.value !== 'string') {
			throw new TypeError(`segment ${index} must be {type: 'text' | 'math', value: string}`);
		}
	});
	if (math !== 'nemeth') throw new Error(`math: '${math}' is not supported yet; only 'nemeth' is`);
	if (!forward) {
		if (!liblouisReadyPromise) throw new Error('Call configure() before translateSegments(), or pass translateForward');
		await liblouisReadyPromise;
	}
	const translateFwd = (text) => (forward || defaultLiblouisTranslateForward)(text, table);

	// The shapes printContexts() reads: math is a stand-in word to the text beside it.
	const nodes = segments.map((segment) =>
		segment.type === 'text' ? { type: 'text', text: segment.value } : { type: 'math', body: segment.value }
	);
	const contexts = printContexts(nodes);
	const problems = [];
	const parts = [];
	for (const [index, segment] of segments.entries()) {
		const node = nodes[index];
		if (segment.type === 'text') {
			// spaces are the same in braille ASCII, and liblouis may drop a lone one
			if (segment.value.trim() === '') {
				parts.push(segment.value);
				continue;
			}
			const [left, right] = contexts.get(node);
			const braille = await translateInContext(segment.value, left, right, translateFwd);
			if (lacksCharacter(segment.value, braille)) {
				problems.push({ index, message: 'A character here has no braille in this table; its code is shown instead.' });
			}
			parts.push(braille);
			continue;
		}
		const format = segment.format ?? 'latex';
		try {
			if (format !== 'latex') throw new Error(`math format '${format}' is not supported; only 'latex' is`);
			parts.push(wrapNemeth(latex_to_nemeth(segment.value)));
		} catch (error) {
			problems.push({ index, message: error.message });
			parts.push(await translateFwd(`$${segment.value}$`));
		}
	}
	return { braille: parts.join(''), problems };
}

/**
 * Parses Markdown source into the same Element tree shape lex() builds from
 * braille, forward-translating recognized prose/bold/italic/math into
 * braille-ASCII as it goes (braille is still ground truth -- see the
 * webeditor plan's "Round-trip fidelity" notes for why, and what's
 * deliberately not built yet). Any construct this parser doesn't recognize
 * is never dropped: its raw source is forward-translated like ordinary
 * prose and the enclosing top-level node is flagged via `status`/
 * `errorPane`/`errorMessage` (same shape DualDocument.errors already reads).
 *
 * @param {string} text
 * @param {{ table?: string, translateForward?: (text: string, table: string) => Promise<string>, linesAreParagraphs?: boolean }} [options]
 *   linesAreParagraphs: join the derived braille paragraphs with a single newline instead of a blank
 *   line (see lex()); newlines *within* a Markdown paragraph (soft wraps) become spaces so they can't
 *   be mistaken for paragraph breaks.
 */
export async function fromMarkdown(text, { table = defaultTable, translateForward: forward, linesAreParagraphs = false } = {}) {
	if (typeof text !== 'string') throw new Error('Input must be a string');
	const translateFwd = forward || defaultLiblouisTranslateForward;

	const normalized = text.replace(/(\r\n|\n|\r)/g, '\n');
	elementIdCounter = 0;

	const separator = paragraphSeparatorFor(linesAreParagraphs);
	const parseTree = new Element(tokens.ROOT);
	parseTree.paragraphSeparator = separator;
	// Markdown source commonly has runs of 2+ blank lines between blocks --
	// split on any such run, unlike lex()'s exact '\n\n' split (braille
	// paragraphs are always exactly '\n\n'-separated by construction; Markdown
	// source isn't).
	const chunks = normalized.split(/\n{2,}/).filter((chunk) => chunk.trim() !== '');

	let fenced = false;
	let inList = false;
	for (const { text: paraSource } of joinHeadings(splitAtHeadings(joinLooseLists(chunks), 'markdown'), 'markdown')) {
		const paraNode = parseTree.push(tokens.PARA);
		paraNode.importedSource = paraSource;
		const { headings, body } = peelHeadings(paraSource);
		const list = fenced ? null : importedList(body);
		if ((paraSource.match(/^(?:```|~~~)/gm)?.length ?? 0) % 2) fenced = !fenced;
		// an indented paragraph after a list is more of its last item, which braille lists
		// can't hold
		if (inList && !list && /^ {1,3}\S/.test(paraSource)) {
			flagUnsupported(paraNode, 'A second paragraph in a list item is written as a paragraph of its own.');
		}
		inList = Boolean(list);
		for (const { level, text } of headings) {
			const heading = paraNode.push(tokens.HEADING);
			heading.level = level;
			const nodes = parseMarkdownProse(text, { mathRe: MARKDOWN_MATH_AT_RE, strict: false });
			await addMarkdownNodes(heading, nodes, paraNode, table, translateFwd);
		}
		if (list) await addMarkdownList(paraNode, list, table, translateFwd);
		else if (body.trim() !== '') await buildParaFromMarkdown(paraNode, body, table, translateFwd);
		if (headings.length > 0 || list) checkImportedLayout(paraNode, linesAreParagraphs);
		paraNode.check_for_equation();
	}

	// Braille is ground truth: derive sourceText/brailleRange the same way
	// lex()/assignTopLevelBrailleRanges() do, from each top-level node's own
	// (already-translated) content.
	const brailleParas = parseTree.children.map((node) =>
		linesAreParagraphs ? unwrappedBrailleTextOf(node) : paragraphBrailleOf(node)
	);
	parseTree.sourceText = brailleParas.join(separator);
	let cursor = 0;
	parseTree.children.forEach((node, i) => {
		const para = brailleParas[i];
		node.brailleRange = { start: cursor, end: cursor + para.length };
		cursor += para.length + separator.length;
	});

	return parseTree;
}
