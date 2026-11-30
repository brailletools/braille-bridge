// Several print-side edits in a row. The pane keeps exactly what was typed, which can differ
// from how this package would write the same print (spacing, braces, an unfinished command).
// Later edits must still land on the right characters: math was once translated into the
// braille as ordinary text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DualDocument, braille2Ascii } from '../src/index.js';

// Text is "translated" to and from lower-case braille ASCII, so liblouis is not needed.
const ascii = async (text) => (/[⠀-⣿]/.test(text) ? braille2Ascii(text).toLowerCase() : text);
const options = { translate: ascii, translateForward: ascii };

async function editor(braille, format) {
	const doc = await DualDocument.fromBraille(braille, options);
	let pane = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
	return async (from, to) => {
		const at = pane.indexOf(from);
		assert.notEqual(at, -1, `${from} is in ${pane}`);
		pane = pane.slice(0, at) + to + pane.slice(at + from.length);
		return format === 'latex' ? doc.applyLatexEdit(pane, at + to.length) : doc.applyMarkdownEdit(pane, at + to.length);
	};
}

for (const format of ['latex', 'markdown']) {
	test(`${format}: spaces typed inside the dollar signs survive further edits`, async () => {
		const edit = await editor('a _% #1+#2 _: b', format);
		await edit('1+2', ' 1+3 ');
		assert.equal((await edit('3', '4')).brailleText, 'a _% #1+4 _: b');
		assert.equal((await edit('4', '5')).brailleText, 'a _% #1+5 _: b');
	});

	test(`${format}: an expression written differently than we would write it`, async () => {
		const edit = await editor('a _% x^2 _: b', format);
		await edit('x^{2}', 'x^3');
		await edit('x^3', 'x^4');
		assert.equal((await edit('x^4', 'x^45')).brailleText, 'a _% X^45 _: b');
	});

	test(`${format}: editing on after math that could not be converted`, async () => {
		const edit = await editor('a _% #1+#2 _: b', format);
		const broken = await edit('1+2', '\\frac{1}{');
		assert.notEqual(broken.nodeError, null);
		assert.equal(broken.brailleText, 'a _% #1+#2 _: b', 'braille untouched');
		const fixed = await edit('\\frac{1}{', '\\frac{1}{2}');
		assert.equal(fixed.nodeError, null);
		assert.equal(fixed.brailleText, 'a _% ?1/2# _: b');
	});

	test(`${format}: a missing dollar sign never turns math into text`, async () => {
		const edit = await editor('a _% #1+#2 _: b', format);
		const open = await edit('2$', '2');
		assert.notEqual(open.nodeError, null);
		assert.equal(open.brailleText, 'a _% #1+#2 _: b');
		assert.equal((await edit('1+2', '1+3$')).brailleText, 'a _% #1+3 _: b');
	});

	test(`${format}: a marked cell can be edited around repeatedly`, async () => {
		const edit = await editor('a _% #1+:#2 _: a', format);
		assert.equal((await edit(']}2', ']}3')).brailleText, 'a _% #1+:3 _: a');
		assert.equal((await edit(']}3', ']}2')).brailleText, 'a _% #1+:2 _: a');
	});
}

test('markdown: a dollar sign in ordinary text can still be edited', async () => {
	// "$5" here is text, translated as the identity: no math in the paragraph
	const doc = await DualDocument.fromBraille('cost @s5 now', { translate: async () => 'cost $5 now', translateForward: ascii });
	const pane = (await doc.renderMarkdown()).replace('now', 'today');
	const result = await doc.applyMarkdownEdit(pane, pane.indexOf('today') + 5);
	assert.equal(result.nodeError, null);
	assert.match(result.brailleText, /today/);
});
