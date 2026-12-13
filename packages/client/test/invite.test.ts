/**
 * docs/SPEC-invite-page.md: the invite page's DOM-free parts — the QR encoder (checked by decoding its output back:
 * format bits, Reed–Solomon syndromes, byte-mode text), the language rule, the play link, the contacts and the dictionaries.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeQr, type QrEcc } from '../src/invite/qr.ts';
import { INVITE_URL, contactLinks, playHref } from '../src/invite/config.ts';
import { detectLocale, initialLocale } from '../src/invite/locale.ts';
import { inviteZhTW } from '../src/i18n/invite.zh-TW.ts';
import { inviteEn } from '../src/i18n/invite.en.ts';

// ---- a small independent QR reader (versions 1–9 is enough for these tests) ----

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}
function gfPow2(n: number): number {
  let r = 1;
  for (let i = 0; i < n; i++) r = gfMul(r, 2);
  return r;
}

/** Format info: the 15 bits around the top-left finder → [ecc bits, mask], checked against the BCH code. */
function readFormat(m: boolean[][]): { eccBits: number; mask: number } {
  const b = (x: number, y: number) => (m[y]![x] ? 1 : 0);
  let bits = 0;
  const seq: [number, number][] = [];
  for (let i = 0; i <= 5; i++) seq.push([8, i]);
  seq.push([8, 7], [8, 8], [7, 8]);
  for (let i = 9; i < 15; i++) seq.push([14 - i, 8]);
  seq.forEach(([x, y], i) => (bits |= b(x, y) << i));
  const raw = bits ^ 0x5412;
  const data = raw >>> 10;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  assert.equal(raw & 0x3ff, rem & 0x3ff, 'format BCH');
  // the copy by the other two finders matches
  const n = m.length;
  let bits2 = 0;
  for (let i = 0; i < 8; i++) bits2 |= b(n - 1 - i, 8) << i;
  for (let i = 8; i < 15; i++) bits2 |= b(8, n - 15 + i) << i;
  assert.equal(bits2, bits, 'format copies agree');
  return { eccBits: data >>> 3, mask: data & 7 };
}

const MASKS = [
  (x: number, y: number) => (x + y) % 2 === 0,
  (_x: number, y: number) => y % 2 === 0,
  (x: number) => x % 3 === 0,
  (x: number, y: number) => (x + y) % 3 === 0,
  (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Function-pattern cells of a version (< 7: no version blocks). */
function reserved(ver: number): boolean[][] {
  const n = ver * 4 + 17;
  const r = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const mark = (x0: number, y0: number, w: number, h: number) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (x >= 0 && y >= 0 && x < n && y < n) r[y]![x] = true;
  };
  mark(0, 0, 9, 9);
  mark(n - 8, 0, 8, 9);
  mark(0, n - 8, 9, 8);
  mark(6, 0, 1, n);
  mark(0, 6, n, 1);
  // ISO 18004 table E.1, versions 2–6 (one alignment pattern)
  const align: Record<number, number> = { 2: 18, 3: 22, 4: 26, 5: 30, 6: 34 };
  if (align[ver]) mark(align[ver]! - 2, align[ver]! - 2, 5, 5);
  assert.ok(ver < 7, 'reader covers versions 1–6');
  return r;
}

// ISO 18004 table 9 for versions 1–6, ECC M: [blocks, ecc per block, total codewords]
const LAYOUT_M: Record<number, [number, number, number]> = { 1: [1, 10, 26], 2: [1, 16, 44], 3: [1, 26, 70], 4: [2, 18, 100], 5: [2, 24, 134], 6: [4, 16, 172] };

function decode(m: boolean[][]): string {
  const n = m.length;
  const ver = (n - 17) / 4;
  const { eccBits, mask } = readFormat(m);
  assert.equal(eccBits, 0, 'ECC level M');
  const res = reserved(ver);
  const bits: number[] = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? n - 1 - vert : vert;
        if (!res[y]![x]) bits.push((m[y]![x] ? 1 : 0) ^ (MASKS[mask]!(x, y) ? 1 : 0));
      }
    }
  }
  const [blocks, eccLen, total] = LAYOUT_M[ver]!;
  const cw: number[] = [];
  for (let i = 0; i + 8 <= total * 8; i += 8) cw.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  // de-interleave (equal-length blocks for these versions at M)
  const per = total / blocks;
  const dataLen = per - eccLen;
  const blk: number[][] = Array.from({ length: blocks }, () => []);
  for (let i = 0; i < total; i++) blk[i % blocks]!.push(cw[i]!);
  // every block's syndromes are zero
  for (const b of blk) {
    const data = b.slice(0, dataLen);
    const ecc = b.slice(dataLen);
    const word = data.concat(ecc);
    for (let k = 0; k < eccLen; k++) {
      const a = gfPow2(k);
      let s = 0;
      for (const c of word) s = gfMul(s, a) ^ c;
      assert.equal(s, 0, `RS syndrome ${k}`);
    }
  }
  const data = blk.flatMap((b) => b.slice(0, dataLen));
  const stream = data.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >>> (7 - i)) & 1));
  const take = (k: number) => stream.splice(0, k).reduce((a, b) => (a << 1) | b, 0);
  assert.equal(take(4), 0b0100, 'byte mode');
  const len = take(8);
  return new TextDecoder().decode(Uint8Array.from({ length: len }, () => take(8)));
}

test('QR: the invite URL encodes and reads back', () => {
  const qr = encodeQr(INVITE_URL, 'M');
  assert.equal(qr.modules.length, qr.version * 4 + 17);
  assert.equal(decode(qr.modules), INVITE_URL);
});

test('QR: every mask and several lengths read back', () => {
  for (const text of ['x', 'https://typewizard.games/', 'a'.repeat(40), 'é漢字🙂 '.repeat(5), 'z'.repeat(100)]) {
    for (let mask = 0; mask < 8; mask++) assert.equal(decode(encodeQr(text, 'M', mask).modules), text);
  }
});

test('QR: smallest version, finder patterns in place', () => {
  assert.equal(encodeQr('x'.repeat(14), 'M').version, 1);
  assert.equal(encodeQr('x'.repeat(15), 'M').version, 2);
  const { modules: m } = encodeQr(INVITE_URL);
  const n = m.length;
  for (const [x0, y0] of [[0, 0], [n - 7, 0], [0, n - 7]] as const) {
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const d = Math.max(Math.abs(x - 3), Math.abs(y - 3));
        assert.equal(m[y0 + y]![x0 + x], d !== 2, `finder at ${x0},${y0}`);
      }
    }
  }
  for (const ecc of ['L', 'Q', 'H'] as QrEcc[]) assert.ok(encodeQr(INVITE_URL, ecc).modules.length >= 21);
});

test('language: ?lang= wins, then the stored pick, then the browser', () => {
  assert.equal(initialLocale({ search: '?lang=en', stored: 'zh-TW', languages: ['zh-TW'] }), 'en');
  assert.equal(initialLocale({ search: '', stored: 'zh-TW', languages: ['en-US'] }), 'zh-TW');
  assert.equal(initialLocale({ search: '?lang=xx', stored: null, languages: ['fr', 'zh-HK'] }), 'zh-TW');
  assert.equal(detectLocale(['fr']), 'en');
});

test('play link: the existing lobby entries, with the invite ref', () => {
  assert.equal(playHref('en'), '/?ref=invite');
  assert.equal(playHref('zh-TW'), '/zh-tw/?ref=invite');
});

test('contacts: only the published ones', () => {
  assert.deepEqual(
    contactLinks().map((c) => c.kind),
    ['email', 'website'],
  );
  assert.equal(contactLinks()[0]!.href, 'mailto:typewizard26@gmail.com');
});

test('dictionaries: en has every key of zh-TW', () => {
  const keys = (o: object, p = ''): string[] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
  assert.deepEqual(keys(inviteEn).sort(), keys(inviteZhTW).sort());
  assert.equal(inviteEn.body.paragraphs.length, inviteZhTW.body.paragraphs.length);
});

test('locale: the restated LOCALES / parseLocale match shared', async () => {
  const shared = await import('../../shared/src/settings.ts');
  const local = await import('../src/invite/locale.ts');
  assert.deepEqual(local.LOCALES, shared.LOCALES);
  for (const v of ['zh-TW', 'en', 'fr', null, 3]) assert.equal(local.parseLocale(v), shared.parseLocale(v));
});

test('fonts: the Noto Serif TC subset has every Chinese character of the invite (else rerun scripts/build-invite-fonts.py)', async () => {
  const { readFileSync } = await import('node:fs');
  const subset = new Set(readFileSync(new URL('../src/invite/noto-serif-tc.chars.txt', import.meta.url), 'utf8').trim());
  const strings: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') strings.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(inviteZhTW);
  const missing = [...new Set([...strings.join('')].filter((c) => c.codePointAt(0)! >= 0x2e80 && !subset.has(c)))];
  assert.deepEqual(missing, []);
});
