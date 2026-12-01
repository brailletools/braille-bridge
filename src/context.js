// A fragment written against its neighbours -- punctuation after math or a bold word, part of
// a word in italics -- translates differently from the same fragment on its own: a lone `?` or
// `;` reads as a contraction, and "in" before a full stop may not be contracted (UEB §2.6,
// §7.5, §10.5). So it is translated together with what it touches, and its part cut out.

// What stands for math next to a fragment: something that reads as an ordinary word.
export const STAND_IN = 'abc';

// A letter, a digit, or a braille cell with an upper dot (1 or 4): part of a word, as opposed
// to punctuation (UEB §10.5.4 makes the same distinction).
function isWordCharacter(char) {
	const cell = char.charCodeAt(0) - 0x2800;
	return cell >= 0 && cell < 0x40 ? (cell & 0b001001) !== 0 : /[\p{L}\p{N}]/u.test(char);
}

/**
 * @param {string} fragment
 * @param {string} left what the fragment is written against, before it ('' if nothing)
 * @param {string} right the same, after it
 * @param {(text: string) => Promise<string>} translate in either direction
 * @param {string} standIn STAND_IN, in the same script as `fragment`
 * @returns {Promise<string>} the fragment's translation; as if alone, if its part can't be told
 *   apart from its neighbours'
 */
export async function translateInContext(fragment, left, right, translate, standIn = STAND_IN) {
	if (left || right) {
		const whole = await translate(left + fragment + right);
		const word = await translate(standIn);
		// How a neighbour comes out beside a word, and alone. Next to a word it is most likely
		// the first (it is part of that word, or punctuation on it); next to punctuation, the
		// second (it is a word of its own, perhaps a one-letter contraction).
		const ordered = (beside, alone, edge) =>
			(isWordCharacter(edge) ? [beside, alone] : [alone, beside]).filter((part) => part !== null);
		let heads = [''];
		if (left) {
			const both = await translate(left + standIn);
			const beside = both.endsWith(word) ? both.slice(0, both.length - word.length) : null;
			heads = ordered(beside, await translate(left), fragment.trimStart()[0] ?? '');
		}
		let tails = [''];
		if (right) {
			const both = await translate(standIn + right);
			const beside = both.startsWith(word) ? both.slice(word.length) : null;
			tails = ordered(beside, await translate(right), fragment.trimEnd().at(-1) ?? '');
		}
		for (const head of heads) {
			for (const tail of tails) {
				if (whole.length > head.length + tail.length && whole.startsWith(head) && whole.endsWith(tail)) {
					return whole.slice(head.length, whole.length - tail.length);
				}
			}
		}
	}
	return await translate(fragment);
}

// liblouis writes a character its table lacks as its code, `'\x2e3a'`.
const UNTRANSLATED = /\\x[0-9a-f]{4}/i;

/** Whether forward translation of `print` gave back a character's code instead of braille. */
export const lacksCharacter = (print, braille) => UNTRANSLATED.test(braille) && !UNTRANSLATED.test(print);
