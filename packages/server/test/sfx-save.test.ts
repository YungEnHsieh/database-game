/**
 * docs/SPEC-demo-sound-mixer.md §3 item 7: /api/dev/sfx-save is a 404 without DEMO_SAVE; with it, bad names, numbers and files
 * are a 400 and nothing is written; a good save changes only numbers and copies the picked files. A temp directory stands in
 * for the client's sfx.ts and public/assets. Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHttpHandler } from '../src/http.js';
import { createSfxSave } from '../src/devSfxSave.js';

const SFX_TS = `export const SFX_NAMES = [
  'key',
  'hit.wand',
  'stun',
] as const;
export const SAMPLE_GAIN: Partial<Record<SfxName, number>> = {
  key: 0.018, // a comment stays
  'hit.wand': 0.438,
};
export const OTHERS_GAIN: Partial<Record<SfxName, number>> = {
  stun: 0.4,
};
`;

const MUSIC_TS = `export const MUSIC_GAIN: Record<MusicTrack, number> = {
  lobby: 0.25,
  'battle-a': 0.25,
};
`;

test('dev sfx save', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tw-sfxsave-'));
  const assets = join(root, 'assets');
  const sfxTs = join(root, 'sfx.ts');
  mkdirSync(join(assets, 'sfx'), { recursive: true });
  mkdirSync(join(assets, 'sfx-cand'), { recursive: true });
  writeFileSync(sfxTs, SFX_TS);
  const musicTs = join(root, 'music.ts');
  writeFileSync(musicTs, MUSIC_TS);
  for (const f of ['sfx/key.ogg', 'sfx/key.m4a', 'sfx/hit-wand.ogg', 'sfx/hit-wand.m4a']) writeFileSync(join(assets, f), 'old');
  for (const f of ['sfx-cand/key-b.ogg', 'sfx-cand/key-b.m4a', 'sfx-cand/only-ogg.ogg']) writeFileSync(join(assets, f), 'new');
  writeFileSync(join(root, 'secret.ogg'), 'outside');
  const snapshot = () => [readFileSync(sfxTs, 'utf8'), readFileSync(musicTs, 'utf8'), ...['sfx', 'sfx-cand'].flatMap((d) => readdirSync(join(assets, d)).map((f) => `${d}/${f}=${readFileSync(join(assets, d, f), 'utf8')}`))];

  const log = console.log;
  console.log = () => {};
  const servers: ReturnType<typeof createServer>[] = [];
  const serve = async (save: ReturnType<typeof createSfxSave> | null) => {
    const s = createServer(createHttpHandler({ handleApi: () => false }, root, '{}', save));
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}/api/dev/sfx-save`;
    return (body?: unknown, headers: Record<string, string> = { origin: base.replace(/\/api.*/, '') }) =>
      fetch(base, body === undefined ? {} : { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  };
  try {
    // Without DEMO_SAVE (index.ts passes null): 404 for GET and POST.
    const off = await serve(null);
    assert.equal((await off()).status, 404);
    assert.equal((await off({ gains: { key: 0.5 } })).status, 404);

    const on = await serve(createSfxSave({ sfxTs, musicTs, assetsDir: assets }, (req) => req.headers.origin !== 'http://evil.example'));
    assert.equal((await on()).status, 200);
    const before = snapshot();
    const bad: [string, unknown][] = [
      ['unknown name', { gains: { nosuch: 0.5 } }],
      ['name with a path', { gains: { '../key': 0.5 } }],
      ['four parts', { gains: { 'a.b.c.d': 0.5 } }],
      ['above 4', { gains: { key: 4.5 } }],
      ['negative', { others: { stun: -0.1 } }],
      ['not a number', { gains: { key: '0.5' } }],
      ['../ file', { picks: { key: '../secret.ogg' } }],
      ['not .ogg', { picks: { key: 'key-b.m4a' } }],
      ['missing file', { picks: { key: 'gone.ogg' } }],
      ['no .m4a twin', { picks: { key: 'only-ogg.ogg' } }],
      ['unknown track', { music: { nosuch: 0.5 } }],
      ['track above 4', { music: { lobby: 5 } }],
      ['unknown key', { gains: {}, extra: 1 }],
      ['array', [1]],
      ['not json', '{'],
      // One bad entry spoils the whole save: the good gain before it is not written either.
      ['good then bad', { gains: { key: 0.5 }, picks: { key: '../secret.ogg' } }],
    ];
    for (const [what, body] of bad) assert.equal((await on(body)).status, 400, what);
    assert.equal((await on({ gains: { key: 0.5 } }, { origin: 'http://evil.example' })).status, 403, 'foreign origin');
    assert.deepEqual(snapshot(), before, 'nothing written by refused saves');

    // A good save: numbers only (unchanged lines stay byte for byte), a new line for a name not in the table, the picked files copied.
    const ok = await on({ gains: { key: 0.0251, 'hit.wand': 0.438, stun: 0.7 }, others: { stun: 0.25 }, picks: { key: 'key-b.ogg' }, music: { 'battle-a': 0.3536, lobby: 0.25 } });
    assert.equal(ok.status, 200);
    assert.equal(
      readFileSync(sfxTs, 'utf8'),
      SFX_TS.replace('key: 0.018,', 'key: 0.025,').replace("  'hit.wand': 0.438,\n", "  'hit.wand': 0.438,\n  stun: 0.7,\n").replace('stun: 0.4,', 'stun: 0.25,'),
    );
    assert.equal(readFileSync(musicTs, 'utf8'), MUSIC_TS.replace("'battle-a': 0.25", "'battle-a': 0.354"));
    assert.equal(readFileSync(join(assets, 'sfx/key.ogg'), 'utf8'), 'new');
    assert.equal(readFileSync(join(assets, 'sfx/key.m4a'), 'utf8'), 'new');
    assert.equal(readFileSync(join(assets, 'sfx/hit-wand.ogg'), 'utf8'), 'old');
  } finally {
    console.log = log;
    for (const s of servers) s.close();
    rmSync(root, { recursive: true, force: true });
  }
});
