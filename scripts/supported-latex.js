#!/usr/bin/env node
// Writes docs/supported-latex.md: which LaTeX commands and environments latex_to_nemeth()
// converts, with an example of each, and which common ones it does not.
//
// The list is found by asking the converter, not by reading its tables: every command
// name that appears in src/nemeth/, plus a list of commands people commonly write between
// $...$ (MathJax's base and AMS packages), is tried with no argument, one argument and two
// arguments. Whatever converts without throwing is supported.
//
//   node scripts/supported-latex.js          rewrite docs/supported-latex.md
//   node scripts/supported-latex.js --check  exit 1 if the file is out of date (used by the tests)

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latex_to_nemeth, ascii2Braille } from '../src/nemeth.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(root, 'docs', 'supported-latex.md');

// Commands commonly written in Markdown math (MathJax base + ams), so the page can also say
// what is *not* supported. Not exhaustive: anything not listed and not in src/nemeth/ is
// simply not mentioned.
const COMMON = `
alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi
pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta
Lambda Xi Pi Sigma Upsilon Phi Psi Omega
frac dfrac tfrac cfrac binom dbinom tbinom sqrt root
sum prod coprod int iint iiint oint bigcup bigcap bigoplus bigotimes lim liminf limsup
sup inf max min arg det gcd deg dim ker hom exp log ln lg sin cos tan cot sec csc sinh cosh
tanh coth arcsin arccos arctan Pr mod bmod pmod operatorname
pm mp times div cdot ast star circ bullet oplus ominus otimes oslash odot cap cup setminus
wedge vee land lor neg lnot
leq le geq ge neq ne equiv approx sim simeq cong propto ll gg prec succ subset supset
subseteq supseteq in notin ni perp parallel mid nmid models vdash
to rightarrow leftarrow leftrightarrow Rightarrow Leftarrow Leftrightarrow implies iff
mapsto longrightarrow longleftarrow uparrow downarrow
infty partial nabla forall exists nexists emptyset varnothing aleph hbar ell Re Im wp angle
triangle prime degree dots ldots cdots vdots ddots therefore because
hat widehat bar overline underline vec overrightarrow overleftarrow tilde widetilde dot ddot
acute grave breve check mathring overbrace underbrace overset underset stackrel
mathbf mathit mathrm mathsf mathtt mathcal mathbb mathfrak boldsymbol text textbf mbox
left right big Big bigg Bigg langle rangle lfloor rfloor lceil rceil lvert rvert lVert rVert
quad qquad cancel boxed not
`.trim().split(/\s+/);

const ENVIRONMENTS = [
	'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix',
	'array', 'cases', 'aligned', 'align', 'align*', 'gathered', 'gather', 'gather*',
	'split', 'equation', 'equation*', 'multline', 'eqnarray'
];

function tryConvert(latex) {
	try {
		const braille = latex_to_nemeth(latex);
		return braille ? braille : null;
	} catch {
		return null;
	}
}

// Command names mentioned in the Nemeth source (string literals like '\\frac' or 'frac').
function namesInSource() {
	const dir = join(root, 'src', 'nemeth');
	const names = new Set();
	for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
		const src = readFileSync(join(dir, file), 'utf8');
		for (const m of src.matchAll(/\\\\([a-zA-Z]+)/g)) names.add(m[1]);
		for (const m of src.matchAll(/'([a-zA-Z]{2,})'/g)) names.add(m[1]);
	}
	return names;
}

const candidates = [...new Set([...COMMON, ...namesInSource()])].sort((a, b) =>
	a.localeCompare(b, 'en', { sensitivity: 'base' }) || a.localeCompare(b)
);

// The parser's own lists of style commands it ignores and spacing commands, read from
// latexParse.js so this page can't drift from them.
const parserSource = readFileSync(join(root, 'src', 'nemeth', 'latexParse.js'), 'utf8');
const setFromSource = (setName) => {
	const m = parserSource.match(new RegExp(`const ${setName} = new Set\\(\\[([^\\]]*)\\]`));
	return m ? [...m[1].matchAll(/'([a-zA-Z]+)'/g)].map((x) => x[1]) : [];
};
const STYLE_AND_SPACING = new Set([...setFromSource('IGNORED'), ...setFromSource('SPACES')]);

// Commands that only make sense next to something else get their own test.
const sized = (n) => [`\\${n}( x \\${n})`, `\\${n}l( x \\${n}r)`];
const pair = (open, close) => [`\\${open}( x \\${close})`];
const SPECIAL = {
	left: ['\\left( x \\right)'],
	right: ['\\left( x \\right)'],
	big: sized('big'),
	Big: sized('Big'),
	bigg: sized('bigg'),
	Bigg: sized('Bigg'),
	bigl: pair('bigl', 'bigr'),
	bigr: pair('bigl', 'bigr'),
	Bigl: pair('Bigl', 'Bigr'),
	Bigr: pair('Bigl', 'Bigr'),
	not: ['a \\not= b', 'a \\not< b'],
	mod: ['a \\mod b'],
	bmod: ['a \\bmod b'],
	pmod: ['a \\pmod{n}'],
	lvert: ['\\lvert x \\rvert'],
	rvert: ['\\lvert x \\rvert'],
	lVert: ['\\lVert x \\rVert'],
	rVert: ['\\lVert x \\rVert'],
	overset: ['\\overset{x}{y}'],
	underset: ['\\underset{x}{y}'],
	stackrel: ['\\stackrel{x}{y}']
};

// symbol: `\name` on its own; one/two: with `{x}` / `{x}{y}`; before: only works in front of
// other math (`\displaystyle x`, `\quad x`): style and spacing commands.
const supported = { symbol: [], one: [], two: [], before: [] };
const unsupported = [];
const shown = new Set();
for (const name of candidates) {
	if (/^(begin|end)$/.test(name)) continue;
	const forms = SPECIAL[name]
		? SPECIAL[name].map((latex) => ['symbol', latex])
		: STYLE_AND_SPACING.has(name)
			? [['before', `\\${name} x`]]
			: [
				['symbol', `\\${name}`],
				['one', `\\${name}{x}`],
				['two', `\\${name}{x}{y}`],
				['before', `\\${name} x`]
			];
	const hit = forms.find(([, latex]) => tryConvert(latex) !== null);
	if (hit && shown.has(hit[1])) continue; // e.g. \\left and \\right share one example
	if (hit) {
		shown.add(hit[1]);
		supported[hit[0]].push({ name, latex: hit[1], braille: tryConvert(hit[1]) });
	}
	else if (COMMON.includes(name)) unsupported.push(name);
}

const envSupported = [];
const envUnsupported = [];
for (const env of ENVIRONMENTS) {
	const body = 'a & b \\\\ c & d';
	const latex = env === 'array' ? `\\begin{array}{cc}${body}\\end{array}` : `\\begin{${env}}${body}\\end{${env}}`;
	const braille = tryConvert(latex);
	(braille ? envSupported : envUnsupported).push({ env, latex, braille });
}

const cell = (s) => s.replace(/\|/g, '\\|');
const ex = ({ latex, braille }) =>
	`| \`${cell(latex)}\` | \`${cell(braille)}\` | ${ascii2Braille(braille).replace(/\n/g, ' ')} |`;
const table = (rows) => ['| LaTeX | Nemeth (ASCII braille) | Nemeth (Unicode braille) |', '| --- | --- | --- |', ...rows.map(ex)].join('\n');

const md = `# LaTeX supported by \`latex_to_nemeth\`

<!-- Generated by scripts/supported-latex.js. Do not edit by hand: run
     \`node scripts/supported-latex.js\` after changing src/nemeth/. -->

\`latex_to_nemeth(latex)\` converts LaTeX math (without the surrounding \`$\`) to Nemeth braille,
written to the Nemeth Code (BANA, 2022). On anything it does not support it **throws**; it never
returns partial or guessed braille. See [the README](../README.md#unsupported-input).

Besides the commands below, it converts letters, digits, decimal numbers, \`+ - = < > / ( ) [ ]
| ! ' ,\`, superscripts and subscripts (\`x^2\`, \`a_{ij}\`, \`{}^{14}C\`), \`\\{ \\}\`, \`\\left\`/\`\\right\`
around grouping symbols, and spacing commands (\`\\,\` \`\\;\` \`\\quad\`).

This list was made by trying each command, so it shows what converts, not that every use of a
command does. Examples use \`x\` and \`y\` as arguments.

## Commands without an argument

${table(supported.symbol)}

## Commands with one argument

${table(supported.one)}

## Commands with two arguments

${table(supported.two)}

## Style and spacing commands

These are accepted in front of other math. Style commands (\`\\displaystyle\`, \`\\limits\`) are
ignored; spacing commands become a space where Nemeth has one.

${table(supported.before)}

## Environments

${table(envSupported)}

Rows are separated by \`\\\\\\\\\` and columns by \`&\`. Each row of an alignment environment becomes its own
line of braille; matrices and determinants are written as Nemeth Rule 25 arrays.

## Common LaTeX that is not supported yet

These are commonly used in Markdown math (MathJax's base and AMS packages) but throw an
\`UnsupportedLatexError\`:

${unsupported.map((n) => `\`\\${n}\``).join(', ')}

Environments: ${envUnsupported.map((e) => `\`${e.env}\``).join(', ')}.
`;

if (process.argv.includes('--check')) {
	let current = '';
	try {
		current = readFileSync(OUT, 'utf8');
	} catch {
		// missing counts as out of date
	}
	if (current !== md) {
		console.error('docs/supported-latex.md is out of date: run node scripts/supported-latex.js');
		process.exit(1);
	}
} else {
	writeFileSync(OUT, md);
	console.log(
		`Wrote ${OUT}: ${supported.symbol.length + supported.one.length + supported.two.length} commands, ` +
			`${envSupported.length} environments supported; ${unsupported.length} common commands not supported.`
	);
}
