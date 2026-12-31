// translateSegments(): print already split into text and math, to UEB text with Nemeth math.
// See issue #52.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import { translateSegments, DualDocument } from '../src/index.js';

const text = (value) => ({ type: 'text', value });
const math = (value, extra = {}) => ({ type: 'math', value, ...extra });

// A stand-in for liblouis that marks what it was given, so the tests can see which text was
// translated and with what table.
const fake = async (t, table) => `<${table}:${t}>`;

test('math gets Nemeth with switch indicators; text goes through the table', async () => {
	const { braille, problems } = await translateSegments([text('A '), math('\\frac{a}{b}')], {
		table: 'en-ueb-g1.ctb',
		translateForward: fake
	});
	assert.equal(braille, '<en-ueb-g1.ctb:A >_% ?A/B# _:');
	assert.deepEqual(problems, []);
});

test('the default table is contracted UEB', async () => {
	const { braille } = await translateSegments([text('word')], { translateForward: fake });
	assert.equal(braille, '<en-ueb-g2.ctb:word>');
});

test('unsupported math is reported by segment index and written as its TeX source', async () => {
	const { braille, problems } = await translateSegments(
		[text('ok '), math('x'), text(' and '), math('\\text{hi}'), text(' and '), math('\\cancel{y}')],
		{ translateForward: async (t) => t }
	);
	assert.deepEqual(
		problems.map((p) => p.index),
		[3, 5]
	);
	assert.match(problems[0].message, /Unsupported LaTeX: \\text/);
	assert.ok(braille.includes('$\\text{hi}$'), braille);
	assert.ok(braille.includes('_% ;X _:'), braille);
});

test('a math format other than latex is a problem, not an exception', async () => {
	const { problems } = await translateSegments([math('<math><mi>x</mi></math>', { format: 'mathml' })], {
		translateForward: async (t) => t
	});
	assert.equal(problems.length, 1);
	assert.match(problems[0].message, /format 'mathml' is not supported/);
});

test('nothing in a text segment is read as Markdown', async () => {
	const seen = [];
	await translateSegments([text('*a* _b_ $5 # c')], {
		translateForward: async (t) => {
			seen.push(t);
			return t;
		}
	});
	assert.deepEqual(seen, ['*a* _b_ $5 # c']);
});

test('whitespace-only text segments are kept as they are', async () => {
	const { braille } = await translateSegments([math('x'), text(' '), math('y')], { translateForward: fake });
	assert.equal(braille, '_% ;X _: _% ;Y _:');
});

test('bad input is a programming error and throws', async () => {
	await assert.rejects(() => translateSegments('x', { translateForward: fake }), TypeError);
	await assert.rejects(() => translateSegments([{ type: 'html', value: 'x' }], { translateForward: fake }), TypeError);
	await assert.rejects(() => translateSegments([{ type: 'text' }], { translateForward: fake }), TypeError);
	await assert.rejects(() => translateSegments([text('x')], { math: 'ueb', translateForward: fake }), /only 'nemeth'/);
});

test('without translateForward it needs configure()', async () => {
	await assert.rejects(() => translateSegments([text('x')]), /configure\(\)/);
});

// With real liblouis: the same braille fromMarkdown() writes for the same sentence.
let louTranslate = null;
try {
	const { resolveLouTranslate } = await import('@brailletools/liblouis-env');
	louTranslate = resolveLouTranslate();
} catch {
	// not installed here
}
const lou = (direction) => async (input, table) =>
	execFileSync(louTranslate, [direction, table], { input, encoding: 'utf8' }).replace(/\r?\n+$/, '');
const skip = louTranslate ? false : 'lou_translate is not installed';

test('real liblouis: contractions and punctuation beside the math', { skip }, async () => {
	const segments = [text('The area is '), math('\\frac{a}{b}'), text(' square units.')];
	const g2 = await translateSegments(segments, { table: 'en-ueb-g2.ctb', translateForward: lou('--forward') });
	const g1 = await translateSegments(segments, { table: 'en-ueb-g1.ctb', translateForward: lou('--forward') });
	assert.equal(g2.braille, ',! >ea is _% ?A/B# _: squ>e units4');
	assert.equal(g1.braille, ',the area is _% ?A/B# _: square units4');
});

test('real liblouis: matches fromMarkdown() on the same print', { skip }, async () => {
	const cases = [
		[[text('If '), math('x^2=4'), text(', then '), math('x'), text(' is 2 or -2.')], 'If $x^2=4$, then $x$ is 2 or -2.'],
		[[text('Find '), math('x'), text('.')], 'Find $x$.']
	];
	for (const table of ['en-ueb-g2.ctb', 'en-ueb-g1.ctb']) {
		for (const [segments, markdown] of cases) {
			const { braille } = await translateSegments(segments, { table, translateForward: lou('--forward') });
			const doc = await DualDocument.fromMarkdown(markdown, {
				table,
				translate: lou('--backward'),
				translateForward: lou('--forward')
			});
			assert.equal(braille, doc.brailleText, `${table}: ${markdown}`);
		}
	}
});
