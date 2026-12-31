// The '@brailletools/braille-bridge/nemeth' entry point (src/nemeth.js): only the Nemeth
// functions, with no pandoc-wasm, no liblouis and no configure(). See issue #48.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Every file src/nemeth.js reaches through static or dynamic imports, and any bare imports. */
function importGraph(entry) {
	const files = new Set();
	const bare = new Set();
	const visit = (file) => {
		if (files.has(file)) return;
		files.add(file);
		// Comments removed, so an example in a comment isn't taken for an import.
		const src = readFileSync(file, 'utf8')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, '');
		const specifiers = [
			...src.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/g),
			...src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)
		].map((m) => m[1]);
		for (const spec of specifiers) {
			if (spec.startsWith('.')) visit(resolve(dirname(file), spec));
			else bare.add(spec);
		}
	};
	visit(entry);
	return { files: [...files].map((f) => f.slice(root.length + 1)), bare: [...bare] };
}

test('the nemeth entry point imports no packages and none of the heavy modules', () => {
	const { files, bare } = importGraph(join(root, 'src', 'nemeth.js'));
	assert.deepEqual(bare, [], `unexpected package imports: ${bare.join(', ')}`);
	for (const heavy of ['src/pandoc.js', 'src/processFile.js', 'src/document.js', 'src/index.js']) {
		assert.ok(!files.includes(heavy), `${heavy} is reachable from src/nemeth.js`);
	}
});

test('it loads by its package name in plain Node and converts without configure()', async () => {
	const nemeth = await import('@brailletools/braille-bridge/nemeth');
	assert.equal(nemeth.latex_to_nemeth('\\frac{a}{b}'), '?A/B#');
	assert.equal(nemeth.nemeth_to_latex('?A/B#'), '\\frac{a}{b}');
	assert.equal(nemeth.ascii2Braille('?A/B#'), '⠹⠁⠌⠃⠼');
});

test('unsupported input throws UnsupportedLatexError, from both entry points', async () => {
	const nemeth = await import('../src/nemeth.js');
	const main = await import('../src/index.js');
	assert.equal(main.UnsupportedLatexError, nemeth.UnsupportedLatexError);
	for (const latex of ['\\text{hello}', '\\begin{cases}a\\end{cases}', '\\cancel{x}', '\\foo', 'x^{2']) {
		assert.throws(
			() => nemeth.latex_to_nemeth(latex),
			(error) =>
				error instanceof nemeth.UnsupportedLatexError &&
				error.message.startsWith('[latex_to_nemeth] Unsupported LaTeX:'),
			latex
		);
	}
});

test('docs/supported-latex.md is up to date with the translator', () => {
	// Exits non-zero (and so throws here) if the page no longer matches what converts.
	execFileSync(process.execPath, [join(root, 'scripts', 'supported-latex.js'), '--check'], { stdio: 'pipe' });
});
