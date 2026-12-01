// The block structure of text in the LaTeX or Markdown pane: where its paragraphs, headings
// and lists begin and end. A heading of level 2 or 3 belongs to the paragraph that follows it,
// as in braille (see headings.js).

// A heading's first characters, at the start of a line.
const HEADING_START = {
	latex: /^[ \t]*\\((?:sub){0,2})section\*?[ \t]*\{/gm,
	markdown: /^ {0,3}(#{1,3})(?=[ \t]|$)/gm
};

const levelOf = (match, format) => (format === 'latex' ? match[1].length / 3 + 1 : match[1].length);

// The index just past the heading that `match` found.
function headingEnd(text, match, format) {
	let i = match.index + match[0].length;
	if (format === 'markdown') {
		const end = text.indexOf('\n', i);
		return end === -1 ? text.length : end;
	}
	for (let depth = 1; i < text.length; i++) {
		if (text[i] === '\\') i++;
		else if (text[i] === '{') depth++;
		else if (text[i] === '}' && --depth === 0) return i + 1;
	}
	return text.length; // unfinished: the parser reports it
}

// The headings at the start of `text`, and what follows them.
function leading(text, format) {
	const re = new RegExp(HEADING_START[format].source, 'my');
	const headings = [];
	let at = 0;
	for (;;) {
		re.lastIndex = at + /^(?:[ \t]*\r?\n)*/.exec(text.slice(at))[0].length;
		const match = re.exec(text);
		if (!match) return { headings, rest: at };
		const end = headingEnd(text, match, format);
		headings.push({ level: levelOf(match, format), start: match.index, content: match.index + match[0].length, end });
		at = end;
	}
}

/**
 * The headings a Markdown paragraph begins with, as `{ level, text }`, and the rest of it.
 */
export function peelHeadings(paragraph) {
	const { headings, rest } = leading(paragraph, 'markdown');
	return {
		headings: headings.map(({ level, content, end }) => ({
			level,
			// neither Pandoc's attributes (`{#id .unnumbered}`) nor a closing run of `#` are
			// part of the heading
			text: paragraph
				.slice(content, end)
				.replace(/[ \t]+\{(?:[#.][^{}]*|-)\}[ \t]*$/, '')
				.replace(/[ \t]+#+[ \t]*$/, '')
				.trim()
		})),
		body: paragraph.slice(rest).replace(/^(?:[ \t]*\r?\n)+/, '')
	};
}

/**
 * Splits paragraphs before each heading, and after each level 1 heading.
 * @param {({ start: number, text: string }|string)[]} paragraphs
 * @param {'latex'|'markdown'} format
 * @returns {{ start: number, text: string }[]}
 */
export function splitAtHeadings(paragraphs, format) {
	const result = [];
	let fenced = false; // inside a Markdown code block, `#` starts no heading
	for (const paragraph of paragraphs) {
		const { start = 0, text } = typeof paragraph === 'string' ? { text: paragraph } : paragraph;
		const cuts = new Set();
		if (!(format === 'markdown' && (fenced || /^(?:```|~~~| {4}\S)/m.test(text)))) {
			for (const match of text.matchAll(HEADING_START[format])) {
				cuts.add(match.index);
				if (levelOf(match, format) === 1) cuts.add(headingEnd(text, match, format));
			}
			if (format === 'latex') {
				// a list is a paragraph of its own
				for (const [from, to] of latexListRanges(text)) cuts.add(from).add(to);
			}
		}
		if (format === 'markdown') fenced ^= (text.match(/^(?:```|~~~)/gm)?.length ?? 0) % 2;
		let from = 0;
		for (const cut of [...cuts].sort((a, b) => a - b)) {
			if (text.slice(from, cut).trim() === '' || text.slice(cut).trim() === '') continue;
			result.push({ start: start + from, text: text.slice(from, cut).replace(/[\r\n]+$/, '') });
			from = cut + /^(?:[ \t]*\r?\n)*/.exec(text.slice(cut))[0].length;
		}
		result.push({ start: start + from, text: text.slice(from) });
	}
	return result;
}

/** Whether the text is only headings of level 2 and 3, which belong to what follows them. */
export function awaitsText(text, format) {
	const { headings, rest } = leading(text, format);
	return headings.length > 0 && headings.every((h) => h.level > 1) && text.slice(rest).trim() === '';
}

/**
 * Joins each level 2 or 3 heading to the paragraph that follows it.
 * @param {{ start: number, text: string }[]} paragraphs
 * @param {'latex'|'markdown'} format
 * @returns {{ start: number, text: string }[]}
 */
export function joinHeadings(paragraphs, format) {
	const result = [];
	for (const paragraph of paragraphs) {
		const last = result[result.length - 1];
		const next = leading(paragraph.text, format).headings[0];
		if (last && paragraph.text.trim() !== '' && next?.level !== 1 && awaitsText(last.text, format)) {
			last.text = `${last.text.replace(/[\r\n]+$/, '')}\n\n${paragraph.text}`;
		} else result.push({ ...paragraph });
	}
	return result;
}

/**
 * The headings a pane paragraph begins with.
 * @returns {{ level: number, text: string, source: string }[]}
 */
export function headingsOf(paragraph, format) {
	return leading(paragraph, format).headings.map(({ level, start, content, end }) => ({
		level,
		text: paragraph.slice(content, format === 'latex' ? end - 1 : end).trim(),
		source: paragraph.slice(start, end).trim()
	}));
}

// --- lists ---------------------------------------------------------------------------------

const LATEX_LIST_TOKEN = /\\(begin|end)[ \t]*\{(itemize|enumerate)\}|\\item(?![A-Za-z])/g;

/** `[from, to)` of each outermost `itemize` or `enumerate` environment that is closed. */
export function latexListRanges(text) {
	const ranges = [];
	let depth = 0;
	let from = 0;
	for (const match of text.matchAll(LATEX_LIST_TOKEN)) {
		if (match[1] === 'begin' && depth++ === 0) from = match.index;
		else if (match[1] === 'end' && depth > 0 && --depth === 0) ranges.push([from, match.index + match[0].length]);
	}
	return ranges;
}

// The items of a LaTeX list that is the whole of `text`, or null if there is no list there.
function latexList(text) {
	const source = text.trim();
	if (!/^\\begin[ \t]*\{(?:itemize|enumerate)\}/.test(source)) {
		if (/\\(?:begin|end)[ \t]*\{(?:itemize|enumerate)\}/.test(source)) {
			throw new Error('A list needs a paragraph of its own.');
		}
		return null;
	}
	const items = [];
	const open = [];
	let kind = null;
	let item = null; // the item whose text is being read
	let from = 0;
	const close = (to) => {
		const between = source.slice(from, to).trim();
		if (item) item.text = between;
		else if (between !== '') throw new Error('Text in a list must follow \\item.');
		item = null;
	};
	for (const match of source.matchAll(LATEX_LIST_TOKEN)) {
		if (open.length === 0 && kind) throw new Error('A list needs a paragraph of its own.');
		close(match.index);
		from = match.index + match[0].length;
		const [, edge, name] = match;
		if (edge === 'begin') {
			const type = name === 'itemize' ? 'bullet' : 'number';
			if (kind && (kind !== 'bullet' || type !== 'bullet')) {
				throw new Error('Only bulleted lists can be nested, in bulleted lists.');
			}
			kind = type;
			open.push(name);
		} else if (edge === 'end') {
			if (open.pop() !== name) throw new Error(`\\end{${name}} does not match.`);
		} else {
			if (open.length === 0) throw new Error('\\item outside a list.');
			if (/^\s*\[/.test(source.slice(from))) throw new Error('Custom list labels (\\item[...]) are not supported.');
			item = { level: open.length - 1, text: '' };
			items.push(item);
		}
	}
	if (open.length > 0) throw new Error('A list has no \\end.');
	close(source.length);
	return { kind, items };
}

const MARKDOWN_ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+|$)(.*)$/;

// The items of a Markdown list that is the whole of `text`, or null if it doesn't begin one.
// Numbers make a list only as braille shows one: two or more, from 1.
function markdownList(text) {
	const lines = text.replace(/\r\n?/g, '\n').split('\n').filter((line) => line.trim() !== '');
	const first = lines.length > 0 ? MARKDOWN_ITEM.exec(lines[0]) : null;
	if (!first || first[1].length > 3) return null;
	const numbered = /\d/.test(first[2]);
	const kind = numbered ? 'number' : 'bullet';
	if (numbered && (parseInt(first[2], 10) !== 1 || !lines.slice(1).some((line) => /^ {0,3}\d+[.)][ \t]/.test(line)))) {
		return null;
	}
	const items = [];
	const indents = []; // the indentation of each level still open
	for (const line of lines) {
		const match = MARKDOWN_ITEM.exec(line);
		if (!match) {
			items.at(-1).text += `\n${line.trim()}`;
			continue;
		}
		const [, indent, marker, rest] = match;
		if (/\d/.test(marker) !== numbered) throw new Error('Bulleted and numbered items cannot be mixed in one list.');
		while (indents.length > 0 && indent.length < indents.at(-1)) indents.pop();
		if (indents.length === 0 || indent.length >= indents.at(-1) + 2) indents.push(indent.length);
		const level = indents.length - 1;
		if (numbered && level > 0) throw new Error('Nested numbered lists are not supported.');
		if (numbered && parseInt(marker, 10) !== items.length + 1) {
			throw new Error('A numbered list must be numbered 1, 2, 3 and so on.');
		}
		items.push({ level, text: rest.trim() });
	}
	return { kind, items };
}

/**
 * A paragraph of pane text that is a list, after any headings.
 * @param {string} paragraph one print paragraph
 * @param {'latex'|'markdown'} format
 * @returns {{ headings: { level: number, text: string, source: string }[], kind: 'bullet'|'number',
 *   items: { level: number, text: string }[] } | null} null if it isn't a list
 * @throws {Error} for a list that braille can't hold as one
 */
export function parseListParagraph(paragraph, format) {
	const { rest } = leading(paragraph, format);
	const body = paragraph.slice(rest).replace(/^(?:[ \t]*\r?\n)+/, '');
	const list = format === 'latex' ? latexList(body) : markdownList(body);
	if (!list) return null;
	if (list.items.length === 0 || list.items.some((item) => item.text === '')) {
		throw new Error('A list item needs text.');
	}
	if (list.kind === 'number' && list.items.length < 2) {
		throw new Error('A numbered list needs at least two items to be shown as one in braille.');
	}
	return { ...list, headings: headingsOf(paragraph, format) };
}
