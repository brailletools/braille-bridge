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
import { mergePrintEdit, splitPrintParagraphs } from './paneSync.js';
import { findHeadings } from './headings.js';
import { findList } from './lists.js';
import { awaitsText, headingsOf } from './printBlocks.js';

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

// A rendering doesn't show a braille paragraph's indentation, so an edit in the LaTeX or
// Markdown pane can't have meant to remove it: put it back, unless the pane shows or has just
// been given indentation of its own.
function keepIndentation(newBraille, oldBraille, oldSlice, newSlice) {
	const indent = oldBraille.match(/^[ \t]*/)[0];
	// (a heading's indentation is part of what makes it one, and is set when it is written)
	// (and a list's by its layout; a heading may not have text under it yet)
	const showsHeading = /^\s*(?:#{1,3}[ \t]|\\(?:sub){0,2}section\b)/.test(oldSlice);
	const laidOut = [oldBraille, newBraille].some((text) => {
		const lines = text.split(/\r?\n(?:\r?\n|$)/)[0].split('\n');
		return findHeadings(lines).length > 0 || findList(lines) !== null;
	});
	if (!indent || showsHeading || laidOut || /^[ \t]/.test(oldSlice) || /^(?:[ \t]*\r?\n)*[ \t]/.test(newSlice) || newBraille.trim() === '') {
		return newBraille;
	}
	return newBraille.replace(/^((?:[ \t]*\r?\n)*)[ \t]*/, (_, blankLines) => blankLines + indent);
}

// What an edited equation node holds: the math between `$...$` or `$$...$$`, or the whole
// text if the dollar signs were left off. Null if it is no longer just that, so the edit has to
// be read as a paragraph.
function equationBody(slice) {
	const s = slice.trim();
	// a heading or other prose markup put in the equation's place
	if (/^(?:\\(?:emph|underline|begin\{(?:itemize|enumerate)|(?:sub){0,2}section)\b|#{1,3}[ \t])/.test(s)) return null;
	// two lines of a list (one line beginning with "- " may well be math)
	if (/^(?:[-*+]|1\.)[ \t][^\n]*\n[ \t]*(?:[-*+]|2\.)[ \t]/.test(s)) return null;
	if (!/(?<!\\)\$/.test(s)) return s;
	const match = /^(\$\$?)((?:\\[\s\S]|[^$\\])*)\1$/.exec(s);
	return match ? match[2] : null;
}

// to_latex()/to_markdown() put a blank line between the text of a paragraph and display math
// that follows it, so in such a paragraph that blank line doesn't start a new one.
const hasDisplayGap = (rendering) => /\S[ \t]*\r?\n[ \t]*\r?\n\s*\$\$/.test((rendering ?? '').trimEnd());

const holdsMath = (node) => node.token === tokens.NEMETH || node.children.some(holdsMath);

// A single-line equation node, which is edited as math alone.
const isInlineEquation = (node) => node.token === tokens.EQUATION && !(node.children[0].value || '').includes('\n');

export class DualDocument {
	constructor({ tree, table, translate, translateForward }) {
		this._tree = tree;
		this.table = table || defaultTable;
		this._translate = translate;
		this._translateForward = translateForward;
		this._nextDocId = 0;
		// set when the LaTeX no longer matches the braille (after a Markdown edit)
		this._latexStale = false;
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
		this._latexStale = false;
		this._forgetSpanGroups();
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
		this._forgetSpanGroups();
		return this._tree.markdown;
	}

	// A fresh rendering puts every node's own range back.
	_forgetSpanGroups() {
		for (const node of this._tree.children) delete node.spanGroup;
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

	// Recomputes every top-level node's absolute brailleRange and its range in the `format`
	// pane from its own (already-correct) WIDTH, cumulatively — used after any splice so
	// ranges stay contiguous (pane) / separated by the paragraph separator (braille; '\n\n',
	// or '\n' in lines-are-paragraphs mode) without needing per-edit delta-shifting math.
	_recomputeRanges(format, brailleText, paneText) {
		const rangeKey = `${format}Range`;
		this._tree.sourceText = brailleText;
		this._tree[format] = paneText;
		let bCursor = 0;
		let paneCursor = 0;
		this._tree.children.forEach((node) => {
			const bWidth = node.brailleRange.end - node.brailleRange.start;
			const paneWidth = node[rangeKey].end - node[rangeKey].start;
			node.brailleRange = { start: bCursor, end: bCursor + bWidth };
			node[rangeKey] = { start: paneCursor, end: paneCursor + paneWidth };
			bCursor += bWidth + this._separatorLength; // paragraph separator between braille paragraphs
			paneCursor += paneWidth; // top-level pane ranges are already contiguous
		});
		// a braille edit leaves the LaTeX current; a Markdown edit leaves it behind
		this._latexStale = format === 'markdown';
	}

	// Lexes and renders the new braille for one top-level node after an edit in the `format`
	// pane ('latex' or 'markdown'), whose text for that node is now `paneSlice`. A paragraph
	// break typed there turns the node into several; each is given its share of the pane text.
	// Returns the replacement nodes and their braille, without changing the document.
	async _buildReplacement(node, braille, paneSlice, format, displayGap) {
		const separator = this._tree.paragraphSeparator ?? PARAGRAPH_SEPARATOR;
		const printed = splitPrintParagraphs(paneSlice, displayGap, format).filter((p) => p.text.trim() !== '');
		let ranges = paragraphRanges(normalizeAsciiBrailleAliases(braille), separator);
		if (printed.length > 1 || ranges.length > 1) {
			// a break at the very start or end of the node leaves nothing to make a paragraph of
			braille = ranges
				// drop blank lines and trailing space, but keep a paragraph's indentation
				.map(({ start, end }) => braille.slice(start, end).replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd())
				.filter(Boolean)
				.join(separator);
		}

		// A heading with nothing under it yet stays a heading here, though braille loaded
		// from a file would read it as ordinary text.
		const trailingHeadings = printed.some((p) => headingsOf(p.text, format).length > 0);
		const subtree = lex(braille, { ...this._lexOptions, trailingHeadings });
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
		// braille is kept with \n line endings, as lex() reads it
		cursorOffset -= newBrailleText.slice(0, cursorOffset).match(/\r(?=\n)/g)?.length ?? 0;
		newBrailleText = newBrailleText.replace(/\r\n?/g, '\n');
		// an edit in the Markdown pane leaves the LaTeX behind: catch up before splicing into it
		if (this._latexStale) await this.renderLatex();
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

		// nodes left together by a pane edit across them are replaced together
		const together = (a, b) => nodes[a]?.spanGroup !== undefined && nodes[a].spanGroup === nodes[b]?.spanGroup;
		while (head > 0 && together(head, head - 1)) head--;
		while (tail > 0 && together(nodes.length - 1 - tail, nodes.length - tail)) tail--;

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
		this._forgetSpanGroups();
		this._recomputeRanges('latex', newBrailleText, newLatexText);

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
	 * Braille for anything the edit didn't change is kept as it was (see paneSync.js).
	 * @returns {Promise<{ brailleText: string, brailleCursor: number, nodeError: string|null }>}
	 */
	async applyLatexEdit(newLatexText, cursorOffset) {
		return await this._applyPaneEdit('latex', newLatexText, cursorOffset);
	}

	/**
	 * Markdown-pane mirror of applyLatexEdit() above — same bounded,
	 * single-top-level-node edit model (see that method's doc comment for the
	 * full rationale), with Markdown's emphasis markers (asterisk pairs for bold,
	 * single asterisks for italic, `[...]{.underline}`) in place of LaTeX's
	 * \textbf{}/\textit{}/\emph{}/\underline{}. Requires renderMarkdown() to have been
	 * called at least once first — see its doc comment.
	 * @returns {Promise<{ brailleText: string, brailleCursor: number, nodeError: string|null }>}
	 */
	async applyMarkdownEdit(newMarkdownText, cursorOffset) {
		return await this._applyPaneEdit('markdown', newMarkdownText, cursorOffset);
	}

	async _applyPaneEdit(format, newText, cursorOffset) {
		const rangeKey = `${format}Range`;
		const result = (nodeError) => ({
			brailleText: this.brailleText,
			brailleCursor: this.mapCursor(rangeKey, 'brailleRange', cursorOffset),
			nodeError
		});
		const oldText = format === 'latex' ? this.latexText : this.markdownText;
		if (newText === oldText) return result(null);

		const { prefixLen, suffixLen } = diffRegion(oldText, newText);
		const oldEditStart = prefixLen;
		const oldEditEnd = oldText.length - suffixLen;

		const nodes = this._tree.children;
		let firstIdx = findOwningIndex(nodes, rangeKey, oldEditStart);
		let lastIdx = oldEditEnd > oldEditStart ? findOwningIndex(nodes, rangeKey, oldEditEnd - 1) : firstIdx;
		const spansNodes = firstIdx !== lastIdx;
		// Nodes left behind by an edit across several of them can't be told apart in the
		// pane any more, so they are edited together until they are in step again.
		const groups = new Set(nodes.slice(firstIdx, lastIdx + 1).map((n) => n.spanGroup));
		groups.delete(undefined);
		const grouped = (n) => n.spanGroup !== undefined && groups.has(n.spanGroup);
		const alreadyGrouped = groups.size === 1 && nodes.slice(firstIdx, lastIdx + 1).every(grouped);
		while (firstIdx > 0 && grouped(nodes[firstIdx - 1])) firstIdx--;
		while (lastIdx + 1 < nodes.length && grouped(nodes[lastIdx + 1])) lastIdx++;
		const delta = newText.length - oldText.length;
		const regionStart = nodes[firstIdx][rangeKey].start;
		const sliceTo = (idx) => newText.slice(regionStart, Math.max(regionStart, nodes[idx][rangeKey].end + delta));
		// A heading of level 2 or 3 shares its braille paragraph with the text after it, so
		// one typed at the end of a node is edited along with the next.
		while (
			lastIdx + 1 < nodes.length &&
			awaitsText(splitPrintParagraphs(sliceTo(lastIdx), false, format).filter((p) => p.text.trim() !== '').at(-1)?.text ?? '', format)
		) {
			lastIdx++;
		}
		const region = nodes.slice(firstIdx, lastIdx + 1);
		const regionNewEnd = Math.max(regionStart, region[region.length - 1][rangeKey].end + delta);
		const slice = newText.slice(regionStart, regionNewEnd);

		// Flags the whole region and leaves the braille as it is.
		const fail = (message) => {
			const group = region.length > 1 ? region[0].docId : undefined;
			region.forEach((node, i) => {
				node.status = 'error';
				node.errorPane = format;
				node.errorMessage = message;
				node.spanGroup = group;
				node[rangeKey] = i === 0 ? { start: regionStart, end: regionNewEnd } : { start: regionNewEnd, end: regionNewEnd };
			});
			this._recomputeRanges(format, this.brailleText, newText);
			return result(message);
		};

		if (spansNodes && !alreadyGrouped) {
			// Edit spans multiple top-level nodes: not resolvable at node granularity
			// (there is no LaTeX/Markdown lexer to rediscover new boundaries).
			return fail('Edit spans multiple paragraphs/equations — narrow the edit to a single paragraph or equation to sync.');
		}

		const node = region[0];
		const separator = this._tree.paragraphSeparator ?? PARAGRAPH_SEPARATOR;
		const oldBraille = this.brailleText.slice(node.brailleRange.start, region[region.length - 1].brailleRange.end);
		let replacement;
		let displayGap;
		try {
			// how this braille is rendered, which is what the pane held before it was edited
			let rendering = '';
			for (const each of region) {
				if (!each[format]) await each[format === 'latex' ? 'to_latex' : 'to_markdown'](this.table, this._translate);
				rendering += each[format];
			}
			displayGap = region.some((each) => hasDisplayGap(each[format]));

			const body = region.length === 1 && isInlineEquation(node) ? equationBody(slice) : null;
			let braille =
				body !== null
					? wrapNemeth(latex_to_nemeth(body))
					: await mergePrintEdit({
							braille: oldBraille,
							oldPrint: rendering,
							newPrint: slice,
							nodes: region,
							format,
							separator,
							displayGap,
							// in Markdown a lone dollar sign is ordinary text, so only a paragraph
							// that holds math is checked
							closedMath: region.some(holdsMath),
							table: this.table,
							forward: this._translateForward || defaultTranslateForward
						});
			braille = keepIndentation(braille, oldBraille, rendering, slice);
			replacement = await this._buildReplacement(node, braille, slice, format, displayGap);
		} catch (error) {
			return fail(error?.message || String(error));
		}

		const newBrailleText =
			this.brailleText.slice(0, node.brailleRange.start) +
			replacement.braille +
			this.brailleText.slice(region[region.length - 1].brailleRange.end);
		nodes.splice(firstIdx, region.length, ...replacement.replacements);
		this._recomputeRanges(format, newBrailleText, newText);

		return result(null);
	}
}
