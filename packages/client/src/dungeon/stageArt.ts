/**
 * docs/SPEC-pve-run-polish.md §2: what the 備戰室's stage panel draws — the stage's own ground as the run shows it (the
 * painted base and the stage's overlay), its circles where the run's camera puts them, and each monster's portrait.
 * Pure (no DOM, no Pixi), so the page stays a picture and this is tested.
 */
import { DUNGEON, DUNGEON_VIEW, STAGES, WORLD_H, WORLD_W, dungeonFrame, frameProject, type MonsterKind, type StageId } from '@typewizard/shared';

/**
 * Each stage's painted ground (`backgrounds/`): the base and the stage's overlay over it. The same table as
 * scene/dungeon/DungeonScene.ts GROUND_ART — that one is the source (the run draws from it); a stage added there is added
 * here (test/dungeon/stageArt.test.ts: every StageId has an entry, every file is shipped).
 */
export const STAGE_GROUND: Readonly<Record<StageId, { base: string; overlay?: string }>> = {
  'woods-1': { base: 'dungeon_woods.webp' },
  'woods-2': { base: 'dungeon_woods.webp', overlay: 'dungeon_woods_spore.webp' },
  'woods-3': { base: 'dungeon_woods.webp', overlay: 'dungeon_woods_stag.webp' },
};

/** The painted circle (`backgrounds/`, DungeonScene CIRCLE_ART): its picture's side in world units (the ring itself is DUNGEON.CIRCLE_R). */
export const STAGE_CIRCLE = { file: 'dungeon_circle.webp', side: (1021 / 390) * DUNGEON.CIRCLE_R } as const;

/** The picture's shape: the run's frame (the ground pictures are painted to it). */
export const STAGE_PICTURE_ASPECT = WORLD_W / WORLD_H;

export interface PictureCircle {
  /** Its centre, in % of the picture (x from the left, y from the top). */
  x: number;
  y: number;
  /** The painted circle's box (STAGE_CIRCLE.side on the ground, squeezed by the camera's tilt), in % of the picture's width and height. */
  w: number;
  h: number;
  /** The circle the run starts on. */
  start: boolean;
}

/**
 * `stage`'s circles on its picture: the picture is exactly the run's WORLD_W × WORLD_H frame, so each is where shared
 * `frameProject` draws it (the camera of the run: `dungeonFrame` of the stage's circles), at the frame's scale.
 */
export function pictureCircles(stage: StageId): PictureCircle[] {
  const def = STAGES[stage];
  const f = dungeonFrame(def.circles);
  const side = STAGE_CIRCLE.side * f.scale;
  return def.circles.map((c, i) => {
    const p = frameProject(f, c.x, c.y);
    return { x: (p.x / WORLD_W) * 100, y: (p.y / WORLD_H) * 100, w: (side / WORLD_W) * 100, h: ((side * DUNGEON_VIEW.TILT) / WORLD_H) * 100, start: i === def.start };
  });
}

/** A monster's portrait (`sprites/`, 128 × 128, transparent): the 備戰室's "monsters met". */
export function monsterPortrait(kind: MonsterKind): string {
  return `monster_${kind}.webp`;
}
