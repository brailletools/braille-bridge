// The block structure of text in the LaTeX or Markdown pane: where its paragraphs and
// headings begin and end. A heading of level 2 or 3 belongs to the paragraph that follows it,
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
