// Editing a multi-line Nemeth block from the LaTeX or Markdown pane updates the braille
// lines that correspond; the others keep their bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DualDocument, braille2Ascii } from '../src/index.js';

// Text is "translated" to and from lower-case braille ASCII, so liblouis is not needed.
const ascii = async (text) => (/[⠀-⣿]/.test(text) ? braille2Ascii(text).toLowerCase() : text);
const options = { translate: ascii, translateForward: ascii };

async function editor(braille, format, extra = {}) {
	const doc = await DualDocument.fromBraille(braille, { ...options, ...extra });
	let pane = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
	const apply = async (from, to) => {
		const at = pane.indexOf(from);
		assert.notEqual(at, -1, `${JSON.stringify(from)} is in ${JSON.stringify(pane)}`);
		pane = pane.slice(0, at) + to + pane.slice(at + from.length);
		return format === 'latex' ? doc.applyLatexEdit(pane, at + to.length) : doc.applyMarkdownEdit(pane, at + to.length);
	};
	const edit = async (from, to) => {
		const result = await apply(from, to);
		assert.equal(result.nodeError, null);
		return result.brailleText;
	};
	return { doc, edit, apply };
}

for (const format of ['latex', 'markdown']) {
	for (const lines of [false, true]) {
		const mode = `${format}, linesAreParagraphs=${lines}`;

		test(`${mode}: editing lines of a block, repeatedly`, async () => {
			const { edit } = await editor('_%\nx .k #2\ny .k #3\n_:', format, { linesAreParagraphs: lines });
			assert.equal(await edit('2', '5'), '_%\nX .K #5\ny .k #3\n_:');
			assert.equal(await edit('3', '7'), '_%\nX .K #5\nY .K #7\n_:');
			assert.equal(await edit('5', '6'), '_%\nX .K #6\nY .K #7\n_:');
		});

		test(`${mode}: adding and deleting lines`, async () => {
			const { edit, doc } = await editor('_%\nx .k #2\ny .k #3\n_:', format, { linesAreParagraphs: lines });
			assert.equal(await edit('$$y = 3$$', '$$y = 3$$\n$$z = 1$$'), '_%\nx .k #2\ny .k #3\nZ .K #1\n_:');
			assert.equal(await edit('$$x', '$$w = 0$$\n$$x'), '_%\nW .K #0\nx .k #2\ny .k #3\nZ .K #1\n_:');
			assert.equal(await edit('$$x = 2$$\n', ''), '_%\nW .K #0\ny .k #3\nZ .K #1\n_:');
			assert.equal(await edit('$$w = 0$$\n', ''), '_%\ny .k #3\nZ .K #1\n_:');
			assert.equal(await edit('$$z = 1$$\n', ''), '_%\ny .k #3\n_:');
			// a block with one equation is still a block
			assert.match(await doc.renderLatex(), /^\$\$y = 3\$\$/);
		});
	}

	test(`${format}: indentation, blank lines and surrounding text stay as they were`, async () => {
		const braille = 'see\n_%\n  x .k #2\n\n  y .k #3\n_:\nthen\n\nnext';
		const { edit } = await editor(braille, format);
		assert.equal(await edit('2', '5'), braille.replace('x .k #2', 'X .K #5'));
		assert.equal(await edit('see', 'say'), braille.replace('x .k #2', 'X .K #5').replace('see', 'say'));
		assert.equal(await edit('3', '8'), 'say\n_%\n  X .K #5\n\n  Y .K #8\n_:\nthen\n\nnext');
		assert.equal(await edit('next', 'last'), 'say\n_%\n  X .K #5\n\n  Y .K #8\n_:\nthen\n\nlast');
	});

	test(`${format}: indicators on the same lines as the equations`, async () => {
		const { edit } = await editor('_% x .k #2\ny .k #3 _:', format);
		assert.equal(await edit('3', '4'), '_% x .k #2\nY .K #4 _:');
		assert.equal(await edit('2', '9'), '_% X .K #9\nY .K #4 _:');
		assert.equal(await edit('$$y = 4 $$\n', ''), '_% X .K #9\n_:');
	});

	test(`${format}: a rejected line leaves the braille alone, and can be fixed`, async () => {
		const { edit, apply, doc } = await editor('a\n_%\nx .k #2\ny .k #3\n_:', format);
		const broken = await apply('x = 2', 'x = \\frac{1}{');
		assert.notEqual(broken.nodeError, null);
		assert.equal(broken.brailleText, 'a\n_%\nx .k #2\ny .k #3\n_:');
		assert.equal(await edit('\\frac{1}{', '\\frac{1}{2}'), 'a\n_%\nX .K ?1/2#\ny .k #3\n_:');
		assert.equal(doc.errors.length, 0);
		const missing = await apply('3$$', '3');
		assert.notEqual(missing.nodeError, null);
		assert.equal(missing.brailleText, 'a\n_%\nX .K ?1/2#\ny .k #3\n_:');
		assert.equal(await edit('y = 3', 'y = 4$$'), 'a\n_%\nX .K ?1/2#\nY .K #4\n_:');
	});

	test(`${format}: removing every equation removes the block`, async () => {
		const { edit } = await editor('a\n_%\nx .k #2\ny .k #3\n_:\nb', format);
		assert.equal(await edit('\n\n$$x = 2$$\n$$y = 3$$\n', '\n'), 'a \n b');
	});

	test(`${format}: text typed between two equations splits the block`, async () => {
		const { edit, doc } = await editor('_%\nx .k #2\ny .k #3\n_:', format);
		assert.equal(await edit('$$\n$$', '$$\nso\n$$'), '_%\nx .k #2\n_:\nso\n_%\ny .k #3\n_:');
		assert.match(await doc.renderLatex(), /\$\$x = 2\$\$\s+so\s+\$\$y = 3\$\$/);
	});

	test(`${format}: a matrix row`, async () => {
		const { edit } = await editor('_%\n,(#1 #2,)\n,(#3 #4,)\nx .k #1\n_:', format);
		assert.equal(await edit('3 & 4', '3 & 5'), '_%\n,(#1 #2,)\n,(#3 #5,)\nx .k #1\n_:');
		assert.equal(await edit('x = 1', 'x = 2'), '_%\n,(#1 #2,)\n,(#3 #5,)\nX .K #2\n_:');
	});

	test(`${format}: a block inside bold, and CRLF`, async () => {
		const { edit } = await editor('^7solve\r\n_%\r\nx .k #2\r\ny .k #3\r\n_:^\'', format);
		assert.equal(await edit('2', '5'), "^7solve\n_%\nX .K #5\ny .k #3\n_:^'");
		assert.equal(await edit('$$\n$$', '$$\r\n$$'), "^7solve\n_%\nX .K #5\ny .k #3\n_:^'");
	});
}
