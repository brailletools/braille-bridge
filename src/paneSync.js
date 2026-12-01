// Braille for text edited in the LaTeX or Markdown pane.
//
// The pane shows a rendering of the braille. Given that rendering, the braille it came from
// and the text the pane holds now, mergePrintEdit() keeps the braille of everything that was
// not changed byte for byte (words, spacing, line breaks, typeform indicators, math) and
// translates only what is new. Formatting is always taken from the pane's current text, so
// it follows what was typed. The result is parsed again and its formatting compared with the
// pane's; if they differ the edit is refused rather than written.
//
// Both sides are reduced to "atoms" -- words and math -- each inside a chain of spans.

import {
	lex,
	tokens,
	MARKERS,
	passageMarkers,
	paragraphRanges,
	normalizeAsciiBrailleAliases,
	wrapNemeth,
	LINE_PARAGRAPH_SEPARATOR
} from './processFile.js';
import { latex_to_nemeth, nemeth_display_lines, nemeth_to_latex } from './brailleMap.js';
import { translateInContext, lacksCharacter, STAND_IN } from './context.js';
import { nemethDisplayChunkLines } from './nemeth/blocks.js';
import { parseLatexProse, parseMarkdownProse } from './printMarkup.js';
import {
	splitAtHeadings,
	joinHeadings,
	peelHeadings,
	headingsOf,
	latexListRanges,
	parseListParagraph
} from './printBlocks.js';
import { findList, layoutItem } from './lists.js';
import { findHeadings, layoutHeading } from './headings.js';

const BLOCK = 'BLOCK'; // a Nemeth block spanning several lines
const HEADING = 'HEADING'; // followed by its level
const isHeading = (span) => span.type.startsWith(HEADING);
// (U+2800 is the blank braille cell, which a back-translator may leave in print.)
const SPACE = /[ \t\r\n\u2800]/;
const UNSUPPORTED_LIST = "This list can't be written in braille as typed.";
const UNSUPPORTED_FORMATTING =
	"This paragraph's formatting can't be kept when editing it here; edit it in braille.";

export function stripTrailingBlankLines(s) {
	return s.replace(/[\r\n]+$/, '');
}

// --- print ---------------------------------------------------------------------------

// The print paragraphs of a slice of a LaTeX or Markdown pane, as `{ start, text }`: split at
// blank lines, other than ones inside `$$...$$`. `displayGap` says that a blank line before
// `$$` is only layout (see hasDisplayGap() in document.js). Paragraphs may be empty, at either
// end. Headings also divide paragraphs, as `format` writes them (see printBlocks.js).
export function splitPrintParagraphs(slice, displayGap, format) {
	const displays = [...slice.matchAll(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$/g)].map((m) => [m.index, m.index + m[0].length]);
	// nor do the blank lines inside a LaTeX list end its paragraph
	if (format === 'latex') displays.push(...latexListRanges(slice));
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
	return format ? joinHeadings(splitAtHeadings(paragraphs, format), format) : paragraphs;
}

// The paragraphs of a slice of a pane, each parsed: `{ atoms, nodes, lead, trail }`.
function parsePrint(slice, { format, separator, displayGap, closedMath }) {
	let unclosed = false; // an earlier paragraph has `*` that could still be closed
	const lines = separator === LINE_PARAGRAPH_SEPARATOR;
	return splitPrintParagraphs(slice, displayGap, format).map((paragraph) => {
		let text = stripTrailingBlankLines(paragraph.text.replace(/\r\n?/g, '\n'));
		let headings = [];
		let unpaired = false;
		const markdown = (source) => {
			const nodes = parseMarkdownProse(source, { closedMath });
			// A paragraph break typed inside emphasis would leave its markers as text.
			if (unclosed && nodes.unpaired.closes) {
				throw new Error('Bold and italic cannot continue across a paragraph break.');
			}
			unclosed ||= nodes.unpaired.opens;
			unpaired ||= nodes.unpaired.any;
			return nodes;
		};
		if (format === 'markdown') {
			const peeled = peelHeadings(text);
			headings = peeled.headings.map(({ level, text }) => ({ type: 'heading', level, children: markdown(text) }));
			if (headings.length > 0) text = peeled.body;
		}
		// when each braille line is a paragraph, a line wrap in the pane must become a space
		if (lines) text = text.replace(/\s*\n\s*/g, ' ');
		const body = format === 'latex' ? parseLatexProse(text) : markdown(text);
		const between = headings.flatMap((heading) => [heading, { type: 'text', text: '\n\n' }]);
		const nodes = headings.length > 0 ? [...between, ...body] : body;
		if (lines && nodes.some((node) => node.type === 'heading')) {
			throw new Error('Headings are not written in braille when each line is a paragraph.');
		}
		return { ...flattenPrint(nodes), unpaired };
	});
}

function flattenPrint(nodes) {
	const atoms = [];
	let gap = '';
	let lead = null;
	const add = (atom) => {
		atom.gap = gap;
		lead ??= gap;
		gap = '';
		atoms.push(atom);
	};
	const walk = (list, path) => {
		for (const node of list) {
			if (node.type === 'text') {
				for (const part of node.text.match(/[ \t\r\n\u2800]+|[^ \t\r\n\u2800]+/g) ?? []) {
					if (SPACE.test(part[0])) gap += part;
					else add({ kind: 'word', text: part, path });
				}
			} else if (node.type === 'math') {
				if (node.body.trim() !== '') add({ kind: 'math', body: node.body, display: node.display, node, path });
			} else {
				const type = node.type === 'heading' ? HEADING + node.level : node.type;
				walk(node.children, [...path, { type }]);
			}
		}
	};
	walk(nodes, []);
	// (the blank lines after a heading that ends the text are not spacing to keep)
	const trail = atoms.length ? gap.replace(/\n[\s\S]*$/, '') : '';
	return { atoms, nodes, lead: lead ?? gap, trail };
}

// --- braille -------------------------------------------------------------------------

// Atoms of one paragraph of braille, following lex(). Returns null for anything this scan
// does not model (unfinished or nested math).
function scanParagraph(text, from, to, atoms, outer = [], spaceBefore = '') {
	let path = outer;
	let word = null; // start of the word being read
	let space = spaceBefore;
	let passage = null; // capitals or grade 1 passage the next word is in
	const add = (atom) => {
		atom.space = space;
		space = '';
		atoms.push(atom);
	};
	const flush = (end) => {
		if (word === null) return;
		const cells = text.slice(word, end);
		if (/,,,|;;;/.test(cells)) passage ??= {};
		add({ kind: 'word', start: word, end, path, passage });
		if (/[,;]'/.test(cells)) passage = null;
		word = null;
	};

	let i = from;
	while (i < to) {
		if (SPACE.test(text[i])) {
			flush(i);
			// word scope ends with its word
			const scoped = path.findIndex((span) => span.scope === 'word');
			if (scoped !== -1) path = path.slice(0, scoped);
			space += text[i++];
			continue;
		}
		const marker = i + 1 < to ? MARKERS[text.substr(i, 2)] : undefined;
		if (!marker) {
			word ??= i;
			i++;
			continue;
		}
		if (marker.span === tokens.NEMETH) {
			if (marker.kind === 'close') {
				word ??= i;
				i += 2;
				continue;
			}
			flush(i);
			const end = text.indexOf('_:', i + 2);
			const nested = text.indexOf('_%', i + 2);
			if (end === -1 || end >= to || (nested !== -1 && nested < end)) return null;
			addMath(text, i, end + 2, path, add);
			i = end + 2;
			continue;
		}
		if (marker.kind === 'close') {
			const open = path.map((span) => span.type).lastIndexOf(marker.span);
			if (open === -1) {
				word ??= i; // a stray indicator is just part of its word
			} else if (path.slice(open + 1).some((span) => span.scope !== 'word')) {
				return null; // overlapping typeforms
			} else {
				flush(i);
				path[open].close = text.slice(i, i + 2);
				path = path.slice(0, open);
			}
			i += 2;
			continue;
		}
		flush(i);
		const span = {
			type: marker.span,
			scope: marker.kind === 'open' ? 'passage' : marker.kind,
			open: text.slice(i, i + 2),
			close: ''
		};
		i += 2;
		if (marker.kind !== 'symbol') path = [...path, span];
		else if (i < to && !SPACE.test(text[i])) {
			add({ kind: 'word', start: i, end: i + 1, path: [...path, span], passage });
			i++;
		}
	}
	flush(to);
	return space;
}

// The atoms of the math from `start` to `end`: one, or for a block that spans lines one for
// each equation shown, with the indicators kept as the open and close of a BLOCK span.
function addMath(text, start, end, path, add) {
	const value = text.slice(start + 2, end - 2);
	if (!value.includes('\n')) {
		if (value.trim() !== '') add({ kind: 'math', start, end, path });
		return;
	}
	const lines = [];
	let at = start + 2;
	for (const line of value.split('\n')) {
		lines.push({ start: at, end: at + line.length, text: line });
		at += line.length + 1;
	}
	const chunks = nemethDisplayChunkLines(value, nemeth_to_latex).map(({ from, to }) => {
		const first = lines[from];
		const last = lines[to - 1];
		return {
			start: first.start + first.text.length - first.text.trimStart().length,
			end: last.start + last.text.trimEnd().length
		};
	});
	if (chunks.length === 0) return;
	const block = {
		type: BLOCK,
		scope: 'passage',
		open: text.slice(start, chunks[0].start),
		close: text.slice(chunks[chunks.length - 1].end, end)
	};
	chunks.forEach((chunk, i) => {
		const atom = { kind: 'math', ...chunk, path: [...path, block], block };
		add(atom);
		// the line breaks between equations are the spacing between them
		if (i > 0) atom.space = text.slice(chunks[i - 1].end, chunk.start);
	});
}

// Scans a paragraph heading by heading, as lex() reads it. Returns its trailing space.
function scanBlocks(text, start, end, atoms, separator, trailing) {
	const lines = text.slice(start, end).split('\n');
	const headings = separator === LINE_PARAGRAPH_SEPARATOR ? [] : findHeadings(lines, { trailing });
	const offsets = [start];
	for (const line of lines) offsets.push(offsets[offsets.length - 1] + line.length + 1);
	let from = start;
	let space = '';
	for (const heading of headings) {
		const span = { type: HEADING + heading.level, scope: 'passage', open: '', close: '' };
		const to = offsets[heading.to] - 1;
		space = scanParagraph(text, from, to, atoms, [span], space);
		if (space === null) return null;
		space += '\n';
		from = Math.min(offsets[heading.to], end);
	}
	return scanParagraph(text, from, end, atoms, [], space);
}

// `trailing`: the region holds headings, which may have no text under them yet.
function scanBraille(braille, separator, trailing) {
	const text = normalizeAsciiBrailleAliases(braille);
	const atoms = [];
	const paragraphs = [];
	for (const { start, end } of paragraphRanges(text, separator)) {
		const first = atoms.length;
		const trail = scanBlocks(text, start, end, atoms, separator, trailing);
		if (trail === null) return null;
		if (atoms.length > first) paragraphs.push({ start, end, first, last: atoms.length - 1, trail });
	}
	return { atoms, paragraphs };
}

// --- matching the old rendering to the braille ---------------------------------------

const formattingOf = (atom) => atom.path.filter((span) => span.type !== BLOCK);

// Spans that cover exactly the same atoms may be nested either way round without changing
// anything (and Markdown's `***x***` can't say which is outside). Puts each such set of
// spans in the order `rank` gives.
function orderNesting(atoms, rank) {
	const extent = new Map();
	atoms.forEach((atom, i) => {
		for (const span of atom.path) extent.set(span, [extent.get(span)?.[0] ?? i, i]);
	});
	const together = (a, b) => extent.get(a)[0] === extent.get(b)[0] && extent.get(a)[1] === extent.get(b)[1];
	for (const atom of atoms) {
		const path = [...atom.path];
		for (let i = 0, j = 1; i < path.length; i = j++) {
			while (j < path.length && path[j].type !== BLOCK && together(path[i], path[j])) j++;
			if (path[i].type !== BLOCK) path.splice(i, j - i, ...path.slice(i, j).sort((a, b) => rank(a) - rank(b)));
		}
		atom.path = path;
	}
}

const TYPE_ORDER = [tokens.BOLD, tokens.ITALIC, tokens.UNDERLINE];
// (a heading, which is not in the list, is always outermost)
const byType = (span) => TYPE_ORDER.indexOf(span.type);

// Splits atoms into math atoms and runs of words that share their formatting.
function units(atoms) {
	const result = [];
	atoms.forEach((atom) => {
		const path = formattingOf(atom);
		const last = result[result.length - 1];
		if (
			atom.kind === 'word' &&
			last?.kind === 'word' &&
			last.paragraph === atom.paragraph &&
			last.path.length === path.length &&
			path.every((span, i) => span === last.path[i])
		) {
			last.atoms.push(atom);
		} else result.push({ kind: atom.kind, path, paragraph: atom.paragraph, atoms: [atom] });
	});
	return result;
}

// Ties each atom of the old rendering to its braille. Returns the atoms with a `braille`
// property, or null if the two don't correspond.
function align(printParagraphs, scan) {
	const printed = [];
	const filled = printParagraphs.filter((p) => p.atoms.length > 0);
	if (filled.length !== scan.paragraphs.length) return null;
	filled.forEach((paragraph, p) => {
		paragraph.atoms.forEach((atom) => printed.push({ ...atom, paragraph: p }));
		const { first, last } = scan.paragraphs[p];
		for (let i = first; i <= last; i++) scan.atoms[i].paragraph = p;
	});

	// compare with copies, so each side keeps its own order of nesting
	const copies = (atoms) => atoms.map((atom) => ({ ...atom }));
	const comparable = copies(scan.atoms);
	orderNesting(comparable, byType);
	orderNesting(printed, byType);
	const ours = units(printed);
	const theirs = units(comparable);
	if (ours.length !== theirs.length) return null;
	const spans = new Map(); // print span -> braille span
	const taken = new Set();
	let index = 0;
	for (let u = 0; u < ours.length; u++) {
		const a = ours[u];
		const b = theirs[u];
		if (a.kind !== b.kind || a.paragraph !== b.paragraph || a.path.length !== b.path.length) return null;
		for (let i = 0; i < a.path.length; i++) {
			if (a.path[i].type !== b.path[i].type) return null;
			if (!spans.has(a.path[i])) {
				if (taken.has(b.path[i])) return null;
				spans.set(a.path[i], b.path[i]);
				taken.add(b.path[i]);
			} else if (spans.get(a.path[i]) !== b.path[i]) return null;
		}
		const split = a.atoms.length === b.atoms.length;
		a.atoms.forEach((atom, i) => {
			const first = scan.atoms[comparable.indexOf(b.atoms[split ? i : 0])];
			const last = scan.atoms[comparable.indexOf(b.atoms[split ? i : b.atoms.length - 1])];
			atom.index = index++;
			atom.braille = {
				first,
				last,
				// words that can't be told apart in the braille are kept or replaced together
				fused: split ? null : a,
				passage: first.passage ?? null
			};
		});
	}
	return printed;
}

// --- comparing the old and new print ---------------------------------------------------

function sameAtom(a, b) {
	if (a.kind !== b.kind) return false;
	if (a.kind === 'word') return a.text === b.text;
	if (a.body.trim() === b.body.trim()) return true;
	try {
		return latex_to_nemeth(a.body) === latex_to_nemeth(b.body);
	} catch {
		return false;
	}
}

const MAX_COMPARISONS = 4e6;

// A longest common subsequence: `match[j]` is the old atom kept as new atom j.
function matchAtoms(old, next) {
	const match = new Array(next.length).fill(null);
	let head = 0;
	const shortest = Math.min(old.length, next.length);
	while (head < shortest && sameAtom(old[head], next[head])) {
		match[head] = old[head];
		head++;
	}
	let tail = 0;
	while (tail < shortest - head && sameAtom(old[old.length - 1 - tail], next[next.length - 1 - tail])) {
		match[next.length - 1 - tail] = old[old.length - 1 - tail];
		tail++;
	}
	const n = old.length - head - tail;
	const m = next.length - head - tail;
	if (n === 0 || m === 0 || n * m > MAX_COMPARISONS) return match;
	const same = (i, j) => sameAtom(old[head + i], next[head + j]);
	const length = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			length[i][j] = same(i, j) ? length[i + 1][j + 1] + 1 : Math.max(length[i + 1][j], length[i][j + 1]);
		}
	}
	for (let i = 0, j = 0; i < n && j < m; ) {
		if (same(i, j) && length[i][j] === length[i + 1][j + 1] + 1) {
			match[head + j] = old[head + i];
			i++;
			j++;
		} else if (length[i + 1][j] >= length[i][j + 1]) i++;
		else j++;
	}
	return match;
}

// Whether atom i is written against its neighbour on the given side, with no space between.
function gluedInPrint(atoms, i, side) {
	const later = side < 0 ? i : i + 1;
	if (later <= 0 || later >= atoms.length) return false;
	return atoms[later].paragraph === atoms[later - 1].paragraph && atoms[later].gap === '';
}

// The same for the braille of an old atom.
function gluedInBraille(old, atom, side) {
	const edge = side < 0 ? atom.braille.first : atom.braille.last;
	const other = old[side < 0 ? atom.index - 1 : atom.index + 1];
	if (!other || other.paragraph !== atom.paragraph) return false;
	if (other.braille.first === atom.braille.first) return gluedInPrint(old, atom.index, side);
	return (side < 0 ? edge : other.braille.first).space === '';
}

// liblouis writes cells it can't translate as their dot numbers, `\45/`.
const UNKNOWN_CELLS = /\\\d+\//;

// A word holding such a mark can be kept or deleted, but not retyped: translating the mark
// would write its characters in place of the braille cells it stands for.
function checkUnknownCells(old, next, match) {
	const kept = new Set(match);
	const holdsMark = (atom) => atom.kind === 'word' && UNKNOWN_CELLS.test(atom.text);
	if (old.some((atom) => holdsMark(atom) && !kept.has(atom)) && next.some((atom, j) => holdsMark(atom) && !match[j])) {
		throw new Error("A word holding braille that couldn't be translated (shown like \\45/) can't be changed here; edit it in braille.");
	}
}

// Drops matches whose braille can't be reused where the atom now is.
function checkMatches(old, next, match) {
	// a word's braille can depend on what it touches
	match.forEach((atom, j) => {
		if (!atom || atom.kind !== 'word') return;
		if ([-1, 1].some((side) => gluedInBraille(old, atom, side) !== gluedInPrint(next, j, side))) match[j] = null;
	});
	// groups are kept only whole and in order
	for (const key of ['fused', 'passage']) {
		const groups = new Map();
		for (const atom of old) {
			const group = atom.braille[key];
			if (group) groups.set(group, [...(groups.get(group) ?? []), atom]);
		}
		for (const members of groups.values()) {
			const at = members.map((atom) => match.indexOf(atom));
			let whole = at.every((j, i) => j !== -1 && j === at[0] + i);
			if (whole && key === 'fused') {
				const run = units(next).find((unit) => unit.atoms.includes(next[at[0]]));
				whole = run.atoms.length === members.length;
			}
			if (!whole) for (const j of at) if (j !== -1) match[j] = null;
		}
	}
}

// --- writing the braille ---------------------------------------------------------------

const contains = (path, span) => path.includes(span);

const headingOf = (atom) => atom.path.find(isHeading);

const hasPrint = (node) =>
	node.type === 'text' ? node.text.trim() !== '' : node.type === 'math' ? node.body.trim() !== '' : node.children.some(hasPrint);

// A span's shape. One holding nothing but another span reads the same either way round.
function spanShape(type, inner, ownText) {
	const only = /^([A-Z+]+)\((.*)\)$/s.exec(inner);
	let depth = 0;
	const whole = only && [...only[2]].every((c) => (depth += c === '(' ? 1 : c === ')' ? -1 : 0) >= 0);
	if (ownText || !whole) return `${type}(${ownText ? '.' : ''}${inner})`;
	return `${[type, ...only[1].split('+')].sort().join('+')}(${only[2]})`;
}

// What a parsed pane is made of, ignoring the text: its formatting and math. treeShape() says
// the same of a document tree.
function printShape(nodes, mathCount) {
	let shape = '';
	for (const node of nodes) {
		if (node.type === 'math') shape += 'm'.repeat(mathCount(node));
		else if (node.type === 'heading' && hasPrint(node)) {
			shape += `${HEADING}${node.level}(${printShape(node.children, mathCount)})`;
		} else if (node.type !== 'text' && hasPrint(node)) {
			const ownText = node.children.some((child) => child.type === 'text' && child.text.trim() !== '');
			shape += spanShape(node.type, printShape(node.children, mathCount), ownText);
		}
	}
	return shape;
}

const mathLines = (value) => {
	if (value.trim() === '') return 0;
	return value.includes('\n') ? nemeth_display_lines(value).length : 1;
};

const holdsList = (element) => element.token === tokens.LIST || (element.children ?? []).some(holdsList);

const holdsHeading = (element) => element.token === tokens.HEADING || (element.children ?? []).some(holdsHeading);

const holdsBlock = (element) =>
	(element.token === tokens.NEMETH && (element.value || '').includes('\n')) || element.children.some(holdsBlock);

function hasContent(element) {
	return Boolean(element.value?.trim()) || element.children.some(hasContent);
}

/** The shape (see printShape()) of document tree elements. */
export function treeShape(elements) {
	let shape = '';
	for (const element of elements) {
		if (element.token === tokens.NEMETH) shape += 'm'.repeat(mathLines(element.value || ''));
		else if (element.token === tokens.PARA || element.token === tokens.EQUATION) shape += treeShape(element.children);
		else if (element.token === tokens.HEADING && hasContent(element)) {
			shape += `${HEADING}${element.level}(${treeShape(element.children)})`;
		} else if (element.token !== tokens.STRING && hasContent(element)) {
			const ownText =
				Boolean(element.value?.trim()) ||
				element.children.some((child) => child.token === tokens.STRING && child.value?.trim());
			shape += spanShape(element.token, treeShape(element.children), ownText);
		}
	}
	return shape;
}

// Translates atoms `from` to `to` (exclusive), which are words sharing their formatting.
async function translateRun(next, from, to, table, forward) {
	const atoms = next.slice(from, to);
	const print = atoms.map((atom, i) => (i === 0 ? '' : atom.gap) + atom.text).join('');
	// what the run is written against, without a space between
	const beside = (i) => (next[i].kind === 'math' ? STAND_IN : next[i].text);
	const left = from > 0 && gluedInPrint(next, from, -1) ? beside(from - 1) : '';
	const right = to < next.length && gluedInPrint(next, to - 1, 1) ? beside(to) : '';
	const split = print.split('\n');
	const lines = [];
	// line by line, so a line break never depends on how the translator treats a newline
	for (const [i, line] of split.entries()) {
		const braille =
			line === ''
				? ''
				: await translateInContext(line, i === 0 ? left : '', i === split.length - 1 ? right : '', (text) =>
						forward(text, table)
					);
		// a translator that fails by returning nothing must not delete the text
		if (line.trim() !== '' && braille.trim() === '') throw new Error(`Could not translate ${JSON.stringify(line)}.`);
		if (lacksCharacter(line, braille)) {
			throw new Error(`${JSON.stringify(line)} has a character with no braille in this table.`);
		}
		lines.push(braille);
	}
	return lines.join('\n');
}

// The pieces of braille that make up the new text, in order.
async function buildPieces(next, match, table, forward) {
	const runs = units(next);
	const pieces = [];
	for (const run of runs) {
		for (let i = 0; i < run.atoms.length; ) {
			const j = run.atoms[i].index;
			const old = match[j];
			if (old) {
				let count = 1;
				if (old.braille.fused) while (match[j + count]?.braille.fused === old.braille.fused) count++;
				pieces.push({ from: j, to: j + count - 1, old: old.braille, oldFrom: old.index, oldTo: old.index + count - 1 });
				i += count;
			} else if (run.kind === 'math') {
				let math = latex_to_nemeth(next[j].body);
				const inBlock = next[j].path.some((span) => span.type === BLOCK);
				if (inBlock) math = math.replace(/^\n+|\n+$/g, '');
				const text = math.trim() === '' ? '' : inBlock ? math : wrapNemeth(math);
				pieces.push({ from: j, to: j, old: null, text, math });
				i++;
			} else {
				let end = i + 1;
				while (end < run.atoms.length && !match[run.atoms[end].index]) end++;
				const text = await translateRun(next, j, j + end - i, table, forward);
				pieces.push({ from: j, to: j + end - i - 1, old: null, text });
				i = end;
			}
		}
	}
	return pieces;
}

// Gives each new span the braille span it continues, if it does.
function continueSpans(next, match, old) {
	const source = new Map(); // new span -> braille span
	const claimed = new Set();
	const all = [...new Set(next.flatMap((atom) => atom.path))];
	const claim = (span, candidates) => {
		for (const atom of candidates) {
			const found = formattingOf(atom.braille.first).find((b) => b.type === span.type && !claimed.has(b));
			if (found) {
				source.set(span, found);
				claimed.add(found);
				return;
			}
		}
	};
	for (const span of all) {
		claim(span, next.filter((atom) => contains(atom.path, span) && match[atom.index]).map((atom) => match[atom.index]));
	}
	// a span whose text was all replaced takes over from one that stood in the same place
	for (const span of all) {
		if (source.has(span)) continue;
		const members = next.filter((atom) => contains(atom.path, span));
		let from = members[0].index;
		let to = members[members.length - 1].index;
		while (from > 0 && !match[from - 1]) from--;
		while (to + 1 < next.length && !match[to + 1]) to++;
		const after = from > 0 ? match[from - 1].index : -1;
		const before = to + 1 < next.length ? match[to + 1].index : old.length;
		claim(span, old.slice(after + 1, before));
	}
	return source;
}

// Spans that continue braille ones are nested as those were.
function nestAsBefore(next, old, source) {
	const depth = new Map();
	for (const atom of old) atom.braille.first.path.forEach((span, i) => depth.set(span, i));
	orderNesting(next, (span) => {
		if (isHeading(span)) return -1;
		return source.has(span) ? depth.get(source.get(span)) : 100 + byType(span);
	});
}

// The open and close indicators to write for each span.
function chooseIndicators(next, pieces, source) {
	const indicators = new Map();
	for (const span of new Set(next.flatMap((atom) => atom.path))) {
		if (span.type === BLOCK) {
			indicators.set(span, blockIndicators(next, span));
			continue;
		}
		if (isHeading(span)) {
			// shown by layout alone (see layOutHeadings())
			indicators.set(span, { open: '', close: '', source: source.get(span) });
			continue;
		}
		const was = source.get(span);
		const inside = pieces.filter((piece) => contains(next[piece.from].path, span));
		const last = inside[inside.length - 1];
		const after = next[last.to + 1];
		const ends = !after || after.paragraph !== next[last.to].paragraph;
		const content = inside
			.map((piece, i) => (i > 0 && next[piece.from].gap ? ' ' : '') + (piece.old ? piece.cells : piece.text))
			.join('');
		let keep = Boolean(was);
		// word scope ends with its word, unless a terminator ends it within the word
		if (was?.scope === 'word') keep = !SPACE.test(content) && (was.close !== '' || ends || after.gap !== '');
		if (was?.scope === 'symbol') keep = content.length === 1 && next[last.to].path.at(-1) === span;
		if (keep && was.scope === 'passage' && was.close === '' && !ends) keep = false; // it ran to the end
		indicators.set(span, keep ? { open: was.open, close: was.close, source: was } : passageMarkers(span.type));
	}
	return indicators;
}

// Whether the braille between two kept pieces can be copied: the same indicators open and
// close there as before.
function sameBoundary(oldBefore, oldAfter, newBefore, newAfter, indicators) {
	const olds = (a, b) => (a ? a.path.filter((span) => !b || !contains(b.path, span)) : []);
	const news = (a, b) => (a ? a.path.filter((span) => !b || !contains(b.path, span)) : []);
	const same = (was, now) =>
		was.length === now.length && now.every((span, i) => indicators.get(span).source === was[i]);
	return (
		same(olds(oldBefore, oldAfter), news(newBefore, newAfter)) &&
		same(olds(oldAfter, oldBefore), news(newAfter, newBefore))
	);
}

const blockOf = (atom) => atom.path.find((span) => span.type === BLOCK);

function assemble(next, newParagraphs, old, oldParagraphs, scan, pieces, indicators, braille, separator) {
	const lines = separator === LINE_PARAGRAPH_SEPARATOR;
	// spacing typed in the pane, as braille: never a paragraph break
	const typed = (gap) => {
		const spaces = gap.replace(/\u2800/g, ' ');
		return lines ? spaces.replace(/\s*\n\s*/g, ' ') : spaces.replace(/\n(?:[ \t]*\n)+/g, '\n');
	};
	const opens = (a, b) => (b ? b.path.filter((span) => !a || !contains(a.path, span)) : []);
	const closes = (a, b) => (a ? a.path.filter((span) => !b || !contains(b.path, span)).reverse() : []);
	const write = (a, b, space) =>
		closes(a, b)
			.map((span) => indicators.get(span).close)
			.join('') +
		space +
		opens(a, b)
			.map((span) => indicators.get(span).open)
			.join('');

	let p = -1;
	return newParagraphs
		.map((paragraph) => {
			if (paragraph.atoms.length === 0) return '';
			p++;
			const mine = pieces.filter((piece) => next[piece.from].paragraph === p);
			let out = '';
			mine.forEach((piece, k) => {
				const atom = next[piece.from];
				const prior = mine[k - 1];
				const before = prior && next[prior.to];
				const was = piece.old && old[piece.oldFrom];
				if (!prior) {
					// the start of the paragraph: its indentation and opening indicators
					const section = was && scan.paragraphs[was.paragraph];
					if (
						was &&
						piece.old.first === scan.atoms[section.first] &&
						paragraph.lead === oldParagraphs[was.paragraph].lead &&
						sameBoundary(null, piece.old.first, null, atom, indicators)
					) {
						out += braille.slice(section.start, piece.old.first.start);
					} else out += write(null, atom, paragraph.lead);
				} else if (
					piece.old &&
					prior.old &&
					prior.oldTo + 1 === piece.oldFrom &&
					old[prior.oldTo].paragraph === was.paragraph &&
					atom.gap === was.gap &&
					sameBoundary(prior.old.last, piece.old.first, before, atom, indicators)
				) {
					out += braille.slice(prior.old.last.end, piece.old.first.start);
				} else {
					let space = typed(atom.gap);
					// keep the braille's own line breaks where the pane's spacing is unchanged
					if (prior.old && sameGap(old, prior.oldTo + 1, atom.gap)) space = scan.atoms[prior.old.last.index + 1].space;
					else if (piece.old && sameGap(old, piece.oldFrom, atom.gap)) space = piece.old.first.space;
					// equations of one block are on lines of their own
					const block = blockOf(atom);
					if (block && block === blockOf(before)) {
						const was = [prior.old && scan.atoms[prior.old.last.index + 1], piece.old?.first].find(
							(other) => other?.block === block && other.space.includes('\n')
						);
						space = was ? was.space : '\n';
					}
					// a heading is on its own lines
					if (headingOf(before) !== headingOf(atom)) {
						const was = [prior.old && scan.atoms[prior.old.last.index + 1], piece.old?.first].find(
							(other) => other?.space.includes('\n')
						);
						// text that moves under a heading keeps its indentation
						const indent = !headingOf(atom) && piece.old ? piece.old.first.space.replace(/^[\s\S]*\n/, '') : '';
						space = was ? was.space : `\n${indent}`;
					}
					out += write(before, atom, space);
				}
				out += piece.old ? piece.cells : piece.text;
			});
			const last = mine[mine.length - 1];
			if (!last) return paragraph.lead;
			const atom = next[last.to];
			const was = last.old && old[last.oldTo];
			const section = was && scan.paragraphs[was.paragraph];
			if (
				was &&
				last.old.last === scan.atoms[section.last] &&
				paragraph.trail === oldParagraphs[was.paragraph].trail &&
				sameBoundary(last.old.last, null, atom, null, indicators)
			) {
				out += braille.slice(last.old.last.end, section.end);
			} else out += write(atom, null, paragraph.trail);
			return layOutHeadings(out, paragraph, mine, next, scan, braille, separator);
		})
		.join(separator);
}

// Sets a paragraph's headings out as headings. One that reads as before keeps its braille.
function layOutHeadings(out, paragraph, pieces, next, scan, braille, separator) {
	const headings = [...new Set(pieces.map((piece) => headingOf(next[piece.from])).filter(Boolean))];
	if (headings.length === 0) {
		// a paragraph must not come to look like a heading through where its lines now end
		const lines = out.split('\n');
		if (separator === LINE_PARAGRAPH_SEPARATOR || findHeadings(lines).length === 0 || lines.length < 2) return out;
		return `${lines[0]} ${lines.slice(1).join('\n').trimStart()}`;
	}
	const old = new Map(); // level and cells -> the heading as it was
	for (const span of new Set(scan.atoms.map(headingOf).filter(Boolean))) {
		const members = scan.atoms.filter((atom) => headingOf(atom) === span);
		const from = braille.lastIndexOf('\n', members[0].start) + 1;
		const end = braille.indexOf('\n', members[members.length - 1].end);
		const lines = braille.slice(from, end === -1 ? braille.length : end);
		old.set(`${span.type} ${lines.trim()}`, lines);
	}
	// each heading is the cells of its pieces, which start where the last one ended
	let rest = out;
	const parts = headings.map((span) => {
		const mine = pieces.filter((piece) => headingOf(next[piece.from]) === span);
		const after = next[mine[mine.length - 1].to + 1];
		let end = rest.length;
		if (after && after.paragraph === next[mine[0].from].paragraph) {
			let at = 0;
			for (const piece of mine) {
				const cells = piece.old ? piece.cells : piece.text;
				at = rest.indexOf(cells, at) + cells.length;
			}
			end = rest.indexOf('\n', at);
		}
		const cells = rest.slice(0, end);
		rest = rest.slice(end + 1);
		const kept = old.get(`${span.type} ${cells.trim()}`);
		return kept ?? layoutHeading(cells, Number(span.type.slice(HEADING.length)));
	});
	const last = pieces[pieces.length - 1];
	return (headingOf(next[last.to]) ? parts : [...parts, rest]).join('\n');
}

// Whether the old print had this spacing before atom i, within a paragraph.
function sameGap(old, i, gap) {
	return i > 0 && i < old.length && old[i].paragraph === old[i - 1].paragraph && old[i].gap === gap;
}

// The multi-line math block each new equation belongs to, as `blocks[j]`. Kept equations
// stay in theirs. A new display equation joins the block whose equation it replaces, or the
// block of an equation it is next to.
function assignBlocks(old, next, match) {
	const blocks = match.map((atom) => atom?.braille.first.block ?? null);
	const joins = (j) => !match[j] && next[j].kind === 'math' && next[j].display;
	// edited equations, in the stretches between kept atoms
	let after = -1; // old index of the last kept atom
	for (let j = 0; j < next.length; j++) {
		if (match[j]) {
			after = match[j].index;
			continue;
		}
		let end = j;
		while (end < next.length && !match[end]) end++;
		const replaced = old.slice(after + 1, end < next.length ? match[end].index : old.length);
		const were = replaced.filter((atom) => atom.kind === 'math').map((atom) => atom.braille.first.block);
		const now = [];
		for (let i = j; i < end; i++) if (joins(i)) now.push(i);
		now.forEach((i, k) => (blocks[i] = were[k] ?? null));
		j = end - 1;
	}
	// added equations
	const beside = (i, j) => next[i]?.kind === 'math' && next[i].paragraph === next[j].paragraph && blocks[i];
	for (let j = 1; j < next.length; j++) if (joins(j) && !blocks[j]) blocks[j] = beside(j - 1, j) || null;
	for (let j = next.length - 2; j >= 0; j--) if (joins(j) && !blocks[j]) blocks[j] = beside(j + 1, j) || null;
	return blocks;
}

// The indicators around a multi-line block. A block left with one equation on one line would
// read as inline math, so it is then given its indicators on lines of their own.
function blockIndicators(next, block) {
	const members = next.map((atom, i) => (contains(atom.path, block) ? i : -1)).filter((i) => i !== -1);
	const alone = members.some(
		(i) => ![i - 1, i + 1].some((j) => members.includes(j) && next[j].paragraph === next[i].paragraph)
	);
	if (alone && !`${block.open}${block.close}`.includes('\n')) return { open: '_%\n', close: '\n_:', source: block };
	return { open: block.open, close: block.close, source: block };
}

/**
 * @param {object} edit
 * @param {string} edit.braille the braille of the region being edited
 * @param {string} edit.oldPrint how that braille is rendered in the pane's format
 * @param {string} edit.newPrint what the pane holds for it now
 * @param {object[]} edit.nodes the region's document nodes
 * @param {'latex'|'markdown'} edit.format
 * @param {string} edit.separator the braille paragraph separator
 * @param {boolean} edit.displayGap see splitPrintParagraphs()
 * @param {boolean} edit.closedMath report a `$` without a partner (always done for LaTeX)
 * @param {string} edit.table
 * @param {(text: string, table: string) => Promise<string>} edit.forward
 * @returns {Promise<string>} the new braille for the region
 * @throws {Error} if the new text can't be written in braille
 */
export async function mergePrintEdit(edit) {
	const { braille, format, separator, displayGap, table, forward, nodes } = edit;
	const isList = (paragraph) => parseListParagraph(paragraph.text, format) !== null;
	// Retyping the first word of `*these words*` leaves `* ` there, which would begin a list.
	if (format === 'markdown' && !nodes.some(holdsList) && /BOLD|ITALIC/.test(treeShape(nodes))) {
		if (/^[ \t]*\*[ \t]/m.test(edit.newPrint)) {
			throw new Error('Unfinished bold or italic: a * has no partner. (Write - to begin a list.)');
		}
	}
	if (nodes.some(holdsList) || splitPrintParagraphs(edit.newPrint, displayGap, format).some(isList)) {
		return await mergeListEdit(edit);
	}
	const newParagraphs = parsePrint(edit.newPrint, { format, separator, displayGap, closedMath: edit.closedMath });
	// Part way through retyping emphasized words, the markers don't pair up: writing them
	// into the braille as asterisks would lose the formatting.
	if (newParagraphs.some((paragraph) => paragraph.unpaired) && /BOLD|ITALIC/.test(treeShape(nodes))) {
		throw new Error('Unfinished bold or italic: a * has no partner. (Write \\* for an asterisk.)');
	}
	const next = [];
	newParagraphs
		.filter((paragraph) => paragraph.atoms.length > 0)
		.forEach((paragraph, p) => {
			for (const atom of paragraph.atoms) next.push({ ...atom, paragraph: p, index: next.length });
		});

	let oldParagraphs = null;
	let old = null;
	let scan = null;
	try {
		oldParagraphs = parsePrint(edit.oldPrint, { format, separator, displayGap, closedMath: false });
		// If our own rendering doesn't read back as the same formatting, the pane's text can't
		// be trusted to say what formatting there is now.
		const rendered = oldParagraphs.map((p) => printShape(p.nodes, (node) => (node.body.trim() === '' ? 0 : 1))).join('');
		if (rendered !== treeShape(nodes)) oldParagraphs = null;
		oldParagraphs = oldParagraphs && oldParagraphs.filter((p) => p.atoms.length > 0);
		scan = scanBraille(braille, separator, nodes.some(holdsHeading));
		if (oldParagraphs && scan) old = align(oldParagraphs, scan);
	} catch {
		oldParagraphs = null;
	}
	if (!oldParagraphs && treeShape(nodes).includes('(')) throw new Error(UNSUPPORTED_FORMATTING);
	if (!old) {
		if (nodes.some(holdsBlock)) throw new Error("This paragraph's equations can't be edited here; edit them in braille.");
		old = [];
		scan = { atoms: [], paragraphs: [] };
	}
	scan.atoms.forEach((atom, i) => (atom.index = i));

	const match = matchAtoms(old, next);
	if (old.length > 0) checkMatches(old, next, match);
	checkUnknownCells(old, next, match);
	const blocks = assignBlocks(old, next, match);
	next.forEach((atom, j) => {
		if (blocks[j]) atom.path = [...atom.path, blocks[j]];
	});

	const source = continueSpans(next, match, old);
	nestAsBefore(next, old, source);
	const pieces = await buildPieces(next, match, table, forward);
	for (const piece of pieces) {
		if (piece.old) piece.cells = braille.slice(piece.old.first.start, piece.old.last.end);
	}
	const indicators = chooseIndicators(next, pieces, source);
	const result = assemble(next, newParagraphs, old, oldParagraphs, scan, pieces, indicators, braille, separator);

	// Read the braille back: it must have the formatting and math the pane has.
	for (const piece of pieces) {
		const { node } = next[piece.from];
		if (node) node.equations = piece.old ? 1 : mathLines(piece.math);
	}
	const expected = newParagraphs.map((paragraph) => printShape(paragraph.nodes, (node) => node.equations ?? 0)).join('');
	// a heading typed before its text is written all the same
	const readBack = lex(result, {
		linesAreParagraphs: separator === LINE_PARAGRAPH_SEPARATOR,
		trailingHeadings: next.some(headingOf)
	});
	if (treeShape(readBack.children) !== expected) {
		throw new Error('This formatting, or this order of headings and text, cannot be written in braille.');
	}
	return result;
}

// --- lists ---------------------------------------------------------------------------------
//
// A list is laid out item by item (see lists.js), so a region that holds one is edited
// paragraph by paragraph: unchanged paragraphs and items keep their braille, and the text of
// a changed item is merged like any other text and then set out again.

// What two pieces of pane text have in common apart from spacing. (Indentation counts: it
// nests a Markdown list's items.)
const printKey = (text) =>
	text
		.split(/\r?\n/)
		.map((line) => line.replace(/(?<=\S)[ \t]+/g, ' ').trimEnd())
		.join('\n')
		.trim();

// Matches new entries to old ones: first those whose keys are the same, in order, then what
// is left between two such matches, one for one. Returns `{ same, from }` for each new one.
function pairUp(oldKeys, newKeys) {
	const n = oldKeys.length;
	const m = newKeys.length;
	const length = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			length[i][j] =
				oldKeys[i] === newKeys[j] ? length[i + 1][j + 1] + 1 : Math.max(length[i + 1][j], length[i][j + 1]);
		}
	}
	const result = new Array(m).fill(null);
	let spare = []; // old entries since the last match
	let waiting = []; // new ones
	const settle = () => {
		waiting.forEach((j, k) => (result[j] = k < spare.length ? { same: false, from: spare[k] } : null));
		spare = [];
		waiting = [];
	};
	for (let i = 0, j = 0; i < n || j < m; ) {
		if (i < n && j < m && oldKeys[i] === newKeys[j]) {
			settle();
			result[j++] = { same: true, from: i++ };
		} else if (j >= m || (i < n && length[i + 1][j] >= length[i][j + 1])) spare.push(i++);
		else waiting.push(j++);
	}
	settle();
	return result;
}

const MARKER_LINE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/m;

async function mergeListEdit(edit) {
	const { format, separator, displayGap, nodes } = edit;
	const refuse = () => new Error("This list can't be edited here without changing its layout; edit it in braille.");
	const filled = (paragraphs) => paragraphs.filter((paragraph) => paragraph.text.trim() !== '');
	const typed = filled(splitPrintParagraphs(edit.newPrint, displayGap, format));
	const printed = filled(splitPrintParagraphs(edit.oldPrint, displayGap, format));
	const braille = normalizeAsciiBrailleAliases(edit.braille);
	const ranges = paragraphRanges(braille, separator).filter(({ start, end }) => braille.slice(start, end).trim() !== '');
	if (ranges.length !== printed.length) throw refuse();
	const old = ranges.map(({ start, end }, i) => {
		const element = lex(braille.slice(start, end), { linesAreParagraphs: separator === LINE_PARAGRAPH_SEPARATOR })
			.children[0];
		return { braille: edit.braille.slice(start, end), element, print: printed[i].text };
	});

	const pairs = pairUp(
		old.map((paragraph) => printKey(paragraph.print)),
		typed.map((paragraph) => printKey(paragraph.text))
	);
	const result = [];
	for (const [i, paragraph] of typed.entries()) {
		const pair = pairs[i];
		const before = pair ? old[pair.from] : null;
		if (pair?.same) {
			result.push(before.braille);
			continue;
		}
		const list = parseListParagraph(paragraph.text, format);
		if (list) {
			if (separator === LINE_PARAGRAPH_SEPARATOR) {
				throw new Error('Lists are not written in braille when each line is a paragraph.');
			}
			result.push(await writeList(edit, list, paragraph.text, before));
			continue;
		}
		// lines that still look like items, but no longer make a list
		if (format === 'markdown' && nodes.some(holdsList) && MARKER_LINE.test(paragraph.text)) {
			throw new Error('These lines no longer make a list: numbering starts at 1, with no blank lines between items.');
		}
		const plain = before && !holdsList(before.element) ? before : null;
		result.push(
			await mergePrintEdit({
				...edit,
				braille: plain?.braille ?? '',
				oldPrint: plain?.print ?? '',
				newPrint: paragraph.text,
				nodes: plain ? [plain.element] : []
			})
		);
	}
	return result.join(separator);
}

// The braille for a paragraph that is now `list`, continuing the old paragraph `before`.
async function writeList(edit, list, text, before) {
	const { format } = edit;
	const inline = (newPrint, was = { braille: '', print: '', nodes: [] }) =>
		mergePrintEdit({
			...edit,
			braille: was.braille,
			oldPrint: was.print,
			newPrint,
			nodes: was.nodes,
			displayGap: false,
			closedMath: edit.closedMath
		});

	const lines = before ? before.braille.split('\n') : [];
	const normalized = lines.map(normalizeAsciiBrailleAliases);
	const oldHeadings = before ? findHeadings(normalized) : [];
	const body = oldHeadings.at(-1)?.to ?? 0;
	const printedHeadings = before ? headingsOf(before.print, format) : [];
	if (printedHeadings.length !== oldHeadings.length) throw new Error(UNSUPPORTED_LIST);

	const result = [];
	for (const heading of list.headings) {
		const kept = printedHeadings.findIndex((was) => printKey(was.source) === printKey(heading.source));
		result.push(
			kept === -1
				? layoutHeading(await inline(heading.text), heading.level)
				: lines.slice(oldHeadings[kept].from, oldHeadings[kept].to).join('\n')
		);
	}

	// the old list's items: their braille, their print and their elements
	let items = [];
	let oldDepth = 0;
	const element = before?.element.children.find((child) => child.token === tokens.LIST);
	if (element) {
		const found = findList(normalized.slice(body));
		const was = parseListParagraph(before.print, format);
		if (!found || !was || was.items.length !== found.items.length || element.children.length !== found.items.length) {
			throw new Error(UNSUPPORTED_LIST);
		}
		oldDepth = found.depth;
		items = found.items.map((item, i) => ({
			...item,
			kind: found.kind,
			lines: lines.slice(body + item.from, body + item.to),
			print: was.items[i].text,
			element: element.children[i]
		}));
	}
	const key = (item) => `${item.level} ${printKey(item.text ?? item.print)}`;
	const pairs = pairUp(items.map(key), list.items.map(key));
	const depth = Math.max(...list.items.map((item) => item.level)) + 1;

	for (const [i, item] of list.items.entries()) {
		const place = { kind: list.kind, level: item.level, number: list.kind === 'number' ? i + 1 : undefined };
		const pair = pairs[i];
		const was = pair ? items[pair.from] : null;
		// the old item's text, without the cells that lay it out
		const content = was ? [was.lines[0].slice(was.prefix), ...was.lines.slice(1).map((l) => l.trim())].join('\n') : '';
		if (pair?.same) {
			const unmoved = was.kind === place.kind && was.number === place.number && oldDepth === depth;
			// an item that stands where it did keeps every byte
			result.push(unmoved ? was.lines.join('\n') : layoutItem(content, place, depth));
			continue;
		}
		const merged = await inline(
			item.text,
			was ? { braille: content, print: was.print, nodes: was.element.children } : undefined
		);
		result.push(layoutItem(merged, place, depth));
	}

	// Read it back: the headings and items must be where the pane has them.
	const written = result.join('\n');
	const read = lex(written).children;
	const shape = read[0].children
		.map((child) => {
			if (child.token === tokens.HEADING) return `h${child.level}`;
			if (child.token === tokens.LIST) return `${child.kind}:${child.children.map((c) => c.level).join('')}`;
			return 'text';
		})
		.join(' ');
	const expected = [
		...list.headings.map((heading) => `h${heading.level}`),
		`${list.kind}:${list.items.map((item) => item.level).join('')}`
	].join(' ');
	if (read.length !== 1 || shape !== expected) throw new Error(UNSUPPORTED_LIST);
	return written;
}
