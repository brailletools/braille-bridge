// A LaTeX command typed into prose must never be translated as if it were text: \emph is
// italic, and anything else that is not supported is reported with the braille unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DualDocument, braille2Ascii, latexProseToText } from '../src/index.js';

// Text is "translated" to and from lower-case braille ASCII, so liblouis is not needed.
const ascii = async (text) => (/[⠀-⣿]/.test(text) ? braille2Ascii(text).toLowerCase() : text);
const options = { translate: ascii, translateForward: ascii };

async function edit(braille, from, to) {
	const doc = await DualDocument.fromBraille(braille, options);
	const pane = doc.latexText.replace(from, () => to);
	assert.notEqual(pane, doc.latexText);
	return { doc, result: await doc.applyLatexEdit(pane, pane.indexOf(to) + to.length) };
}

for (const braille of ['a mat here', 'a mat _% #1 _:']) {
	test(`\\emph is italic (${braille})`, async () => {
		const { doc, result } = await edit(braille, 'mat', '\\emph{mat}');
		assert.equal(result.nodeError, null);
		assert.equal(result.brailleText, braille.replace('mat', ".7mat.'"));
		assert.match(await doc.renderLatex(), /\\textit\{mat ?\}/);
	});
}

for (const typed of [
	'\\textsc{mat}',
	'\\emph mat',
	'\\ldots',
	'\\\\',
	'\\,',
	'\\[x\\]',
	'\\begin{center}mat\\end{center}',
	'\\textbf{mat',
	'mat}',
	'\\em{mat}',
	'\\emph{\\foo}'
]) {
	test(`unsupported LaTeX leaves the braille unchanged: ${typed}`, async () => {
		const { doc, result } = await edit('a mat here\n\nnext', 'mat', typed);
		assert.notEqual(result.nodeError, null);
		assert.equal(result.brailleText, 'a mat here\n\nnext');
		assert.equal(doc.errors.length, 1);
		assert.equal(doc.errors[0].pane, 'latex');
	});
}

test('a backslash at the very end is an unfinished command', async () => {
	const { result } = await edit('a mat', 'mat\n\n', 'mat\\');
	assert.notEqual(result.nodeError, null);
	assert.equal(result.brailleText, 'a mat');
});

test('finishing a command clears the error', async () => {
	const { doc, result } = await edit('a mat', 'mat', '\\emph{ma');
	assert.notEqual(result.nodeError, null);
	const pane = 'a \\emph{mat}\n\n';
	const fixed = await doc.applyLatexEdit(pane, pane.length);
	assert.equal(fixed.nodeError, null);
	assert.equal(fixed.brailleText, "a .7mat.'");
	assert.equal(doc.errors.length, 0);
});

test('escaped characters, control spaces and bare groups are ordinary text', async () => {
	const { result } = await edit('mat', 'mat', '50\\% \\& \\#\\ {x}\\textasciicircum{}');
	assert.equal(result.nodeError, null);
	assert.equal(result.brailleText, '50% & # x^');
});

test('latexProseToText knows \\emph', () => {
	assert.equal(latexProseToText('a \\emph{b} c'), 'a b c');
});
