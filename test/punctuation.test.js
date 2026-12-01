// Punctuation in contracted (en-ueb-g2.ctb) and uncontracted (en-ueb-g1.ctb) UEB, with the
// real liblouis translator (lou_translate; skipped where it isn't installed), from print to
// braille and back, through both the LaTeX and the Markdown pane.
//
// Expected braille follows the Rules of Unified English Braille, third edition 2024 (section
// numbers below) and the symbol list in appendix G of BANA Braille Formats 2016; it is not
// copied from the translator's output. Where the translator disagrees with the rules, the
// test is marked `todo` with what it gives instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import { DualDocument, ascii2Braille } from '../src/index.js';

const G2 = 'en-ueb-g2.ctb';
const G1 = 'en-ueb-g1.ctb';

// lou_translate reads backslash escapes in its input; the browser build of liblouis, which
// the library is written for, takes text as it is.
const run = (direction, text, table) =>
	execFileSync('lou_translate', [direction, table], {
		input: direction === '--forward' ? text.replace(/\\/g, '\\\\') : text,
		encoding: 'utf8',
		stdio: ['pipe', 'pipe', 'ignore']
	}).replace(/\r?\n$/, '');

const translators = {
	translate: async (text, table) => run('--backward', text, table),
	translateForward: async (text, table) => run('--forward', text, table)
};

let missing = false;
try {
	for (const table of [G1, G2]) run('--forward', 'a', table);
} catch {
	missing = 'lou_translate with the UEB tables is not available';
}

// BRF writes some cells two ways (`@` or a back quote, for one), so cells are compared.
const sameCells = (actual, expected) => assert.equal(ascii2Braille(actual), ascii2Braille(expected), `${actual} for ${expected}`);

// markdown, latex: what is typed. g2, g1: the braille it should become. shows: what each
// braille should read back as, if not what was typed. todo: known failures, by direction
// ('write' print to braille, 'read' braille to print), then grade.
const CASES = [
	{
		name: 'comma, semicolon, colon, full stop, exclamation and question marks (§7.1)',
		markdown: 'red, blue; green: yellow. Stop! Why?',
		g2: 'r$1 blue2 gre53 yell[4 ,/op6 ,:y8',
		g1: 'red1 blue2 green3 yellow4 ,stop6 ,why8'
	},
	{
		name: 'wordsigns before punctuation (§2.6.3, §10.1.1)',
		markdown: 'but, can; go! do you?',
		g2: 'b1 c2 g6 d y8',
		g1: 'but1 can2 go6 do you8'
	},
	{
		name: 'wordsigns with apostrophe endings (§10.1.2)',
		markdown: "it's the child's; you'll say can't",
		g2: "x's ! *'s2 y'll say c't",
		g1: "it's the child's2 you'll say can't"
	},
	{
		name: 'wordsigns inside brackets (§2.6.2, §2.6.3)',
		markdown: '(can) [but] {people}',
		latex: '(can) [but] \\{people\\}',
		g2: '"<c"> .<b.> _<p_>',
		g1: '"<can"> .<but.> _<people_>',
		todo: { read: { g2: 'liblouis back-translates a bracketed wordsign as its letter: (c) [b] {p}' } }
	},
	{
		name: 'no lower wordsign beside lower punctuation (§10.5.1)',
		markdown: 'his. was? were!',
		g2: 'his4 was8 w]e6',
		g1: 'his4 was8 were6'
	},
	{
		name: '"in" needs a cell with an upper dot beside it (§10.5.3, §10.5.4)',
		markdown: 'in. in, (in) in-depth',
		g2: 'in4 in1 "<9"> 9-dep?',
		g1: 'in4 in1 "<in"> in-depth'
	},
	{
		name: 'wordsigns joined by hyphens (§2.6.1)',
		markdown: 'to-day so-so x-ray',
		g2: 'to-"d s-s ;x-ray',
		g1: 'to-day so-so x-ray'
	},
	{
		name: 'apostrophes (§7.6.6)',
		markdown: "o'clock the dogs' 'twas",
		g2: "o'clock ! dogs' 'twas",
		g1: "o'clock the dogs' 'twas"
	},
	{
		name: 'double quotation marks (§7.6.1)',
		markdown: '“but” he said.',
		latex: "``but'' he said.",
		g2: '8b0 he sd4',
		g1: '8but0 he said4',
		shows: '"but" he said.'
	},
	{
		name: 'nested quotation marks (§7.6.2, §7.6.3)',
		markdown: '“He said ‘go on’.”',
		latex: "``He said `go on'.''",
		g2: '8,he sd ,8g on,040',
		g1: '8,he said ,8go on,040',
		shows: '"He said ‘go on’."',
		todo: { read: { g2: 'liblouis reads single quotes back as double', g1: 'liblouis reads single quotes back as double' } }
	},
	{
		name: 'a single quotation at the end of the text (§7.6.2, §7.6.15)',
		markdown: 'say ‘yes’',
		latex: "say `yes'",
		g2: 'say ,8yes,0',
		g1: 'say ,8yes,0',
		todo: {
			write: { g2: "liblouis writes the closing quote as an apostrophe: ,8yes'", g1: "liblouis writes ,8yes'" },
			read: { g2: 'liblouis reads single quotes back as double', g1: 'liblouis reads single quotes back as double' }
		}
	},
	{
		name: 'hyphen and unspaced dash (§7.2.1)',
		markdown: 'well-known wait—now',
		latex: 'well-known wait---now',
		g2: 'well-"kn wait,-n[',
		g1: 'well-known wait,-now',
		shows: 'well-known wait—now'
	},
	{
		name: 'spaced dash, an en dash in print: UEB has one dash (§7.2.1, §7.2.4)',
		markdown: 'wait -- now',
		latex: 'wait -- now',
		g2: 'wait ,- n[',
		g1: 'wait ,- now',
		shows: 'wait — now'
	},
	{
		name: 'ellipsis (§7.3.1)',
		markdown: 'wait... now',
		g2: 'wait444 n[',
		g1: 'wait444 now',
		shows: 'wait… now'
	},
	{
		name: 'slash and backslash (§7.4, §2.6.3)',
		markdown: 'and/or but/can a\\\\b',
		latex: 'and/or but/can a\\textbackslash{}b',
		g2: '&_/or but_/can a_*b',
		g1: 'and_/or but_/can a_*b'
	},
	{
		name: 'characters LaTeX treats specially (UEB §3, §7.2)',
		markdown: '& % # \\_ \\$ ~ ^ \\\\',
		latex: '\\& \\% \\# \\_ \\$ \\textasciitilde{} \\textasciicircum{} \\textbackslash{}',
		g2: '@& .0 _? .- @s @9 @5 _*',
		g1: '@& .0 _? .- @s @9 @5 _*',
		// a lone underscore is plain text in Markdown; only the dollar sign needs its escape
		markdownShows: '& % # _ \\$ ~ ^ \\\\'
	},
	{
		name: 'the same characters against words and numbers (§3)',
		markdown: 'R&D 50% #5 $5 snake\\_case',
		latex: 'R\\&D 50\\% \\#5 \\$5 snake\\_case',
		g2: ',r@&,d #ej.0 _?#e @s#e snake.-case',
		g1: ',r@&,d #ej.0 _?#e @s#e snake.-case',
		markdownShows: 'R&D 50% #5 \\$5 snake_case'
	},
	{
		name: 'numbers with punctuation (§6.2, §6.3, §6.5)',
		markdown: '1,000 3.14 12:30 1-2 (2024) 5th 4b \\$3.50.',
		latex: '1,000 3.14 12:30 1-2 (2024) 5th 4b \\$3.50.',
		g2: '#a1jjj #c4ad #ab3#cj #a-#b "<#bjbd"> #eth #d;b @s#c4ej4',
		g1: '#a1jjj #c4ad #ab3#cj #a-#b "<#bjbd"> #eth #d;b @s#c4ej4'
	},
	{
		name: 'a question mark standing alone takes a grade 1 indicator (§7.5.3)',
		markdown: 'mark [?] here',
		g2: 'm>k .<;8.> "h',
		g1: 'mark .<;8.> here'
	},
	{
		name: 'punctuation against emphasized wordsigns (§2.6.2, §2.6.3)',
		markdown: '**but**, **go**! *can*?',
		latex: '\\textbf{but}, \\textbf{go}! \\textit{can}?',
		g2: "^7b^'1 ^7g^'6 .7c.'8",
		g1: "^7but^'1 ^7go^'6 .7can.'8"
	},
	{
		name: 'brackets and quotes around emphasis (§2.6.2, §2.6.3)',
		markdown: '“**go**” (**can**)',
		latex: "``\\textbf{go}'' (\\textbf{can})",
		g2: '8^7g^\'0 "<^7c^\'">',
		g1: '8^7go^\'0 "<^7can^\'">',
		shows: '"**go**" (**can**)',
		todo: { read: { g2: 'liblouis back-translates (c) for a bracketed "can"' } }
	},
	{
		name: 'an emphasized lower wordsign before a full stop is spelled (§10.5.4)',
		markdown: '**in**. **his**.',
		latex: '\\textbf{in}. \\textbf{his}.',
		g2: "^7in^'4 ^7his^'4",
		g1: "^7in^'4 ^7his^'4"
	},
	{
		name: 'emphasis on part of a word: no "be" contraction inside one (§10.6.1)',
		markdown: 'un**believ**able!',
		latex: 'un\\textbf{believ}able!',
		g2: "un^7believ^'able6",
		g1: "un^7believ^'able6"
	},
	{
		name: 'punctuation after inline math (§7.1)',
		markdown: 'see $1+2$, then $3$; or $4$? $5$! $6$: $7$.',
		g2: 'see _% #1+2 _:1 !n _% #3 _:2 or _% #4 _:8 _% #5 _:6 _% #6 _:3 _% #7 _:4',
		g1: 'see _% #1+2 _:1 then _% #3 _:2 or _% #4 _:8 _% #5 _:6 _% #6 _:3 _% #7 _:4'
	},
	{
		name: 'brackets, quotes, apostrophes and dashes against inline math (§7)',
		markdown: '($1$) “$2$” $n$\'s $3$-fold',
		latex: "($1$) ``$2$'' $n$'s $3$-fold",
		g2: '"<_% #1 _:"> 8_% #2 _:0 _% ;N _:\'s _% #3 _:-fold',
		g1: '"<_% #1 _:"> 8_% #2 _:0 _% ;N _:\'s _% #3 _:-fold',
		shows: '($1$) "$2$" $n$\'s $3$-fold'
	}
];

// The pane text a braille should read back as, in each format.
const toLatex = (markdown) =>
	markdown
		.replace(/[&%#_]/g, '\\$&')
		.replace(/\*\*(.+?)\*\*/g, '\\textbf{$1}')
		.replace(/\*(.+?)\*/g, '\\textit{$1}');

const SHOWN_LATEX = {
	'characters LaTeX treats specially (UEB §3, §7.2)': '\\& \\% \\# \\_ \\$ \\textasciitilde{} \\textasciicircum{} \\textbackslash{}',
	'the same characters against words and numbers (§3)': 'R\\&D 50\\% \\#5 \\$5 snake\\_case',
	'numbers with punctuation (§6.2, §6.3, §6.5)': '1,000 3.14 12:30 1-2 (2024) 5th 4b \\$3.50.',
	'slash and backslash (§7.4, §2.6.3)': 'and/or but/can a\\textbackslash{}b',
	'wordsigns inside brackets (§2.6.2, §2.6.3)': '(can) [but] \\{people\\}'
};

// Math and its delimiters are the same in both formats and need no escaping.
const shownIn = (format, item) => {
	const markdown = item.shows ?? item.markdownShows ?? item.markdown;
	if (format === 'markdown') return markdown;
	return SHOWN_LATEX[item.name] ?? (/\$\d/.test(markdown) ? (item.shows ?? item.latex ?? markdown) : toLatex(markdown));
};

const option = (item, direction, grade) => ({ skip: missing, todo: item.todo?.[direction]?.[grade] });

for (const item of CASES) {
	const latex = item.latex ?? item.markdown;
	for (const [grade, table] of [['g2', G2], ['g1', G1]]) {
		const options = { ...translators, table };
		const expected = item[grade];
		const title = `${grade}: ${item.name}`;

		test(`${title}: imported Markdown to braille`, option(item, 'write', grade), async () => {
			const doc = await DualDocument.fromMarkdown(item.markdown, options);
			sameCells(doc.brailleText, expected);
		});

		for (const [format, typed] of [['latex', latex], ['markdown', item.markdown]]) {
			test(`${title}: typed in the ${format} pane`, option(item, 'write', grade), async () => {
				const doc = await DualDocument.fromBraille('new', options);
				if (format === 'markdown') await doc.renderMarkdown();
				const pane = `${typed}\n\n`;
				const result = await (format === 'latex' ? doc.applyLatexEdit(pane, 0) : doc.applyMarkdownEdit(pane, 0));
				assert.equal(result.nodeError, null);
				sameCells(result.brailleText, expected);
			});

			test(`${title}: braille read in the ${format} pane`, option(item, 'read', grade), async () => {
				const doc = await DualDocument.fromBraille(expected, options);
				const pane = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
				assert.equal(pane.trim(), shownIn(format, item));
			});

			// whatever the translator makes of it, editing around punctuation must not disturb it
			test(`${title}: edits beside it in the ${format} pane keep its braille`, { skip: missing }, async () => {
				const braille = `${expected}\n${grade === 'g2' ? 'm>k' : 'mark'}`;
				const doc = await DualDocument.fromBraille(braille, options);
				const original = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
				const apply = (pane) => (format === 'latex' ? doc.applyLatexEdit(pane, 0) : doc.applyMarkdownEdit(pane, 0));
				const at = original.trimEnd().length;
				for (const added of [' more', ' more words', ' more', '']) {
					const result = await apply(original.slice(0, at) + added + original.slice(at));
					assert.equal(result.nodeError, null);
					assert.ok(result.brailleText.startsWith(expected), result.brailleText);
				}
				assert.equal(doc.brailleText, braille);
			});
		}

		test(`${title}: Markdown round trip`, option(item, 'read', grade), async () => {
			const doc = await DualDocument.fromBraille(expected, options);
			const again = await DualDocument.fromMarkdown(await doc.renderMarkdown(), options);
			sameCells(again.brailleText, expected);
		});
	}
}

// --- what can't be written ---------------------------------------------------------------

for (const table of [G1, G2]) {
	test(`${table}: a long dash is written with its own symbol (§7.2.4)`, { skip: missing, todo: "liblouis lacks U+2E3A: gives '\\x2e3a'" }, async () => {
		const doc = await DualDocument.fromMarkdown('a — b ⸺ c', { ...translators, table });
		sameCells(doc.brailleText, 'a ,- b ",- c');
	});

	test(`${table}: a character with no braille is flagged on import and refused in a pane`, { skip: missing }, async () => {
		const options = { ...translators, table };
		const imported = await DualDocument.fromMarkdown('wait ⸺ now', options);
		assert.match(imported.errors[0].message, /no braille/);
		const doc = await DualDocument.fromBraille('wait', options);
		const result = await doc.applyLatexEdit('wait ⸺ now\n\n', 0);
		assert.match(result.nodeError, /no braille/);
		assert.equal(result.brailleText, 'wait');
	});

	test(`${table}: straight quotes in LaTeX output are directional`, { skip: missing, todo: 'LaTeX output is "but", which sets two closing quotes' }, async () => {
		const doc = await DualDocument.fromBraille(table === G2 ? '8b0' : '8but0', { ...translators, table });
		assert.equal(doc.latexText.trim(), "``but''");
	});

	test(`${table}: a letter-by-letter abbreviation is read back`, { skip: missing, todo: table === G2 ? 'liblouis reads e4g4 as e.go.' : false }, async () => {
		const doc = await DualDocument.fromBraille('e4g4', { ...translators, table });
		assert.equal((await doc.renderMarkdown()).trim(), 'e.g.');
	});
}

// --- the library's own part in this -------------------------------------------------------

for (const table of [G1, G2]) {
	// what the rules call standing alone depends on the neighbours, which may be in math or
	// emphasis: translating a fragment on its own once gave "his" for "?" after math
	for (const [braille, print] of [
		['_% #1 _:8', '$1$?'],
		['_% #1 _:2', '$1$;'],
		['_% #1 _:0', '$1$"'],
		['8_% #1 _:0', '"$1$"'],
		['^7in^\'4', '**in**.'],
		['a ^7bad^\'8', 'a **bad**?']
	]) {
		test(`${table}: ${braille} reads as ${print}`, { skip: missing }, async () => {
			const doc = await DualDocument.fromBraille(braille, { ...translators, table });
			assert.equal((await doc.renderMarkdown()).trim(), print);
		});
	}
}
