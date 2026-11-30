import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latex_to_nemeth, nemeth_display_lines, nemeth_to_latex } from '../src/index.js';

// Spec ex 25-61 (Rule 25.8): a 3x3 matrix with enlarged square brackets.
test('matrix rows wrapped in enlarged brackets become one bmatrix (ex 25-61)', () => {
	const block = ['@,(COS A  SIN A #0@,)', '@,(-SIN A COS A #0@,)', '@,(#0     #0    #1@,)'].join('\n');
	const chunks = nemeth_display_lines(block);
	assert.equal(chunks.length, 1);
	assert.equal(
		chunks[0],
		'\\begin{bmatrix} \\cos a & \\sin a & 0 \\\\ -\\sin a & \\cos a & 0 \\\\ 0 & 0 & 1 \\end{bmatrix}'
	);
});

test('enlarged parentheses give pmatrix, vertical bars give a determinant', () => {
	const p = nemeth_display_lines([',(a1 b1,)', ',(c1 d1,)'].join('\n'));
	assert.equal(p[0], '\\begin{pmatrix} a_{1} & b_{1} \\\\ c_{1} & d_{1} \\end{pmatrix}');
	const v = nemeth_display_lines(['\\#1 #2\\', '\\#3 #4\\'].join('\n'));
	assert.equal(v[0], '\\begin{vmatrix} 1 & 2 \\\\ 3 & 4 \\end{vmatrix}');
});

test('a lone bracketed line is not an array; ordinary lines stay one chunk each', () => {
	assert.deepEqual(nemeth_display_lines(',(a+b,)'), ['\\bigl(a+b\\bigr)']);
	assert.deepEqual(nemeth_display_lines('x^2\n\ny^2'), ['x^{2}', 'y^{2}']);
});

test('an unknown cell is marked where it occurs, naming its dots', () => {
	assert.equal(nemeth_to_latex('#1+:#2'), '1+\\text{[unknown braille, dots 156]}2');
});

test('a character that is not braille is marked by its code point', () => {
	assert.equal(nemeth_to_latex('#1+\x01'), '1+\\text{[unknown character U+0001]}');
});

test('an unfinished line is shown with a visible note, never guessed at', () => {
	assert.match(nemeth_to_latex('?1/2'), /^\\frac\{1\}\{2\} \\text\{\[check: unterminated fraction\]\}$/);
});

test('a marked line cannot be converted back to braille', () => {
	assert.throws(() => latex_to_nemeth(nemeth_to_latex('#1+\x01')), /not supported/);
});

test('the visible note never repeats raw braille cells', () => {
	const out = nemeth_to_latex('?{#%&/2');
	assert.doesNotMatch(out, /\[check: [^\]]*[{}#%&"]/);
});
