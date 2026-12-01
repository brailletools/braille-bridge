// Emphasis nested inside other emphasis in imported Markdown is kept in braille, LaTeX and
// Markdown, and reads the same when the braille is loaded again.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DualDocument, braille2Ascii } from '../src/index.js';

// Text is "translated" to and from lower-case braille ASCII, so liblouis is not needed.
const ascii = async (text) => (/[⠀-⣿]/.test(text) ? braille2Ascii(text).toLowerCase() : text);
const options = { translate: ascii, translateForward: ascii };

const cases = [
	['**bold with *italic* inside**', "^7bold with .7italic.' inside^'", '\\textbf{bold with \\textit{italic} inside}'],
	['*it with **bold** inside*', ".7it with ^7bold^' inside.'", '\\textit{it with \\textbf{bold} inside}'],
	['[**both**]{.underline}', "_7^7both^'_'", '\\underline{\\textbf{both}}'],
	['**[both]{.underline}**', "^7_7both_'^'", '\\textbf{\\underline{both}}'],
	['***x***', ".7^7x^'.'", '\\textit{\\textbf{x}}'],
	['**a *b [c]{.underline} d* e** f', "^7a .7b _7c_' d.' e^' f", '\\textbf{a \\textit{b \\underline{c} d} e} f'],
	['[a *b* **c**]{.underline}', "_7a .7b.' ^7c^'_'", '\\underline{a \\textit{b} \\textbf{c}}'],
	['***a** b*', ".7^7a^' b.'", '\\textit{\\textbf{a} b}'],
	['**a *b***', "^7a .7b.'^'", '\\textbf{a \\textit{b}}'],
	['x**y*z*y**x', "x^7y.7z.'y^'x", 'x\\textbf{y\\textit{z}y}x'],
	['**a $x$ b**', "^7a _% ;X _: b^'", '\\textbf{a $x$ b}'],
	['2 * 3 * 4 and \\*not\\*', '2 * 3 * 4 and *not*', '2 * 3 * 4 and *not*', '2 \\* 3 \\* 4 and \\*not\\*']
];

for (const lines of [false, true]) {
	for (const [markdown, braille, latex, rendered = markdown] of cases) {
		test(`${markdown} (linesAreParagraphs=${lines})`, async () => {
			const doc = await DualDocument.fromMarkdown(markdown, { ...options, linesAreParagraphs: lines });
			assert.deepEqual(doc.errors, []);
			assert.equal(doc.brailleText, braille);
			assert.equal(doc.latexText.trim(), latex);
			assert.equal((await doc.renderMarkdown()).trim(), rendered);
			// loading the braille, and the rendered Markdown, gives the same again
			const reloaded = await DualDocument.fromBraille(braille, { ...options, linesAreParagraphs: lines });
			assert.equal(reloaded.latexText.trim(), latex);
			assert.equal((await reloaded.renderMarkdown()).trim(), rendered);
			const again = await DualDocument.fromMarkdown(rendered, { ...options, linesAreParagraphs: lines });
			assert.equal((await again.renderMarkdown()).trim(), rendered);
			assert.equal(again.latexText.trim().replace(/\\text(bf|it)|\\underline/g, ''), latex.replace(/\\text(bf|it)|\\underline/g, ''));
		});
	}
}

test('soft line wraps inside nested emphasis, with each line a paragraph', async () => {
	const doc = await DualDocument.fromMarkdown('**a\n*b\nc* d**\n\ne', { ...options, linesAreParagraphs: true });
	assert.equal(doc.brailleText, "^7a .7b c.' d^'\ne");
});

for (const format of ['latex', 'markdown']) {
	test(`imported nested emphasis survives edits in the ${format} pane`, async () => {
		const doc = await DualDocument.fromMarkdown('**bold with *italic* inside** end', options);
		let pane = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
		for (const [from, to] of [['italic', 'slanted'], ['bold', 'heavy'], ['end', 'stop'], ['inside', 'within']]) {
			pane = pane.replace(from, to);
			const result = await (format === 'latex' ? doc.applyLatexEdit(pane, 0) : doc.applyMarkdownEdit(pane, 0));
			assert.equal(result.nodeError, null);
		}
		assert.equal(doc.brailleText, "^7heavy with .7slanted.' within^' stop");
	});
}
