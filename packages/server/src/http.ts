/**
 * The node:http request handler (moved out of index.ts by SPEC-launch-fixes §1.1 so the test serves the same one).
 * No side effects at import.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Auth } from './auth/routes.js';
import { appVersion } from './matchlog.js';
import { securityHeaders, serveStatic, setSecurityHeaders } from './static.js';

export function createHttpHandler(
  auth: Pick<Auth, 'handleApi'>,
  staticDir: string,
  catalogJson: string,
  /** docs/SPEC-demo-sound-mixer.md §1.6: /demo's Save to source, only with DEMO_SAVE=1 (else the path is a 404). */
  devSfxSave: ((req: IncomingMessage, res: ServerResponse) => void) | null = null,
  /** docs/SPEC-embed-crazygames.md §1.2: EMBED_ANCESTORS (AuthConfig.embedAncestors); empty = frame-ancestors 'self' only. */
  embedAncestors: readonly string[] = [],
): (req: IncomingMessage, res: ServerResponse) => void {
  const headers = securityHeaders(embedAncestors);
  return (req, res) => {
    // SPEC-launch-fixes §1.1: a malformed request (`GET //`, `GET /%ff`) throws synchronously in here — answer 400
    // instead of reaching uncaughtException (which exits without a drain).
    try {
      setSecurityHeaders(res, headers);
      // v2.28.2: GET /api/health — liveness + the version stamped on matches (deploy check, uptime monitors).
      // No DB, no login, no log line.
      if (req.method === 'GET' && req.url?.split('?')[0] === '/api/health') {
        res
          .writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          .end(JSON.stringify({ ok: true, version: appVersion() }));
        return;
      }
      // v2.23: GET /api/words — word counts of the built-in lists (no login; the room menu shows them).
      if (req.method === 'GET' && req.url?.split('?')[0] === '/api/words') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' }).end(catalogJson);
        return;
      }
      if (req.url?.split('?')[0] === '/api/dev/sfx-save') {
        if (devSfxSave) devSfxSave(req, res);
        else res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
      auth.handleApi(req, res) || serveStatic(staticDir, req, res);
    } catch {
      console.log(`[http] bad request ${req.method} ${(req.url ?? '').slice(0, 200)}`);
      if (res.headersSent) res.destroy();
      else res.writeHead(400, { 'content-type': 'text/plain' }).end('bad request');
    }
  };
}
