// The Nemeth functions on their own, for `import ... from '@brailletools/braille-bridge/nemeth'`.
//
// Nothing here loads pandoc-wasm or liblouis, and nothing needs configure(): the Nemeth
// translator is plain JavaScript (src/nemeth/, written from the BANA 2022 Nemeth Code). Works
// in plain Node and in any browser bundler. test/nemethEntry.test.js checks that this file's
// imports never reach the heavy parts of the package.
export {
	latex_to_nemeth,
	nemeth_to_latex,
	nemeth_display_lines,
	ascii2Braille,
	braille2Ascii,
	UnsupportedLatexError
} from './brailleMap.js';
