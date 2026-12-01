// Headings: told apart in braille by layout (BANA Braille Formats 2016, section 4), carried
// to and from LaTeX and Markdown, and kept through edits on either side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { DualDocument, braille2Ascii, lex } from '../src/index.js';
import { findHeadings, layoutHeading } from '../src/headings.js';

// Text is "translated" to and from lower-case braille ASCII, so liblouis is not needed.
const ascii = async (text) => (/[⠀-⣿]/.test(text) ? braille2Ascii(text).toLowerCase() : text);
const options = { translate: ascii, translateForward: ascii };

const centered = (s) => ' '.repeat(Math.floor((40 - s.length) / 2)) + s;
const levels = (text) => findHeadings(text.split('\n')).map((h) => h.level);

for (const [name, text, expected] of [
	['centered', centered('title'), [1]],
	['centered, two lines', `${centered('a long title that')}\n${centered('runs on')}`, [1]],
	['cell-5', '    topic\ntext', [2]],
	['cell-5 before an indented paragraph', '    topic\n  text', [2]],
	['cell-7', '      detail\ntext', [3]],
	['cell-5 then cell-7', '    topic\n      detail\ntext', [2, 3]],
	['cell-5 that runs over', '    topic words that fill the whole way\n    line\ntext', [2]],
	['after blank lines', '\n    topic\ntext', [2]],

	['paragraph indentation', '  text\nmore', []],
	['blocked text', 'text\nmore', []],
	['an indented line on its own', '    topic', []],
	['an indented line with nothing after it', '      detail', []],
	['indented two cells too many', '        topic\ntext', []],
	['a hard-wrapped paragraph with a 5-3 margin', '    this first line runs on to the end\n  continuation of the paragraph', []],
	['a hard-wrapped paragraph indented four', '    this first line runs on to the end\ncontinuation', []],
	['body indented further', '    topic\n    more', []],
	['lines indented four that were not wrapped', '    one\n    two\ntext', []],
	['a line of spaces under it', '    topic\n  \ntext', []],
	['math', '    _% #3+4 _:\ntext', []],
	['math that opens', '    _%\nx\n_:', []],
	['centered math', centered('_% #3+4 _:'), []],
	['a page number', centered('#a'), []],
	['a break symbol', centered('"9 "9 "9'), []],
	['a sentence', centered('this is a sentence4'), []],
	['directions', '    solve3\ntext', []],
	['an indented sentence', '    yes4\nno', []],
	['columns', '    one  two\ntext', []],
	['guide dots', centered('one """" two'), []],
	['a box line', centered('7777777777'), []],
	['off center', `${' '.repeat(8)}title`, []],
	['too near the margins', ` ${'x'.repeat(38)}`, []],
	['four centered lines', ['a', 'b', 'c', 'd'].map(centered).join('\n'), []],
	['centered then flush', `${centered('title')}\ntext`, []],
	['a running head with a page number', `  ,chapter one${' '.repeat(20)}#a\ntext`, []],
	['a form feed', '\f    topic\ntext', []]
]) {
	test(`classification: ${name}`, () => assert.deepEqual(levels(text), expected));
}

test('layoutHeading() writes headings that are read back', () => {
	const long = 'a heading that is much too long to fit on a single braille line';
	for (const level of [1, 2, 3]) {
		for (const text of ['title', 'two words', long]) {
			if (level > 1 && text === long) continue;
			const laid = layoutHeading(text, level);
			assert.deepEqual(levels(level === 1 ? laid : `${laid}\ntext`), [level], laid);
		}
	}
	assert.equal(layoutHeading(long, 1).split('\n').length, 2);
	assert.throws(() => layoutHeading('x4', 2));
	assert.throws(() => layoutHeading(`${long} ${long} ${long}`, 1));
});

const BRAILLE = `${centered('title')}\n\n  intro text\n\n    topic\n      detail\nbody one\nbody two\n\nlast`;

test('braille headings render in LaTeX and Markdown', async () => {
	const doc = await DualDocument.fromBraille(BRAILLE, options);
	assert.equal(
		doc.latexText,
		'\\section*{title}\n\nintro text\n\n\\subsection*{topic}\n\n\\subsubsection*{detail}\n\nbody one body two\n\nlast\n\n'
	);
	assert.equal(await doc.renderMarkdown(), '# title\n\nintro text\n\n## topic\n\n### detail\n\nbody one body two\n\nlast\n\n');
	assert.equal(doc.brailleText, BRAILLE, 'loading never alters braille');
});

test('each line a paragraph: no headings', async () => {
	const doc = await DualDocument.fromBraille(BRAILLE, { ...options, linesAreParagraphs: true });
	assert.doesNotMatch(doc.latexText, /section/);
	const result = await doc.applyLatexEdit(doc.latexText.replace('last', '\\section*{last}'), 0);
	assert.match(result.nodeError, /Headings/);
	assert.equal(result.brailleText, BRAILLE);
});

test('worksheets and sample files have no headings and keep their braille', async () => {
	const fixture = readFileSync(new URL('./fixtures/mixed-formatting.brf', import.meta.url), 'utf8');
	const worksheet = ",ma? practice\n\n#a4 ,compare3 _% #9 .1: #5 _: is\ntrue4\n\n  ,answer3\n\n    \"-\"-\"-\n\n  _% 3+4 _:\n\n  c\n  _%ax = b_:\n  ";
	for (const braille of [fixture, worksheet]) {
		const tree = lex(braille);
		assert.ok(tree.children.every((node) => node.children.every((child) => child.token !== 'HEADING')));
		const doc = await DualDocument.fromBraille(braille, options);
		await doc.renderMarkdown();
		assert.equal(doc.brailleText, braille.replace(/\r\n/g, '\n'));
	}
});

const H = {
	latex: (level, text) => `\\${'sub'.repeat(level - 1)}section*{${text}}`,
	markdown: (level, text) => `${'#'.repeat(level)} ${text}`
};

async function editor(braille, format) {
	const doc = await DualDocument.fromBraille(braille, options);
	let pane = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
	const apply = async (from, to) => {
		const at = pane.indexOf(from);
		assert.notEqual(at, -1, `${JSON.stringify(from)} is in ${JSON.stringify(pane)}`);
		pane = pane.slice(0, at) + to + pane.slice(at + from.length);
		const result = await (format === 'latex' ? doc.applyLatexEdit(pane, at + to.length) : doc.applyMarkdownEdit(pane, at + to.length));
		// the nodes cover both texts, and are what a fresh load finds
		const fresh = await DualDocument.fromBraille(doc.brailleText, options);
		assert.equal(doc.topLevelNodes.map((n) => pane.slice(n[`${format}Range`].start, n[`${format}Range`].end)).join(''), pane);
		if (result.nodeError === null) {
			assert.deepEqual(doc.topLevelNodes.map((n) => n.brailleRange), fresh.topLevelNodes.map((n) => n.brailleRange));
			const shown = format === 'latex' ? fresh.latexText : await fresh.renderMarkdown();
			assert.equal(shown.replace(/\s+/g, ' ').trim(), pane.replace(/\s+/g, ' ').trim());
		}
		return result;
	};
	const edit = async (from, to) => {
		const result = await apply(from, to);
		assert.equal(result.nodeError, null);
		return result.brailleText;
	};
	return { doc, edit, apply };
}

// editor() without its comparison with a fresh load, which reads a heading that has no
// text under it yet as ordinary text.
async function unfinished(braille, format) {
	const doc = await DualDocument.fromBraille(braille, options);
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
	return { doc, apply, edit };
}

for (const format of ['latex', 'markdown']) {
	const h = H[format];

	test(`${format}: editing headings and text under them, repeatedly`, async () => {
		const { edit, doc } = await editor(BRAILLE, format);
		let braille = BRAILLE;
		const expect = async (from, to, before, after) => {
			braille = braille.replace(before, after);
			assert.equal(await edit(from, to), braille);
		};
		await expect('title', 'a title', centered('title'), centered('a title'));
		await expect('intro', 'opening', 'intro', 'opening');
		await expect('topic', 'subject', 'topic', 'subject');
		await expect('detail', 'point', 'detail', 'point');
		await expect('two', 'six', 'two', 'six');
		await expect('last', 'end', 'last', 'end');
		await expect('a title', 'title', centered('a title'), centered('title'));
		await doc.applyBrailleEdit(braille.replace('subject', 'theme'), 0);
		braille = braille.replace('subject', 'theme');
		assert.match(format === 'latex' ? doc.latexText : await doc.renderMarkdown(), /theme/);
	});

	test(`${format}: changing a heading's level, removing and adding it`, async () => {
		const { edit } = await editor('one\n\ntwo\n\nthree', format);
		assert.equal(await edit('two', h(1, 'two')), `one\n\n${centered('two')}\n\nthree`);
		assert.equal(await edit(h(1, 'two'), h(2, 'two')), 'one\n\n    two\nthree');
		assert.equal(await edit(h(2, 'two'), h(3, 'two')), 'one\n\n      two\nthree');
		assert.equal(await edit(h(3, 'two'), 'two'), 'one\n\ntwo\n\nthree');
		assert.equal(await edit('two', h(2, 'two')), 'one\n\n    two\nthree');
		assert.equal(await edit(h(2, 'two'), h(1, 'two')), `one\n\n${centered('two')}\n\nthree`);
		assert.equal(await edit('three', `three\n\n${h(2, 'new')}\n\ntext`), `one\n\n${centered('two')}\n\nthree\n\n    new\ntext`);
		assert.equal(await edit('text', `text\n\n${h(1, 'fin')}`), `one\n\n${centered('two')}\n\nthree\n\n    new\ntext\n\n${centered('fin')}`);
	});

	test(`${format}: a level 2 or 3 heading is written before it has text under it`, async () => {
		const { doc, apply, edit } = await unfinished('one', format);
		const alone = await apply('one', `one\n\n${h(2, 'topic')}`);
		assert.equal(alone.nodeError, null);
		assert.equal(alone.brailleText, 'one\n\n    topic');
		assert.deepEqual(doc.errors, []);
		// it is still a heading to edit
		assert.equal(await edit(h(2, 'topic'), h(2, 'theme')), 'one\n\n    theme');
		assert.equal(await edit(h(2, 'theme'), `${h(2, 'theme')}\n\n${h(3, 'part')}`), 'one\n\n    theme\n      part');
		assert.equal(await edit(h(3, 'part'), `${h(3, 'part')}\n\nbody`), 'one\n\n    theme\n      part\nbody');
		const fresh = await DualDocument.fromBraille(doc.brailleText, options);
		const shown = format === 'latex' ? fresh.latexText : await fresh.renderMarkdown();
		assert.ok(shown.includes(h(2, 'theme')) && shown.includes(h(3, 'part')), shown);
	});

	test(`${format}: a heading with no text under it can become ordinary text again`, async () => {
		const { edit } = await unfinished('one', format);
		assert.equal(await edit('one', `one\n\n${h(2, 'topic')}`), 'one\n\n    topic');
		assert.equal(await edit(h(2, 'topic'), 'topic'), 'one\n\ntopic');
	});

	test(`${format}: a heading that can't be written is reported`, async () => {
		const { apply } = await editor('one\n\ntwo', format);
		for (const heading of [h(2, 'ends here4'), h(1, '$x$'), h(1, 'word '.repeat(30))]) {
			const result = await apply('one', heading);
			assert.notEqual(result.nodeError, null);
			assert.equal(result.brailleText, 'one\n\ntwo');
			await apply(heading, 'one');
		}
	});

	test(`${format}: formatting in a heading, and CRLF`, async () => {
		const { edit } = await editor(`${centered('title')}\n\ntext`, format);
		const bold = format === 'latex' ? '\\textbf{title}' : '**title**';
		assert.equal(await edit('title', bold), `${centered("^7title^'")}\n\ntext`);
		assert.equal(await edit('\n\ntext', `\n\ntext\r\n\r\n${h(2, 'x')}\r\nmore`), `${centered("^7title^'")}\n\ntext\n\n    x\nmore`);
	});

	test(`${format}: editing a heading keeps the lines of the text under it`, async () => {
		const braille = '    topic\n  first   line\nsecond ^1line\n\nnext';
		const { edit } = await editor(braille, format);
		assert.equal(await edit('topic', 'subject'), braille.replace('topic', 'subject'));
		assert.equal(await edit('first', '1st'), braille.replace('topic', 'subject').replace('first', '1st'));
	});

	test(`${format}: shortening an indented first line doesn't make it a heading`, async () => {
		const { edit } = await editor('    this first line runs on to the end\ncontinuation', format);
		await edit('first line runs on to the end ', '');
		assert.deepEqual(levels((await editor('x', format)).doc.brailleText), []);
	});
}

test('Markdown headings are imported', async () => {
	const doc = await DualDocument.fromMarkdown('# Title\nintro\n\n## Topic ##\n\n### Detail\n\nbody\n## Next\ntext', options);
	assert.deepEqual(doc.errors, []);
	assert.equal(
		doc.brailleText,
		`${centered('Title')}\n\nintro\n\n    Topic\n      Detail\nbody\n\n    Next\ntext`
	);
	const fresh = await DualDocument.fromBraille(doc.brailleText, options);
	assert.equal(fresh.latexText, doc.latexText);
});

test('heading attributes written by Pandoc are not part of the heading', async () => {
	const doc = await DualDocument.fromMarkdown('# Intro {#sec:a .unnumbered}\n\ntext\n\n## Next {-}\n\nbody', options);
	assert.deepEqual(doc.errors, []);
	assert.equal(doc.brailleText, `${centered('Intro')}\n\ntext\n\n    Next\nbody`);
});

test('Markdown headings that braille cannot show are kept as text and flagged', async () => {
	for (const markdown of ['## Sentence4\n\ntext', '#### Four', '# $x$']) {
		const doc = await DualDocument.fromMarkdown(markdown, options);
		assert.equal(doc.errors.length, 1, markdown);
		assert.doesNotMatch(doc.latexText, /section\*/, markdown);
		assert.match(doc.brailleText, /Sentence4 text|Four|X/, markdown);
		const fresh = await DualDocument.fromBraille(doc.brailleText, options);
		assert.doesNotMatch(fresh.latexText, /section\*/);
	}
});

test('a Markdown heading with no text under it is imported as a heading', async () => {
	const doc = await DualDocument.fromMarkdown('intro\n\n## Next\n\n### Part', options);
	assert.deepEqual(doc.errors, []);
	assert.equal(doc.brailleText, 'intro\n\n    Next\n      Part');
	assert.match(doc.latexText, /subsection\*\{next\}/i);
	// loaded from braille, indented lines with nothing under them are ordinary text
	const fresh = await DualDocument.fromBraille(doc.brailleText, options);
	assert.doesNotMatch(fresh.latexText, /section\*/);
});

test('a # in a code block or in ordinary text is not a heading', async () => {
	const doc = await DualDocument.fromMarkdown('```\n# comment\n\n# more\n```\n\na # b', options);
	assert.doesNotMatch(doc.latexText, /section/);
	const braille = await DualDocument.fromBraille('x', { translate: async () => '# 5 and ## 6', translateForward: ascii });
	assert.equal(await braille.renderMarkdown(), '\\## 5 and ## 6\n\n'.replace('\\## 5', '\\# 5'));
});
