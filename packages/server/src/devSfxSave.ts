/**
 * docs/SPEC-demo-sound-mixer.md §1.6: /demo's Save to source. Only with DEMO_SAVE=1 (index.ts; without it the path is a 404).
 * GET → 200 (the page shows the button). POST `{ gains, others, picks, music }` → writes the numbers of SAMPLE_GAIN / OTHERS_GAIN
 * in the client's sfx.ts and of MUSIC_GAIN in its music.ts (§1.9), and copies picked candidates (`sfx-cand/<file>.ogg|.m4a`) over `sfx/<name>.ogg|.m4a`. Anything
 * that does not validate is a 400 and nothing is written. Reads and writes only those files; never imports client code.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { copyFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface SfxSavePaths {
  /** packages/client/src/audio/sfx.ts */
  sfxTs: string;
  /** packages/client/src/audio/music.ts */
  musicTs: string;
  /** packages/client/public/assets (holds sfx/ and sfx-cand/) */
  assetsDir: string;
}

const TABLES = { gains: 'SAMPLE_GAIN', others: 'OTHERS_GAIN' } as const;
const NAME = /^[A-Za-z]+(\.[A-Za-z]+){0,2}$/;
const FILE = /^[\w.-]+\.ogg$/;
const MAX_BODY = 64 * 1024;

class Bad extends Error {}

/** `{ start, end }` of the object literal `export const <table> … = { … };` in the source. */
function block(src: string, table: string): { start: number; end: number } {
  const at = src.indexOf(`export const ${table}`);
  const start = at < 0 ? -1 : src.indexOf('{\n', at);
  const end = start < 0 ? -1 : src.indexOf('\n};', start);
  if (end < 0) throw new Error(`sfx.ts: ${table} not found`);
  return { start, end };
}

const quoted = (name: string) => (/^\w+$/.test(name) ? name : `'${name}'`);
const keyRe = (name: string) => new RegExp(`^(\\s+${quoted(name).replaceAll('.', '\\.')}:\\s*)([\\d.]+)`, 'm');
const fmt = (v: number) => String(Math.round(v * 1000) / 1000);

/** Every sound name the source knows: SFX_NAMES, both tables' keys, the shipped files. */
function knownNames(src: string, sfxDir: string): Set<string> {
  const names = new Set<string>();
  const list = /export const SFX_NAMES = \[([\s\S]*?)\]/.exec(src)?.[1] ?? '';
  for (const m of list.matchAll(/'([\w.]+)'/g)) names.add(m[1]!);
  for (const t of Object.values(TABLES)) {
    const { start, end } = block(src, t);
    for (const m of src.slice(start, end).matchAll(/^\s+'?([\w.]+)'?:/gm)) names.add(m[1]!);
  }
  for (const f of existsSync(sfxDir) ? readdirSync(sfxDir) : []) if (f.endsWith('.ogg')) names.add(f.slice(0, -4).replaceAll('-', '.'));
  return names;
}

/** `out` with `table`'s `n` set to `v` (a new line when the table has none; an unchanged number leaves the line as it is). */
function put(out: string, table: string, n: string, v: unknown, what: string): string {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 4) throw new Bad(what);
  const { start, end } = block(out, table);
  const m = keyRe(n).exec(out.slice(start, end));
  if (!m) return `${out.slice(0, end)}\n  ${quoted(n)}: ${fmt(v)},${out.slice(end)}`;
  if (Number(m[2]) === Number(fmt(v))) return out;
  const at = start + m.index + m[1]!.length;
  return out.slice(0, at) + fmt(v) + out.slice(at + m[2]!.length);
}

/** The new sfx.ts / music.ts text and the files to copy, or a Bad. Pure apart from reading. */
function plan(body: unknown, src: string, musicSrc: string, paths: SfxSavePaths): { src: string; music: string; copies: [string, string][]; picked: string[] } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Bad('body');
  for (const k of Object.keys(body)) if (!['gains', 'others', 'picks', 'music'].includes(k)) throw new Bad(`key ${k}`);
  const b = body as Record<string, unknown>;
  const sfxDir = join(paths.assetsDir, 'sfx');
  const candDir = join(paths.assetsDir, 'sfx-cand');
  const known = knownNames(src, sfxDir);
  const entries = (k: string): [string, unknown][] => {
    const o = b[k] ?? {};
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Bad(k);
    const e = Object.entries(o);
    for (const [n] of e) if (!NAME.test(n) || !known.has(n)) throw new Bad(`name ${n}`);
    return e;
  };
  let out = src;
  for (const [k, table] of Object.entries(TABLES)) {
    for (const [n, v] of entries(k)) out = put(out, table, n, v, `${k}.${n}`);
  }
  // §1.9: the music tracks — only the ones MUSIC_GAIN already lists.
  let music = musicSrc;
  const m = b.music ?? {};
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Bad('music');
  for (const [n, v] of Object.entries(m)) {
    const { start, end } = block(music, 'MUSIC_GAIN');
    if (!/^[a-z-]+$/.test(n) || !keyRe(n).test(music.slice(start, end))) throw new Bad(`name ${n}`);
    music = put(music, 'MUSIC_GAIN', n, v, `music.${n}`);
  }
  const copies: [string, string][] = [];
  const picked: string[] = [];
  for (const [n, f] of entries('picks')) {
    if (typeof f !== 'string' || !FILE.test(f)) throw new Bad(`picks.${n}`);
    const to = n.replaceAll('.', '-');
    for (const ext of ['.ogg', '.m4a']) {
      const from = join(candDir, f.slice(0, -4) + ext);
      if (!existsSync(from) || !statSync(from).isFile()) throw new Bad(`picks.${n} ${ext}`);
      copies.push([from, join(sfxDir, to + ext)]);
    }
    picked.push(n);
  }
  return { src: out, music, copies, picked };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    if ((n += (c as Buffer).length) > MAX_BODY) throw new Bad('too large');
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Bad('json');
  }
}

/** The route's handler; `originOk` is the API's own Origin rule (auth/routes.ts sameOrigin). */
export function createSfxSave(paths: SfxSavePaths, originOk: (req: IncomingMessage) => boolean): (req: IncomingMessage, res: ServerResponse) => void {
  const json = (res: ServerResponse, status: number, body: unknown) =>
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  return (req, res) => {
    if (req.method === 'GET') return json(res, 200, { ok: true });
    if (req.method !== 'POST') return json(res, 405, { error: 'method' });
    if (!originOk(req)) return json(res, 403, { error: 'bad_origin' });
    void (async () => {
      try {
        const src = readFileSync(paths.sfxTs, 'utf8');
        const musicSrc = readFileSync(paths.musicTs, 'utf8');
        const p = plan(await readJson(req), src, musicSrc, paths);
        for (const [from, to] of p.copies) copyFileSync(from, to);
        const written = p.copies.map(([, to]) => to);
        if (p.src !== src) {
          writeFileSync(paths.sfxTs, p.src);
          written.unshift(paths.sfxTs);
        }
        if (p.music !== musicSrc) {
          writeFileSync(paths.musicTs, p.music);
          written.unshift(paths.musicTs);
        }
        console.log(`[demo] sfx-save wrote ${written.length} files`);
        json(res, 200, { ok: true, written, picked: p.picked });
      } catch (err) {
        if (err instanceof Bad) json(res, 400, { error: err.message });
        else {
          console.error('[demo] sfx-save failed', err);
          json(res, 500, { error: 'failed' });
        }
      }
    })();
  };
}
