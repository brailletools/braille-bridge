// A paragraph break typed in the LaTeX or Markdown pane splits one paragraph into several.
// Everything after the first new paragraph used to be dropped, leaving later ranges wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DualDocument, braille2Ascii } from '../src/index.js';

// Text is "translated" to and from lower-case braille ASCII, so liblouis is not needed.
const ascii = async (text) => (/[⠀-⣿]/.test(text) ? braille2Ascii(text).toLowerCase() : text);
const options = { translate: ascii, translateForward: ascii };

async function editor(braille, format, extra = {}) {
	const doc = await DualDocument.fromBraille(braille, { ...options, ...extra });
	let pane = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
	const edit = async (from, to) => {
		const at = pane.indexOf(from);
		assert.notEqual(at, -1, `${from} is in ${pane}`);
		pane = pane.slice(0, at) + to + pane.slice(at + from.length);
		const result =
			format === 'latex' ? await doc.applyLatexEdit(pane, at + to.length) : await doc.applyMarkdownEdit(pane, at + to.length);
		// the nodes cover both panes exactly
		const range = `${format}Range`;
		let braille = [];
		let print = '';
		for (const node of doc.topLevelNodes) {
			braille.push(doc.brailleText.slice(node.brailleRange.start, node.brailleRange.end));
			print += pane.slice(node[range].start, node[range].end);
		}
		assert.equal(braille.join(doc.linesAreParagraphs ? '\n' : '\n\n'), doc.brailleText);
		assert.equal(print, pane);
		assert.equal(new Set(doc.topLevelNodes.map((n) => n.docId)).size, doc.topLevelNodes.length);
		return result;
	};
	return { doc, edit };
}

for (const format of ['latex', 'markdown']) {
	test(`${format}: a paragraph break keeps both halves, and later edits land correctly`, async () => {
		const { doc, edit } = await editor('one two\n\nlast', format);
		const result = await edit('one two', 'one\n\ntwo');
		assert.equal(result.nodeError, null);
		assert.equal(result.brailleText, 'one\n\ntwo\n\nlast');
		assert.equal(doc.topLevelNodes.length, 3);
		assert.equal((await edit('two', 'six')).brailleText, 'one\n\nsix\n\nlast');
		assert.equal((await edit('last', 'end')).brailleText, 'one\n\nsix\n\nend');
	});

	test(`${format}: a new paragraph typed after an equation is kept`, async () => {
		const { doc, edit } = await editor('_% #1+#2 _:\n\nlast', format);
		const result = await edit('$1+2$', '$1+2$\n\nmore');
		assert.equal(result.nodeError, null);
		assert.equal(result.brailleText, '_% #1+#2 _:\n\nmore\n\nlast');
		assert.deepEqual(doc.topLevelNodes.map((n) => n.token), ['EQUATION', 'PARA', 'PARA']);
	});

	test(`${format}: an equation node split in two`, async () => {
		const { edit } = await editor('_% #1+#2 _:', format);
		const result = await edit('$1+2$', '$1+2$\n\n$3$');
		assert.equal(result.nodeError, null);
		// the equation that wasn't edited keeps its braille
		assert.equal(result.brailleText, '_% #1+#2 _:\n\n_% #3 _:');
	});

	test(`${format}: splitting a paragraph keeps math in the right half`, async () => {
		const { edit } = await editor('a _% #1+#2 _: b', format);
		const result = await edit('a ', 'a\n\n');
		assert.equal(result.brailleText, 'a\n\n_% #1+#2 _: b');
		assert.equal((await edit('b', 'c')).brailleText, 'a\n\n_% #1+#2 _: c');
	});

	test(`${format}: a paragraph break when each line is a paragraph`, async () => {
		const { edit } = await editor('one two\nlast', format, { linesAreParagraphs: true });
		assert.equal((await edit('one two', 'one\n\ntwo')).brailleText, 'one\ntwo\nlast');
		// a single newline is only a line wrap in print
		assert.equal((await edit('last', 'la\nst')).brailleText, 'one\ntwo\nla st');
	});

	test(`${format}: the blank line before display math is not a paragraph break`, async () => {
		const { doc, edit } = await editor('see _% x\ny _:', format);
		assert.equal(doc.topLevelNodes.length, 1);
		const result = await edit('see', 'say');
		assert.equal(result.nodeError, null);
		assert.equal(doc.topLevelNodes.length, 1);
	});
}

for (const format of ['latex', 'markdown']) {
	test(`${format}: a paragraph break with CRLF line endings keeps both halves`, async () => {
		const { doc, edit } = await editor('one two\n\nlast', format);
		const result = await edit('one two', 'one\r\n\r\ntwo');
		assert.equal(result.nodeError, null);
		assert.equal(result.brailleText, 'one\n\ntwo\n\nlast');
		assert.equal(doc.topLevelNodes.length, 3);
	});
}

for (const format of ['latex', 'markdown']) {
	test(`${format}: indentation typed after a paragraph break is kept`, async () => {
		const { edit } = await editor('one two\n\nlast', format);
		const result = await edit('one two', 'one\n\n  two');
		assert.equal(result.nodeError, null);
		assert.equal(result.brailleText, 'one\n\n  two\n\nlast');
	});
}

for (const format of ['latex', 'markdown']) {
	test(`${format}: editing an indented paragraph keeps its indentation`, async () => {
		const { edit } = await editor('one\n\n  two', format);
		assert.equal((await edit('two', 'six')).brailleText, 'one\n\n  six');
		assert.equal((await edit('six', 'ten')).brailleText, 'one\n\n  ten');
	});

	test(`${format}: splitting an indented paragraph leaves the indentation on the first part`, async () => {
		const { edit } = await editor('  one two', format);
		assert.equal((await edit('one two', 'one\n\ntwo')).brailleText, '  one\n\ntwo');
	});

	test(`${format}: an indented equation stays indented`, async () => {
		const { edit } = await editor('one\n\n  _% #1+#2 _:', format);
		assert.match((await edit('1+2', '1+3')).brailleText, /^one\n\n  _%/);
	});

	test(`${format}: indentation typed in the pane replaces the hidden indentation`, async () => {
		const { edit } = await editor('one\n\n  two', format);
		assert.equal((await edit('two', '    two')).brailleText, 'one\n\n    two');
	});
}
