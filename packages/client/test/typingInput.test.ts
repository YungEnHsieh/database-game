/**
 * docs/SPEC-mobile-playable.md §1.3: the typing input's one way in (`press`, used by the physical keys and the on-screen
 * keyboard) and the on-screen ultimate key (`setUlt`). A fake window (only the keydown listener) and a fake Net.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { TypingInput } from '../src/input.js';
import type { Net } from '../src/net.js';

type Msg = { t: string; text: string };
let keydown: ((ev: KeyboardEvent) => void) | null = null;
(globalThis as unknown as { window: unknown }).window = {
  addEventListener: (type: string, fn: (ev: KeyboardEvent) => void) => {
    if (type === 'keydown') keydown = fn;
  },
};

let sent: Msg[] = [];
let canType = true;
let channeling = false;
const net = { send: (m: Msg) => void sent.push(m) } as unknown as Net;

function make(): { input: TypingInput; ult: boolean[]; keys: string[]; submits: string[] } {
  sent = [];
  const input = new TypingInput(net, () => canType, () => channeling, () => 1000);
  const ult: boolean[] = [];
  const keys: string[] = [];
  const submits: string[] = [];
  input.on('ult', (on) => ult.push(on));
  input.on('keystroke', (k) => keys.push(k));
  input.on('submit', (w) => submits.push(w));
  return { input, ult, keys, submits };
}
const type = (input: TypingInput, s: string) => {
  for (const ch of s) input.press(ch);
};
const submitted = () => sent.filter((m) => m.t === 'submit').map((m) => m.text);
const lastMirror = () => sent.filter((m) => m.t === 'input').at(-1)?.text;

/** A keydown as the browser sends it (only what onKey reads). */
function keyEvent(key: string, extra: Partial<KeyboardEvent> = {}): KeyboardEvent & { prevented: boolean } {
  const ev = {
    key,
    keyCode: 0,
    isComposing: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    prevented: false,
    getModifierState: () => false,
    preventDefault() {
      ev.prevented = true;
    },
    ...extra,
  };
  return ev as unknown as KeyboardEvent & { prevented: boolean };
}

beforeEach(() => {
  canType = true;
  channeling = false;
});

test('press: letters, Backspace, Escape and Space go through the same buffer, mirror and submit as the keys', () => {
  const { input, keys, submits } = make();
  type(input, 'ab');
  assert.equal(input.buffer, 'ab');
  assert.equal(lastMirror(), 'ab');
  assert.equal(input.press('Backspace'), true);
  assert.equal(input.buffer, 'a');
  type(input, 'xy');
  assert.equal(input.press('Escape'), true);
  assert.equal(input.buffer, '');
  type(input, 'hi');
  assert.equal(input.press(' '), true);
  assert.deepEqual(submitted(), ['hi']);
  assert.deepEqual(submits, ['hi']);
  assert.equal(input.buffer, '');
  assert.deepEqual(keys, ['a', 'b', 'Backspace', 'x', 'y', 'Escape', 'h', 'i']);
});

test('press: nothing is taken while I cannot type; other keys are not taken', () => {
  const { input } = make();
  canType = false;
  assert.equal(input.press('a'), false);
  assert.equal(input.buffer, '');
  canType = true;
  assert.equal(input.press('1'), false);
  assert.equal(input.press('Tab'), false);
  assert.equal(input.press(' '), true); // an empty Space is swallowed (no submit)
  assert.deepEqual(submitted(), []);
});

test('keydown goes through press: same results, default prevented only for taken keys, modifiers and IME left alone', () => {
  const { input } = make();
  const a = keyEvent('a');
  keydown!(a);
  assert.equal(a.prevented, true);
  assert.equal(input.buffer, 'a');
  const full = keyEvent('ｂ'); // a full-width letter (SPEC-stale-client-ime)
  keydown!(full);
  assert.equal(input.buffer, 'ab');
  const digit = keyEvent('1');
  keydown!(digit);
  assert.equal(digit.prevented, false);
  const ctrl = keyEvent('c', { ctrlKey: true });
  keydown!(ctrl);
  assert.equal(ctrl.prevented, false);
  assert.equal(input.buffer, 'ab');
  keydown!(keyEvent('Process', { keyCode: 229 }));
  assert.equal(input.ime, true);
  // physical capitals stay as typed (CapsLock / Shift): the ultimate key is never turned on by them
  keydown!(keyEvent('C'));
  assert.equal(input.buffer, 'abC');
  assert.equal(input.ult, false);
});

test('setUlt: on turns the word so far upper case and new letters come in upper case; off turns it back', () => {
  const { input, ult } = make();
  type(input, 'em');
  input.setUlt(true);
  assert.equal(input.ult, true);
  assert.equal(input.buffer, 'EM');
  assert.equal(lastMirror(), 'EM');
  type(input, 'ber');
  assert.equal(input.buffer, 'EMBER');
  input.setUlt(false);
  assert.equal(input.buffer, 'ember');
  assert.equal(lastMirror(), 'ember');
  type(input, 'x');
  assert.equal(input.buffer, 'emberx');
  assert.deepEqual(ult, [true, false]);
  // the same state again changes nothing
  input.setUlt(false);
  assert.deepEqual(ult, [true, false]);
});

test('setUlt: the word typed before it keeps its start time (the intent lock reads it)', () => {
  let now = 1000;
  const input = new TypingInput(net, () => true, () => false, () => now);
  type(input, 'ab');
  const at = input.startedAt;
  now = 5000;
  input.setUlt(true);
  assert.equal(input.startedAt, at);
});

test('setUlt: a submit turns it off (the word goes out in upper case); a new match too', () => {
  const { input, ult } = make();
  input.setUlt(true);
  type(input, 'dune');
  input.press(' ');
  assert.deepEqual(submitted(), ['DUNE']);
  assert.equal(input.ult, false);
  type(input, 'x');
  assert.equal(input.buffer, 'x');
  input.setUlt(true);
  input.clear();
  assert.equal(input.ult, false);
  assert.deepEqual(ult, [true, false, true, false]);
});

test('setUlt with a word queued (Space while my teleport channels): the queued word is left as sent, the key is for the next word', () => {
  const { input } = make();
  channeling = true;
  type(input, 'dune');
  input.press(' ');
  assert.equal(input.pending, true);
  assert.equal(input.buffer, 'dune');
  input.setUlt(true);
  assert.equal(input.pending, true);
  assert.equal(input.buffer, 'dune');
  type(input, 'ab'); // starts the next word
  assert.equal(input.buffer, 'AB');
  channeling = false;
  input.flushPending();
  assert.deepEqual(submitted(), ['dune']);
  assert.equal(input.buffer, 'AB');
});

test('setUlt: a queued upper-case word goes out upper case and turns the key off; editing it cancels the queue', () => {
  const { input } = make();
  channeling = true;
  input.setUlt(true);
  type(input, 'ember');
  input.press(' ');
  assert.equal(input.ult, false);
  assert.equal(input.buffer, 'EMBER');
  // turning it on and off again leaves the queued word alone
  input.setUlt(true);
  input.setUlt(false);
  assert.equal(input.pending, true);
  input.press('Backspace');
  assert.equal(input.pending, false);
  assert.equal(input.buffer, 'EMBE');
  input.press(' ');
  channeling = false;
  input.flushPending();
  assert.deepEqual(submitted(), ['EMBE']);
});

test('restore: a refused word sent with the key on comes back with it on; one sent without, without', () => {
  const { input } = make();
  input.setUlt(true);
  type(input, 'dune');
  input.press(' ');
  assert.equal(input.ult, false);
  input.restore();
  assert.equal(input.buffer, 'DUNE');
  assert.equal(input.ult, true);
  type(input, 'x');
  assert.equal(input.buffer, 'DUNEX');
  input.press('Escape');
  input.setUlt(false);
  type(input, 'reef');
  input.press(' ');
  input.restore();
  assert.equal(input.buffer, 'reef');
  assert.equal(input.ult, false);
});
