// Lists in braille, after BANA "Braille Formats: Principles of Print-to-Braille
// Transcription", 2016:
//
//   - a list's items begin in cell 1 and their runovers in cell 3 (§8.3.1);
//   - in a nested list each level of subentries begins two cells further right, and all
//     runovers two cells beyond the deepest level: 1-5, 3-5 for two levels (§8.5.1);
//   - bullets are kept (§8.6.2), the primary one being dots 456, 256 (`_4`), and bulleted
//     subentries are a nested list (§8.6.2c).
//
// Only what that layout shows unambiguously is read as a list, so these further conditions
// are this package's, not the manual's:
//
//   - a bulleted list: every item begins with `_4`;
//   - a numbered list: one level, at least two items in the paragraph, numbered `#a4`,
//     `#b4`, ... from 1 (a numbered paragraph is not by itself a list, §1.9.4);
//   - the list is the whole paragraph (after any headings), with no other lines in it, and
//     no math continuing from one line to the next.
//
// Lists without bullets or numbers share their layout with poetry and wrapped text, and are
// not read.

import { LINE_CELLS } from './headings.js';

export const BULLET = '_4';
const STEP = 2; // cells between levels

const BULLET_ITEM = /^( *)_4 +(?=\S)/;
const NUMBER_ITEM = /^#([a-j]+)4 +(?=\S)/i;

/** The braille for the number that begins item `n`: `#a4`. */
export const numberSign = (n) => `#${[...String(n)].map((digit) => 'jabcdefghi'[digit]).join('')}4`;

// Math opened on a line and not closed on it (or closed without being opened).
function splitsMath(line) {
	const marks = line.match(/_[%:]/g) ?? [];
	return marks.length % 2 !== 0 || marks.some((mark, i) => mark !== (i % 2 === 0 ? '_%' : '_:'));
}

/**
 * The list that a braille paragraph's lines (after any headings) form, if they do.
 * @param {string[]} lines
 * @returns {{ kind: 'bullet'|'number', depth: number,
 *   items: { level: number, number?: number, from: number, to: number, prefix: number }[] } | null}
 *   `from`/`to` are line indexes (`to` exclusive); `prefix` the cells before an item's text.
 */
export function findList(lines) {
	let start = 0;
	while (start < lines.length && lines[start].trim() === '') start++;
	let end = lines.length;
	while (end > start && lines[end - 1].trim() === '') end--;
	if (start === end) return null;
	const bulleted = BULLET_ITEM.exec(lines[start])?.[1] === '';
	if (!bulleted && !NUMBER_ITEM.test(lines[start])) return null;
	const kind = bulleted ? 'bullet' : 'number';

	const items = [];
	const runovers = [];
	for (let i = start; i < end; i++) {
		const line = lines[i];
		if (/[\t\f]/.test(line) || splitsMath(line)) return null;
		const bullet = bulleted ? BULLET_ITEM.exec(line) : null;
		const number = bulleted ? null : NUMBER_ITEM.exec(line);
		if (bullet) {
			const level = bullet[1].length / STEP;
			// levels go down one at a time
			if (!Number.isInteger(level) || level > (items.at(-1)?.level ?? -1) + 1) return null;
			items.push({ level, from: i, to: i + 1, prefix: bullet[0].length });
		} else if (number) {
			if (number[0].split(' ')[0].toLowerCase() !== numberSign(items.length + 1)) return null;
			items.push({ level: 0, number: items.length + 1, from: i, to: i + 1, prefix: number[0].length });
		} else {
			const indent = line.length - line.trimStart().length;
			// (a bullet under a number is a subentry, not more of the item)
			if (indent === 0 || line.trim() === '' || BULLET_ITEM.test(line)) return null;
			runovers.push(indent);
			items.at(-1).to = i + 1;
		}
	}
	if (!bulleted && items.length < 2) return null;
	const depth = Math.max(...items.map((item) => item.level)) + 1;
	if (runovers.some((indent) => indent !== depth * STEP)) return null;
	return { kind, depth, items };
}

// Splits braille into words, keeping each Nemeth block whole.
const words = (braille) => braille.match(/(?:_%[\s\S]*?_:|[^\s_]|_(?!%))+/g) ?? [];

/**
 * Sets out one list item.
 * @param {string} content the item's braille; its line breaks are kept if the lines fit
 * @param {object} item
 * @param {'bullet'|'number'} item.kind
 * @param {number} item.level
 * @param {number} [item.number]
 * @param {number} depth how many levels the whole list has
 * @returns {string}
 */
export function layoutItem(content, { kind, level, number }, depth) {
	const first = ' '.repeat(level * STEP) + (kind === 'bullet' ? BULLET : numberSign(number)) + ' ';
	const runover = ' '.repeat(depth * STEP);
	const set = (parts) => parts.map((part, i) => (i === 0 ? first : runover) + part);
	const kept = set(content.split('\n').map((line) => line.trim()).filter(Boolean));
	if (kept.length === 0) throw new Error('A list item needs text.');
	if (!splitsLines(kept) && kept.every((line) => line.length <= LINE_CELLS)) return kept.join('\n');

	const lines = [];
	for (const word of words(content)) {
		const width = LINE_CELLS - (lines.length > 1 ? runover.length : first.length);
		const last = lines.at(-1);
		if (last !== undefined && last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`;
		else lines.push(word.replace(/\n/g, ' '));
	}
	return set(lines).join('\n');
}

const splitsLines = (lines) => lines.some(splitsMath);
