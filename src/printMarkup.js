// Parsers for the prose of the LaTeX and Markdown panes: text, math and the formatting this
// package can write in braille, as a small tree:
//
//   { type: 'text', text }                 the print characters, escapes resolved
//   { type: 'math', body, display }        what is between $...$ or $$...$$
//   { type: 'BOLD'|'ITALIC'|'UNDERLINE', children }
//   { type: 'heading', level, children }  not inside anything else
//
// Translating a LaTeX command as if it were prose writes the command itself into the braille,
// so an unsupported one is reported instead.

import { tokens } from './tokens.js';

const FORMAT_COMMANDS = {
	textbf: tokens.BOLD,
	textit: tokens.ITALIC,
	emph: tokens.ITALIC,
	underline: tokens.UNDERLINE
};

const HEADING_LEVELS = { section: 1, subsection: 2, subsubsection: 3 };

// Commands standing for one character; each may be followed by `{}`.
const CHARACTER_COMMANDS = { textbackslash: '\\', textasciicircum: '^', textasciitilde: '~' };

// Characters that a backslash turns into themselves.
const ESCAPABLE = new Set(['{', '}', '$', '&', '#', '_', '%']);

// (A `$$` left open is not an empty `$...$`.)
// What LaTeX sets for these characters.
const LIGATURES = [
	['---', '\u2014'],
	['--', '\u2013'],
	['``', '\u201c'],
	["''", '\u201d'],
	['`', '\u2018'],
	['~', ' ']
];

const MATH_RE = /\$\$([\s\S]*?)(?<!\\)\$\$|\$(?!\$)((?:\\[\s\S]|[^$\\])*)\$/y;

function pushText(nodes, text) {
	const last = nodes[nodes.length - 1];
	if (last?.type === 'text') last.text += text;
	else nodes.push({ type: 'text', text });
}

/**
 * @param {string} latex prose of one paragraph, possibly holding math
 * @returns {object[]} see the top of this file
 * @throws {Error} for an unsupported command, unbalanced braces or unfinished math
 */
export function parseLatexProse(latex) {
	let at = 0;
	let quoted = 0; // single quotations opened with ` and not yet closed

	// Reads up to the end of the text, or up to the `}` closing the current group.
	function group(inGroup, active) {
		const nodes = [];
		while (at < latex.length) {
			const ch = latex[at];
			if (ch === '}') {
				if (!inGroup) throw new Error('Unmatched } in the text.');
				at++;
				return nodes;
			}
			if (ch === '{') {
				// a bare group only groups
				at++;
				for (const node of group(true, active)) {
					if (node.type === 'text') pushText(nodes, node.text);
					else nodes.push(node);
				}
				continue;
			}
			if (ch === '$') {
				MATH_RE.lastIndex = at;
				const match = MATH_RE.exec(latex);
				if (!match) throw new Error('Unfinished math: a $ has no matching $.');
				const display = match[1] !== undefined;
				nodes.push({ type: 'math', body: display ? match[1] : match[2], display });
				at = MATH_RE.lastIndex;
				continue;
			}
			if (ch !== '\\') {
				let [typed, set] = LIGATURES.find(([typed]) => latex.startsWith(typed, at)) ?? [ch, ch];
				if (typed === '`') quoted++;
				// a ' is an apostrophe unless it closes a quotation
				else if (ch === "'" && typed === ch && quoted > 0 && !/\p{L}/u.test(latex[at + 1] ?? '')) {
					set = '\u2019';
					quoted--;
				}
				pushText(nodes, set);
				at += typed.length;
				continue;
			}

			const name = /^[A-Za-z]+\*?/.exec(latex.slice(at + 1))?.[0];
			if (name === undefined) {
				const next = latex[at + 1];
				if (ESCAPABLE.has(next)) pushText(nodes, next);
				else if (next === ' ' || next === '\n') pushText(nodes, ' ');
				else if (next === undefined) throw new Error('Unfinished LaTeX command at the end of the text.');
				else throw new Error(`Unsupported LaTeX command \\${next} in text.`);
				at += 2;
				continue;
			}
			at += 1 + name.length;
			const unstarred = name.replace(/\*$/, '');
			if (!inGroup && Object.hasOwn(HEADING_LEVELS, unstarred)) {
				const open = /^\s*\{/.exec(latex.slice(at));
				if (!open) throw new Error(`\\${name} needs its text in braces.`);
				at += open[0].length;
				nodes.push({ type: 'heading', level: HEADING_LEVELS[unstarred], children: group(true, active) });
				continue;
			}
			if (Object.hasOwn(CHARACTER_COMMANDS, name)) {
				pushText(nodes, CHARACTER_COMMANDS[name]);
				if (latex.startsWith('{}', at)) at += 2;
				continue;
			}
			if (!Object.hasOwn(FORMAT_COMMANDS, name)) {
				throw new Error(`Unsupported LaTeX command \\${name} in text.`);
			}
			const open = /^\s*\{/.exec(latex.slice(at));
			if (!open) throw new Error(`\\${name} needs its text in braces.`);
			at += open[0].length;
			const type = FORMAT_COMMANDS[name];
			const children = group(true, new Set(active).add(type));
			// formatting repeated inside itself adds nothing
			if (active.has(type)) {
				for (const node of children) {
					if (node.type === 'text') pushText(nodes, node.text);
					else nodes.push(node);
				}
			} else {
				nodes.push({ type, children });
			}
		}
		if (inGroup) throw new Error('A { has no matching }.');
		return nodes;
	}

	return group(false, new Set());
}

// --- Markdown ----------------------------------------------------------------------

// Math in the Markdown pane. A closing `$` that follows a space and precedes a digit is not
// one, so two dollar amounts are not read as math.
const MARKDOWN_PANE_MATH_RE = /\$\$([\s\S]*?)(?<!\\)\$\$|\$((?:\\[\s\S]|[^$\\])+?)(?:(?<!\s)\$|\$(?!\d))/y;

const PUNCTUATION = /[\p{P}\p{S}]/u;
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;

// The index just past the code span opening at `at`, or null.
function codeSpanEnd(text, at) {
	const ticks = /^`+/.exec(text.slice(at))[0];
	const close = new RegExp(`(?<!\`)${ticks}(?!\`)`, 'g');
	close.lastIndex = at + ticks.length;
	return close.exec(text) ? close.lastIndex : null;
}

// The index of the `]` closing the `[...]{...}` span that opens at `at`, or null.
function underlineEnd(text, at, mathRe) {
	let depth = 0;
	for (let i = at; i < text.length; i++) {
		if (text[i] === '\\') i++;
		else if (text[i] === '`') i = (codeSpanEnd(text, i) ?? i + 1) - 1;
		else if (text[i] === '$') {
			mathRe.lastIndex = i;
			if (mathRe.exec(text)) i = mathRe.lastIndex - 1;
		} else if (text[i] === '[') depth++;
		else if (text[i] === ']' && --depth === 0) return text[i + 1] === '{' ? i : null;
	}
	return null;
}

// Appends `nodes` to `out`, joining neighbouring text and turning unused `*` into text.
function settle(nodes, out = []) {
	for (const node of nodes) {
		if (node.type === 'delimiter') {
			if (node.count > 0) pushText(out, '*'.repeat(node.count));
		} else if (node.type === 'text') pushText(out, node.text);
		else out.push(node);
	}
	return out;
}

// Formatting repeated inside itself adds nothing.
function withoutRepeats(nodes, active = new Set()) {
	const out = [];
	for (const node of nodes) {
		if (!node.children) settle([node], out);
		else if (active.has(node.type)) settle(withoutRepeats(node.children, active), out);
		else out.push({ type: node.type, children: withoutRepeats(node.children, new Set(active).add(node.type)) });
	}
	return out;
}

// CommonMark's "process emphasis": each closing `*` run takes the nearest opening one.
function pairEmphasis(items) {
	for (let c = 0; c < items.length; c++) {
		const closer = items[c];
		if (closer.type !== 'delimiter' || !closer.canClose) continue;
		while (closer.count > 0) {
			let o = c - 1;
			for (; o >= 0; o--) {
				const opener = items[o];
				if (opener.type !== 'delimiter' || !opener.canOpen || opener.count === 0) continue;
				// CommonMark's "multiple of 3" rule
				const both = closer.canOpen || opener.canClose;
				if (both && (opener.length + closer.length) % 3 === 0 && !(opener.length % 3 === 0 && closer.length % 3 === 0))
					continue;
				break;
			}
			if (o < 0) break;
			const opener = items[o];
			const used = opener.count >= 2 && closer.count >= 2 ? 2 : 1;
			opener.count -= used;
			closer.count -= used;
			const node = { type: used === 2 ? tokens.BOLD : tokens.ITALIC, children: settle(items.slice(o + 1, c)) };
			items.splice(o + 1, c - o - 1, node);
			c = o + 2;
		}
	}
	return settle(items);
}

/**
 * Parses Markdown prose: `**bold**`, `*italic*` and `[underlined]{.underline}`, nested in any
 * combination, math, and backslash escapes. Anything else is text.
 * @param {string} markdown one paragraph
 * @param {{ mathRe?: RegExp, strict?: boolean, closedMath?: boolean }} [options]
 *   mathRe: sticky expression matching math at a `$` (group 1 display, group 2 inline).
 *   strict: for text being edited, report a TeX command (which Markdown readers pass on to
 *   TeX) rather than treating it as text.
 *   closedMath: report a `$` that has no partner, instead of treating it as text.
 * @returns {object[]} see the top of this file
 */
export function parseMarkdownProse(markdown, { mathRe = MARKDOWN_PANE_MATH_RE, strict = true, closedMath = false } = {}) {
	const unpaired = { any: false, opens: false, closes: false };
	function parse(text) {
		const items = [];
		let at = 0;
		while (at < text.length) {
			const ch = text[at];
			if (ch === '\\') {
				const next = text[at + 1];
				if (next !== undefined && ASCII_PUNCTUATION.test(next)) {
					pushText(items, next);
					at += 2;
					continue;
				}
				if (next === '\n') {
					at++; // a hard line break
					continue;
				}
				const command = /^[A-Za-z]+/.exec(text.slice(at + 1))?.[0];
				if (strict && command) throw new Error(`Unsupported command \\${command} in text.`);
			} else if (ch === '$') {
				mathRe.lastIndex = at;
				const match = mathRe.exec(text);
				if (match) {
					const display = match[1] !== undefined;
					items.push({ type: 'math', body: display ? match[1] : match[2], display });
					at = mathRe.lastIndex;
					continue;
				}
				if (closedMath) throw new Error('Unfinished math: a $ has no matching $.');
				const run = /^\$+/.exec(text.slice(at))[0];
				pushText(items, run);
				at += run.length;
				continue;
			} else if (ch === '`') {
				const end = codeSpanEnd(text, at) ?? at + /^`+/.exec(text.slice(at))[0].length;
				pushText(items, text.slice(at, end));
				at = end;
				continue;
			} else if (ch === '[') {
				const end = underlineEnd(text, at, mathRe);
				const underline = end !== null && text.startsWith('{.underline}', end + 1);
				if (end !== null && !underline && strict) {
					throw new Error('Only {.underline} is supported after [...].');
				}
				if (underline) {
					items.push({ type: tokens.UNDERLINE, children: parse(text.slice(at + 1, end)) });
					at = end + 1 + '{.underline}'.length;
					continue;
				}
			} else if (ch === '*') {
				const run = /^\*+/.exec(text.slice(at))[0];
				const before = at === 0 ? ' ' : text[at - 1];
				const after = text[at + run.length] ?? ' ';
				const [spaceBefore, spaceAfter] = [/\s/.test(before), /\s/.test(after)];
				const [markBefore, markAfter] = [PUNCTUATION.test(before), PUNCTUATION.test(after)];
				items.push({
					type: 'delimiter',
					count: run.length,
					length: run.length,
					canOpen: !spaceAfter && (!markAfter || spaceBefore || markBefore),
					canClose: !spaceBefore && (!markBefore || spaceAfter || markAfter)
				});
				at += run.length;
				continue;
			}
			if (ch === '-' && text[at + 1] === '-') {
				// as Pandoc reads them: an en dash and an em dash
				const em = text[at + 2] === '-';
				pushText(items, em ? '\u2014' : '\u2013');
				at += em ? 3 : 2;
				continue;
			}
			pushText(items, ch);
			at++;
		}
		const delimiters = items.filter((item) => item.type === 'delimiter');
		const nodes = pairEmphasis(items);
		for (const { count, canOpen, canClose } of delimiters) {
			unpaired.any ||= count > 0 && (canOpen || canClose);
			if (count < 2) continue;
			unpaired.opens ||= canOpen && !canClose;
			unpaired.closes ||= canClose && !canOpen;
		}
		return nodes;
	}

	const nodes = withoutRepeats(parse(markdown));
	// whether `*` is left over that could open or close emphasis: any at all, or a run of
	// two or more that could only open, or only close
	nodes.unpaired = unpaired;
	return nodes;
}
