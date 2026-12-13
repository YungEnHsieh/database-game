/**
 * docs/SPEC-embed-crazygames.md §3.4: SignInHint — with external login it draws the hint text and the sign-in buttons;
 * without it, nothing. There is no DOM (and no renderer dependency) under node:test, so this checks the Preact tree the
 * component returns (signInHint(), the pure part of <SignInHint>), not rendered HTML.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ComponentChildren, VNode } from 'preact';
import { ProviderButtons } from '../src/account/AccountMenu.js';
import { signInHint } from '../src/account/SignInHint.js';
import { decidePlatform } from '../src/platform.js';

const none = { get: () => null, set: () => {} };
const WEB = decidePlatform({ search: '', framed: false, storage: none }).platform;
const CRAZYGAMES = decidePlatform({ search: '?embed=crazygames', framed: true, storage: none }).platform;

/** Every VNode and text in the tree, depth first. */
function walk(n: ComponentChildren, out: (VNode | string)[] = []): (VNode | string)[] {
  if (Array.isArray(n)) for (const c of n) walk(c, out);
  else if (typeof n === 'string' || typeof n === 'number') out.push(String(n));
  else if (n && typeof n === 'object' && 'type' in n) {
    out.push(n as VNode);
    walk((n as VNode<{ children?: ComponentChildren }>).props.children, out);
  }
  return out;
}

test('signInHint: external login → the text and the sign-in buttons', () => {
  const tree = signInHint(WEB, ['google', 'discord'], { text: 'Sign in to write to the GM', textTag: 'span', id: 'mailSignIn', class: 'flex' });
  assert.ok(tree);
  const nodes = walk(tree);
  assert.ok(nodes.includes('Sign in to write to the GM'));
  const buttons = nodes.filter((n): n is VNode<{ list: string[] }> => typeof n !== 'string' && n.type === ProviderButtons);
  assert.equal(buttons.length, 1);
  assert.deepEqual(buttons[0]!.props.list, ['google', 'discord']);
  assert.equal(tree.type, 'div');
  assert.equal((tree.props as { id?: string }).id, 'mailSignIn');
  // The cancel button of the report dialog goes in the buttons' row, before them.
  const report = walk(signInHint(WEB, ['google'], { text: 'x', buttonsClass: 'row', lead: 'Cancel' }));
  assert.ok(report.indexOf('Cancel') >= 0 && report.indexOf('Cancel') < report.findIndex((n) => typeof n !== 'string' && n.type === ProviderButtons));
  // buttons={false}: the text alone (the word-list and settings hints keep their markup).
  const textOnly = walk(signInHint(WEB, ['google'], { text: 'hint', buttons: false }));
  assert.ok(textOnly.includes('hint'));
  assert.ok(!textOnly.some((n) => typeof n !== 'string' && n.type === ProviderButtons));
});

test('signInHint: no external login → nothing', () => {
  assert.equal(CRAZYGAMES.externalLogin, false);
  assert.equal(signInHint(CRAZYGAMES, ['google', 'discord'], { text: 'Sign in', id: 'mailSignIn', class: 'flex' }), null);
  assert.equal(signInHint(CRAZYGAMES, ['google'], { text: 'hint', buttons: false }), null);
  assert.equal(signInHint(CRAZYGAMES, ['google'], { buttonsId: 'settingsSignIn', buttonsClass: 'row' }), null);
});
