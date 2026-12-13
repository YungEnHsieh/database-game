/**
 * docs/SPEC-embed-crazygames.md §1.4: the credits files read into blocks (ui/creditsDoc.ts). DOM-free.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseCredits, parseInline } from '../src/ui/creditsDoc.js';

test('creditsDoc: headings, paragraphs joined, lists, tables', () => {
  const b = parseCredits('# Title\n\nline one\nline two\n\n- a **b**\n- c\n\n| File | Used |\n|---|---|\n| `x|y.png` | hit |\n');
  assert.deepEqual(b.map((x) => x.kind), ['heading', 'para', 'list', 'table']);
  assert.deepEqual(b[1], { kind: 'para', text: [{ kind: 'text', text: 'line one line two' }] });
  assert.equal(b[2]!.kind === 'list' && b[2].items.length, 2);
  const t = b[3]!;
  assert.ok(t.kind === 'table');
  assert.equal(t.head.length, 2);
  assert.deepEqual(t.rows, [[[{ kind: 'code', text: 'x|y.png' }], [{ kind: 'text', text: 'hit' }]]], 'a | inside code does not split the cell');
});

test('creditsDoc: inline marks; a link keeps its label only; underscores in names stay', () => {
  assert.deepEqual(parseInline('see [Fonts](#fonts) and **CC0** *not* _hit_ outfit_white_x.png'), [
    { kind: 'text', text: 'see Fonts and ' },
    { kind: 'bold', text: 'CC0' },
    { kind: 'text', text: ' ' },
    { kind: 'em', text: 'not' },
    { kind: 'text', text: ' ' },
    { kind: 'em', text: 'hit' },
    { kind: 'text', text: ' outfit_white_x.png' },
  ]);
});

test('creditsDoc: the shipped files parse with no markup left over and every table row as wide as its head', () => {
  for (const f of ['CREDITS.md', 'CREDITS-art.md', 'CREDITS-audio.md']) {
    const blocks = parseCredits(readFileSync(new URL(`../public/assets/${f}`, import.meta.url), 'utf8'));
    assert.ok(blocks.length > 5, f);
    // the short one is for players: prose and lists, no tables
    if (f === 'CREDITS.md') assert.ok(!blocks.some((b) => b.kind === 'table'), f);
    for (const b of blocks) {
      if (b.kind !== 'table') continue;
      for (const r of b.rows) assert.equal(r.length, b.head.length, `${f}: ${JSON.stringify(r[0])}`);
    }
    const texts = JSON.stringify(blocks.map((b) => (b.kind === 'table' ? [b.head, b.rows] : b.kind === 'list' ? b.items : b.text)));
    assert.ok(!/\*\*|\]\(/.test(texts), `${f}: markup left in the text`);
  }
});
