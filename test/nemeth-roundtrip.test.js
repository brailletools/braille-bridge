// LaTeX -> Nemeth -> LaTeX. Braille follows the BANA 2022 Nemeth Code (rule or example in the
// comments).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latex_to_nemeth, nemeth_to_latex } from '../src/index.js';

const toBrf = (latex) => latex_to_nemeth(latex).toLowerCase();

// [LaTeX, Nemeth]: each direction gives the other
const pairs = [
	// 15: modified expression with only an upper limit
	['\\sum^{n}a', '".,s<n]a'],
	['\\prod^{n}a', '".,p<n]a'],
	['\\int\\limits^{b}f', '"!<b]f'],
	['\\vdots', "%''"], // 25 directional ellipsis
	['a\\vdots b', "a%''b"],
	['(a\\vdots)', "(a%'')"], // `%` here is not the binomial's directly-under indicator
	['\\dddot{x}', '"x<***]'], // ex 15-80
	['\\overleftarrow{AB}', '",a,b<$[33]'], // ex 15-58
	['\\underrightarrow{AB}', '",a,b%$o]'], // 15.12, contracted as in ex 15-57
	['\\underset{\\sim}{x}', '"x%@:]'],
	['\\underset{\\wedge}{x}', '"x%_<]'],
	['\\underset{\\frown}{AB}', '",a,b%$a]'], // ex 15-54 with the directly-under indicator
	['\\underset{\\smile}{AB}', '",a,b%$\']'], // ex 15-56
	['\\overset{=}{x}', '"x<.k]'],
	['\\overset{>}{<}', '.1"k'], // 21.9: signs stacked, `>` is not a decimal here
	['\\overset{\\overset{>}{>}}{>}', '.1.1.1'],
	['\\overset{\\geq}{<}', '.1:"k'],
	['\\underset{=}{\\geq}', '.1:.k'],
	['\\overset{\\overset{=}{<}}{>}', '.k"k.1']
];

for (const [latex, brf] of pairs) {
	test(`${latex} <-> ${brf}`, () => {
		assert.equal(toBrf(latex), brf);
		assert.equal(nemeth_to_latex(brf), latex);
	});
}

test('an empty lower limit is left out', () => {
	assert.equal(toBrf('\\sum^n_{}a'), '".,s<n]a');
});

test('a bar over a big operator is still a modifier, not an upper limit', () => {
	assert.equal(nemeth_to_latex('".,s<:]'), '\\overline{\\sum}');
});
