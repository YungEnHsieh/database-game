/**
 * docs/SPEC-pve-m1-slice.md §2.2, docs/SPEC-pve-vision.md §2, docs/SPEC-pve-full-view.md §2, §5: the oblique camera. The
 * server and the contract keep a flat ground (the stage's `field`, larger than what is shown); only the client tilts it when
 * it draws. The camera is shared `dungeonFrame` for the run's circles: the `WORLD_W × WORLD_H` frame (fitted to the window by
 * the scene) shows the circles' box and DUNGEON_VIEW.MARGIN of ground round it — `frameProject` is the mapping, every ground
 * thing is drawn at the frame's `scale` (names are not: the scene keeps their size). Nothing scrolls, no perspective.
 *
 * No light and no fog (docs/SPEC-pve-full-view.md §1): every monster is drawn whole — body, bar, name — wherever it is
 * (`plateShown`, `appearK`). Pure (no Pixi, no DOM).
 */
import { DUNGEON_VIEW, frameProject, dungeonFrame, type DungeonFrame } from '@typewizard/shared';

/** The camera's slant (fixed: 0.574 = sin 35°, docs/SPEC-pve-view-35.md §1; shared since docs/SPEC-pve-vision.md). */
export const TILT = DUNGEON_VIEW.TILT;

type Pt = { x: number; y: number };

export interface Camera {
  /** shared `dungeonFrame`: the scale, the point the frame is centred on, the world it shows. */
  frame: DungeonFrame;
  tilt: number;
  /** Frame units per world unit (`frame.scale`): how big everything on the ground is drawn. */
  scale: number;
}

/** The camera for these circles (docs/SPEC-pve-full-view.md §2). */
export function camera(circles: readonly Pt[]): Camera {
  const frame = dungeonFrame(circles);
  return { frame, tilt: TILT, scale: frame.scale };
}

/** Where a ground point (world units) is drawn in the frame. */
export function project(x: number, y: number, cam: Camera): Pt {
  return frameProject(cam.frame, x, y);
}

/**
 * The scene draws the ground in a layer whose own units are world units across and world units × tilt down (a ground point
 * (x, y) at (x, y × tilt)): this is where that layer goes in the frame and how much it is scaled, so that its point lands
 * where `project` says.
 */
export function groundLayer(cam: Camera): { x: number; y: number; scale: number } {
  const o = frameProject(cam.frame, 0, 0);
  return { x: o.x, y: o.y, scale: cam.scale };
}

/**
 * docs/SPEC-pve-run-polish.md §1: the painted ground covers the whole window. The `fw × fh` frame is fitted inside a
 * `w × h` window (the whole frame shows, centred); this is how much a picture laid exactly on the frame must grow about the
 * frame's centre to reach every edge of the window (CSS `cover`): 1 in a window of the frame's shape, more in any other.
 */
export function coverScale(w: number, h: number, fw: number, fh: number): number {
  const a = w / fw;
  const b = h / fh;
  if (!(a > 0) || !(b > 0)) return 1;
  return Math.max(a, b) / Math.min(a, b);
}

/** The rectangle (frame units) of a picture of the frame's size grown `k` times about the frame's centre. */
export function coverRect(k: number, fw: number, fh: number): { x: number; y: number; w: number; h: number } {
  return { x: (fw - fw * k) / 2, y: (fh - fh * k) / 2, w: fw * k, h: fh * k };
}

/**
 * docs/SPEC-pve-full-view.md §5: a monster's name shows whenever it has one, wherever the monster is (an empty name — a
 * doomed monster — shows nothing).
 */
export function plateShown(name: string): boolean {
  return name !== '';
}

/** §5: a monster that just entered comes in over this long (it enters outside the 16:9 frame; a window of another shape shows that ground). */
export const APPEAR_MS = 220;

/** §1, §5: how much of a monster's body and bar is drawn `ms` after it was first drawn — 0..1 over APPEAR_MS, then 1 wherever it is. */
export function appearK(ms: number): number {
  return Math.max(0, Math.min(1, ms / APPEAR_MS));
}

/**
 * docs/SPEC-pve-vision.md §1 (kept by docs/SPEC-pve-full-view.md §1): a spore's flight on screen — from `from` (the bloom's head) to `to`
 * (the marked circle's centre), arcing `lift` up at the middle; `u` 0..1 along it (it lands at 1).
 */
export function sporeArc(from: Pt, to: Pt, u: number, lift: number): Pt {
  const k = Math.max(0, Math.min(1, u));
  return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k - Math.sin(Math.PI * k) * lift };
}

/** How high a spore's arc goes (screen units of the ground layer) for a flight `d` long on screen. */
export const sporeLift = (d: number): number => 60 + 0.3 * d;

