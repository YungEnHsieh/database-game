/**
 * SPEC-client-errors §3.3: the error reporter — dedupe, the 5-per-page cap, the noise filters, the masked path. DOM-free.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorReporter, maskPath, type ErrorPayload } from '../src/errorReport.js';

const make = (path = '/') => {
  const sent: ErrorPayload[] = [];
  return { sent, r: new ErrorReporter((p) => sent.push(p), '2.46.0', () => path) };
};

test('errorReport: the same error three times → one send', () => {
  const { sent, r } = make();
  const e = new Error('probe');
  for (let i = 0; i < 3; i++) r.report(e, { kind: 'error' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.m, 'probe');
  assert.equal(sent[0]!.v, '2.46.0');
  assert.ok(sent[0]!.s.startsWith('Error: probe'));
  assert.ok(sent[0]!.s.split('\n').length <= 8);
});

test('errorReport: at most 5 different errors per page load', () => {
  const { sent, r } = make();
  for (let i = 1; i <= 6; i++) r.report(new Error(`e${i}`), { kind: 'error' });
  assert.deepEqual(
    sent.map((p) => p.m),
    ['e1', 'e2', 'e3', 'e4', 'e5'],
  );
});

test('errorReport: noise is not sent', () => {
  const { sent, r } = make();
  r.report(null, { kind: 'error', message: 'Script error.' });
  r.report(null, { kind: 'error', message: '' });
  const ext = new Error('from an extension');
  ext.stack = 'Error: from an extension\n    at x (chrome-extension://abcdef/content.js:1:1)';
  r.report(ext, { kind: 'error' });
  r.report(new Error('y'), { kind: 'error', filename: 'moz-extension://abc/y.js' });
  r.report(new Error('ResizeObserver loop completed with undelivered notifications.'), { kind: 'error' });
  r.report(new TypeError('Failed to fetch'), { kind: 'rejection' });
  r.report(new TypeError('NetworkError when attempting to fetch resource.'), { kind: 'rejection' });
  r.report(new TypeError('Load failed'), { kind: 'rejection' });
  assert.equal(sent.length, 0);
  // Not a fetch failure, or not a rejection: sent.
  r.report(new TypeError('x is not a function'), { kind: 'rejection' });
  r.report('a thrown string', { kind: 'rejection' });
  assert.deepEqual(
    sent.map((p) => [p.m, p.s]),
    [
      ['x is not a function', sent[0]!.s],
      ['a thrown string', ''],
    ],
  );
});

test('errorReport: long messages and stacks are cut', () => {
  const { sent, r } = make();
  const e = new Error('m'.repeat(400));
  e.stack = Array.from({ length: 20 }, (_, i) => `    at f${i} (${'x'.repeat(300)})`).join('\n');
  r.report(e, { kind: 'error' });
  assert.equal(sent[0]!.m.length, 300);
  assert.ok(sent[0]!.s.length <= 1500);
  assert.ok(sent[0]!.s.split('\n').length <= 8);
});

test('errorReport: ids in the path are masked', () => {
  assert.equal(maskPath('/room/ABCD'), '/room/:code');
  assert.equal(maskPath('/mail/42'), '/mail/:id');
  assert.equal(maskPath('/mail'), '/mail');
  assert.equal(maskPath('/'), '/');
  assert.equal(maskPath('/wizard'), '/wizard');
  const { sent, r } = make('/room/QX7P');
  r.report(new Error('in a room'), { kind: 'boot' });
  assert.equal(sent[0]!.p, '/room/:code');
});
