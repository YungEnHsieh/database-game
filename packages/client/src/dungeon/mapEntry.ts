/**
 * docs/SPEC-pve-entry-smooth.md §1: the way into the chapter map through the lobby's clouds. START with 副本 picked
 * (pages/LobbyPage.tsx, a dynamic import: this file is not in the lobby's download) calls `prepareMapArrival` — the map
 * page's code, the landing chapter's pictures (chapterLayout `chapterMapArt`) downloaded and decoded, its hit map read —
 * while the circle opens and the clouds roll in (about 2.7 s). The map page takes the marker (`takeMapArrival`) as it
 * mounts and drifts the clouds apart once that is done, or MAP_ARRIVAL_CAP_MS later. Nothing here throws or blocks: a
 * picture that fails only arrives later, as before.
 */
import type { MeDungeon } from '@typewizard/shared';
import { backgroundUrl, spriteUrl } from '../assets/load.js';
import { chapterMapArt, landingChapter } from './chapterLayout.js';

/** docs/SPEC-pve-entry-smooth.md §1.2: the longest the map holds the clouds, from its mount, waiting for its pictures. */
export const MAP_ARRIVAL_CAP_MS = 1000;
/** A marker older than this is not this START's (the guest account was refused, say, and the map opened some other way). */
const ARRIVAL_TTL_MS = 15_000;

/** The chapter this browser last looked at (`/chapter` lands there, docs/SPEC-pve-entrance.md §1.4); storage that throws only means no memory. */
const LAST_KEY = 'tw.chapter';
export function lastChapter(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}
export function rememberChapter(id: string): void {
  try {
    localStorage.setItem(LAST_KEY, id);
  } catch {
    /* no memory: `/chapter` lands on the furthest open chapter */
  }
}

/** Whichever comes first: `p` settling ('ready', a rejection too) or `ms` passing ('cap'). `timer`: setTimeout (a fake clock in the tests). */
export function capWait(p: Promise<unknown>, ms: number, timer: (f: () => void, ms: number) => unknown = (f, ms) => setTimeout(f, ms)): Promise<'ready' | 'cap'> {
  return new Promise((resolve) => {
    timer(() => resolve('cap'), ms);
    p.then(
      () => resolve('ready'),
      () => resolve('ready'),
    );
  });
}

/** A picture downloaded and decoded (the browser keeps it for the page's `<img>` and CSS); never rejects. */
function decode(url: string): Promise<void> {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  return img.decode().then(
    () => {},
    () => {},
  );
}

/** The last hit map read (one at a time: a chapter's is some 7 MB of pixels). */
let hit: { file: string; data: Promise<ImageData | null>; got: ImageData | null } | null = null;

/** Hit map `file`'s pixels (pages/ChapterPage.tsx useHitMap), read once; null when it cannot be (the next ask tries again). */
export function hitMapData(file: string): Promise<ImageData | null> {
  if (hit?.file === file) return hit.data;
  const entry: { file: string; data: Promise<ImageData | null>; got: ImageData | null } = { file, data: Promise.resolve(null), got: null };
  entry.data = new Promise<ImageData | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d', { willReadFrequently: true });
      if (!g) return resolve(null);
      g.drawImage(img, 0, 0);
      resolve(g.getImageData(0, 0, c.width, c.height));
    };
    img.onerror = () => resolve(null);
    img.src = spriteUrl(file);
  }).then((d) => {
    if (d) entry.got = d;
    else if (hit === entry) hit = null;
    return d;
  });
  hit = entry;
  return entry.data;
}

/** The hit map's pixels when already read (the map's first frame has them), else null. */
export function hitMapNow(file: string): ImageData | null {
  return hit?.file === file ? hit.got : null;
}

let arrival: { ready: Promise<void>; at: number } | null = null;

/** §1.1: START with 副本 picked — load what the map will show (`dungeon`: /api/me's; none yet for a visitor becoming a guest). */
export function prepareMapArrival(dungeon: MeDungeon | null | undefined): void {
  const art = chapterMapArt(landingChapter(dungeon, lastChapter()));
  // the page's code first, then its pictures: on a slow line the pictures must not hold up the code (without it there
  // is no page to reveal; with it, the clouds part by MAP_ARRIVAL_CAP_MS whatever the pictures do)
  const ready = import('../pages/ChapterPage.js')
    .catch(() => {})
    .then(() => Promise.all([...art.sprites.map((f) => decode(spriteUrl(f))), ...art.backgrounds.map((f) => decode(backgroundUrl(f))), hitMapData(art.hit)]))
    .then(() => {});
  arrival = { ready, at: Date.now() };
}

/** §1.2: the map page as it mounts — what to wait for when it came in through START's clouds (taken once), else null. */
export function takeMapArrival(): Promise<void> | null {
  const a = arrival;
  arrival = null;
  return a && Date.now() - a.at < ARRIVAL_TTL_MS ? a.ready : null;
}
