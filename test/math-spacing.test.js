import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DualDocument, braille2Ascii, convertText } from '../src/index.js';

// Text is "translated" back to lower-case braille ASCII, so liblouis is not needed.
const ascii = async (text) => (/[⠀-⣿]/.test(text) ? braille2Ascii(text).toLowerCase() : text);
const options = { translate: ascii, translateForward: ascii };

// Nemeth within UEB: a space follows the opening indicator _% and precedes the terminator _:.
// In print there is none inside the dollar signs, or Markdown would not see math.
test('print math has no spaces inside the dollar signs', async () => {
	const doc = await DualDocument.fromBraille('a _% #1+#2 _: b', options);
	assert.match(doc.latexText, /\$1\+2\$/);
	const markdown = (await DualDocument.fromBraille('_% x^2 _:', options)).latexText;
	assert.match(markdown, /^\$x\^\{2\}\$/);
	assert.match(await convertText(markdown, 'markdown', 'html', { 'html-math-method': 'mathml' }), /<math/);
});

test('editing math on the print side keeps the spaces inside _% and _:', async () => {
	const doc = await DualDocument.fromBraille('_% #1+#2 _:', options);
	const edited = doc.latexText.replace('2$', '3$');
	const { brailleText } = await doc.applyLatexEdit(edited, edited.indexOf('3$') + 1);
	assert.equal(brailleText, '_% #1+3 _:'); // no numeric indicator needed after +
});

test('editing math that shares a line with text keeps the spaces too', async () => {
	const doc = await DualDocument.fromBraille('a _% #1+#2 _: b', options);
	const edited = doc.latexText.replace('2$', '3$');
	const { brailleText } = await doc.applyLatexEdit(edited, edited.indexOf('3$') + 1);
	assert.match(brailleText, /_% #1\+3 _:/);
	assert.doesNotMatch(brailleText, /_%  |  _:/, 'no doubled spaces');
});

test('math imported from Markdown is wrapped with the spaces', async () => {
	const doc = await DualDocument.fromMarkdown('$x+1$', options);
	assert.equal(doc.brailleText, '_% X+1 _:');
});

test('a matrix keeps its rows on their own lines inside the indicators', async () => {
	const doc = await DualDocument.fromMarkdown('$\\begin{pmatrix}1 & 2\\\\3 & 4\\end{pmatrix}$', options);
	assert.match(doc.brailleText, /^_%\n[\s\S]*\n_:$/);
});
