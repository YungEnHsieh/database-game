/**
 * docs/SPEC-pve-entrance.md §1.4: the chapter maps' layout, their addresses, and what the map and the 備戰室 read off
 * `/api/me`'s `dungeon` — pure (no DOM), so the pages stay pictures and these are tested. Where a node sits is the client's
 * (appendix, decision 14): the concept map's places, in the order the nodes open (CHAPTERS[id].nodes); real art drops in
 * under the same places.
 */
import { BACKGROUND_FILE } from '../assets/manifest.js';
import { CHAPTERS, CHAPTER_IDS, MONSTERS, STAGES, chapterNodeState, chapterOf, chapterOpen, type ChapterId, type ChapterNode, type MeDungeon, type MonsterKind, type StageId } from '@typewizard/shared';

/**
 * Each chapter's nodes' places on its island picture, in % of its box (x from the left, y from the top), in unlock order:
 * the painted circle of each node's area (CHAPTER_ART). woods: the owner's order — the front-left shore (the banner), the
 * mushroom hollow in front, the stag's clearing on the right, the ruins at the back right, the small terrace at the back
 * left, the arch on the left, the Heartwood's own circle in the middle.
 */
export const NODE_PLACES: Readonly<Record<ChapterId, readonly { x: number; y: number }[]>> = {
  woods: [
    { x: 20.1, y: 57.5 },
    { x: 52.0, y: 70.4 },
    { x: 75.4, y: 61.0 },
    { x: 80.1, y: 39.7 },
    { x: 33.8, y: 37.7 },
    { x: 19.4, y: 42.2 },
    { x: 49.2, y: 50.4 },
  ],
};

/**
 * Each chapter's island picture (the owner's art, cut by scripts/build-chapter-map.py; sprites/): the island, its width
 * over its height, the hit map (one grey level per node: node index + 1 times HIT_STEP, 0 = no node), and each node's area
 * alone (`chapter_<id>_r<n>.webp`) with its box in % of the island's — laid over the island to light or dim that area — and
 * its soft mask the island's size (`fog`: the area grown a little and feathered), where the mist drifts while it is fogged.
 */
export const CHAPTER_MIST = 'chapter_mist.webp';
/** The sea of clouds the islands float in (scripts/build-cloud-sea.py): tiles left to right; its width over its height. */
export const CLOUD_SEA = { file: 'chapter_cloudsea.webp', aspect: 2172 / 434 } as const;
export const HIT_STEP = 20;
export const CHAPTER_ART: Readonly<Record<ChapterId, { island: string; aspect: number; hit: string; areas: readonly { file: string; fog: string; x: number; y: number; w: number; h: number }[] }>> = {
  woods: {
    island: 'chapter_woods.webp',
    aspect: 1529 / 1154,
    hit: 'chapter_woods_hit.png',
    areas: [
      { file: 'chapter_woods_r1.webp', fog: 'chapter_woods_fog1.webp', x: 1.11, y: 43.85, w: 37.28, h: 40.47 },
      { file: 'chapter_woods_r2.webp', fog: 'chapter_woods_fog2.webp', x: 22.89, y: 56.33, w: 49.97, h: 42.29 },
      { file: 'chapter_woods_r3.webp', fog: 'chapter_woods_fog3.webp', x: 61.94, y: 42.46, w: 36.95, h: 47.31 },
      { file: 'chapter_woods_r4.webp', fog: 'chapter_woods_fog4.webp', x: 67.04, y: 28.25, w: 28.32, h: 21.23 },
      { file: 'chapter_woods_r5.webp', fog: 'chapter_woods_fog5.webp', x: 24.33, y: 31.46, w: 19.23, h: 13.0 },
      { file: 'chapter_woods_r6.webp', fog: 'chapter_woods_fog6.webp', x: 1.5, y: 30.33, w: 28.78, h: 21.84 },
      { file: 'chapter_woods_r7.webp', fog: 'chapter_woods_fog7.webp', x: 17.59, y: 1.56, w: 62.33, h: 62.48 },
    ],
  },
};

/** docs/SPEC-pve-coming-soon.md §1: 'soon' — a node with no stage data whose node before it is cleared (the client's alone). */
export type NodeState = 'cleared' | 'open' | 'fog' | 'soon';

export interface MapNode {
  /** 0-based, the unlock order (the stage number is index + 1). */
  index: number;
  stage: StageId | null;
  ring: ChapterNode['ring'];
  state: NodeState;
  x: number;
  y: number;
}

/** The stages this account has cleared: those whose record has a first clear (appendix 誰做什麼 → 客戶端 5). */
export function clearedStages(d: MeDungeon | undefined | null): StageId[] {
  if (!d) return [];
  return (Object.entries(d.stages) as [StageId, MeDungeon['stages'][StageId]][]).filter(([, p]) => p.clearedAt !== null).map(([id]) => id);
}

/** Whether `id` names a chapter (the map's address). */
export function isChapterId(id: string): id is ChapterId {
  return Object.hasOwn(CHAPTERS, id);
}

/**
 * Every node of chapter `chapter` with its state (shared `chapterNodeState`) and its place. docs/SPEC-pve-coming-soon.md §1:
 * a node with no stage data yet whose node before it is cleared shows as 'soon' (its fog lifted, "coming soon"; never entered).
 */
export function mapNodes(d: MeDungeon | undefined | null, chapter: ChapterId): MapNode[] {
  const cleared = clearedStages(d);
  const done = new Set<string>(cleared);
  const nodes: readonly ChapterNode[] = CHAPTERS[chapter].nodes;
  const stateOf = (n: ChapterNode, index: number): NodeState => {
    const s = chapterNodeState(index, cleared, nodes);
    const prev = nodes[index - 1]?.stage;
    return s === 'fog' && n.stage === null && prev != null && done.has(prev) ? 'soon' : s;
  };
  return nodes.map((n, index) => ({ index, stage: n.stage, ring: n.ring, state: stateOf(n, index), ...(NODE_PLACES[chapter][index] ?? { x: 50, y: 50 }) }));
}

/** The chapter stage `stage` is a node of; null when no chapter has it. */
export function stageChapter(stage: string): ChapterId | null {
  const c = chapterOf(stage);
  return c !== null && isChapterId(c) ? c : null;
}

/** A stage's number on its chapter's map (its node's index + 1); 0 when no node has it. */
export function stageNumber(stage: string): number {
  const c = stageChapter(stage);
  return c === null ? 0 : CHAPTERS[c].nodes.findIndex((n) => n.stage === stage) + 1;
}

/** The stage at number `no` (from 1) of chapter `chapter`; null: no such node, or one with no stage data yet. */
export function stageAt(chapter: ChapterId, no: number): StageId | null {
  const nodes: readonly ChapterNode[] = CHAPTERS[chapter].nodes;
  return (Number.isInteger(no) && nodes[no - 1]?.stage) || null;
}

/** §1.4 addresses: a chapter's map is `/chapter/<chapter>`, a stage's 備戰室 `/chapter/<chapter>/<number>`. */
export function chapterPath(chapter: ChapterId): string {
  return `/chapter/${chapter}`;
}

/** A stage's 備戰室; a stage no chapter has: `/chapter` (which goes on to a map). */
export function stagePath(stage: string): string {
  const c = stageChapter(stage);
  return c === null ? '/chapter' : `${chapterPath(c)}/${stageNumber(stage)}`;
}

/** The map of the chapter `stage` is in; `/chapter` when unknown or absent. */
export function mapPathOf(stage: string | null | undefined): string {
  const c = stage ? stageChapter(stage) : null;
  return c === null ? '/chapter' : chapterPath(c);
}

/**
 * §1.4: where `/chapter` (the lobby's START with 副本 picked) lands — the chapter last looked at (`last`, this browser's)
 * when it is still open to this account, else the furthest open one. The first chapter is always open.
 */
export function landingChapter(d: MeDungeon | undefined | null, last: string | null): ChapterId {
  const cleared = clearedStages(d);
  if (last !== null && isChapterId(last) && chapterOpen(last, cleared)) return last;
  return [...CHAPTER_IDS].reverse().find((c) => chapterOpen(c, cleared)) ?? CHAPTER_IDS[0]!;
}

/** The 備戰室's "monsters met": every kind its waves send, then the ones those summon, in the order first met. */
export function stageMonsters(stage: StageId): MonsterKind[] {
  const out: MonsterKind[] = [];
  const add = (k: MonsterKind) => {
    if (!out.includes(k)) out.push(k);
  };
  for (const w of STAGES[stage].waves) for (const s of w.spawns) add(s.kind);
  for (const k of [...out]) {
    const sum = MONSTERS[k].summon;
    if (sum) add(sum.kind);
  }
  return out;
}

/**
 * docs/SPEC-pve-entry-smooth.md §1.1: every picture chapter `chapter`'s map shows, from the tables the page draws with
 * (CHAPTER_ART, CHAPTER_MIST, CLOUD_SEA) — `sprites` (sprites/: the island, the mist, the sea of clouds, each area and its
 * fog mask), `backgrounds` (backgrounds/: the open sky ui/LobbyBackdrop.tsx shows on the dungeon's pages) and `hit` (the
 * hit map, read into memory rather than drawn). The lobby's START with 副本 picked loads them ahead of the map
 * (dungeon/mapEntry.ts).
 */
export function chapterMapArt(chapter: ChapterId): { sprites: string[]; backgrounds: string[]; hit: string } {
  const art = CHAPTER_ART[chapter];
  return { sprites: [art.island, CHAPTER_MIST, CLOUD_SEA.file, ...art.areas.flatMap((a) => [a.file, a.fog])], backgrounds: [BACKGROUND_FILE], hit: art.hit };
}

/**
 * docs/SPEC-pve-entry-smooth.md §2: a stage's 備戰室 with the wizard's locker lying over it — the 備戰室's address
 * (`stagePath`) and `/wizard`. The 備戰室's 換裝 pushes it with LOCKER_FROM_PREP; closing goes back (`lockerCloseWay`).
 */
export function lockerPath(prepPath: string): string {
  return `${prepPath}/wizard`;
}
/** The history state the 備戰室 pushes with `lockerPath`: the entry before this one is the 備戰室 the locker lies over. */
export const LOCKER_FROM_PREP = { lockerFromPrep: true } as const;
/**
 * How the locker closes, from the history entry's state (as the grimoire's `bookCloseWay`): 'back' when the 備戰室 opened it
 * (going back leaves no second copy of the 備戰室; Forward opens the locker again), 'replace' when the address was opened by
 * itself (a link, a bookmark, the shop's way back): the entry becomes the 備戰室's, and Back still leaves as it would have.
 */
export function lockerCloseWay(state: unknown): 'back' | 'replace' {
  return typeof state === 'object' && state !== null && (state as { lockerFromPrep?: unknown }).lockerFromPrep === true ? 'back' : 'replace';
}

/** A run's time as m:ss.s (the result card, the best time). */
export function runClock(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}
