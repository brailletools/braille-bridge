#!/usr/bin/env node
// braille-bridge — Convert a BRF (ASCII Braille) file to LaTeX, Markdown, or any
// Pandoc-supported format, from the command line.
//
// Nemeth math sections are converted by this package's own parser (pure JS, always available).
// Text sections are back-translated via the system `lou_translate` binary if one
// can be found (LOU_TRANSLATE_PATH env var, or already on PATH — resolved via
// @brailletools/liblouis-env); otherwise they fall back to Unicode braille. This
// command never installs lou_translate itself — run `npx liblouis-fetch` for a
// cross-platform way to install it.
//
// --format latex/markdown are hand-rolled (no Pandoc involved, matching this
// package's own to_latex()/to_markdown() renderers). Any other --format value
// is routed through Pandoc: the braille is first rendered to Markdown, then
// Pandoc converts Markdown -> <format>. Pandoc's wasm binary (~56MB) is only
// loaded from local disk (see src/pandoc.js) if a non-latex/markdown format is
// actually requested — not on every invocation.
//
// Usage:
//   braille-bridge <file.brf> [options]
//
// Options:
//   --table TABLE, --dictionary TABLE   liblouis table (default: en-ueb-g2.ctb)
//   --format FORMAT                     output format: latex, markdown, or any
//                                        Pandoc writer name (default: latex)
//   --full-doc                          wrap output in a complete document
//                                        (hand-rolled for latex/markdown; Pandoc's
//                                        `standalone` option for other formats)
//   --line-paragraphs                   treat every line of the BRF as its own
//                                        paragraph, so you don't need blank lines
//                                        between them (LaTeX/Markdown only break
//                                        paragraphs on a blank line). Off by default:
//                                        hard-wrapped BRFs use single newlines
//                                        mid-paragraph.
//   --title TEXT, --author TEXT, --lang TAG
//                                       PDF metadata for --full-doc LaTeX output (title
//                                        defaults to the file name, lang to en-US)
//   --no-tagging                        with --full-doc LaTeX: use the legacy preamble
//                                        instead of the tagged-PDF/UA-2 one (needed only
//                                        for TeX distributions older than 2025)
//   --no-break-equations                with --full-doc LaTeX: keep display equations as
//                                        plain $$...$$ (by default they are rewritten so a long
//                                        equation breaks at operators instead of running off
//                                        the page)
//   --braille-only                      skip text back-translation; always emit Unicode braille
//   -o, --output FILE                   write output to FILE instead of stdout
//                                        (required for binary formats like docx/odt/pptx/epub)

import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolveLouTranslate } from '@brailletools/liblouis-env';
import { lex, convertText, convertToBinaryFormat, wrapLatexDocument } from '../src/index.js';
import path from 'node:path';

// Pandoc writers that produce a binary document rather than text — these
// can't sensibly be printed to stdout, so -o is required for them.
const BINARY_FORMATS = new Set(['docx', 'odt', 'pptx', 'epub', 'epub2', 'epub3']);

// ── Argument parsing ────────────────────────────────────────────────────────

const args = process.argv.slice(2);

function flag(name) {
	const i = args.indexOf(name);
	if (i !== -1) {
		args.splice(i, 1);
		return true;
	}
	return false;
}
function option(names, def) {
	for (const name of names) {
		const i = args.indexOf(name);
		if (i !== -1) {
			const v = args[i + 1];
			args.splice(i, 2);
			return v;
		}
	}
	return def;
}

const wantFullDoc = flag('--full-doc');
const brailleOnly = flag('--braille-only');
const lineParagraphs = flag('--line-paragraphs');
const noTagging = flag('--no-tagging');
const noBreakEquations = flag('--no-break-equations');
const table = option(['--table', '--dictionary'], 'en-ueb-g2.ctb');
const format = option(['--format'], 'latex');
const outputPath = option(['-o', '--output'], null);
const docTitle = option(['--title'], null);
const docAuthor = option(['--author'], '');
const docLang = option(['--lang'], 'en-US');
const filePath = args[0];

if (!filePath) {
	console.error(
		'Usage: braille-bridge <file.brf> [--table TABLE | --dictionary TABLE] [--format FORMAT] [--full-doc] [--title T] [--author A] [--lang L] [--no-tagging] [--line-paragraphs] [--braille-only] [-o FILE]'
	);
	process.exit(1);
}

if (BINARY_FORMATS.has(format) && !outputPath) {
	console.error(`--format ${format} produces a binary document — pass -o FILE to write it somewhere.`);
	process.exit(1);
}

// lou_translate resolution (resolve-only — never installs anything) now lives
// in @brailletools/liblouis-env, imported above.

let louTranslatePath = null;
if (!brailleOnly) {
	louTranslatePath = resolveLouTranslate();
	if (!louTranslatePath) {
		process.stderr.write(
			'[braille-bridge] lou_translate not found; text sections will be shown as Unicode braille.\n' +
				'[braille-bridge] Install it with: npx liblouis-fetch  (or set LOU_TRANSLATE_PATH).\n'
		);
	}
}

// lou_translate reads its input a line at a time into a fixed ~2KB buffer and
// splits any longer line at an arbitrary byte -- mid-way through a 3-byte UTF-8
// braille cell -- which comes out as garbage like "\1278/" + newline + "\13678/"
// in the middle of a word. A braille paragraph is one long line, so real files hit
// this. Cap each line it sees (in UTF-8 bytes), splitting only at spaces.
const MAX_LOU_LINE_BYTES = 1500;

function splitForLouTranslate(text) {
	// Returns the lines to send, plus, per original line, how many of them it became
	// (so overlong lines can be rejoined with a space afterwards).
	const lines = [];
	const counts = [];
	for (const original of text.split('\n')) {
		let n = 0;
		// null until the first word: an empty first word means the line starts with a
		// blank (the text after a typeform or math span), which must be kept.
		let current = null;
		// Words arrive separated by U+2800 (blank braille cell) once ASCII has been
		// converted to Unicode braille, or by a plain space -- split on either. The
		// separator itself is dropped at a chunk boundary and restored as ' ' on
		// rejoin (same as lou_translate's own output for either blank).
		for (const word of original.split(/[ \u2800]/)) {
			const candidate = current === null ? word : current + '\u2800' + word;
			if (current && Buffer.byteLength(candidate) > MAX_LOU_LINE_BYTES) {
				lines.push(current);
				n++;
				current = word;
			} else {
				current = candidate;
			}
		}
		lines.push(current);
		counts.push(n + 1);
	}
	return { lines, counts };
}

async function translate(unicodeBraille, tbl) {
	if (!louTranslatePath) return unicodeBraille;
	try {
		const { lines, counts } = splitForLouTranslate(unicodeBraille);
		const raw = execFileSync(louTranslatePath, ['--backward', tbl], {
			input: lines.join('\n'),
			encoding: 'utf8'
		});
		// Stitch the pieces back together: chunks of one original line with ' ',
		// original line breaks with '\n'.
		const out = raw.split('\n');
		let k = 0;
		const result = counts
			.map(c => {
				const piece = out.slice(k, k + c).join(' ');
				k += c;
				return piece;
			})
			.join('\n');
		// Strip only a trailing newline (a CLI-output artifact on some platforms/
		// builds) -- NOT all trailing whitespace. A trailing space can be
		// meaningful content (e.g. the separator lex() stores at the end of a
		// STRING node immediately preceding a BOLD/ITALIC/NEMETH span), and
		// .trimEnd() was silently eating it, reopening the same missing-space bug
		// that fixing lex() itself was meant to close.
		return result.replace(/\r?\n+$/, '');
	} catch {
		return unicodeBraille;
	}
}

// ── Convert ──────────────────────────────────────────────────────────────

const raw = readFileSync(filePath, 'utf8');
const lexOptions = { linesAreParagraphs: lineParagraphs };

if (format === 'latex' || format === 'markdown') {
	const tree = lex(raw, lexOptions);
	const body = (format === 'markdown' ? await tree.to_markdown(table, translate) : await tree.to_latex(table, translate)).trim();

	const fullDocTitle = docTitle ?? path.basename(filePath, path.extname(filePath));
	const output = wantFullDoc
		? format === 'markdown'
			? // JSON.stringify gives a valid double-quoted YAML scalar (escapes quotes etc.)
				['---', `title: ${JSON.stringify(fullDocTitle)}`, `lang: ${JSON.stringify(docLang)}`, '---', '', body].join('\n')
			: wrapLatexDocument(body, {
					title: fullDocTitle,
					author: docAuthor,
					lang: docLang,
					accessible: !noTagging,
					longEquations: noBreakEquations ? 'none' : 'wrap'
				})
		: body;

	if (outputPath) {
		writeFileSync(outputPath, output + '\n');
	} else {
		console.log(output);
	}
} else {
	// Any other --format: render to Markdown first, then let Pandoc take it
	// the rest of the way. This is the same Markdown ⇄ Pandoc "hub" approach
	// webeditor uses for Word — see src/pandoc.js's doc comment.
	try {
		const markdown = (await lex(raw, lexOptions).to_markdown(table, translate)).trim();
		const extraOptions = wantFullDoc ? { standalone: true } : {};

		if (BINARY_FORMATS.has(format)) {
			const blob = await convertToBinaryFormat(markdown, 'markdown', format, extraOptions);
			writeFileSync(outputPath, Buffer.from(await blob.arrayBuffer()));
		} else {
			const output = await convertText(markdown, 'markdown', format, extraOptions);
			if (outputPath) {
				writeFileSync(outputPath, output);
			} else {
				console.log(output);
			}
		}
	} catch (error) {
		console.error(`[braille-bridge] --format ${format} failed: ${error.message}`);
		process.exit(1);
	}
}
