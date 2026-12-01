// Bulleted and numbered lists: told apart in braille by layout (BANA Braille Formats 2016,
// section 8), carried to and from LaTeX and Markdown, and kept through edits on either side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { DualDocument, braille2Ascii, lex } from '../src/index.js';
import { findList, layoutItem } from '../src/lists.js';

// Text is "translated" to and from lower-case braille ASCII, so liblouis is not needed.
const ascii = async (text) => (/[⠀-⣿]/.test(text) ? braille2Ascii(text).toLowerCase() : text);
const options = { translate: ascii, translateForward: ascii };

const read = (braille) => {
	const list = findList(braille.split('\n'));
	return list && `${list.kind} ${list.items.map((item) => item.level).join('')}`;
};

for (const [name, braille, expected] of [
	['bullets', '_4 a\n_4 b', 'bullet 00'],
	['a single bulleted item', '_4 a', 'bullet 0'],
	['bullets with runovers in cell 3 (1-3)', '_4 a\n  more\n_4 b', 'bullet 00'],
	['two levels (1-5, 3-5)', '_4 a\n    more\n  _4 b\n    more\n_4 c', 'bullet 010'],
	['three levels', '_4 a\n  _4 b\n    _4 c\n      more\n_4 d', 'bullet 0120'],
	['numbers from 1', '#a4 a\n#b4 b', 'number 00'],
	['numbers with runovers', '#a4 a\n  more\n#b4 b\n  more', 'number 00'],
	['upper-case BRF', '#A4 A\n#B4 B', 'number 00'],
	['two-digit numbers', Array.from({ length: 11 }, (_, i) => `#${[...String(i + 1)].map((d) => 'jabcdefghi'[d]).join('')}4 x`).join('\n'), `number ${'0'.repeat(11)}`],
	['math inside an item', '_4 _% #1+#2 _: x\n_4 b', 'bullet 00'],

	['one numbered line', '#a4 compare these', null],
	['one numbered item with a runover', '#a4 a long question\n  that runs on', null],
	['a worksheet question and its flush second line', '#a4 compare is\ntrue4', null],
	['numbers not from 1', '#b4 a\n#c4 b', null],
	['numbers that skip', '#a4 a\n#c4 b', null],
	['numbers that repeat', '#a4 a\n#a4 b', null],
	['decimal numbering', '#a4a a\n#a4b b', null],
	['a line among the items', '#a4 a\nsolve\n#b4 b', null],
	['a line after the items', '_4 a\ntail', null],
	['a line before the items', 'these\n_4 a', null],
	['runovers in the wrong cell', '_4 a\n    more', null],
	['a level skipped', '_4 a\n    _4 b', null],
	['an odd indentation', '_4 a\n _4 b', null],
	['an indented first item', '  _4 a', null],
	['nested runovers not past the deepest level', '_4 a\n  more\n  _4 b', null],
	['numbered with bulleted subentries', '#a4 a\n  _4 b\n#b4 c', null],
	['bullets then numbers', '_4 a\n#a4 b', null],
	['no space after the bullet', '_4a', null],
	['math running across lines', '_4 a _% x\n  y _:', null],
	['unbulleted lines', 'cat\ndog\nhorse', null],
	['poetry', 'roses are red1\n  violets are blue1', null]
]) {
	test(`classification: ${name}`, () => assert.equal(read(braille), expected));
}

test('worksheet questions separated by blank lines are not lists', async () => {
	const braille = [1, 2, 3].map((n) => `#${'jabc'[n]}4 solve question\n  with a runover`).join('\n\n') + '\n\n#d4 one line';
	const doc = await DualDocument.fromBraille(braille, options);
	assert.doesNotMatch(doc.latexText, /\\item|enumerate/);
	assert.equal(doc.brailleText, braille);
	assert.ok(lex(braille).children.every((node) => node.children.every((child) => child.token === 'STRING')));
});

test('sample files hold no lists and load unchanged', async () => {
	const fixture = readFileSync(new URL('./fixtures/mixed-formatting.brf', import.meta.url), 'utf8');
	for (const braille of [fixture, 'one\r\n\r\n  A\r\n  \r\n  _% 3+4 _:\r\n\r\n  C\r\n  _%ax = b_:\r\n  ']) {
		const tree = lex(braille);
		assert.ok(tree.children.every((node) => node.children.every((child) => child.token !== 'LIST')));
		const doc = await DualDocument.fromBraille(braille, options);
		await doc.renderMarkdown();
		assert.equal(doc.brailleText, braille.replace(/\r\n/g, '\n'));
	}
});

test('layoutItem() sets out items that are read back', () => {
	const long = 'a long item that needs more than one braille line because of how much it says';
	for (const [place, depth] of [
		[{ kind: 'bullet', level: 0 }, 1],
		[{ kind: 'bullet', level: 0 }, 3],
		[{ kind: 'number', level: 0, number: 1 }, 1]
	]) {
		const first = layoutItem(long, place, depth);
		const second = layoutItem('b', { ...place, number: 2 }, depth);
		assert.ok(first.split('\n').every((line) => line.length <= 40), first);
		const text = place.level + 1 === depth || depth === 1 ? `${first}\n${second}` : `${first}\n  _4 x\n    _4 y\n${second}`;
		assert.notEqual(read(text), null, text);
	}
	assert.throws(() => layoutItem('  ', { kind: 'bullet', level: 0 }, 1));
});

const BRAILLE = 'intro\n\n_4 apples and ^7pears^\'\n_4 a   long item that runs\n    over onto a second line\n  _4 nested _% #1+#2 _:\n_4 last\n\n#a4 first\n#b4 second\n  line\n\nend';

test('braille lists render in LaTeX and Markdown', async () => {
	const doc = await DualDocument.fromBraille(BRAILLE, options);
	assert.equal(
		doc.latexText,
		'intro\n\n\\begin{itemize}\n\\item apples and \\textbf{pears}\n\\item a long item that runs over onto a second line\n' +
			'\\begin{itemize}\n\\item nested $1+2$\n\\end{itemize}\n\\item last\n\\end{itemize}\n\n' +
			'\\begin{enumerate}\n\\item first\n\\item second line\n\\end{enumerate}\n\nend\n\n'
	);
	assert.equal(
		await doc.renderMarkdown(),
		'intro\n\n- apples and **pears**\n- a long item that runs over onto a second line\n  - nested $1+2$\n- last\n\n1. first\n2. second line\n\nend\n\n'
	);
	assert.equal(doc.brailleText, BRAILLE, 'loading never alters braille');
});

test('each line a paragraph: no lists', async () => {
	const doc = await DualDocument.fromBraille('_4 a\n_4 b', { ...options, linesAreParagraphs: true });
	assert.doesNotMatch(doc.latexText, /itemize/);
	const result = await doc.applyLatexEdit(doc.latexText.replace(/^/, '\\begin{itemize}\\item x\\end{itemize}\n\n'), 0);
	assert.notEqual(result.nodeError, null);
	assert.equal(result.brailleText, '_4 a\n_4 b');
});

const P = {
	latex: {
		item: (text) => `\\item ${text}`,
		numbered: (n, text) => `\\item ${text}`,
		bullets: (...items) => `\\begin{itemize}\n${items.map((t) => `\\item ${t}`).join('\n')}\n\\end{itemize}`,
		numbers: (...items) => `\\begin{enumerate}\n${items.map((t) => `\\item ${t}`).join('\n')}\n\\end{enumerate}`,
		nest: (text) => `\\begin{itemize}\n\\item ${text}\n\\end{itemize}`
	},
	markdown: {
		item: (text) => `- ${text}`,
		numbered: (n, text) => `${n}. ${text}`,
		bullets: (...items) => items.map((t) => `- ${t}`).join('\n'),
		numbers: (...items) => items.map((t, i) => `${i + 1}. ${t}`).join('\n'),
		nest: (text) => `  - ${text}`
	}
};

async function editor(braille, format) {
	const doc = await DualDocument.fromBraille(braille, options);
	let pane = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
	const apply = async (from, to) => {
		const at = pane.indexOf(from);
		assert.notEqual(at, -1, `${JSON.stringify(from)} is in ${JSON.stringify(pane)}`);
		pane = pane.slice(0, at) + to + pane.slice(at + from.length);
		const result = await (format === 'latex' ? doc.applyLatexEdit(pane, at + to.length) : doc.applyMarkdownEdit(pane, at + to.length));
		assert.equal(doc.topLevelNodes.map((n) => pane.slice(n[`${format}Range`].start, n[`${format}Range`].end)).join(''), pane);
		if (result.nodeError === null) {
			const fresh = await DualDocument.fromBraille(doc.brailleText, options);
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
	const fail = async (from, to) => {
		const before = doc.brailleText;
		const result = await apply(from, to);
		assert.notEqual(result.nodeError, null);
		assert.equal(result.brailleText, before, 'braille untouched');
		return result.nodeError;
	};
	return { doc, edit, fail, apply };
}

for (const format of ['latex', 'markdown']) {
	const p = P[format];

	test(`${format}: editing items changes only their lines, repeatedly and from both sides`, async () => {
		const { edit, doc } = await editor(BRAILLE, format);
		let braille = BRAILLE;
		for (const [from, to] of [
			['apples', 'plums'],
			['second line', 'last line'],
			['last line', 'final line'],
			['nested', 'inner'],
			['1+2', '1+3'],
			['intro', 'opening'],
			['first', '1st'],
			['\nend', '\nfin']
		]) {
			const next = await edit(from, to);
			const changed = next.split('\n').filter((line, i) => line !== braille.split('\n')[i]);
			assert.equal(changed.length, 1, `${from}: ${JSON.stringify(next)}`);
			assert.equal(next.split('\n').length, braille.split('\n').length);
			braille = next;
		}
		assert.match(braille, /_4 a   long item that runs\n    over onto a final line/);
		await doc.applyBrailleEdit(braille.replace('_4 last', '_4 least'), 0);
		assert.match(format === 'latex' ? doc.latexText : await doc.renderMarkdown(), /least/);
	});

	test(`${format}: formatting in an item is added, kept and removed`, async () => {
		const { edit } = await editor('_4 one two\n_4 ^1three', format);
		const bold = (t) => (format === 'latex' ? `\\textbf{${t}}` : `**${t}**`);
		assert.equal(await edit('two', bold('two')), "_4 one ^7two^'\n_4 ^1three");
		assert.equal(await edit('three', 'tree'), "_4 one ^7two^'\n_4 ^1tree");
		assert.equal(await edit(bold('two'), 'two'), '_4 one two\n_4 ^1tree');
	});

	test(`${format}: a long item gets runovers, further right when the list gets deeper`, async () => {
		const { edit } = await editor('_4 a\n_4 b', format);
		const words = 'word '.repeat(12).trim();
		const long = await edit(p.item('a'), p.item(words));
		assert.equal(long, '_4 word word word word word word word\n  word word word word word\n_4 b');
		const nested = await edit(p.item('b'), `${p.item('b')}\n${p.nest('c')}`);
		assert.equal(nested, '_4 word word word word word word word\n    word word word word word\n_4 b\n  _4 c');
	});

	test(`${format}: adding and removing numbered items renumbers the rest`, async () => {
		const { edit } = await editor('#a4 one\n#b4 two\n  more\n\nend', format);
		const add = format === 'latex' ? ['\\item two', '\\item new\n\\item two'] : ['2. two more', '2. new\n3. two more'];
		assert.equal(await edit(...add), '#a4 one\n#b4 new\n#c4 two\n  more\n\nend');
		const remove = format === 'latex' ? ['\\item one\n', ''] : ['1. one\n2. new\n3. two more', '1. new\n2. two more'];
		assert.equal(await edit(...remove), '#a4 new\n#b4 two\n  more\n\nend');
	});

	test(`${format}: lists added to and removed from a document`, async () => {
		const { edit } = await editor('one\n\ntwo', format);
		assert.equal(await edit('two', `two\n\n${p.bullets('x', 'y')}`), 'one\n\ntwo\n\n_4 x\n_4 y');
		assert.equal(await edit('one', `${p.numbers('u', 'v')}`), '#a4 u\n#b4 v\n\ntwo\n\n_4 x\n_4 y');
		assert.equal(await edit('two', 'six'), '#a4 u\n#b4 v\n\nsix\n\n_4 x\n_4 y');
		assert.equal(await edit(p.bullets('x', 'y'), 'z'), '#a4 u\n#b4 v\n\nsix\n\nz');
	});

	test(`${format}: a list under a heading`, async () => {
		const { edit } = await editor('    topic\n_4 a\n_4 b', format);
		assert.equal(await edit('topic', 'subject'), '    subject\n_4 a\n_4 b');
		assert.equal(await edit(p.item('b'), p.item('c')), '    subject\n_4 a\n_4 c');
	});

	test(`${format}: lists that braille can't show are refused`, async () => {
		const { fail, edit } = await editor('one\n\n_4 a\n_4 b\n\n#a4 c\n#b4 d', format);
		await fail(p.item('a'), p.item(''));
		await edit(p.item(''), p.item('a'));
		if (format === 'latex') {
			await fail('\\item a', '\\item[x] a');
			await fail('\\item[x] a', '\\begin{enumerate}\\item q\\item r\\end{enumerate}');
			await edit('\\begin{enumerate}\\item q\\item r\\end{enumerate}', '\\item a');
			await fail('\\item c\n', '');
			await edit('\\item d', '\\item c\n\\item d');
			await fail('\\end{enumerate}', '');
			await edit('\\item d\n', '\\item d\n\\end{enumerate}');
		} else {
			await fail('- b', '1. b');
			await edit('1. b', '- b');
			await fail('1. c\n', '');
			await edit('2. d', '1. c\n2. d');
			await fail('2. d', '5. d');
			await edit('5. d', '2. d');
			await fail('\n2. d', '\n\n2. d');
			await edit('\n\n2. d', '\n2. d');
		}
		assert.equal(await edit('c', 'e'), 'one\n\n_4 a\n_4 b\n\n#a4 e\n#b4 d');
	});

	test(`${format}: CRLF typed in a list`, async () => {
		const { edit } = await editor('_4 a\n_4 b', format);
		const typed = format === 'latex' ? '\\item b\r\n\\item c' : '- b\r\n- c';
		assert.equal(await edit(p.item('b'), typed), '_4 a\n_4 b\n_4 c');
	});
}

test('markdown: a text paragraph that starts like a bullet is escaped, and numbers stay text', async () => {
	const doc = await DualDocument.fromBraille('x y', { translate: async () => '- 5 degrees', translateForward: ascii });
	assert.equal((await doc.renderMarkdown()).trim(), '\\- 5 degrees');
	const result = await doc.applyMarkdownEdit('\\- 5 deg\n\n', 0);
	assert.equal(result.nodeError, null);
	const numbered = await DualDocument.fromBraille('#b4 compare', options);
	const pane = (await numbered.renderMarkdown()).replace('compare', 'contrast');
	assert.equal((await numbered.applyMarkdownEdit(pane, 0)).brailleText, '#b4 contrast');
});

test('Markdown lists are imported, tight or loose, as Pandoc writes them', async () => {
	const doc = await DualDocument.fromMarkdown('-   a\n\n    -   b\n        more\n\n-   c\n\n<!-- -->\n\n1.  x\n\n2.  y\n\n## Topic\n\n- z', options);
	assert.deepEqual(doc.errors, []);
	assert.equal(doc.brailleText, '_4 a\n  _4 b more\n_4 c\n\n#a4 x\n#b4 y\n\n    Topic\n_4 z');
	const fresh = await DualDocument.fromBraille(doc.brailleText, options);
	assert.equal(fresh.latexText, doc.latexText);
});

test('Markdown lists that braille cannot show are kept as text and flagged', async () => {
	for (const markdown of ['1. a\n3. b', '1. a\n    1. b', '1. only', '2. a\n3. b', '- a\n1. b']) {
		const doc = await DualDocument.fromMarkdown(markdown, options);
		assert.equal(doc.errors.length, 1, markdown);
		assert.doesNotMatch(doc.latexText, /\\item/, markdown);
		for (const word of markdown.match(/[a-z]+/g)) assert.ok(doc.brailleText.includes(word), markdown);
	}
	const lines = await DualDocument.fromMarkdown('- a\n- b', { ...options, linesAreParagraphs: true });
	assert.equal(lines.errors.length, 1);
	assert.equal(lines.brailleText, '_4 a _4 b');
	const code = await DualDocument.fromMarkdown('```\n- code\n\n- more\n```', options);
	assert.doesNotMatch(code.latexText, /\\item/);
});

test('markdown: retyping an italic word at the start of a paragraph does not make a list', async () => {
	const { edit, fail } = await editor('.7one two.\' three', 'markdown');
	await fail('*one two*', '* two*');
	assert.equal(await edit('* two*', '*six two*'), ".7six two.' three");
});

// As in Pandoc, a list needs a blank line before it.
test('Markdown: lines beginning like list items right after text are ordinary text', async () => {
	for (const markdown of ['this\n- one\n- two', 'this\n1. one\n2. two']) {
		const doc = await DualDocument.fromMarkdown(markdown, options);
		assert.doesNotMatch(doc.latexText, /begin\{(itemize|enumerate)\}/, markdown);
		assert.doesNotMatch(doc.brailleText, /\n\n|_4|#[a-j]4 /, markdown);
	}
});
