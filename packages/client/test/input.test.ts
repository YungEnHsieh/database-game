/**
 * SPEC-stale-client-ime §1.2: full-width keys (an IME in full-width mode) become their ASCII twins before the
 * letter / Space rules. DOM-free.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { halfWidth } from '../src/input.js';

test('halfWidth: full-width letters, digits and space → ASCII', () => {
  assert.equal(halfWidth('ａ'), 'a');
  assert.equal(halfWidth('Ｚ'), 'Z');
  assert.equal(halfWidth('１'), '1');
  assert.equal(halfWidth('　'), ' ');
});

test('halfWidth: everything else unchanged', () => {
  for (const k of ['a', 'Z', ' ', 'Enter', 'Backspace', 'Process', 'ㄅ', '中']) assert.equal(halfWidth(k), k);
});
