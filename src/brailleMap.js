// @ts-nocheck
import { ascii2Braille, braille2Ascii } from './braille.js';
import { nemethToLatexDetailed } from './nemeth/toLatex.js';
import { nemethDisplayChunks } from './nemeth/blocks.js';
import { latexToNemeth } from './nemeth/toNemeth.js';

export { ascii2Braille, braille2Ascii };

/**
 * Converts a LaTeX math string to Nemeth Braille (ASCII) — the reverse direction of
 * nemeth_to_latex(). It has no tolerance for incomplete or unbalanced input, and does NOT
 * fall back to passing the input through on failure — it throws instead. Callers that need
 * "leave the braille pane untouched on failure" behavior (DualDocument.applyLatexEdit) must
 * catch this: treating unparsed LaTeX text as if it were ASCII Nemeth braille would corrupt
 * the braille pane, not just fail to update it.
 * @param {string} text - LaTeX math, no surrounding $ delimiters
 * @returns {string} ASCII Nemeth braille
 * @throws {Error} if text is not valid LaTeX or uses a construct that is not supported yet
 */
export function latex_to_nemeth(text) {
	if (!text || text.trim() === '') return '';
	try {
		// Uppercase letters are the BRF convention (and what latex_to_nemeth has always
		// returned); a-z and A-Z are the same cells, and nemeth_to_latex accepts both.
		return latexToNemeth(text).toUpperCase();
	} catch (error) {
		throw new Error(`[latex_to_nemeth] ${error.message}`);
	}
}

/**
 * Splits a multi-line Nemeth block into display-math chunks, assembling matrices and
 * determinants (Rule 25.8) from their rows. Other lines are translated one per chunk by
 * nemeth_to_latex(). Blank lines are dropped.
 * @param {string} text
 * @returns {string[]} LaTeX chunks, each meant for its own `$$...$$`
 */
export function nemeth_display_lines(text) {
	return nemethDisplayChunks(text, nemeth_to_latex);
}

/**
 * Converts Nemeth Braille (ASCII), one line at a time, to LaTeX math. Nothing is guessed: a
 * cell that is not understood appears in the output as `\\text{[unknown braille, dots ...]}`,
 * any other problem adds `\\text{[check: ...]}`, and both are reported with console.warn.
 * @param {string} text
 * @returns {string}
 */
export function nemeth_to_latex(text) {
	// Don't trim the text: spaces within the braille content are meaningful.
	if (!text || text.trim() === '') return '';
	return text
		.split('\n')
		.map((line) => {
			if (line.trim() === '') return '';
			const { latex, warnings } = nemethToLatexDetailed(line);
			if (warnings.length === 0) return latex;
			console.warn(`[nemeth_to_latex] could not fully translate ${JSON.stringify(line)}: ${warnings.join('; ')}`);
			// unrecognized cells are already marked where they occur
			const unmarked = warnings.filter((warning) => !warning.startsWith('unrecognized'));
			// the position detail, "(at ...)", quotes raw cells that TeX may not accept
			return latex + unmarked.map((warning) => ` \\text{[check: ${warning.replace(/ \(at .*$/s, '')}]}`).join('');
		})
		.join('\n');
}
