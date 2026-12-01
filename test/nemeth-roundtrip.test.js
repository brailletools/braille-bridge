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
	['\\overset{\\overset{=}{<}}{>}', '.k"k.1'],
	['[\\![x]\\!]', '@_(x@_)'] // 19: barred brackets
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

test('other spellings of barred brackets', () => {
	assert.equal(toBrf('\\llbracket x \\rrbracket'), '@_(x@_)');
	// enlarged form (Rule 19)
	assert.equal(toBrf('\\left\\llbracket x\\right\\rrbracket'), '@_,(x@_,)');
	assert.equal(toBrf('\\left[\\![ x \\right]\\!]'), '@_,(x@_,)');
	assert.equal(nemeth_to_latex('@_,(x@_,)'), '[\\![x]\\!]');
	// a lone thin negative space between ordinary brackets still closes them one at a time
	assert.equal(toBrf('[a[b]\\!]'), '@(a@(b@)@)');
});

test('a bar over a big operator is still a modifier, not an upper limit', () => {
	assert.equal(nemeth_to_latex('".,s<:]'), '\\overline{\\sum}');
});

test('a prime with nothing before it is rejected, not dropped', () => {
	for (const latex of ["{}'^2", "x{}'^2", "{}'", '{}^{\\prime}x', "{{}'}^2"]) {
		assert.throws(() => latex_to_nemeth(latex), /a prime with nothing before it/, latex);
	}
});

test('scripts on any empty group are left scripts', () => {
	for (const latex of ['{ }^2x', '{{}}^2x']) assert.equal(toBrf(latex), toBrf('{}^2x'), latex);
});

test('\\varkappa round-trips like the other Greek variants', () => {
	const braille = latex_to_nemeth('\\varkappa+1');
	assert.equal(braille.toLowerCase(), '.@k+1');
	assert.equal(nemeth_to_latex(braille).trim(), '\\varkappa+1');
});
