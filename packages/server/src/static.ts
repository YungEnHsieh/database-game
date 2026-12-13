/**
 * The built client (client/dist) served from the game server's origin. v2.22.4 (spec v2.22.4 §1.1):
 * moved out of index.ts; only Vite's hashed files are cached forever, everything else is revalidated
 * with last-modified / 304.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, normalize, relative, sep } from 'node:path';

export const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.md': 'text/markdown; charset=utf-8',
  // docs/SPEC-seo-basics.md §3: robots.txt and sitemap.xml
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

/**
 * SPEC-ws-hardening §8: on every HTTP response (index.ts sets them before routing). HSTS one day for now; frame-ancestors is the
 * only enforced CSP (it does nothing in Report-Only); the rest reports to /api/csp-report until a later spec enforces it.
 * 'unsafe-eval': PixiJS v8 builds its uniform-sync functions with Function(); connect-src data:: Pixi's image worker fetches a data: PNG.
 * docs/SPEC-visit-funnel.md §1.5: media-src data:: audio/music.ts unlocks audio with a data:audio/wav silence on the first gesture.
 * docs/SPEC-embed-crazygames.md §1.2: `ancestors` (EMBED_ANCESTORS, already validated) are added after 'self'; none → as before.
 */
export function securityHeaders(ancestors: readonly string[]): Readonly<Record<string, string>> {
  return {
    'strict-transport-security': 'max-age=86400',
    'content-security-policy': ["frame-ancestors 'self'", ...ancestors].join(' '),
    'content-security-policy-report-only':
      "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://cdn.discordapp.com https://*.googleusercontent.com https://*.fbsbx.com; font-src 'self'; connect-src 'self' data:; media-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; report-uri /api/csp-report",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
  };
}

export function setSecurityHeaders(res: ServerResponse, headers: Readonly<Record<string, string>> = securityHeaders([])): void {
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
}

/** Vite's output names: `<name>-<8-char hash>.<ext>` (ext may be compound, e.g. `.js.map`). */
const HASHED = /-[A-Za-z0-9_-]{8}\.[A-Za-z0-9.]+$/;

/**
 * Pure. Files directly in dist/assets/ with a content hash in the name never change → a year,
 * immutable. v2.34.4: so does a request with `v=` in its query (sprites, backgrounds, sfx, music carry
 * `?v=<version>`, a new URL per version). Everything else — the public/assets/ URLs without it (fonts and
 * CSS pictures from styles.css / index.html), index.html, the SPA fallback — must be revalidated, or a
 * deploy that replaces a file keeps the old one.
 */
export function cacheControl(staticDir: string, file: string, url = ''): string {
  const versioned = new URLSearchParams(url.split('?')[1] ?? '').has('v');
  return versioned || (dirname(file) === join(staticDir, 'assets') && HASHED.test(basename(file))) ? 'public, max-age=31536000, immutable' : 'no-cache';
}

/**
 * Serve `req` from `staticDir` (missing file or directory → index.html, the SPA fallback). docs/SPEC-seo-zh.md §5: a
 * directory with its own index.html (dist/zh-tw/, the Chinese home page) serves that file at `/dir/`; `/dir` gets a 308
 * to `/dir/` (query kept).
 */
export function serveStatic(staticDir: string, req: IncomingMessage, res: ServerResponse): void {
  if (!existsSync(staticDir)) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('TypeWizard server running. Build the client (npm run build) to serve it from here.');
    return;
  }
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]!);
  // SPEC-launch-frontend §1.2: source maps stay on the machine — 404 whether or not the file exists (no SPA fallback either).
  if (urlPath.endsWith('.map')) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    return;
  }
  let file = normalize(join(staticDir, urlPath));
  if (file !== staticDir && !file.startsWith(staticDir + sep)) {
    res.writeHead(403).end();
    return;
  }
  if (existsSync(file) && statSync(file).isDirectory()) {
    const own = join(file, 'index.html');
    if (existsSync(own) && statSync(own).isFile()) {
      if (!urlPath.endsWith('/')) {
        // Built from the resolved path, not the request's text: never a `//host` (protocol-relative) location.
        const dir = relative(staticDir, file).split(sep).map(encodeURIComponent).join('/');
        const query = (req.url ?? '').includes('?') ? (req.url ?? '').slice((req.url ?? '').indexOf('?')) : '';
        res.writeHead(308, { location: `/${dir}/${query}` }).end();
        return;
      }
      file = own;
    } else file = join(staticDir, 'index.html');
  } else if (!existsSync(file)) file = join(staticDir, 'index.html');
  const st = statSync(file);
  const size = st.size;
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  const cache = cacheControl(staticDir, file, req.url);
  // HTTP dates have one-second resolution: compare whole seconds.
  const mtime = Math.floor(st.mtimeMs / 1000) * 1000;
  const lastModified = new Date(mtime).toUTCString();
  const since = Date.parse(req.headers['if-modified-since'] ?? '');
  if (!Number.isNaN(since) && mtime <= since) {
    res.writeHead(304, { 'cache-control': cache, 'last-modified': lastModified }).end();
    return;
  }
  // Byte ranges: <audio> uses them to seek and loop the music tracks.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && size > 0) {
    let start = range[1] ? Number(range[1]) : NaN;
    let end = range[2] ? Number(range[2]) : NaN;
    if (Number.isNaN(start)) {
      start = Math.max(0, size - end);
      end = size - 1;
    } else if (Number.isNaN(end) || end >= size) {
      end = size - 1;
    }
    if (start > end || start >= size) {
      res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
      return;
    }
    res.writeHead(206, {
      'content-type': type,
      'cache-control': cache,
      'last-modified': lastModified,
      'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${size}`,
      'accept-ranges': 'bytes',
    });
    createReadStream(file, { start, end })
      .on('error', () => res.destroy()) // SPEC-launch-fixes §1.1: file gone between stat and open (rsync --delete)
      .pipe(res);
    return;
  }
  res.writeHead(200, {
    'content-type': type,
    'content-length': size,
    'accept-ranges': 'bytes',
    'cache-control': cache,
    'last-modified': lastModified,
  });
  createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res);
}
