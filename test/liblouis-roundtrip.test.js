// The same behaviour with real UEB translation, through the system lou_translate. Skipped
// where it isn't installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import { DualDocument } from '../src/index.js';

const run = (direction, text, table) =>
	execFileSync('lou_translate', [direction, table], { input: text, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).replace(/\r?\n$/, '');

const options = {
	translate: async (text, table) => run('--backward', text, table),
	translateForward: async (text, table) => run('--forward', text, table)
};

let missing = false;
try {
	run('--forward', 'a', 'en-ueb-g2.ctb');
} catch {
	missing = 'lou_translate with en-ueb-g2.ctb is not available';
}

async function editor(braille, format) {
	const doc = await DualDocument.fromBraille(braille, options);
	let pane = format === 'latex' ? doc.latexText : await doc.renderMarkdown();
	const edit = async (from, to) => {
		const at = pane.indexOf(from);
		assert.notEqual(at, -1, `${JSON.stringify(from)} is in ${JSON.stringify(pane)}`);
		pane = pane.slice(0, at) + to + pane.slice(at + from.length);
		return format === 'latex' ? doc.applyLatexEdit(pane, at + to.length) : doc.applyMarkdownEdit(pane, at + to.length);
	};
	// what a fresh load of the braille shows
	const reload = async () => {
		const fresh = await DualDocument.fromBraille(doc.brailleText, options);
		return (format === 'latex' ? fresh.latexText : await fresh.renderMarkdown()).trim();
	};
	return { doc, edit, reload };
}

const wrap = {
	latex: { b: (s) => `\\textbf{${s}}`, i: (s) => `\\textit{${s}}`, u: (s) => `\\underline{${s}}` },
	markdown: { b: (s) => `**${s}**`, i: (s) => `*${s}*`, u: (s) => `[${s}]{.underline}` }
};

for (const format of ['latex', 'markdown']) {
	const { b, i, u } = wrap[format];

	test(`liblouis, ${format}: formatting survives edits on both sides`, { skip: missing }, async () => {
		const { doc, edit, reload } = await editor("! cat ^7sat on^' ! mat4\n\n  second .1line", format);
		assert.equal((await edit('sat', 'lay')).brailleText, "! cat ^7lay on^' ! mat4\n\n  second .1line");
		assert.equal((await edit('the mat', `the ${i('mat')}`)).brailleText, "! cat ^7lay on^' ! .7mat.'4\n\n  second .1line");
		assert.equal(
			(await edit('lay on', `lay ${u('on')}`)).brailleText,
			"! cat ^7lay _7on_'^' ! .7mat.'4\n\n  second .1line"
		);
		assert.equal(
			(await edit(`second ${i('line')}`, `second ${i('word')}`)).brailleText,
			"! cat ^7lay _7on_'^' ! .7mat.'4\n\n  second .1~w"
		);
		// from the braille side
		await doc.applyBrailleEdit(doc.brailleText.replace('cat', 'dog'), 0);
		assert.equal(await reload(), (format === 'latex' ? await doc.renderLatex() : await doc.renderMarkdown()).trim());
		assert.match(await reload(), /the dog/);
	});

	test(`liblouis, ${format}: a rejected edit loses no formatting`, { skip: missing }, async () => {
		const { edit, reload } = await editor("! cat ^7sat on^' ! mat4", format);
		if (format === 'latex') assert.notEqual((await edit('.', '. $x')).nodeError, null);
		else await edit('.', '. \\$x');
		const result = await edit(format === 'latex' ? '$x' : '\\$x', '$x$');
		assert.equal(result.nodeError, null);
		assert.equal(result.brailleText, "! cat ^7sat on^' ! mat4 _% ;X _:");
		assert.equal(await reload(), `the cat ${b('sat on')} the mat. $x$`);
	});

	test(`liblouis, ${format}: part of a word can be formatted and unformatted`, { skip: missing }, async () => {
		const { edit, reload } = await editor('a unbelievable thing', format);
		assert.equal((await edit('unbelievable', `un${b('believ')}able`)).nodeError, null);
		assert.equal(await reload(), `a un${b('believ')}able thing`);
		assert.equal((await edit(`un${b('believ')}able`, 'unbelievable')).brailleText, 'a unbelievable thing');
	});
}

for (const markdown of ['**bold with *italic* inside**', '*it with **bold** inside*', '[**both**]{.underline}']) {
	test(`liblouis: ${markdown} is stable through braille`, { skip: missing }, async () => {
		const doc = await DualDocument.fromMarkdown(markdown, options);
		const first = (await doc.renderMarkdown()).trim();
		const reloaded = await DualDocument.fromBraille(doc.brailleText, options);
		assert.equal((await reloaded.renderMarkdown()).trim(), first);
		assert.equal(first, markdown);
		assert.equal(reloaded.latexText, doc.latexText);
	});
}

test('liblouis: a multi-line equation edited from both panes and braille', { skip: missing }, async () => {
	const braille = '! cat\n_%\nx .k #2\ny .k #3\n_:\n\n  .1second';
	const doc = await DualDocument.fromBraille(braille, options);
	await doc.applyLatexEdit(doc.latexText.replace('= 2', '= 5'), 0);
	const markdown = await doc.renderMarkdown();
	await doc.applyMarkdownEdit(markdown.replace('= 3', '= 7'), 0);
	await doc.applyBrailleEdit(doc.brailleText.replace('cat', 'dog'), 0);
	await doc.applyLatexEdit(doc.latexText.replace('= 5', '= 6'), 0);
	assert.equal(doc.brailleText, '! dog\n_%\nX .K #6\nY .K #7\n_:\n\n  .1second');
	assert.deepEqual(doc.errors, []);
});

for (const format of ['latex', 'markdown']) {
	test(`liblouis, ${format}: headings from Markdown, edited from both sides`, { skip: missing }, async () => {
		const doc = await DualDocument.fromMarkdown('# Linear Algebra\n\n## Vectors\n\nA vector has $x+1$ entries.', options);
		assert.deepEqual(doc.errors, []);
		const lines = doc.brailleText.split('\n');
		assert.equal(lines[0].trim(), ',l9e> ,algebra');
		assert.equal(lines[2], '    ,vectors');
		const reloaded = await DualDocument.fromBraille(doc.brailleText, options);
		assert.equal(reloaded.latexText, doc.latexText);
		let pane = format === 'latex' ? reloaded.latexText : await reloaded.renderMarkdown();
		for (const [from, to] of [['Vectors', 'Matrices'], ['Algebra', 'Analysis'], ['entries', 'parts'], ['Matrices', 'Norms']]) {
			pane = pane.replace(from, to);
			const result = await (format === 'latex' ? reloaded.applyLatexEdit(pane, 0) : reloaded.applyMarkdownEdit(pane, 0));
			assert.equal(result.nodeError, null);
		}
		await reloaded.applyBrailleEdit(reloaded.brailleText.replace(',norms', ',rows'), 0);
		const shown = format === 'latex' ? reloaded.latexText : await reloaded.renderMarkdown();
		assert.match(shown, format === 'latex' ? /\\subsection\*\{Rows\}/ : /## Rows/);
		assert.match(shown, /Linear Analysis/);
		assert.match(shown, /parts/);
	});
}

for (const table of ['en-ueb-g1.ctb', 'en-ueb-g2.ctb']) {
	for (const format of ['latex', 'markdown']) {
		test(`liblouis ${table}, ${format}: lists from Markdown, edited from both sides`, { skip: missing }, async () => {
			const opts = { ...options, table };
			const source = '- apples, and **pears**.\n  - but: "in" the child\'s bag\n- last\n\n1. go!\n2. can it?';
			const imported = await DualDocument.fromMarkdown(source, opts);
			assert.deepEqual(imported.errors, []);
			const doc = await DualDocument.fromBraille(imported.brailleText, opts);
			const shown = await doc.renderMarkdown();
			assert.match(shown, /^- apples, and \*\*pears\*\*\.\n  - but: .*\n- last\n\n1\. go!\n2\. can it\?/);
			let pane = format === 'latex' ? await doc.renderLatex() : shown;
			const before = doc.brailleText.split('\n');
			for (const [from, to] of [['last', 'final'], ['apples', 'plums'], ['go!', 'come!']]) {
				pane = pane.replace(from, to);
				const result = await (format === 'latex' ? doc.applyLatexEdit(pane, 0) : doc.applyMarkdownEdit(pane, 0));
				assert.equal(result.nodeError, null);
			}
			await doc.applyBrailleEdit(doc.brailleText.replace('_4 f', '_4 ^1f'), 0);
			const lines = doc.brailleText.split('\n');
			assert.equal(lines.length, before.length);
			assert.deepEqual(lines.filter((line, i) => line === before[i]).length, before.length - 3);
			assert.match(await doc.renderMarkdown(), /- \*\*final\*\*[\s\S]*1\. come!\n2\. can it\?/);
		});
	}
}
