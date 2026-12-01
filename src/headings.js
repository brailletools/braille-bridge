// Headings in braille, after BANA "Braille Formats: Principles of Print-to-Braille
// Transcription", 2016, which tells them apart by layout alone (there is no indicator):
//
//   level 1  centered   at least three blank cells on each side (§4.4.2), with a blank line
//                       before and after (§4.4.1)
//   level 2  cell-5     blocked in cell 5, after a blank line (§4.5.1-2), followed by text on
//                       the next line (§4.3.9, §4.5.3); a cell-7 heading may come between
//                       (§4.5.7)
//   level 3  cell-7     blocked in cell 7, after a blank line or a cell-5 heading (§4.6.2-3),
//                       followed by text (§4.6.4, §4.6.6)
//
// on lines of 40 cells (§1.7.1). Layout is also how paragraphs, lists and displayed text are
// shown, so a paragraph is only read as holding a heading when nothing else would explain it:
// the further conditions below are this package's, not the manual's.

export const LINE_CELLS = 40;
// Cells before a cell-5 and a cell-7 heading.
const INDENT = { 2: 4, 3: 6 };
// Body text under a cell-5 or cell-7 heading begins in cell 1 or, as an indented
// paragraph, cell 3 (§1.9.2-3).
const BODY_INDENTS = new Set([0, 2]);
const MARGIN = 3; // blank cells on each side of a centered heading
const MAX_LINES = { 1: 3, 2: 2, 3: 2 };

const indentOf = (line) => line.length - line.trimStart().length;
const firstWord = (line) => line.trim().split(' ')[0];

// Whether `next` could not have followed on `line`: otherwise the line was broken on purpose.
const wrapForced = (line, next) => line.trimEnd().length + 1 + firstWord(next).length > LINE_CELLS;

// Whether a line's cells can be the text of a heading.
function looksLikeHeading(line, level) {
	const text = line.trim();
	if (line.trimEnd().length > LINE_CELLS) return false;
	// math, tabs and page breaks, columns, guide dots, box lines
	if (/_%|_:|[\t\f]| {2}|"""|^(?:7{5}|g{5}|-{5})/i.test(text)) return false;
	// it has to have words: not just a page number or a symbol marking a break
	if (!/[a-z]/i.test(text.replace(/#[a-j0-9,.]+/gi, ''))) return false;
	// headings don't end like a sentence (".", "!", "?" are 4, 6, 8) or, when only indented,
	// like directions (":" is 3)
	return !(level === 1 ? /[468]$/ : /[3468]$/).test(text);
}

function isCentered(line) {
	const before = indentOf(line);
	const after = LINE_CELLS - line.trimEnd().length;
	return before >= MARGIN && after >= MARGIN && Math.abs(before - after) <= 1;
}

/**
 * The headings at the start of one braille paragraph (the lines between blank lines).
 * @param {string[]} lines
 * @param {{ trailing?: boolean }} [options] trailing: also accept cell-5 and cell-7 headings
 *   with no text under them yet, for braille just written from a heading in print. Braille
 *   being loaded isn't read that way, since a lone indented line could be anything.
 * @returns {{ level: number, from: number, to: number }[]} line ranges, `to` exclusive;
 *   empty if the paragraph holds none. Lines after the last one are ordinary text.
 */
export function findHeadings(lines, { trailing = false } = {}) {
	let start = 0;
	while (start < lines.length && lines[start].trim() === '') start++;
	let end = lines.length;
	while (end > start && lines[end - 1].trim() === '') end--;
	const count = end - start;
	if (count === 0) return [];
	const block = lines.slice(start, end);

	if (count <= MAX_LINES[1] && block.every((line) => isCentered(line) && looksLikeHeading(line, 1))) {
		return [{ level: 1, from: start, to: end }];
	}

	const headings = [];
	let at = 0;
	for (const level of [2, 3]) {
		let to = at;
		while (to < count && indentOf(block[to]) === INDENT[level] && looksLikeHeading(block[to], level)) {
			// lines of one heading run over because they don't fit
			if (to > at && !wrapForced(block[to - 1], block[to])) return [];
			to++;
		}
		if (to === at) continue;
		if (to - at > MAX_LINES[level]) return [];
		headings.push({ level, from: start + at, to: start + to });
		at = to;
	}
	if (headings.length === 0) return [];
	if (at === count) return trailing ? headings : [];
	const body = block[at];
	if (body.trim() === '' || !BODY_INDENTS.has(indentOf(body))) return [];
	// A first line indented to cell 5 that runs on to the next is a paragraph with that
	// margin (as in displayed text, §9.2), not a heading.
	if (wrapForced(block[at - 1], body)) return [];
	return headings;
}

function wrap(words, width) {
	const lines = [];
	for (const word of words) {
		const last = lines[lines.length - 1];
		if (last !== undefined && last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`;
		else lines.push(word);
	}
	return lines;
}

/**
 * Lays out a heading's braille.
 * @param {string} braille the heading's text
 * @param {number} level 1, 2 or 3
 * @returns {string}
 * @throws {Error} if it can't be set out so that it reads as a heading again
 */
export function layoutHeading(braille, level) {
	const words = braille.split(/\s+/).filter(Boolean);
	if (words.length === 0) throw new Error('A heading needs text.');
	const width = level === 1 ? LINE_CELLS - 2 * MARGIN : LINE_CELLS - INDENT[level];
	let lines = wrap(words, width);
	if (level === 1) {
		// balance the lines of a heading that needs more than one (§4.4.3)
		for (let narrower = width - 1; narrower > 0; narrower--) {
			const next = wrap(words, narrower);
			if (next.length > lines.length || next.some((line) => line.length > narrower)) break;
			lines = next;
		}
	}
	const laid = lines.map((line) => {
		const indent = level === 1 ? Math.floor((LINE_CELLS - line.length) / 2) : INDENT[level];
		return ' '.repeat(Math.max(0, indent)) + line;
	});
	if (lines.length > MAX_LINES[level] || !laid.every((line) => looksLikeHeading(line, level) && line.trimEnd().length <= LINE_CELLS)) {
		throw new Error(
			'This text cannot be written as a braille heading (too long, math, or ending in punctuation that reads as ordinary text).'
		);
	}
	return laid.join('\n');
}
