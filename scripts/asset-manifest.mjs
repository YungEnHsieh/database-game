#!/usr/bin/env node
// docs/SPEC-asset-tiers.md §1.2: the asset manifest of a client build. Every file in packages/client/dist gets its load
// tier from the table in packages/client/src/assets/tiers.ts (the one source; the loader reads it too) and its bytes
// (as stored; text files also gzipped, which is what goes over the wire). Writes dist/asset-manifest.json.
//
// - At the end of `vite build` (vite.config.ts, plugin `asset-manifest`): a file no rule covers fails the build, so
//   every new file has to be given a tier.
// - `npm run assets:check` (CI, after the build): the same, plus the size caps of tiers.ts `TIER_CAPS`; over a cap it
//   fails and lists the largest 10 files of that range.
//
// Standalone it runs through tsx (`node --import tsx`) so tiers.ts loads without a build. Node built-ins only.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { TIER_CAPS, tierOf } from '../packages/client/src/assets/tiers.ts';

const DIST = fileURLToPath(new URL('../packages/client/dist/', import.meta.url));
const MANIFEST = 'asset-manifest.json';
/** Files a server compresses on the way (Caddy `encode`); images, fonts and audio go as they are. */
const TEXT = /\.(?:js|mjs|css|html|svg|json|webmanifest|md|txt|xml)$/;
const KB = 1024;

/** The files index.html loads by itself: the entry script, its modulepreloads, the stylesheet. */
function entryFiles(dist) {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const out = new Set();
  for (const tag of html.match(/<(?:script|link)\b[^>]*>/g) ?? []) {
    const module = /\btype="module"/.test(tag) && /\bsrc="([^"]+)"/.exec(tag);
    const linked = /\brel="(?:modulepreload|stylesheet)"/.test(tag) && /\bhref="([^"]+)"/.exec(tag);
    const url = (module || linked)?.[1];
    if (url && url.startsWith('/')) out.add(url.slice(1).split('?')[0]);
  }
  return out;
}

/** Every file of `dist` with its tier and size. Throws when a file has no tier. */
export function assetManifest(dist = DIST) {
  const entry = entryFiles(dist);
  const files = [];
  const unlisted = [];
  for (const e of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const path = relative(dist, join(e.parentPath, e.name)).split(sep).join('/');
    const tier = path === MANIFEST ? null : tierOf(path, entry);
    if (tier === undefined) {
      unlisted.push(path);
      continue;
    }
    if (tier === null) continue;
    const raw = readFileSync(join(dist, path));
    const file = { path, tier, bytes: raw.length };
    if (TEXT.test(path)) file.gzip = gzipSync(raw).length;
    files.push(file);
  }
  if (unlisted.length) {
    throw new Error(
      `asset-manifest: ${unlisted.length} file(s) in dist/ have no tier — add a rule to packages/client/src/assets/tiers.ts ` +
        `(docs/SPEC-asset-tiers.md §1.1):\n  ${unlisted.sort().join('\n  ')}`,
    );
  }
  files.sort((a, b) => a.tier - b.tier || a.path.localeCompare(b.path));
  const tiers = {};
  for (const f of files) {
    const t = (tiers[f.tier] ??= { files: 0, bytes: 0, wire: 0 });
    t.files++;
    t.bytes += f.bytes;
    t.wire += wire(f);
  }
  return { files, tiers };
}

/** Bytes over the wire: gzipped for text. */
const wire = (f) => f.gzip ?? f.bytes;

/** Write dist/asset-manifest.json; returns the manifest. */
export function writeAssetManifest(dist = DIST) {
  const m = assetManifest(dist);
  writeFileSync(join(dist, MANIFEST), JSON.stringify(m, null, 1) + '\n');
  return m;
}

/** The cap lines and the failures (each with its 10 largest files). */
export function checkCaps(m) {
  const lines = [];
  const failures = [];
  for (const cap of TIER_CAPS) {
    const inRange = m.files.filter((f) => cap.tiers.includes(f.tier));
    const total = inRange.reduce((s, f) => s + wire(f), 0);
    const name = `tier ${cap.tiers.join('+')}`;
    const ok = total <= cap.maxKB * KB;
    lines.push(`${ok ? 'ok  ' : 'OVER'} ${name.padEnd(12)} ${String(Math.round(total / KB)).padStart(5)} KB of ${cap.maxKB} KB (${inRange.length} files)`);
    if (!ok) {
      const top = [...inRange].sort((a, b) => wire(b) - wire(a)).slice(0, 10);
      failures.push(`${name} is ${Math.round(total / KB)} KB, over its cap of ${cap.maxKB} KB (packages/client/src/assets/tiers.ts TIER_CAPS). Largest files:\n` + top.map((f) => `  ${String(Math.round(wire(f) / KB)).padStart(5)} KB  ${f.path}`).join('\n'));
    }
  }
  return { lines, failures };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const m = writeAssetManifest();
    for (const [t, s] of Object.entries(m.tiers)) console.log(`tier ${t}: ${String(s.files).padStart(4)} files ${String(Math.round(s.wire / KB)).padStart(6)} KB compressed (${Math.round(s.bytes / KB)} KB as stored)`);
    if (process.argv.includes('--check')) {
      const { lines, failures } = checkCaps(m);
      for (const l of lines) console.log(l);
      if (failures.length) {
        console.error('\n' + failures.join('\n\n'));
        process.exit(1);
      }
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
