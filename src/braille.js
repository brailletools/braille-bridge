// Conversion between braille ASCII (the North American ASCII braille used in BRF files) and
// Unicode six-dot braille patterns.

/** The ASCII character for each Unicode cell U+2800..U+283F, in order. */
const CELL_ASCII = ' A1B\'K2L@CIF/MSP"E3H9O6R^DJG>NTQ,*5<-U8V.%[$+X!&;:4\\0Z7(_?W]#Y)=';

const BLANK = '⠀';

const ASCII_CELL = new Map();
for (const [dots, char] of [...CELL_ASCII].entries()) {
	ASCII_CELL.set(char, String.fromCharCode(0x2800 + dots));
}
// BRF files write the same cells with either case: lower-case letters, and ` { | } ~ DEL
// for @ [ \ ] ^ _
for (let code = 0x60; code <= 0x7f; code++) {
	ASCII_CELL.set(String.fromCharCode(code), ASCII_CELL.get(String.fromCharCode(code - 0x20)));
}

/** One character as a six-dot cell: eight-dot cells lose dots 7 and 8; anything else is blank. */
function toCell(char) {
	const code = char.charCodeAt(0);
	if (code >= 0x2800 && code <= 0x28ff) return String.fromCharCode(0x2800 + (code & 0x3f));
	return ASCII_CELL.get(char) ?? BLANK;
}

/**
 * Converts braille ASCII (or Unicode braille) to six-dot Unicode braille. Newlines are kept.
 * @param {string} text
 * @returns {string}
 */
export function ascii2Braille(text) {
	return text
		.split('\n')
		.map((line) => Array.from(line, toCell).join(''))
		.join('\n');
}

/**
 * Converts Unicode braille to braille ASCII (upper case). Eight-dot cells lose dots 7 and 8, as
 * in ascii2Braille(). White space among the cells (spaces, tabs, the `\r` of a CRLF line end,
 * form feeds) is kept. A line holding anything else (for example ASCII already typed into a
 * braille pane) is returned unchanged.
 * @param {string} text
 * @returns {string}
 */
export function braille2Ascii(text) {
	return text
		.split('\n')
		.map((line) =>
			/^[\u2800-\u28ff \t\r\f]*$/.test(line)
				? line.replace(/[\u2800-\u28ff]/g, (cell) => CELL_ASCII[toCell(cell).charCodeAt(0) - 0x2800])
				: line
		)
		.join('\n');
}

/**
 * The short name of a character in a "not understood" marker: the dot numbers of a braille ASCII
 * character ("156"), or the code point ("U+0001") if it is not a braille cell.
 * @param {string} char
 * @returns {string}
 */
export function cellName(char) {
	const cell = ASCII_CELL.get(char);
	if (!cell || cell === BLANK) {
		return `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
	}
	const bits = cell.charCodeAt(0) - 0x2800;
	return [1, 2, 3, 4, 5, 6].filter((dot) => bits & (1 << (dot - 1))).join('');
}
