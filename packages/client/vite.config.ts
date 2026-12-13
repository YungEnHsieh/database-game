import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import tailwindcss from '@tailwindcss/vite';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tierOf, type Tier } from './src/assets/tiers.ts';
import { writeAssetManifest } from '../../scripts/asset-manifest.mjs';
import { ZH_ABOUT, ZH_HOME, ZH_URL, type Pair } from './home.zh-TW.ts';

/** v2.18.5: the lobby / settings footer shows the root package.json version (the one match records carry). */
const version = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

/**
 * v2.20.1: `vite build --watch` (npm run dev:private) must not empty dist on every rebuild, or index.html
 * briefly points at chunks that are gone. Old hashed chunks stay until the next plain `npm run build`.
 */
const keepDist = process.argv.includes('--watch') || process.argv.includes('-w') || process.env.VITE_KEEP_DIST === '1';

/**
 * docs/SPEC-demo-sound-mixer.md §1.6: /demo's Save to source may only replace sound files; `vite build --watch` watches the
 * module graph alone, so it would keep the old copies in dist. Watching them makes it rebuild (and copy public/ again).
 */
const sfxDir = fileURLToPath(new URL('public/assets/sfx/', import.meta.url));
const watchSfx: Plugin = {
  name: 'watch-sfx',
  buildStart() {
    if (this.meta.watchMode) for (const f of readdirSync(sfxDir)) this.addWatchFile(sfxDir + f);
  },
};

/**
 * docs/SPEC-asset-tiers.md §1.8: the public/ files of tiers 2 and 3 by the table in src/assets/tiers.ts — the files the
 * start prompt and a match's start wait for, and what the start-up progress bar counts. (A file no rule covers is the
 * build's error: scripts/asset-manifest.mjs.)
 */
function assetTiers(): Partial<Record<Tier, string[]>> {
  const out: Partial<Record<Tier, string[]>> = { 2: [], 3: [] };
  const root = fileURLToPath(new URL('public/', import.meta.url));
  for (const e of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const path = `${e.parentPath}/${e.name}`.slice(root.length).replace(/^\/+/, '');
    const t = tierOf(path);
    if (t === 2 || t === 3) out[t]!.push(path);
  }
  for (const list of Object.values(out)) list.sort();
  return out;
}

/**
 * docs/SPEC-asset-tiers.md §1.2: after a build, dist/asset-manifest.json (scripts/asset-manifest.mjs); a file in dist/
 * with no tier fails the build. Not in watch mode (npm run dev:private), where dist keeps stale chunks.
 */
const assetManifest: Plugin = {
  name: 'asset-manifest',
  apply: 'build',
  closeBundle() {
    if (this.meta.watchMode) return;
    const m = writeAssetManifest(fileURLToPath(new URL('dist/', import.meta.url)));
    const kb = (n: number) => `${Math.round(n / 1024)} KB`;
    this.info(`asset tiers: ${Object.entries(m.tiers).map(([t, s]) => `${t}: ${s.files} files ${kb(s.wire)}`).join(' · ')}`);
  },
};

/** Text for an HTML attribute value or element. */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * docs/SPEC-seo-zh.md §2: dist/zh-tw/index.html, the Chinese home page — dist/index.html with its <head> text and the
 * no-JavaScript intro swapped for the copy in home.zh-TW.ts. Every swap must hit exactly once, else the build fails
 * naming it (an edit to index.html cannot leave English on the Chinese page unnoticed). In writeBundle, so the file is
 * there before `asset-manifest` (closeBundle) lists dist/.
 */
function zhHomeHtml(html: string): string {
  const once = (name: string, from: string | RegExp, to: (hit: string) => string) => {
    const re = typeof from === 'string' ? new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') : new RegExp(from.source, 'g');
    const hits = html.match(re) ?? [];
    if (hits.length !== 1) {
      throw new Error(`zh-home: replacement "${name}" matched ${hits.length} times in dist/index.html (want exactly 1) — update packages/client/home.zh-TW.ts to follow index.html (docs/SPEC-seo-zh.md §2)`);
    }
    html = html.replace(re, to);
  };
  const meta = (name: string, attr: 'name' | 'property', key: string, p: Pair) =>
    once(name, `<meta ${attr}="${key}" content="${esc(p.en)}" />`, () => `<meta ${attr}="${key}" content="${esc(p.zh)}" />`);
  const home = 'https://typewizard.games/';
  once('html lang', '<html lang="en">', () => '<html lang="zh-Hant">');
  once('title', `<title>${esc(ZH_HOME.title.en)}</title>`, () => `<title>${esc(ZH_HOME.title.zh)}</title>`);
  meta('description', 'name', 'description', ZH_HOME.description);
  once('canonical', `<link rel="canonical" href="${home}" />`, () => `<link rel="canonical" href="${ZH_URL}" />`);
  once('og:url', `<meta property="og:url" content="${home}" />`, () => `<meta property="og:url" content="${ZH_URL}" />\n    <meta property="og:locale" content="zh_TW" />`);
  meta('og:title', 'property', 'og:title', ZH_HOME.ogTitle);
  meta('og:description', 'property', 'og:description', ZH_HOME.ogDescription);
  meta('og:image:alt', 'property', 'og:image:alt', ZH_HOME.ogImageAlt);
  meta('twitter:title', 'name', 'twitter:title', ZH_HOME.twitterTitle);
  meta('twitter:description', 'name', 'twitter:description', ZH_HOME.twitterDescription);
  once('VideoGame JSON-LD', /<script type="application\/ld\+json">[^<]*"@type": "VideoGame"[^<]*<\/script>/, (hit) => {
    const open = '<script type="application/ld+json">';
    const data = JSON.parse(hit.slice(open.length, -'</script>'.length)) as Record<string, unknown>;
    if (data.url !== home || data.inLanguage !== 'en' || data.description !== ZH_HOME.ldDescription.en) {
      throw new Error('zh-home: replacement "VideoGame JSON-LD" — its url, inLanguage or description is not what home.zh-TW.ts expects (docs/SPEC-seo-zh.md §2)');
    }
    const zh = { ...data, url: ZH_URL, description: ZH_HOME.ldDescription.zh, inLanguage: 'zh-Hant' };
    return `${open}\n      ${JSON.stringify(zh, null, 2).replace(/\n/g, '\n      ')}\n    </script>`;
  });
  once('#about', /<main id="about">[\s\S]*?<\/main>/, (hit) => {
    const sha = createHash('sha256').update(hit).digest('hex');
    if (sha !== ZH_ABOUT.enSha256) {
      throw new Error(`zh-home: replacement "#about" — index.html's English <main id="about"> changed (sha256 ${sha}); bring ZH_ABOUT in packages/client/home.zh-TW.ts up to date, then set its enSha256 to that hash (docs/SPEC-seo-zh.md §2)`);
    }
    return ZH_ABOUT.html;
  });
  return html;
}

const zhHome: Plugin = {
  name: 'zh-home',
  apply: 'build',
  writeBundle(options) {
    const dist = options.dir ?? fileURLToPath(new URL('dist/', import.meta.url));
    const html = zhHomeHtml(readFileSync(`${dist}/index.html`, 'utf8'));
    mkdirSync(`${dist}/zh-tw`, { recursive: true });
    writeFileSync(`${dist}/zh-tw/index.html`, html);
  },
};

/**
 * docs/SPEC-invite-page.md §1.1: the dev server's /invite → /invite/ (query kept), as the game server's static.ts does with a
 * 308 for a directory with its own index.html; without it Vite's SPA fallback would serve the game at /invite.
 */
const inviteSlash: Plugin = {
  name: 'invite-slash',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const [path, query] = (req.url ?? '').split(/\?(.*)/s);
      if (path !== '/invite') return next();
      res.writeHead(308, { location: `/invite/${query ? `?${query}` : ''}` }).end();
    });
  },
};

export default defineConfig({
  plugins: [preact(), tailwindcss(), watchSfx, zhHome, assetManifest, inviteSlash],
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __ASSET_TIERS__: JSON.stringify(assetTiers()),
    // docs/SPEC-star-staff.md: the trial weapons can be picked (the same STAR_STAFF=1 the server reads)
    __STAR_STAFF__: JSON.stringify(process.env.STAR_STAFF === '1'),
    // docs/SPEC-wind-staff.md: the wind staff (the same WIND_STAFF=1 the server reads)
    __WIND_STAFF__: JSON.stringify(process.env.WIND_STAFF === '1'),
  },
  resolve: {
    alias: {
      '@typewizard/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    // VITE_HOST picks the bind address; unset = loopback only. A dev server reachable from the
    // network is remotely exploitable whenever Vite has a dev-server bug (docs/SPEC-vite-dev-rce.md),
    // so exposing it has to be asked for: VITE_HOST=<Tailscale/LAN address>, or 0.0.0.0 for all interfaces.
    host: process.env.VITE_HOST ?? '127.0.0.1',
    port: 5173,
    proxy: {
      // Default 8090 (8080 is used by another project on this Pi); override with SERVER_PORT (the server itself reads PORT).
      '/ws': { target: `ws://localhost:${process.env.SERVER_PORT ?? 8090}`, ws: true },
      // v2.15 account API (same origin for the session cookie). OAuth callbacks go to BASE_URL, not here.
      '/api': { target: `http://localhost:${process.env.SERVER_PORT ?? 8090}` },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: !keepDist,
    // SPEC-launch-frontend §1.2: the maps are still written (to read a stack trace locally) but not linked from the JS;
    // the server answers 404 for any .map.
    sourcemap: 'hidden',
    // docs/SPEC-invite-page.md §1.1: a second page, /invite/ (dist/invite/index.html), with its own small entry; the game's
    // index.html stays the first input (the zh-home and asset-manifest plugins read dist/index.html).
    rolldownOptions: {
      input: {
        index: fileURLToPath(new URL('index.html', import.meta.url)),
        invite: fileURLToPath(new URL('invite/index.html', import.meta.url)),
      },
    },
  },
});
