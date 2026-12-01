import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ascii2Braille, braille2Ascii } from '../src/index.js';

const ALL_CELLS = Array.from({ length: 64 }, (_, i) => String.fromCharCode(0x2800 + i)).join('');

test('all 64 cells survive a round trip through braille ASCII', () => {
	const ascii = braille2Ascii(ALL_CELLS);
	assert.equal(ascii, ' A1B\'K2L@CIF/MSP"E3H9O6R^DJG>NTQ,*5<-U8V.%[$+X!&;:4\\0Z7(_?W]#Y)=');
	assert.equal(ascii2Braille(ascii), ALL_CELLS);
});

test('lower case and the BRF aliases give the same cells', () => {
	assert.equal(ascii2Braille('abc ABC'), '⠁⠃⠉⠀⠁⠃⠉');
	assert.equal(ascii2Braille('`{|}~\x7f'), ascii2Braille('@[\\]^_'));
});

test('newlines are kept; other control and unknown characters become blank cells', () => {
	assert.equal(ascii2Braille('a\tb\ré\nc'), '⠁⠀⠃⠀⠀\n⠉');
});

test('eight-dot cells lose dots 7 and 8, and six-dot cells pass through', () => {
	assert.equal(ascii2Braille('⠁⡁⣿⡀'), '⠁⠁⠿⠀');
});

test('CRLF line ends, tabs, form feeds and ASCII spaces among cells are kept', () => {
	assert.equal(braille2Ascii('⠁⠃\r\n⠉\r\n'), 'AB\r\nC\r\n');
	assert.equal(braille2Ascii('⠁ ⠃⠀⠉\t⠁\f'), 'A B C\tA\f');
});

test('braille2Ascii drops dots 7 and 8 of eight-dot cells', () => {
	assert.equal(braille2Ascii('⠁⡁⣿⡀'), 'AA= ');
});

test('a line mixing braille cells with other text is left unchanged', () => {
	assert.equal(braille2Ascii('⠁⠃\nab ⠁\n⠉'), 'AB\nab ⠁\nC');
});
