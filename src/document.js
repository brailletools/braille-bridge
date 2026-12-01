// @ts-nocheck
// DualDocument: a canonical braille<->LaTeX document model that keeps both
// representations, plus per-top-level-node status, in sync at paragraph/equation
// granularity. Built on top of processFile.js's existing Element tree (lex()/
// to_latex()) rather than replacing it — see braille-bridge README and the
// webeditor side-by-side sync plan for the rationale.
//
// Terminology: "top-level nodes" are ROOT's direct children (PARA or EQUATION,
// after Element.check_for_equation() promotes single-Nemeth paragraphs). All
// editing/sync/error-tracking in this module operates at that granularity — not
// full-document, not per-character. See processFile.js's assignTopLevelBrailleRanges
// and the ROOT case of Element.to_latex() for where brailleRange/latexRange come from.

import {
	lex,
	fromMarkdown as parseMarkdown,
	tokens,
	translateForward as defaultTranslateForward,
	PARAGRAPH_SEPARATOR,
	paragraphRanges,
	normalizeAsciiBrailleAliases,
	LINE_PARAGRAPH_SEPARATOR,
	wrapNemeth
} from './processFile.js';
import { latex_to_nemeth } from './brailleMap.js';
import { latexProseToText } from './latexDocument.js';

const defaultTable = 'en-ueb-g2.ctb';

// Every node in `nodes` "owns" [node[rangeKey].start, next node's start) — gaps
// between nodes (e.g. the 2-char '\n\n' braille paragraph separator) belong to the
// preceding node. This gives a well-defined index for every offset in [0, textLength].
function findOwningIndex(nodes, rangeKey, offset) {
	for (let i = 0; i < nodes.length; i++) {
		const nextStart = i + 1 < nodes.length ? nodes[i + 1][rangeKey].start : Infinity;
		if (offset < nextStart) return i;
	}
	return nodes.length - 1;
}

// Common-prefix/common-suffix diff. The edited region is
// oldText[prefixLen, oldText.length - suffixLen) -> newText[prefixLen, newText.length - suffixLen).
// Good enough for locating "what changed" without a real diff library — callers only
// need the boundary of the edit, not a full character-level diff.
function diffRegion(oldText, newText) {
	const maxPrefix = Math.min(oldText.length, newText.length);
	let prefixLen = 0;
	while (prefixLen < maxPrefix && oldText[prefixLen] === newText[prefixLen]) prefixLen++;

	const maxSuffix = Math.min(oldText.length, newText.length) - prefixLen;
	let suffixLen = 0;
	while (
		suffixLen < maxSuffix &&
		oldText[oldText.length - 1 - suffixLen] === newText[newText.length - 1 - suffixLen]
	) {
		suffixLen++;
	}

	return { prefixLen, suffixLen };
}

function stripTrailingBlankLines(s) {
	return s.replace(/\n+$/, '');
}

// A rendering doesn't show a braille paragraph's indentation, so an edit in the LaTeX or
// Markdown pane can't have meant to remove it: put it back, unless the pane shows or has just
// been given indentation of its own.
function keepIndentation(newBraille, oldBraille, oldSlice, newSlice) {
	const indent = oldBraille.match(/^[ \t]*/)[0];
	if (!indent || /^[ \t]/.test(oldSlice) || /^(?:[ \t]*\r?\n)*[ \t]/.test(newSlice) || newBraille.trim() === '') {
		return newBraille;
	}
	return newBraille.replace(/^((?:[ \t]*\r?\n)*)[ \t]*/, (_, blankLines) => blankLines + indent);
}

// A single-line equation's latex is `$...$`; a multi-line Nemeth block is one or
// more `$$...$$\n` segments concatenated (see the NEMETH case of Element.to_latex()).
// Only the single inline-math case is unwrapped here — multi-line equations aren't
// yet editable from the LaTeX pane (documented limitation: the slice below won't
// match either pattern, latex_to_nemeth() will then throw on the raw `$$...$$\n$$...$$`
// text, and the edit safely surfaces as a sync error instead of corrupting anything).
function extractMathBody(latexSlice) {
	const s = stripTrailingBlankLines(latexSlice).trim();
	if (s.startsWith('$$') && s.endsWith('$$') && s.length >= 4) return s.slice(2, -2);
	if (s.startsWith('$') && s.endsWith('$') && s.length >= 2) return s.slice(1, -1);
	return s;
}

// Crude \textbf{}/\textit{}/\underline{} unwrap for editing prose from the LaTeX
// pane. Does not reconstruct BOLD/ITALIC/UNDERLINE node structure — editing
// markup from the LaTeX side currently degrades that node to plain text on the
// braille side. Documented phase-1 limitation, not a bug: full LaTeX markup
// round-tripping would need a real LaTeX parser, which nothing in this
// dependency graph provides.
function stripProseMarkup(latexSlice) {
	return latexProseToText(stripTrailingBlankLines(latexSlice));
}

// A PARA node's latex/markdown can mix prose and inline/display math (e.g.
// "can $ax = b$" — a STRING and a NEMETH child as siblings, which
// check_for_equation() only promotes to a pure EQUATION node when the PARA has
// *no other* children — most real documents mix a word with an equation on the
// same line, so this is the common case, not an edge case). Splits the slice
// into alternating prose/math segments so each can be translated through the
// right pipeline, instead of forward-translating the whole thing (literal
// "$"/"\" math syntax included) as if it were plain prose — which silently
// mistranslates real content instead of erroring. Shared by both the LaTeX and
// Markdown panes: both use the identical $.../$$...$$ math delimiter syntax
// (Pandoc's Markdown math extension matches LaTeX's), only the surrounding
// prose markup differs (\textbf{}/\textit{} vs. **/*, stripped separately by
// stripProseMarkup()/stripMarkdownMarkup() below).
function segmentMixedMathText(latexSlice) {
	const s = stripTrailingBlankLines(latexSlice);
	const segments = [];
	// A `\$` is a dollar sign in the prose (see escapeLatexProse()), not a math
	// delimiter. Inside inline math an escaped pair such as `\$` or `\\` is skipped
	// as a unit, so it can't end the math early either.
	const re = /(?<!\\)\$\$([\s\S]*?)(?<!\\)\$\$|(?<!\\)\$((?:\\[\s\S]|[^$\\])*)\$/g;
	let lastIndex = 0;
	let match;
	while ((match = re.exec(s)) !== null) {
		if (match.index > lastIndex) {
			segments.push({ type: 'prose', text: s.slice(lastIndex, match.index) });
		}
		const mathBody = match[1] !== undefined ? match[1] : match[2];
		segments.push({ type: 'math', text: mathBody });
		lastIndex = re.lastIndex;
	}
	if (lastIndex < s.length) {
		segments.push({ type: 'prose', text: s.slice(lastIndex) });
	}
	return segments;
}

// The print paragraphs of a slice of a LaTeX or Markdown pane, as `{ start, text }`: split at
// blank lines, other than ones inside `$$...$$`. `displayGap` says that a blank line before
// `$$` is only layout (see hasDisplayGap()). Paragraphs may be empty, at either end.
function splitPrintParagraphs(slice, displayGap) {
	const displays = [...slice.matchAll(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$/g)].map((m) => [m.index, m.index + m[0].length]);
	const paragraphs = [];
	let start = 0;
	// The gap takes only whole blank lines, so the next paragraph keeps its indentation.
	for (const { 0: gap, index } of slice.matchAll(/\r?\n(?:[ \t]*\r?\n)+/g)) {
		if (displays.some(([from, to]) => index >= from && index < to)) continue;
		if (displayGap && /^[ \t]*\$\$/.test(slice.slice(index + gap.length))) continue;
		paragraphs.push({ start, text: slice.slice(start, index) });
		start = index + gap.length;
	}
	const last = slice.slice(start);
	// Spaces alone after the last blank line are not a paragraph's indentation.
	paragraphs.push({ start, text: last.trim() === '' ? '' : last });
	return paragraphs;
}

// to_latex()/to_markdown() put a blank line between the text of a paragraph and display math
// that follows it, so in such a paragraph that blank line doesn't start a new one.
const hasDisplayGap = (rendering) => /\S[ \t]*\r?\n[ \t]*\r?\n\s*\$\$/.test((rendering ?? '').trimEnd());

const holdsMath = (node) => node.children.some((child) => child.token === tokens.NEMETH);

// A dollar sign left over outside math is math still being typed. Translating it as text
// would write the LaTeX into the braille, so report it and leave the braille alone.
function requireClosedMath(prose) {
	if (/(?<!\\)\$/.test(prose)) throw new Error('Unfinished math: a $ has no matching $.');
}

// Forward-translates a PARA node's latex text (or, from applyLatexEdit's partial-
// update path, just a touched sub-range of one) into braille-ASCII — segments
// prose vs inline/display math (see segmentMixedLatex's doc comment above) and
// translates each through the right pipeline. Shared by both the whole-node
// fallback path and the partial/child-region path below, so they build a
// replacement string the same way.
async function regenerateOneParaBraille(latexText, table, forward) {
	const parts = [];
	for (const segment of segmentMixedMathText(latexText)) {
		if (segment.type === 'math') {
			parts.push(wrapNemeth(latex_to_nemeth(segment.text)));
		} else {
			requireClosedMath(segment.text);
			const prose = stripProseMarkup(segment.text);
			if (prose === '') continue;
			// liblouis's translateString(..., backtranslate=false) returns
			// braille-ASCII text directly (e.g. "c " for "can", the grade-2
			// contraction) — NOT Unicode braille glyphs, despite the parallel
			// with defaultLiblouisTranslate's back-translate direction (which
			// takes Unicode braille IN). Running this back through
			// braille2Ascii() a second time fed it non-Unicode-braille input
			// and hit the same "undefined" sentinel bug from a different
			// angle. Use the result as-is; it's already in the ASCII-braille
			// form node.value expects (case doesn't affect which cell a basic
			// letter maps to, so liblouis's lowercase output round-trips fine
			// through ascii2Braille() later).
			parts.push(await forward(prose, table));
		}
	}
	return parts.join('');
}

// Markdown-pane mirror of stripProseMarkup() above: crude **bold**/*italic*/
// [text]{.underline} unwrap for editing prose from the Markdown pane. Same
// documented phase-1 limitation — doesn't reconstruct BOLD/ITALIC/UNDERLINE node
// structure, so editing markup from the Markdown side degrades that node to
// plain text on the braille side, same as editing \textbf{}/\textit{}/
// \underline{} from the LaTeX side does. Underline's bracket wrapper must be
// stripped before the bold/italic markers, in case a bold/italic span is nested
// inside it (e.g. "[**bold**]{.underline}").
function stripMarkdownMarkup(markdownSlice) {
	return stripTrailingBlankLines(markdownSlice)
		.replace(/\[([^\]]*)\]\{\.underline\}/g, '$1')
		.replace(/\*\*/g, '')
		.replace(/\*/g, '');
}

// Markdown-pane mirror of regenerateParaBraille() above.
async function regenerateOneParaBrailleFromMarkdown(markdownText, table, forward, hasMath) {
	const parts = [];
	for (const segment of segmentMixedMathText(markdownText)) {
		if (segment.type === 'math') {
			parts.push(wrapNemeth(latex_to_nemeth(segment.text)));
		} else {
			// in Markdown a lone dollar sign is ordinary text, so only a paragraph that holds
			// math is checked
			if (hasMath) requireClosedMath(segment.text);
			const prose = stripMarkdownMarkup(segment.text);
			if (prose === '') continue;
			parts.push(await forward(prose, table));
		}
	}
	return parts.join('');
}

// Braille for pane text that may hold several paragraphs: each is translated on its own and
// they are joined with the document's braille paragraph separator, so a paragraph break typed
// in the pane never depends on how the translator treats a newline.
// `layout` is `{ separator, displayGap }`.
async function regenerateParagraphs(text, { separator, displayGap }, regenerate) {
	const parts = [];
	for (const paragraph of splitPrintParagraphs(text, displayGap)) {
		// when each braille line is a paragraph, a line wrap in the pane must become a space
		const body =
			separator === LINE_PARAGRAPH_SEPARATOR ? stripTrailingBlankLines(paragraph.text).replace(/\s*\n\s*/g, ' ') : paragraph.text;
		parts.push(await regenerate(body));
	}
	return parts.join(separator);
}

export class DualDocument {
	constructor({ tree, table, translate, translateForward }) {
		this._tree = tree;
		this.table = table || defaultTable;
		this._translate = translate;
		this._translateForward = translateForward;
		this._nextDocId = 0;
		for (const node of this._tree.children) {
			node.docId = this._nextDocId++;
			// Only default to 'ok' if nothing has already flagged this node —
			// fromMarkdown() (processFile.js) may have already set status/
			// errorPane/errorMessage on a top-level node for content it couldn't
			// parse (e.g. an unrecognized block-level Markdown construct), and
			// that flag must survive construction, not get silently overwritten.
			if (node.status === undefined) {
				node.status = 'ok';
				node.errorPane = null;
				node.errorMessage = null;
			}
		}
	}

	/**
	 * Build a DualDocument from braille source, translating the whole thing once.
	 * translate/translateForward are optional back-/forward-translation overrides —
	 * mainly for tests that don't want to spin up the liblouis WASM worker. When
	 * omitted, translate
	 * falls back to processFile.js's own liblouis-worker default (requires
	 * configure() to have been called), and translateForward falls back to this
	 * module's imported translateForward (same requirement).
	 * @param {string} text
	 * @param {{ table?: string, translate?: Function, translateForward?: Function, linesAreParagraphs?: boolean }} [options]
	 *   linesAreParagraphs: treat every line as its own paragraph instead of requiring a blank
	 *   line between paragraphs (see lex()). Sticks to the document for all later edits.
	 */
	static async fromBraille(text, { table = defaultTable, translate, translateForward, linesAreParagraphs = false } = {}) {
		const tree = lex(text, { linesAreParagraphs });
		await tree.to_latex(table, translate);
		return new DualDocument({ tree, table, translate, translateForward });
	}

	/**
	 * Build a DualDocument from Markdown source (e.g. an uploaded .md file, or
	 * the result of running an uploaded .tex/.docx through Pandoc first, then
	 * to Markdown). Braille is still ground truth afterward — this only
	 * differs from fromBraille() in *how* the initial braille is derived (see
	 * processFile.js's fromMarkdown() for the parse). Eagerly renders LaTeX
	 * once, mirroring fromBraille()'s contract so .latexText/applyLatexEdit()
	 * are immediately usable — Markdown itself is deliberately NOT
	 * eagerly (re-)rendered here or by any edit path; call renderMarkdown()
	 * whenever it's actually needed (the user switches the second pane to
	 * Markdown, or downloads it) — see the webeditor plan's "Formats are
	 * rederived lazily" note for why.
	 * @param {string} text
	 * @param {{ table?: string, translate?: Function, translateForward?: Function }} [options]
	 */
	static async fromMarkdown(text, { table = defaultTable, translate, translateForward, linesAreParagraphs = false } = {}) {
		const tree = await parseMarkdown(text, { table, translateForward, linesAreParagraphs });
		await tree.to_latex(table, translate);
		return new DualDocument({ tree, table, translate, translateForward });
	}

	get brailleText() {
		return this._tree.sourceText;
	}

	/** Whether each braille line is its own paragraph (vs. paragraphs separated by blank lines). */
	get linesAreParagraphs() {
		return this._tree.paragraphSeparator === LINE_PARAGRAPH_SEPARATOR;
	}

	// Width of the gap between two top-level braille paragraphs in this document.
	get _separatorLength() {
		return (this._tree.paragraphSeparator ?? PARAGRAPH_SEPARATOR).length;
	}

	// lex() options that keep a re-lexed slice consistent with the rest of the document.
	get _lexOptions() {
		return { linesAreParagraphs: this.linesAreParagraphs };
	}

	/**
	 * Whatever LaTeX was last computed. Kept eagerly current by
	 * fromBraille()/applyBrailleEdit()/applyLatexEdit() — but NOT by
	 * applyMarkdownEdit(), which only touches .markdown (see its doc
	 * comment). If the document's most recent edit came through the Markdown
	 * pane, this getter can be stale; call renderLatex() instead whenever you
	 * can't be sure which pane was edited last (e.g. switching the live pane
	 * back to LaTeX).
	 */
	get latexText() {
		return this._tree.latex;
	}

	/**
	 * One-shot render of the current braille tree to LaTeX — recomputes
	 * .latex/.latexRange for every node from scratch (the same cost as a
	 * fresh load, not an incremental update). Safe to call any time; the
	 * result is always current regardless of which pane was edited most
	 * recently, unlike the .latexText getter above.
	 * @returns {Promise<string>}
	 */
	async renderLatex() {
		await this._tree.to_latex(this.table, this._translate);
		return this._tree.latex;
	}

	/**
	 * Whatever Markdown was last computed by renderMarkdown()/
	 * applyMarkdownEdit() (or by fromMarkdown()'s initial parse, though that
	 * doesn't populate this — see fromMarkdown()'s doc comment). Empty string
	 * if Markdown has never been rendered for this document yet. Same
	 * staleness caveat as .latexText, mirrored: NOT kept current by
	 * applyLatexEdit()/applyBrailleEdit() — call renderMarkdown() instead
	 * whenever you can't be sure which pane was edited last.
	 */
	get markdownText() {
		return this._tree.markdown;
	}

	/**
	 * One-shot render of the current braille tree to Markdown — recomputes
	 * .markdown/.markdownRange for every node from scratch (the same cost as
	 * a fresh load, not an incremental update). Call this whenever Markdown
	 * is actually needed; it is never kept in sync automatically by
	 * applyBrailleEdit()/applyLatexEdit() the way LaTeX is. Must be called at
	 * least once (e.g. when the user switches the live pane to Markdown)
	 * before applyMarkdownEdit() can be used — the latter relies on
	 * .markdownRange already being populated.
	 * @returns {Promise<string>}
	 */
	async renderMarkdown() {
		await this._tree.to_markdown(this.table, this._translate);
		return this._tree.markdown;
	}

	get topLevelNodes() {
		return this._tree.children;
	}

	nodeAtBrailleOffset(offset) {
		return this._tree.children[findOwningIndex(this._tree.children, 'brailleRange', offset)] ?? null;
	}

	nodeAtLatexOffset(offset) {
		return this._tree.children[findOwningIndex(this._tree.children, 'latexRange', offset)] ?? null;
	}

	label(node) {
		const nodes = this._tree.children;
		const idx = nodes.indexOf(node);
		if (idx === -1) return 'Unknown';
		const isEquation = node.token === tokens.EQUATION;
		const type = isEquation ? 'Equation' : 'Paragraph';
		let ordinal = 0;
		for (let i = 0; i <= idx; i++) {
			if ((nodes[i].token === tokens.EQUATION) === isEquation) ordinal++;
		}
		return `${type} ${ordinal}`;
	}

	/**
	 * Current out-of-sync or flagged nodes. Empty when fully synced. Includes
	 * both live-edit sync errors ('error', e.g. an edit spanning multiple
	 * paragraphs or invalid math) and import-time content that couldn't be
	 * semantically parsed ('unsupported', e.g. a Markdown construct
	 * fromMarkdown() doesn't model — see processFile.js's flagUnsupported())
	 * — the latter isn't a failure exactly, but the user should still be able
	 * to see which paragraphs were translated literally rather than parsed.
	 */
	get errors() {
		return this._tree.children
			.filter((n) => n.status === 'error' || n.status === 'unsupported')
			.map((n) => ({
				nodeId: n.docId,
				pane: n.errorPane,
				label: this.label(n),
				range: n.errorPane === 'latex' ? n.latexRange : n.errorPane === 'markdown' ? n.markdownRange : n.brailleRange,
				// `range` above can be null: e.g. a Markdown-import-time
				// 'unsupported' flag (see processFile.js's flagUnsupported())
				// is stamped before markdownRange has ever been computed, if
				// the caller hasn't rendered Markdown yet (renderMarkdown()
				// is lazy — see its doc comment). brailleRange is always
				// populated regardless, so callers that can't use `range`
				// directly (see webeditor's focusNode()) have a reliable
				// fallback instead of silently doing nothing.
				brailleRange: n.brailleRange,
				message: n.errorMessage
			}));
	}

	// Recomputes every top-level node's absolute brailleRange/latexRange from its
	// own (already-correct) WIDTH, cumulatively — used after any splice so ranges
	// stay contiguous (latex) / separated by the paragraph separator (braille; '\n\n', or '\n' in lines-are-paragraphs mode) without
	// needing per-edit delta-shifting math.
	_recomputeRanges(brailleText, latexText) {
		this._tree.sourceText = brailleText;
		this._tree.latex = latexText;
		let bCursor = 0;
		let lCursor = 0;
		this._tree.children.forEach((node) => {
			const bWidth = node.brailleRange.end - node.brailleRange.start;
			const lWidth = node.latexRange.end - node.latexRange.start;
			node.brailleRange = { start: bCursor, end: bCursor + bWidth };
			node.latexRange = { start: lCursor, end: lCursor + lWidth };
			bCursor += bWidth + this._separatorLength; // paragraph separator between braille paragraphs
			lCursor += lWidth; // latex top-level ranges are already contiguous
		});
	}

	// Markdown-pane mirror of _recomputeRanges() above, used by
	// applyMarkdownEdit() instead of applyLatexEdit()'s.
	_recomputeRangesMarkdown(brailleText, markdownText) {
		this._tree.sourceText = brailleText;
		this._tree.markdown = markdownText;
		let bCursor = 0;
		let mCursor = 0;
		this._tree.children.forEach((node) => {
			const bWidth = node.brailleRange.end - node.brailleRange.start;
			const mWidth = node.markdownRange.end - node.markdownRange.start;
			node.brailleRange = { start: bCursor, end: bCursor + bWidth };
			node.markdownRange = { start: mCursor, end: mCursor + mWidth };
			bCursor += bWidth + this._separatorLength; // paragraph separator between braille paragraphs
			mCursor += mWidth; // markdown top-level ranges are already contiguous
		});
	}

	// Lexes and renders the new braille for one top-level node after an edit in the `format`
	// pane ('latex' or 'markdown'), whose text for that node is now `paneSlice`. A paragraph
	// break typed there turns the node into several; each is given its share of the pane text.
	// Returns the replacement nodes and their braille, without changing the document.
	async _buildReplacement(node, braille, paneSlice, format, displayGap) {
		const separator = this._tree.paragraphSeparator ?? PARAGRAPH_SEPARATOR;
		const printed = splitPrintParagraphs(paneSlice, displayGap).filter((p) => p.text.trim() !== '');
		let ranges = paragraphRanges(normalizeAsciiBrailleAliases(braille), separator);
		if (printed.length > 1 || ranges.length > 1) {
			// a break at the very start or end of the node leaves nothing to make a paragraph of
			braille = ranges
				// drop blank lines and trailing space, but keep a paragraph's indentation
				.map(({ start, end }) => braille.slice(start, end).replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd())
				.filter(Boolean)
				.join(separator);
		}

		const subtree = lex(braille, this._lexOptions);
		await subtree[format === 'latex' ? 'to_latex' : 'to_markdown'](this.table, this._translate);
		const replacements = subtree.children;
		if (replacements.length !== Math.max(1, printed.length)) {
			throw new Error('Could not match the paragraphs of this edit to braille paragraphs.');
		}
		replacements.forEach((replacement, i) => {
			replacement.docId = i === 0 ? node.docId : this._nextDocId++;
			replacement.status = 'ok';
			replacement.errorPane = null;
			replacement.errorMessage = null;
			// Keep pane ranges consistent with the user-edited text, not the regenerated
			// one (subtree.latex/.markdown), which may normalize whitespace/markup.
			replacement[`${format}Range`] = {
				start: i === 0 ? 0 : printed[i].start,
				end: i + 1 < replacements.length ? printed[i + 1].start : paneSlice.length
			};
		});
		return { braille, replacements };
	}

	// Best-effort proportional cursor mapping: find the node containing the cursor
	// in the source pane, apply the same proportional offset within that node's
	// range in the target pane. Braille contractions and LaTeX/Markdown command
	// expansion mean this is NOT exact character-for-character — see plan §3 —
	// but it reliably keeps the cursor in the right node. Public (not just used
	// internally by applyBrailleEdit()/applyLatexEdit()/applyMarkdownEdit()) —
	// also the basis for the webeditor "jump to corresponding location in the
	// other pane" keyboard shortcut, which needs the same mapping on demand,
	// outside of an edit.
	mapCursor(sourceRangeKey, targetRangeKey, cursorOffset) {
		const nodes = this._tree.children;
		if (nodes.length === 0) return 0;
		const node = nodes[findOwningIndex(nodes, sourceRangeKey, cursorOffset)];
		const srcRange = node[sourceRangeKey];
		const tgtRange = node[targetRangeKey];
		if (!srcRange || !tgtRange) return tgtRange ? tgtRange.start : 0;
		const srcWidth = srcRange.end - srcRange.start;
		const relative = srcWidth > 0 ? Math.min(1, Math.max(0, (cursorOffset - srcRange.start) / srcWidth)) : 0;
		const tgtWidth = tgtRange.end - tgtRange.start;
		return Math.round(tgtRange.start + relative * tgtWidth);
	}

	/**
	 * Apply an edit made in the braille pane. newBrailleText is the pane's full,
	 * current value (not a diff/patch); cursorOffset is the caret position within it.
	 * Only the top-level node(s) touched by the edit are re-lexed/re-translated —
	 * see the module doc comment and plan §2 for why this is bounded to node
	 * granularity rather than full-document or full-AST-diff.
	 * @returns {Promise<{ latexText: string, latexCursor: number }>}
	 */
	async applyBrailleEdit(newBrailleText, cursorOffset) {
		if (newBrailleText === this.brailleText) {
			return { latexText: this.latexText, latexCursor: this.mapCursor('brailleRange', 'latexRange', cursorOffset) };
		}

		const oldBrailleText = this.brailleText;
		const nodes = this._tree.children;
		const delta = newBrailleText.length - oldBrailleText.length;

		// Which paragraphs changed is decided from the new text's own paragraph boundaries,
		// not just from where the edit happened: typing or deleting a math block marker can
		// merge or split paragraphs far from the caret. Skip the unchanged paragraphs at
		// both ends and re-lex everything between them.
		const newRanges = paragraphRanges(
			normalizeAsciiBrailleAliases(newBrailleText),
			this._tree.paragraphSeparator ?? PARAGRAPH_SEPARATOR
		);
		const unchanged = (node, range, shift) =>
			node.brailleRange.start + shift === range.start &&
			node.brailleRange.end + shift === range.end &&
			oldBrailleText.slice(node.brailleRange.start, node.brailleRange.end) ===
				newBrailleText.slice(range.start, range.end);
		const shortest = Math.min(nodes.length, newRanges.length);
		let head = 0;
		while (head < shortest && unchanged(nodes[head], newRanges[head], 0)) head++;
		let tail = 0;
		while (
			tail < shortest - head &&
			unchanged(nodes[nodes.length - 1 - tail], newRanges[newRanges.length - 1 - tail], delta)
		)
			tail++;
		// Both the old and the new region need at least one paragraph to splice.
		if (head + tail === shortest) {
			if (head > 0) head--;
			else tail--;
		}

		const regionFirst = head;
		const regionLast = nodes.length - 1 - tail;
		const regionSlice = newBrailleText.slice(newRanges[head].start, newRanges[newRanges.length - 1 - tail].end);

		const subtree = lex(regionSlice, this._lexOptions);
		await subtree.to_latex(this.table, this._translate);

		const replacedFirstNode = nodes[regionFirst];
		subtree.children.forEach((n, i) => {
			n.docId = i === 0 ? replacedFirstNode.docId : this._nextDocId++;
			n.status = 'ok';
			n.errorPane = null;
			n.errorMessage = null;
		});

		const regionLatexStart = nodes[regionFirst].latexRange.start;
		const regionLatexOldEnd = nodes[regionLast].latexRange.end;
		const newLatexText = this.latexText.slice(0, regionLatexStart) + subtree.latex + this.latexText.slice(regionLatexOldEnd);

		nodes.splice(regionFirst, regionLast - regionFirst + 1, ...subtree.children);
		this._recomputeRanges(newBrailleText, newLatexText);

		return { latexText: this.latexText, latexCursor: this.mapCursor('brailleRange', 'latexRange', cursorOffset) };
	}

	/**
	 * Apply an edit made in the LaTeX pane. newLatexText is the pane's full,
	 * current value; cursorOffset is the caret position within it. Unlike
	 * applyBrailleEdit, there is no LaTeX lexer to rediscover paragraph/equation
	 * boundaries, so this only succeeds when the edit stays within a single
	 * existing top-level node's range; on failure (parse error, or an edit that
	 * spans multiple nodes) the braille pane's content for the affected node(s) is
	 * left untouched and the node is flagged in `errors` instead — see plan §5.
	 * @returns {Promise<{ brailleText: string, brailleCursor: number, nodeError: string|null }>}
	 */
	async applyLatexEdit(newLatexText, cursorOffset) {
		if (newLatexText === this.latexText) {
			return {
				brailleText: this.brailleText,
				brailleCursor: this.mapCursor('latexRange', 'brailleRange', cursorOffset),
				nodeError: null
			};
		}

		const oldLatexText = this.latexText;
		const { prefixLen, suffixLen } = diffRegion(oldLatexText, newLatexText);
		const oldEditStart = prefixLen;
		const oldEditEnd = oldLatexText.length - suffixLen;

		const nodes = this._tree.children;
		const firstIdx = findOwningIndex(nodes, 'latexRange', oldEditStart);
		const lastIdx = oldEditEnd > oldEditStart ? findOwningIndex(nodes, 'latexRange', oldEditEnd - 1) : firstIdx;

		if (firstIdx !== lastIdx) {
			// Edit spans multiple top-level nodes: not resolvable at node granularity
			// (no LaTeX lexer to rediscover new boundaries). Flag every spanned node.
			const message =
				'Edit spans multiple paragraphs/equations — narrow the edit to a single paragraph or equation to sync.';
			for (let i = firstIdx; i <= lastIdx; i++) {
				nodes[i].status = 'error';
				nodes[i].errorPane = 'latex';
				nodes[i].errorMessage = message;
			}

			// Keep internal latex ranges monotonic/contiguous so future offset lookups
			// don't operate on stale positions. Since we can't re-lex LaTeX here, assign
			// the entire length delta to the last spanned node.
			const delta = newLatexText.length - oldLatexText.length;
			const last = nodes[lastIdx];
			last.latexRange = {
				start: last.latexRange.start,
				end: Math.max(last.latexRange.start, last.latexRange.end + delta)
			};
			this._recomputeRanges(this.brailleText, newLatexText);
			return {
				brailleText: this.brailleText,
				brailleCursor: this.mapCursor('latexRange', 'brailleRange', cursorOffset),
				nodeError: message
			};
		}

		const node = nodes[firstIdx];
		const delta = newLatexText.length - oldLatexText.length;
		const regionLatexStart = node.latexRange.start;
		const regionLatexNewEnd = node.latexRange.end + delta;
		const latexSlice = newLatexText.slice(regionLatexStart, regionLatexNewEnd);

		const separator = this._tree.paragraphSeparator ?? PARAGRAPH_SEPARATOR;
		const displayGap = hasDisplayGap(node.latex);
		const layout = { separator, displayGap };
		const regenerate = (text) =>
			regenerateParagraphs(text, layout, (paragraph) =>
				regenerateOneParaBraille(paragraph, this.table, this._translateForward || defaultTranslateForward)
			);

		let newBrailleForNode;
		let replacement;
		try {
			if (node.token === tokens.EQUATION && splitPrintParagraphs(latexSlice.trim(), false).length === 1) {
				const mathBody = extractMathBody(latexSlice);
				newBrailleForNode = wrapNemeth(latex_to_nemeth(mathBody));
			} else {
				// node.latex and latexSlice are both node-relative (0-based at this
				// node's own latex start), same coordinate space
				// assignParaChildBrailleRanges() stamped children's
				// latexRange/brailleRange in, so this diff needs no extra offset math
				// beyond what the document-level diff above already did.
				const children = node.children;
				const { prefixLen: childPrefixLen, suffixLen: childSuffixLen } = diffRegion(node.latex, latexSlice);
				const oldChildRegionStart = childPrefixLen;
				const oldChildRegionEnd = node.latex.length - childSuffixLen;

				// children only cover their own span text, not PARA-level glue outside
				// it (e.g. the trailing "\n\n" to_latex() appends, or display-math
				// spacing) -- unlike top-level nodes, whose ranges are extended by
				// findOwningIndex's "gap belongs to preceding node" convention. Splicing
				// is only safe when the edited region is actually inside the span the
				// children cover; otherwise findOwningIndex would silently clamp an
				// out-of-range offset onto the nearest child and corrupt it.
				const canSplice =
					// an equation being split into paragraphs has no child positions
					node.token === tokens.PARA &&
					node.childRangesReliable === true &&
					// child positions index this node's own rendering: use them only while
					// the pane still holds exactly that, not what a user typed over it
					node.latex === oldLatexText.slice(node.latexRange.start, node.latexRange.end) &&
					children.length > 0 &&
					oldChildRegionStart >= children[0].latexRange.start &&
					oldChildRegionEnd <= children[children.length - 1].latexRange.end;

				if (canSplice) {
					// Only forward-translate the actually-changed sub-range and splice it
					// into the node's existing (untouched) braille, instead of regenerating
					// the whole paragraph — see braille2latex#19.
					const childFirstIdx = findOwningIndex(children, 'latexRange', oldChildRegionStart);
					const childLastIdx =
						oldChildRegionEnd > oldChildRegionStart
							? findOwningIndex(children, 'latexRange', oldChildRegionEnd - 1)
							: childFirstIdx;

					const childRegionStart = children[childFirstIdx].latexRange.start;
					const childRegionNewEnd = children[childLastIdx].latexRange.end + delta;
					const newChildRegionLatex = latexSlice.slice(childRegionStart, childRegionNewEnd);

					const newBrailleForChildRegion = await regenerate(newChildRegionLatex);

					const oldNodeBrailleText = this.brailleText.slice(node.brailleRange.start, node.brailleRange.end);
					const childBrailleStart = children[childFirstIdx].brailleRange.start;
					const childBrailleOldEnd = children[childLastIdx].brailleRange.end;
					newBrailleForNode =
						oldNodeBrailleText.slice(0, childBrailleStart) +
						newBrailleForChildRegion +
						oldNodeBrailleText.slice(childBrailleOldEnd);
				} else {
					// No reliable child ranges for this node (e.g. a lexer edge case the
					// marker-only scan in processFile.js doesn't cover), no children at
					// all (empty paragraph), or the edited region falls outside every
					// child's actual latex coverage -- fall back to regenerating the
					// whole node, same as before braille2latex#19's fix.
					newBrailleForNode = await regenerate(latexSlice);
				}
			}
			newBrailleForNode = keepIndentation(
				newBrailleForNode,
				this.brailleText.slice(node.brailleRange.start, node.brailleRange.end),
				oldLatexText.slice(node.latexRange.start, node.latexRange.end),
				latexSlice
			);
			replacement = await this._buildReplacement(node, newBrailleForNode, latexSlice, 'latex', displayGap);
		} catch (error) {
			node.status = 'error';
			node.errorPane = 'latex';
			node.errorMessage = error?.message || String(error);
			node.latexRange = { start: regionLatexStart, end: regionLatexNewEnd };
			this._recomputeRanges(this.brailleText, newLatexText);
			return {
				brailleText: this.brailleText,
				brailleCursor: this.mapCursor('latexRange', 'brailleRange', cursorOffset),
				nodeError: node.errorMessage
			};
		}

		const newBrailleText =
			this.brailleText.slice(0, node.brailleRange.start) +
			replacement.braille +
			this.brailleText.slice(node.brailleRange.end);
		nodes.splice(firstIdx, 1, ...replacement.replacements);

		this._recomputeRanges(newBrailleText, newLatexText);

		return {
			brailleText: this.brailleText,
			brailleCursor: this.mapCursor('latexRange', 'brailleRange', cursorOffset),
			nodeError: null
		};
	}

	/**
	 * Markdown-pane mirror of applyLatexEdit() above — same bounded,
	 * single-top-level-node edit model (see that method's doc comment for the
	 * full rationale), substituting Markdown's emphasis markers (asterisk
	 * pairs for bold, single asterisks for italic) for LaTeX's \textbf{}/
	 * \textit{} (math delimiters are identical in both, so
	 * extractMathBody()/segmentMixedMathText() are reused as-is). Requires
	 * renderMarkdown() to have been called at least once first — see its doc
	 * comment.
	 * @returns {Promise<{ brailleText: string, brailleCursor: number, nodeError: string|null }>}
	 */
	async applyMarkdownEdit(newMarkdownText, cursorOffset) {
		if (newMarkdownText === this.markdownText) {
			return {
				brailleText: this.brailleText,
				brailleCursor: this.mapCursor('markdownRange', 'brailleRange', cursorOffset),
				nodeError: null
			};
		}

		const oldMarkdownText = this.markdownText;
		const { prefixLen, suffixLen } = diffRegion(oldMarkdownText, newMarkdownText);
		const oldEditStart = prefixLen;
		const oldEditEnd = oldMarkdownText.length - suffixLen;

		const nodes = this._tree.children;
		const firstIdx = findOwningIndex(nodes, 'markdownRange', oldEditStart);
		const lastIdx = oldEditEnd > oldEditStart ? findOwningIndex(nodes, 'markdownRange', oldEditEnd - 1) : firstIdx;

		if (firstIdx !== lastIdx) {
			const message =
				'Edit spans multiple paragraphs/equations — narrow the edit to a single paragraph or equation to sync.';
			for (let i = firstIdx; i <= lastIdx; i++) {
				nodes[i].status = 'error';
				nodes[i].errorPane = 'markdown';
				nodes[i].errorMessage = message;
			}

			const delta = newMarkdownText.length - oldMarkdownText.length;
			const last = nodes[lastIdx];
			last.markdownRange = {
				start: last.markdownRange.start,
				end: Math.max(last.markdownRange.start, last.markdownRange.end + delta)
			};
			this._recomputeRangesMarkdown(this.brailleText, newMarkdownText);
			return {
				brailleText: this.brailleText,
				brailleCursor: this.mapCursor('markdownRange', 'brailleRange', cursorOffset),
				nodeError: message
			};
		}

		const node = nodes[firstIdx];
		const delta = newMarkdownText.length - oldMarkdownText.length;
		const regionMarkdownStart = node.markdownRange.start;
		const regionMarkdownNewEnd = node.markdownRange.end + delta;
		const markdownSlice = newMarkdownText.slice(regionMarkdownStart, regionMarkdownNewEnd);

		const separator = this._tree.paragraphSeparator ?? PARAGRAPH_SEPARATOR;
		const displayGap = hasDisplayGap(node.markdown);
		const layout = { separator, displayGap };
		const hasMath = holdsMath(node);
		const regenerate = (text) =>
			regenerateParagraphs(text, layout, (paragraph) =>
				regenerateOneParaBrailleFromMarkdown(paragraph, this.table, this._translateForward || defaultTranslateForward, hasMath)
			);

		let newBrailleForNode;
		let replacement;
		try {
			if (node.token === tokens.EQUATION && splitPrintParagraphs(markdownSlice.trim(), false).length === 1) {
				const mathBody = extractMathBody(markdownSlice);
				newBrailleForNode = wrapNemeth(latex_to_nemeth(mathBody));
			} else {
				const children = node.children;
				const { prefixLen: childPrefixLen, suffixLen: childSuffixLen } = diffRegion(node.markdown, markdownSlice);
				const oldChildRegionStart = childPrefixLen;
				const oldChildRegionEnd = node.markdown.length - childSuffixLen;

				const canSplice =
					// an equation being split into paragraphs has no child positions
					node.token === tokens.PARA &&
					node.childRangesReliable === true &&
					// child positions index this node's own rendering: use them only while
					// the pane still holds exactly that, not what a user typed over it
					node.markdown === oldMarkdownText.slice(node.markdownRange.start, node.markdownRange.end) &&
					children.length > 0 &&
					oldChildRegionStart >= children[0].markdownRange.start &&
					oldChildRegionEnd <= children[children.length - 1].markdownRange.end;

				if (canSplice) {
					const childFirstIdx = findOwningIndex(children, 'markdownRange', oldChildRegionStart);
					const childLastIdx =
						oldChildRegionEnd > oldChildRegionStart
							? findOwningIndex(children, 'markdownRange', oldChildRegionEnd - 1)
							: childFirstIdx;

					const childRegionStart = children[childFirstIdx].markdownRange.start;
					const childRegionNewEnd = children[childLastIdx].markdownRange.end + delta;
					const newChildRegionMarkdown = markdownSlice.slice(childRegionStart, childRegionNewEnd);

					const newBrailleForChildRegion = await regenerate(newChildRegionMarkdown);

					const oldNodeBrailleText = this.brailleText.slice(node.brailleRange.start, node.brailleRange.end);
					const childBrailleStart = children[childFirstIdx].brailleRange.start;
					const childBrailleOldEnd = children[childLastIdx].brailleRange.end;
					newBrailleForNode =
						oldNodeBrailleText.slice(0, childBrailleStart) +
						newBrailleForChildRegion +
						oldNodeBrailleText.slice(childBrailleOldEnd);
				} else {
					newBrailleForNode = await regenerate(markdownSlice);
				}
			}
			newBrailleForNode = keepIndentation(
				newBrailleForNode,
				this.brailleText.slice(node.brailleRange.start, node.brailleRange.end),
				oldMarkdownText.slice(node.markdownRange.start, node.markdownRange.end),
				markdownSlice
			);
			replacement = await this._buildReplacement(node, newBrailleForNode, markdownSlice, 'markdown', displayGap);
		} catch (error) {
			node.status = 'error';
			node.errorPane = 'markdown';
			node.errorMessage = error?.message || String(error);
			node.markdownRange = { start: regionMarkdownStart, end: regionMarkdownNewEnd };
			this._recomputeRangesMarkdown(this.brailleText, newMarkdownText);
			return {
				brailleText: this.brailleText,
				brailleCursor: this.mapCursor('markdownRange', 'brailleRange', cursorOffset),
				nodeError: node.errorMessage
			};
		}

		const newBrailleText =
			this.brailleText.slice(0, node.brailleRange.start) +
			replacement.braille +
			this.brailleText.slice(node.brailleRange.end);
		nodes.splice(firstIdx, 1, ...replacement.replacements);

		this._recomputeRangesMarkdown(newBrailleText, newMarkdownText);

		return {
			brailleText: this.brailleText,
			brailleCursor: this.mapCursor('markdownRange', 'brailleRange', cursorOffset),
			nodeError: null
		};
	}
}
