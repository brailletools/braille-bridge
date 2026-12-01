// The first request for a table also loads it, which can take much longer than a translation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configure, translateForward, lex } from '../src/index.js';

// A stand-in for the liblouis worker whose answers arrive after `delay` ms.
let delay = 0;
globalThis.LiblouisEasyApiAsync = class {
	setLogLevel() {}
	version(callback) {
		callback('test');
	}
	translateString(table, text, backwards, callback) {
		setTimeout(callback, delay, `fwd:${text}`);
	}
	backTranslateString(table, text, callback) {
		setTimeout(callback, delay, 'back');
	}
};

test('a slow first load of a table is waited for, in both directions', async () => {
	configure({});
	delay = 700;
	assert.equal(await translateForward('a', 'one.ctb'), 'fwd:a');
	assert.equal(await lex('abc').to_latex('two.ctb'), 'back\n\n');
});

test('a request queued behind a table load waits for it', async () => {
	configure({});
	delay = 0;
	await translateForward('a', 'one.ctb');
	delay = 700;
	const results = await Promise.all([translateForward('b', 'two.ctb'), translateForward('c', 'one.ctb')]);
	assert.deepEqual(results, ['fwd:b', 'fwd:c']);
});

test('once its table is loaded, an unanswered request still times out quickly', async () => {
	configure({});
	delay = 0;
	await translateForward('a', 'one.ctb');
	delay = 700;
	await assert.rejects(translateForward('b', 'one.ctb'), /translateString timeout after 0\.5 seconds/);
});
