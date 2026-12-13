/**
 * v2.20.1: where the server listens (spec v2.20.1 §1.1). LISTEN_PATH set → a Unix domain socket
 * (mode 0600, no TCP listener at all, for shared dev machines reached through `ssh -L`);
 * unset → TCP PORT exactly as before. v2.28.2: HOST (port mode only) narrows the TCP bind address,
 * e.g. 127.0.0.1 behind Caddy on a VPS; unset or empty → all interfaces as before.
 */
import { chmodSync, lstatSync, unlinkSync } from 'node:fs';
import type { Server } from 'node:http';
import { resolve } from 'node:path';

export type ListenTarget = { kind: 'port'; port: number; host?: string } | { kind: 'path'; path: string };

/**
 * Pure: a relative LISTEN_PATH resolves against INIT_CWD (the directory npm was run from), else cwd.
 * HOST is ignored when LISTEN_PATH is set; an empty HOST counts as unset (no `host` field).
 */
export function listenTarget(env: NodeJS.ProcessEnv): ListenTarget {
  const path = env.LISTEN_PATH;
  if (path) return { kind: 'path', path: resolve(env.INIT_CWD ?? process.cwd(), path) };
  const port = Number(env.PORT ?? 8090);
  return env.HOST ? { kind: 'port', port, host: env.HOST } : { kind: 'port', port };
}

/**
 * Listen on the target. Socket mode: a stale socket file left by an unclean exit is replaced;
 * any other existing file is left alone and the process exits 1.
 */
export function listen(http: Server, target: ListenTarget): void {
  if (target.kind === 'port') {
    const host = target.host ?? '0.0.0.0';
    http.listen(target.port, host, () => {
      console.log(`TypeWizard server listening on http://${host}:${target.port} (ws path /ws)`);
    });
    return;
  }
  const { path } = target;
  let existing: ReturnType<typeof lstatSync> | undefined;
  try {
    existing = lstatSync(path);
  } catch {
    existing = undefined;
  }
  if (existing) {
    if (!existing.isSocket()) {
      console.error(`LISTEN_PATH ${path} exists and is not a socket — refusing to touch it`);
      process.exit(1);
    }
    unlinkSync(path);
  }
  // The socket is created with the umask's permissions before chmod runs; narrow the umask for that moment.
  const umask = process.umask(0o077);
  http.listen(path, () => {
    process.umask(umask);
    chmodSync(path, 0o600);
    console.log(`TypeWizard server listening on unix socket ${path} (ws path /ws)`);
  });
}

/** After http.close(): remove the socket file (errors ignored). No-op in port mode. */
export function cleanupListen(target: ListenTarget): void {
  if (target.kind !== 'path') return;
  try {
    unlinkSync(target.path);
  } catch {
    /* already gone */
  }
}
