/**
 * Sample loading for the audio layer: picks a container the browser can play
 * (Ogg Vorbis, else AAC in .m4a), fetches files from `public/assets` and
 * decodes them. Every failure resolves to `null` silently (the sound then
 * stays silent).
 */

export type AudioExt = 'ogg' | 'm4a';

let ext: AudioExt | null | undefined;

/** Best supported format, or null if neither is playable. */
export function audioExt(): AudioExt | null {
  if (ext !== undefined) return ext;
  ext = null;
  try {
    const a = document.createElement('audio');
    if (a.canPlayType('audio/ogg; codecs="vorbis"')) ext = 'ogg';
    else if (a.canPlayType('audio/mp4; codecs="mp4a.40.2"') || a.canPlayType('audio/mp4')) ext = 'm4a';
  } catch {
    /* no media element support */
  }
  return ext;
}

/**
 * `import.meta.env.BASE_URL` aware asset URL (e.g. `assets/sfx/key`).
 * v2.26.2: `?v=<version>` — sfx/ and music/ keep their names across versions, and browsers that played
 * between v2.19.2 and v2.22.4 hold immutable one-year copies that never revalidate, so `no-cache` + 304
 * never reaches them. A new URL per version always reaches the server (spec v2.26.2 §1.1).
 * docs/SPEC-demo-sound-mixer.md §1.7: dev and VITE_DEMO builds add this page load's time, so a replaced file is heard at the next reload.
 */
// (`?? {}`: outside Vite, e.g. node:test importing client.ts, there is no import.meta.env)
const ENV: Partial<ImportMetaEnv> = import.meta.env ?? {};
const ASSET_V = ENV.DEV || ENV.VITE_DEMO === '1' ? `${__APP_VERSION__}.${Date.now()}` : __APP_VERSION__;
export function assetUrl(path: string, e: AudioExt): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base.endsWith('/') ? base : base + '/'}${path}.${e}?v=${ASSET_V}`;
}

/** Fetch one file's bytes. Resolves to null on any error (missing file, SPA fallback HTML). */
export async function fetchBytes(path: string): Promise<ArrayBuffer | null> {
  const e = audioExt();
  return e ? fetchUrl(assetUrl(path, e)) : null;
}

/** Fetch a full URL's bytes (v2.26 /demo variants). Null on any error. */
export async function fetchUrl(url: string): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    // The production server answers unknown paths with index.html.
    if ((res.headers.get('content-type') ?? '').startsWith('text/')) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}

/** Decode bytes (the buffer is detached by decodeAudioData; pass a copy to keep it). Null on a decode error. */
export function decodeBytes(ctx: BaseAudioContext, data: ArrayBuffer): Promise<AudioBuffer | null> {
  return new Promise<AudioBuffer | null>((resolve) => {
    try {
      const p = ctx.decodeAudioData(
        data,
        (b) => resolve(b),
        () => resolve(null),
      );
      // Promise-based implementations also reject; swallow it (the error callback already resolved).
      if (p && typeof (p as Promise<AudioBuffer>).catch === 'function') (p as Promise<AudioBuffer>).catch(() => resolve(null));
    } catch {
      resolve(null);
    }
  });
}

/** Fetch + decode one file. Resolves to null on any error. */
export async function loadBuffer(ctx: BaseAudioContext, path: string): Promise<AudioBuffer | null> {
  const data = await fetchBytes(path);
  return data ? decodeBytes(ctx, data) : null;
}

/** Fetch + decode a full URL (v2.26 /demo variants). Resolves to null on any error. */
export async function loadUrl(ctx: BaseAudioContext, url: string): Promise<AudioBuffer | null> {
  const data = await fetchUrl(url);
  return data ? decodeBytes(ctx, data) : null;
}
