// Editing formatted text in the LaTeX or Markdown pane keeps the braille's typeform
// indicators, follows formatting added or removed there, and leaves the braille of
// everything that wasn't edited byte for byte as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DualDocument, braille2Ascii, lex } from '../src/index.js';

// Text is "translated" to and from lower-case braille ASCII, so liblouis is not needed.
const ascii = async (text) => (/[⠀-⣿]/.test(text) ? braille2Ascii(text).toLowerCase() : text);
const options = { translate: ascii, translateForward: ascii };

const MARKUP = {
	latex: { b: (s) => `\\textbf{${s}}`, i: (s) => `\\textit{${s}}`, u: (s) => `\\underline{${s}}` },
	markdown: { b: (s) => `**${s}**`, i: (s) => `*${s}*`, u: (s) => `[${s}]{.underline}` }
};

async function editor(braille, format, extra = {}) {
	const doc = await DualDocument.fromBraille(braille, { ...options, ...extra });
	let pane = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
	const apply = async (next, cursor = next.length) => {
		pane = next;
		return format === 'latex' ? doc.applyLatexEdit(pane, cursor) : doc.applyMarkdownEdit(pane, cursor);
	};
	// replaces `from` in the pane and returns the braille, which must have synced
	const edit = async (from, to) => {
		const at = pane.indexOf(from);
		assert.notEqual(at, -1, `${JSON.stringify(from)} is in ${JSON.stringify(pane)}`);
		const result = await apply(pane.slice(0, at) + to + pane.slice(at + from.length), at + to.length);
		assert.equal(result.nodeError, null);
		return result.brailleText;
	};
	const fail = async (from, to) => {
		const before = doc.brailleText;
		const at = pane.indexOf(from);
		assert.notEqual(at, -1, `${JSON.stringify(from)} is in ${JSON.stringify(pane)}`);
		const result = await apply(pane.slice(0, at) + to + pane.slice(at + from.length), at + to.length);
		assert.notEqual(result.nodeError, null);
		assert.equal(result.brailleText, before, 'braille untouched');
		return result.nodeError;
	};
	return { doc, edit, fail, apply, pane: () => pane };
}

for (const format of ['latex', 'markdown']) {
	const { b, i, u } = MARKUP[format];

	for (const [name, prefix, wrap] of [
		['bold', '^', b],
		['italic', '.', i],
		['underline', '_', u]
	]) {
		test(`${format}: editing inside ${name} keeps its indicators, over several edits`, async () => {
			const { edit } = await editor(`the cat ${prefix}7sat on${prefix}' the mat4`, format);
			assert.equal(await edit('sat', 'lay'), `the cat ${prefix}7lay on${prefix}' the mat4`);
			assert.equal(await edit('on', 'upon'), `the cat ${prefix}7lay upon${prefix}' the mat4`);
			assert.equal(await edit('mat', 'rug'), `the cat ${prefix}7lay upon${prefix}' the rug4`);
			assert.equal(await edit(wrap('lay upon'), wrap('was lying upon it')), `the cat ${prefix}7was lying upon it${prefix}' the rug4`);
		});
	}

	test(`${format}: word and symbol indicators are kept while they still apply`, async () => {
		const { edit } = await editor('^1one two big.2ddog end', format);
		assert.equal(await edit('one', 'six'), '^1six two big.2ddog end');
		assert.equal(await edit(i('d'), i('t')), '^1six two big.2tdog end');
		assert.equal(await edit('dog', 'cat'), '^1six two big.2tcat end');
		// two words no longer fit word scope, nor two letters symbol scope
		assert.equal(await edit('six', 'six ten'), "^7six ten^' two big.2tcat end");
		assert.equal(await edit(i('t'), i('th')), "^7six ten^' two big.7th.'cat end");
	});

	test(`${format}: formatting added, nested and removed in the pane is written to the braille`, async () => {
		const { edit } = await editor('one two three', format);
		assert.equal(await edit('two', b('two')), "one ^7two^' three");
		assert.equal(await edit('two', `${i('two')} too`), "one ^7.7two.' too^' three");
		assert.equal(await edit('too', u('too')), "one ^7.7two.' _7too_'^' three");
		assert.equal(await edit(i('two'), 'two'), "one ^7two _7too_'^' three");
		assert.equal(await edit(b(`two ${u('too')}`), `two ${u('too')}`), "one two _7too_' three");
		assert.equal(await edit(u('too'), 'too'), 'one two too three');
	});

	test(`${format}: nested braille formatting renders in order and survives edits`, async () => {
		const braille = "^7a .7b.' c^' d";
		const { doc, edit } = await editor(braille, format);
		const rendered = format === 'latex' ? doc.latexText : doc.markdownText;
		assert.equal(rendered.trim(), `${b(`a ${i('b')} c`)} d`);
		assert.equal(await edit(i('b'), i('x')), "^7a .7x.' c^' d");
		assert.equal(await edit(' c', ' y'), "^7a .7x.' y^' d");
	});

	test(`${format}: math inside formatting`, async () => {
		const { edit } = await editor("^7area _% #1+#2 _: here^' now", format);
		assert.equal(await edit('now', 'then'), "^7area _% #1+#2 _: here^' then");
		assert.equal(await edit('area', 'size'), "^7size _% #1+#2 _: here^' then");
		assert.equal(await edit('1+2', '1+3'), "^7size _% #1+3 _: here^' then");
	});

	test(`${format}: only what was edited changes -- line breaks, spacing and indentation stay`, async () => {
		const braille = "  one   two\nthree ^7four\nfive^' six\nseven\n\nlast ^1word";
		const { edit } = await editor(braille, format);
		assert.equal(await edit('two', '2'), braille.replace('two', '2'));
		assert.equal(await edit('five', '5'), braille.replace('two', '2').replace('five', '5'));
		assert.equal(await edit('seven', '7'), braille.replace('two', '2').replace('five', '5').replace('seven', '7'));
		assert.equal(await edit('last', 'end'), "  one   2\nthree ^7four\n5^' six\n7\n\nend ^1word");
	});

	test(`${format}: untouched formatting survives a rejected edit and its fix`, async () => {
		const { edit, fail } = await editor("a _% #1 _: b ^1bold and .7it\nal.' x", format);
		const before = "a _% #1 _: b ^1bold and .7it\nal.' x";
		await fail(' x', ' x $y');
		assert.equal(await edit('$y', '$y$'), `${before} _% ;Y _:`);
	});

	test(`${format}: a rejected edit followed by an edit elsewhere in the paragraph`, async () => {
		const { edit, fail } = await editor("a _% #1 _: ^1bold c", format);
		await fail('1$', '1');
		await fail(' c', ' d');
		assert.equal(await edit('1 ', '1$ '), "a _% #1 _: ^1bold d");
	});

	test(`${format}: CRLF typed in the pane`, async () => {
		const { edit } = await editor("^7one two^'\n\nlast", format);
		assert.equal(await edit('two', 'two\r\nthree'), "^7one two\nthree^'\n\nlast");
		assert.equal(await edit('last', 'a\r\n\r\nb'), "^7one two\nthree^'\n\na\n\nb");
	});

	test(`${format}: lines as paragraphs`, async () => {
		const { edit } = await editor("^7one two^'\nsecond .1line", format, { linesAreParagraphs: true });
		assert.equal(await edit('two', 'six'), "^7one six^'\nsecond .1line");
		assert.equal(await edit('second', '2nd'), "^7one six^'\n2nd .1line");
	});

	test(`${format}: text added before and after formatting at the ends of a paragraph`, async () => {
		const { edit } = await editor('  ^1one', format);
		assert.equal(await edit(b('one'), `a ${b('one')}`), '  a ^1one');
		assert.equal(await edit(b('one'), `${b('one')} z`), '  a ^1one z');
		assert.equal(await edit('a ', ''), '  ^1one z');
	});

	test(`${format}: an edit across paragraphs doesn't corrupt either on later edits`, async () => {
		const { doc, edit, apply, pane } = await editor("^1one\n\ntwo\n\nlast", format);
		const original = pane();
		const joined = original.replace(/\n\ntwo/, 'xwo');
		const result = await apply(joined);
		assert.notEqual(result.nodeError, null);
		assert.equal(result.brailleText, "^1one\n\ntwo\n\nlast");
		// typing on inside the damaged pair brings the braille into step with the pane
		assert.equal(await edit('xwo', 'ywo'), "^1one ywo\n\nlast".replace(' ywo', 'ywo').replace('^1oneywo', "^7one^'ywo"));
		assert.equal(doc.errors.length, 0);
		assert.equal(doc.topLevelNodes.length, 2);
		assert.equal(await edit('last', 'end'), "^7one^'ywo\n\nend");
	});

	test(`${format}: undoing an edit across paragraphs restores everything`, async () => {
		const { doc, apply, pane, edit } = await editor("^1one\n\ntwo\n\nlast", format);
		const original = pane();
		await apply(original.replace(/\n\ntwo/, 'xwo'));
		const undone = await apply(original);
		assert.equal(undone.nodeError, null);
		assert.equal(undone.brailleText, "^1one\n\ntwo\n\nlast");
		assert.equal(doc.errors.length, 0);
		assert.equal(await edit('two', 'six'), "^1one\n\nsix\n\nlast");
	});
}

test('markdown: literal asterisks and dollars in braille text stay literal', async () => {
	const doc = await DualDocument.fromBraille('x y', { translate: async () => '2 * 3 *a* $5 and $6', translateForward: ascii });
	const markdown = await doc.renderMarkdown();
	assert.equal(markdown.trim(), '2 \\* 3 \\*a\\* \\$5 and \\$6');
	const result = await doc.applyMarkdownEdit(markdown.replace('and', 'or'), 0);
	assert.equal(result.nodeError, null);
	assert.doesNotMatch(result.brailleText, /\^7|\.7|_%|\\/);
});

test('markdown: a paragraph break typed inside bold is reported', async () => {
	const { fail, edit } = await editor("^7one two^'", 'markdown');
	await fail('one two', 'one\n\ntwo');
	assert.equal(await edit('one\n\ntwo', 'one** \n\n**two'), "^7one^'\n\n^7two^'");
});

test('markdown: retyping emphasized words never writes the markers into the braille', async () => {
	const { edit, fail } = await editor('a ^1sat .7on it.\' mat', 'markdown');
	await fail('**sat**', '****sat');
	assert.equal(await edit('****sat', '**sat**'), "a ^1sat .7on it.' mat");
	await fail('*on it*', '* it*');
	assert.equal(await edit('* it*', '*at it*'), "a ^1sat .7at it.' mat");
	await fail('*at it*', '*at it');
	assert.equal(await edit('*at it', '*at it* \\*'), "a ^1sat .7at it.' * mat");
});

test('markdown: a command typed in prose is reported', async () => {
	const { fail } = await editor('a mat', 'markdown');
	assert.match(await fail('mat', '\\emph{mat}'), /\\emph/);
});

test('overlapping typeforms are rendered, and edits keep both', async () => {
	const tree = lex("^7a .7b^' c.' d");
	const latex = await tree.to_latex('t', ascii);
	assert.equal(latex.trim(), '\\textbf{a \\textit{b}}\\textit{ c} d');
	const { edit } = await editor("^7a .7b^' c.' d", 'latex');
	assert.equal(await edit('d', 'e'), "^7a .7b.'^' .7c.' e");
});

test('a braille edit after a Markdown edit keeps both panes correct', async () => {
	const doc = await DualDocument.fromBraille("^1one\n\ntwo", options);
	const markdown = await doc.renderMarkdown();
	await doc.applyMarkdownEdit(markdown.replace('one', 'three'), 0);
	await doc.applyBrailleEdit("^1three\n\ntwo .1x", 0);
	assert.equal(doc.latexText, '\\textbf{three}\n\ntwo \\textit{x}\n\n');
	assert.equal((await doc.applyLatexEdit(doc.latexText.replace('two', 'six'), 0)).brailleText, '^1three\n\nsix .1x');
});

test('a braille edit with CRLF line endings', async () => {
	const doc = await DualDocument.fromBraille('one\r\n\r\ntwo', options);
	const { latexCursor } = await doc.applyBrailleEdit('one\r\n\r\ntwo ^1x\r\ny', 17);
	assert.equal(doc.brailleText, 'one\n\ntwo ^1x\ny');
	assert.equal(doc.topLevelNodes.length, 2);
	assert.ok(latexCursor <= doc.latexText.length);
});

for (const format of ['latex', 'markdown']) {
	test(`${format}: bold italic over the same words keeps the braille's nesting`, async () => {
		for (const braille of ["_7^7.7one.'^'_' two", "^7.7one.'^' two", ".7^7one^'.' two"]) {
			const { edit } = await editor(braille, format);
			assert.equal(await edit('one', 'six'), braille.replace('one', 'six'));
			assert.equal(await edit('two', 'ten'), braille.replace('one', 'six').replace('two', 'ten'));
		}
	});
}

for (const format of ['latex', 'markdown']) {
	test(`${format}: a braille edit after an edit across paragraphs leaves no text twice`, async () => {
		const { doc, apply, pane } = await editor('one\n\ntwo\n\nlast', format);
		await apply(pane().replace('e\n\nt', 'x'));
		await doc.applyBrailleEdit('one\n\nsix\n\nlast', 0);
		const text = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
		assert.equal(text, 'one\n\nsix\n\nlast\n\n');
		if (format === 'latex') {
			const result = await doc.applyLatexEdit(text.replace('one', 'uno'), 0);
			assert.equal(result.brailleText, 'uno\n\nsix\n\nlast');
		}
	});
}

test('markdown: a literal backslash in braille text can be edited around', async () => {
	const doc = await DualDocument.fromBraille('a b c d', { translate: async () => 'C:\\new and \\45/ more', translateForward: ascii });
	const markdown = await doc.renderMarkdown();
	assert.equal(markdown.trim(), 'C:\\\\new and \\45/ more');
	const result = await doc.applyMarkdownEdit(markdown.replace('more', 'less'), 0);
	assert.equal(result.nodeError, null);
});

for (const format of ['latex', 'markdown']) {
	test(`${format}: a word indicator ended by a terminator inside its word is kept`, async () => {
		const { edit } = await editor("_1sh_'ore by sea", format);
		assert.equal(await edit('sea', 'bay'), "_1sh_'ore by bay");
		assert.equal(await edit('ore', 'ine'), "_1sh_'ine by bay");
	});
}

for (const format of ['latex', 'markdown']) {
	test(`${format}: a word with untranslatable cells is kept, not retyped`, async () => {
		const translate = async (text) => (await ascii(text)).replace('@1', '\\4/,');
		const doc = await DualDocument.fromBraille('a @1hello b', { translate, translateForward: ascii });
		let pane = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
		const apply = async (from, to) => {
			pane = pane.replace(from, to);
			return format === 'latex' ? doc.applyLatexEdit(pane, 0) : doc.applyMarkdownEdit(pane, 0);
		};
		assert.equal((await apply('a ', 'one ')).brailleText, 'one @1hello b');
		const changed = await apply('hello', 'there');
		assert.match(changed.nodeError, /couldn't be translated/);
		assert.equal(changed.brailleText, 'one @1hello b');
		assert.equal((await apply('there', 'hello')).nodeError, null);
		assert.equal((await apply(/\S*hello /, '')).brailleText, 'one b');
	});

	test(`${format}: a translator that returns nothing doesn't delete text`, async () => {
		const doc = await DualDocument.fromBraille('a b', { translate: ascii, translateForward: async () => '' });
		const pane = (format === 'latex' ? doc.latexText : await doc.renderMarkdown()).replace('b', 'c');
		const result = await (format === 'latex' ? doc.applyLatexEdit(pane, 0) : doc.applyMarkdownEdit(pane, 0));
		assert.match(result.nodeError, /Could not translate/);
		assert.equal(result.brailleText, 'a b');
	});
}
