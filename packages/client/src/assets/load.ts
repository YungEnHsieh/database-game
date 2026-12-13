/**
 * Loads every sprite sheet in the manifest with Pixi v8 `Assets`, forces
 * nearest-neighbour sampling (smooth for the painted sheets in SMOOTH_SHEETS), and cuts the frame textures.
 * v2.23.8: the effect sheets (FX_FILES) are not waited for. `loadArt()` cuts their frame textures from an empty
 * placeholder of the same size and resolves; each sheet's source is swapped into those same Texture objects when it
 * arrives, so every view that already holds a frame shows the painting from then on. Until then an effect is drawn
 * transparent.
 * Only the effects every match uses (SHARED_FX) load behind the lobby; a staff's own sheets (WEAPON_FX) load when a
 * wizard with that staff appears (`loadWeaponFx`: my loadout in the lobby, every player as the match starts), so a
 * session that never meets the vine staff never decodes its sheet.
 * docs/SPEC-asset-tiers.md §1.8: every file goes through the tier scheduler (assets/loader.ts): it is fetched once, the
 * shared effects (tier 3) wait for the lobby (tier 2), a failure is retried once, and a sheet that still fails leaves a
 * transparent stand-in of the same size (an empty picture, not a fatal error).
 */
import { Assets, Rectangle, Texture, TextureSource } from 'pixi.js';
import type { WeaponId } from '@typewizard/shared';
import {
  BACKGROUND_DIR,
  BACKGROUND_FILE,
  FONTS,
  SKY_CLOUDS,
  SKY_FX_FILE,
  SMOOTH_SHEETS,
  SPRITE_DIR,
  STILLS,
  type SkyRect,
  type StillDef,
  type StillName,
} from './manifest.js';
import { FIRE_FILE, FIRE_FRAMES, type FireLoop } from './fireArt.js';
import { ARCANE_FILE, ARCANE_FRAMES, type ArcaneLoop } from './arcaneArt.js';
import { FROST_FILE, FROST_FRAMES, type FrostLoop } from './frostArt.js';
import { TELEPORT_FILE, TELEPORT_FRAMES, type TeleportLoop } from './teleportArt.js';
import { CAST_FILE, CAST_FRAMES, type CastLoop } from './castArt.js';
import { HIT_RING_FILE, HIT_RING_FRAMES } from './hitRingArt.js';
import { DEATH_SHARDS_FILE, DEATH_SHARDS_FRAMES } from './deathShardsArt.js';
import { SHIELD_FILE, SHIELD_FRAMES, type ShieldLoop } from './shieldArt.js';
import { TELE_STARWEAVER_FILE, TELE_STARWEAVER_FRAMES, type TeleStarweaverLoop } from './teleStarweaverArt.js';
import { FX_RECOLORS, shieldRecolorFile, teleRecolorFile, type FxRecolor } from './fxRecolorArt.js';
import { FROST_COAT_FILE, FROST_COAT_FRAMES, type Frost_CoatLoop } from './frostCoatArt.js';
import { MISS_FILE, MISS_FRAMES, type MissLoop } from './missArt.js';
import { VINE_FILE, VINE_FRAMES, type VineLoop } from './vineSheet.js';
import { assetUrl, loader } from './loader.js';
import { drawVineFallback } from './vineArt.js';

export interface ArtTextures {
  stills: Record<StillName, Texture>;
  /** v2.23.4 fire staff loops (sprites/fire.webp, assets/fireArt.ts): frame textures, each with its own anchor. */
  fire: Record<FireLoop, Texture[]>;
  /** v2.23.4 wand (arcane) loops and pieces (sprites/arcane.webp, assets/arcaneArt.ts). */
  arcane: Record<ArcaneLoop, Texture[]>;
  /** v2.23.6 frost staff loops, island frost and chips (sprites/frost.webp, assets/frostArt.ts). */
  frost: Record<FrostLoop, Texture[]>;
  /** v2.28.3 teleport ring, back / front swirls and loose pieces (sprites/teleport.webp, assets/teleportArt.ts). */
  teleport: Record<TeleportLoop, Texture[]>;
  /** docs/SPEC-teleport-starweaver.md: the starweaver teleport's swirl, crescent and pieces (sprites/tele_starweaver.webp); loaded when worn. */
  teleStarweaver: Record<TeleStarweaverLoop, Texture[]>;
  /** docs/SPEC-fx-recolor.md: the default teleport and shield recoloured (sprites/tele_<set>.webp, shield_<set>.webp; the default's frame tables); loaded when worn. */
  teleRecolor: Record<FxRecolor, Record<TeleportLoop, Texture[]>>;
  shieldRecolor: Record<FxRecolor, Record<ShieldLoop, Texture[]>>;
  /** v2.28.3 spell-cast ring, arc, star and shards at the staff tip (sprites/cast.webp, assets/castArt.ts). */
  cast: Record<CastLoop, Texture[]>;
  /** v2.28.4 hit shock ring round a struck wizard, 8 frames played once (sprites/hit_ring.webp, assets/hitRingArt.ts). */
  hitRing: Texture[];
  /** v2.28.4 single magic shards drifting off a dying wizard (sprites/death_shards.webp, assets/deathShardsArt.ts). */
  deathShards: Texture[];
  /** v2.28.5 shield dome: form, hold and break frames (sprites/shield_dome.webp, assets/shieldArt.ts). */
  shield: Record<ShieldLoop, Texture[]>;
  /** v2.30.3 frost on the clothes: caps, patches and crystals (sprites/frost_coat.webp, assets/frostCoatArt.ts). */
  frostCoat: Record<Frost_CoatLoop, Texture[]>;
  /** v2.30.3 the miss puff, 10 frames (sprites/miss_puff.webp, assets/missArt.ts). */
  miss: Record<MissLoop, Texture[]>;
  /** v2.38.2 the vine staff: seed, growth stages, vine slices, tips, thorn, leaves, roots, wither, root circle (sprites/vine.webp, assets/vineSheet.ts). */
  vine: Record<VineLoop, Texture[]>;
  /** The full-screen painted background (smooth sampling, unlike the pixel sprites). */
  background: Texture;
  /** Cloud textures for the drifting sky effects (centre-anchored, smooth sampling). */
  clouds: Texture[];
}

/**
 * v2.22.4: `?v=<version>` — public/assets/ files keep their names across versions, and before v2.22.4
 * the server marked them immutable for a year, so a replaced sheet (v2.22.2 islands.png) stayed cached.
 * A new URL per version always reaches the server, which now revalidates them (spec v2.22.4 §1.2).
 */
function url(dir: string, file: string): string {
  return assetUrl(dir + file);
}

function cut(sheet: Texture, x: number, y: number, w: number, h: number, anchor: { x: number; y: number }): Texture {
  return new Texture({ source: sheet.source, frame: new Rectangle(x, y, w, h), defaultAnchor: { x: anchor.x, y: anchor.y } });
}

/** v2.23.4: the frame textures of a generated effect table (assets/*Art.ts), each with its own anchor. */
function frameSets<K extends string>(sheet: Texture, table: Record<K, readonly { x: number; y: number; w: number; h: number; ax: number; ay: number }[]>): Record<K, Texture[]> {
  const out = {} as Record<K, Texture[]>;
  for (const name of Object.keys(table) as K[]) out[name] = table[name].map((f) => cut(sheet, f.x, f.y, f.w, f.h, { x: f.ax, y: f.ay }));
  return out;
}

let cache: Promise<ArtTextures> | null = null;
let loaded: ArtTextures | null = null;
let fxCache: Promise<void> | null = null;

type FrameTable = Record<string, readonly { x: number; y: number; w: number; h: number }[]>;

/** v2.23.8: a transparent stand-in as large as the frames of `table` reach, so frames can be cut before the sheet loads. */
function placeholderSheet(file: string, table: FrameTable): Texture {
  let width = 1;
  let height = 1;
  for (const frames of Object.values(table)) {
    for (const f of frames) {
      width = Math.max(width, f.x + f.w);
      height = Math.max(height, f.y + f.h);
    }
  }
  return new Texture({ source: new TextureSource({ width, height, label: `pending ${file}` }) });
}

/** v2.23.8: the effect sheets, loaded after the first screen (see the header). */
const BASE_FX_FILES = [FIRE_FILE, ARCANE_FILE, FROST_FILE, TELEPORT_FILE, CAST_FILE, HIT_RING_FILE, DEATH_SHARDS_FILE, SHIELD_FILE, FROST_COAT_FILE, MISS_FILE, VINE_FILE, TELE_STARWEAVER_FILE] as const;
/** docs/SPEC-fx-recolor.md: and the recoloured teleport and shield sheets (loaded only when worn). */
const RECOLOR_FX_FILES = FX_RECOLORS.flatMap((s) => [teleRecolorFile(s), shieldRecolorFile(s)]);
const FX_FILES: readonly string[] = [...BASE_FX_FILES, ...RECOLOR_FX_FILES];
type FxFile = string;
/** Used whatever the staffs: teleport, the cast at the staff tip (and the ult star), hit ring, death shards, shield, miss. */
const SHARED_FX: readonly FxFile[] = [TELEPORT_FILE, CAST_FILE, HIT_RING_FILE, DEATH_SHARDS_FILE, SHIELD_FILE, MISS_FILE];
/**
 * A staff's own sheets: its bolts and impacts, and what only it causes (fire: burning islands; frost: frozen islands, the
 * ice block, frost on the clothes, the ice chips of a shatter). The thunder staff is drawn in code.
 */
const WEAPON_FX: Record<WeaponId, readonly FxFile[]> = {
  wand: [ARCANE_FILE],
  fire: [FIRE_FILE],
  frost: [FROST_FILE, FROST_COAT_FILE],
  thunder: [],
  vine: [VINE_FILE],
  // docs/SPEC-star-staff.md (trial): drawn in code
  star: [],
  // docs/SPEC-wind-staff.md (trial): drawn in code
  wind: [],
};
const fxLoads = new Map<FxFile, Promise<void>>();

/** v2.38.2: stand-in sheets drawn in code for an effect sheet that fails to load (same size, same frame rects). */
const FX_FALLBACKS: Partial<Record<FxFile, (width: number, height: number) => HTMLCanvasElement>> = { [VINE_FILE]: drawVineFallback };

/** The loaded texture table (call after `await loadArt()`). */
export function art(): ArtTextures {
  if (!loaded) throw new Error('art not loaded: await loadArt() first');
  return loaded;
}

/** Load all art once (subsequent calls share the same promise). The staff effects follow on their own (`artFxReady`). */
export function loadArt(): Promise<ArtTextures> {
  cache ??= doLoad();
  return cache;
}

/**
 * v2.23.8: resolves once every effect sheet is in — the shared ones (started by `loadArt`) and every staff's (started
 * here); never rejects — a sheet that fails stays transparent and is logged. Only `?auto=1` screenshots wait for it.
 */
export function artFxReady(): Promise<void> {
  return loadArt().then((art) => Promise.all([fxCache!, loadFxFiles(art, FX_FILES)]).then(() => undefined));
}

/** One texture file through the scheduler (once; one retry). Rejects after the retry. */
function loadTexture(dir: string, file: string, mode: 'linear' | 'nearest'): Promise<Texture> {
  return loader.get(dir + file, async (attempt) => {
    const tex = await Assets.load<Texture>({ src: assetUrl(dir + file, attempt), data: { scaleMode: mode } });
    tex.source.scaleMode = mode;
    tex.source.autoGenerateMipmaps = false;
    return tex;
  }, { kind: 'texture' });
}

/** A painted background in `public/assets/backgrounds/` as a texture (smooth sampling): the dungeon's ground pictures. */
export function loadBackgroundTexture(file: string): Promise<Texture> {
  return loadTexture(BACKGROUND_DIR, file, 'linear');
}

/** A painted picture in `public/assets/sprites/` as a texture of its own (smooth sampling): the dungeon's scroll. */
export function loadSpriteTexture(file: string): Promise<Texture> {
  return loadTexture(SPRITE_DIR, file, 'linear');
}

function loadSheet(file: string): Promise<Texture> {
  return loadTexture(SPRITE_DIR, file, SMOOTH_SHEETS.has(file) ? 'linear' : 'nearest');
}

/** The frame textures cut from each effect sheet's placeholder. */
function fxFrames(art: ArtTextures): Record<FxFile, Texture[]> {
  return {
    [FIRE_FILE]: Object.values<Texture[]>(art.fire).flat(),
    [ARCANE_FILE]: Object.values<Texture[]>(art.arcane).flat(),
    [FROST_FILE]: Object.values<Texture[]>(art.frost).flat(),
    [TELEPORT_FILE]: Object.values<Texture[]>(art.teleport).flat(),
    [TELE_STARWEAVER_FILE]: Object.values<Texture[]>(art.teleStarweaver).flat(),
    [CAST_FILE]: Object.values<Texture[]>(art.cast).flat(),
    [HIT_RING_FILE]: art.hitRing,
    [DEATH_SHARDS_FILE]: art.deathShards,
    [SHIELD_FILE]: Object.values<Texture[]>(art.shield).flat(),
    [FROST_COAT_FILE]: Object.values<Texture[]>(art.frostCoat).flat(),
    [MISS_FILE]: Object.values<Texture[]>(art.miss).flat(),
    [VINE_FILE]: Object.values<Texture[]>(art.vine).flat(),
    ...Object.fromEntries(
      FX_RECOLORS.flatMap((s) => [
        [teleRecolorFile(s), Object.values<Texture[]>(art.teleRecolor[s]).flat()],
        [shieldRecolorFile(s), Object.values<Texture[]>(art.shieldRecolor[s]).flat()],
      ]),
    ),
  };
}

/** Load one effect sheet (once) and swap its source into the frame textures cut from the placeholder. Never rejects. */
function loadFxFile(art: ArtTextures, file: FxFile): Promise<void> {
  let p = fxLoads.get(file);
  if (!p) {
    const frames = fxFrames(art)[file] ?? [];
    p = (async () => {
      try {
        const sheet = await loadSheet(file);
        for (const t of frames) {
          t.source = sheet.source;
          t.update();
        }
      } catch (err) {
        console.warn(`effect sheet ${file} failed to load`, err);
        // v2.38.2: the vine staff falls back on simple shapes painted into the same frame rects.
        const fallback = FX_FALLBACKS[file];
        const src = frames[0]?.source;
        if (fallback && src) {
          const sheet = Texture.from(fallback(src.width, src.height));
          for (const t of frames) {
            t.source = sheet.source;
            t.update();
          }
        }
      }
    })();
    fxLoads.set(file, p);
  }
  return p;
}

function loadFxFiles(art: ArtTextures, files: readonly FxFile[]): Promise<void> {
  return Promise.all(files.map((f) => loadFxFile(art, f))).then(() => undefined);
}

/**
 * docs/SPEC-fx-slots.md: load a worn effect's own sheet (a teleport or shield skin's; once, see the header). Safe to call any time;
 * until it is in, its frames are transparent. Never rejects.
 */
export function loadSkinFx(file: string): Promise<void> {
  if (!FX_FILES.includes(file)) return Promise.resolve();
  return loadArt().then((art) => loadFxFile(art, file));
}

/**
 * Load the effect sheets of these staffs (once each; see the header). Safe to call any time, as often as wanted: it
 * waits for `loadArt()` and returns at once for sheets already loading or in. Never rejects.
 */
export function loadWeaponFx(weapons: Iterable<WeaponId>): Promise<void> {
  const files = new Set<FxFile>();
  for (const w of weapons) for (const f of WEAPON_FX[w] ?? []) files.add(f);
  if (!files.size) return Promise.resolve();
  return loadArt().then((art) => loadFxFiles(art, [...files]));
}

async function doLoad(): Promise<ArtTextures> {
  const files = new Set<string>();
  for (const d of Object.values(STILLS) as StillDef[]) files.add(d.file);

  const sheets = new Map<string, Texture>();
  // docs/SPEC-asset-tiers.md §1.3: a picture that fails twice is left empty (a transparent stand-in as large as its frames).
  // A blank canvas, not a bare placeholder source: some views read the still's pixels (scene/burntIslands.ts).
  const orEmpty = (p: Promise<Texture>, file: string, table: FrameTable): Promise<Texture> =>
    p.catch(() => {
      const { width, height } = placeholderSheet(file, table).source;
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      return Texture.from(c);
    });
  const loadBackground = (file: string, table: FrameTable): Promise<Texture> => orEmpty(loadTexture(BACKGROUND_DIR, file, 'linear'), file, table);
  const stillRects = (file: string): FrameTable => ({ all: (Object.values(STILLS) as StillDef[]).filter((d) => d.file === file) });
  // v2.34.4 §5: the sky and its effects load together with the sprite sheets.
  const [background, skyFx] = await Promise.all([
    loadBackground(BACKGROUND_FILE, {}),
    loadBackground(SKY_FX_FILE, { clouds: SKY_CLOUDS }),
    ...[...files].map(async (file) => {
      sheets.set(file, await orEmpty(loadSheet(file), file, stillRects(file)));
    }),
  ]);
  sheets.set(FIRE_FILE, placeholderSheet(FIRE_FILE, FIRE_FRAMES));
  sheets.set(ARCANE_FILE, placeholderSheet(ARCANE_FILE, ARCANE_FRAMES));
  sheets.set(FROST_FILE, placeholderSheet(FROST_FILE, FROST_FRAMES));
  sheets.set(TELEPORT_FILE, placeholderSheet(TELEPORT_FILE, TELEPORT_FRAMES));
  sheets.set(TELE_STARWEAVER_FILE, placeholderSheet(TELE_STARWEAVER_FILE, TELE_STARWEAVER_FRAMES));
  sheets.set(CAST_FILE, placeholderSheet(CAST_FILE, CAST_FRAMES));
  sheets.set(HIT_RING_FILE, placeholderSheet(HIT_RING_FILE, HIT_RING_FRAMES));
  sheets.set(DEATH_SHARDS_FILE, placeholderSheet(DEATH_SHARDS_FILE, DEATH_SHARDS_FRAMES));
  sheets.set(SHIELD_FILE, placeholderSheet(SHIELD_FILE, SHIELD_FRAMES));
  sheets.set(FROST_COAT_FILE, placeholderSheet(FROST_COAT_FILE, FROST_COAT_FRAMES));
  sheets.set(MISS_FILE, placeholderSheet(MISS_FILE, MISS_FRAMES));
  sheets.set(VINE_FILE, placeholderSheet(VINE_FILE, VINE_FRAMES));
  for (const s of FX_RECOLORS) {
    sheets.set(teleRecolorFile(s), placeholderSheet(teleRecolorFile(s), TELEPORT_FRAMES));
    sheets.set(shieldRecolorFile(s), placeholderSheet(shieldRecolorFile(s), SHIELD_FRAMES));
  }

  const stills = {} as Record<StillName, Texture>;
  for (const [name, d] of Object.entries(STILLS) as [StillName, StillDef][]) {
    stills[name] = cut(sheets.get(d.file)!, d.x, d.y, d.w, d.h, d.anchor);
  }
  const fire = frameSets(sheets.get(FIRE_FILE)!, FIRE_FRAMES);
  const arcane = frameSets(sheets.get(ARCANE_FILE)!, ARCANE_FRAMES);
  const frost = frameSets(sheets.get(FROST_FILE)!, FROST_FRAMES);
  const teleport = frameSets(sheets.get(TELEPORT_FILE)!, TELEPORT_FRAMES);
  const teleStarweaver = frameSets(sheets.get(TELE_STARWEAVER_FILE)!, TELE_STARWEAVER_FRAMES);
  const cast = frameSets(sheets.get(CAST_FILE)!, CAST_FRAMES);
  const hitRing = frameSets(sheets.get(HIT_RING_FILE)!, HIT_RING_FRAMES).ring;
  const deathShards = frameSets(sheets.get(DEATH_SHARDS_FILE)!, DEATH_SHARDS_FRAMES).shard;
  const shield = frameSets(sheets.get(SHIELD_FILE)!, SHIELD_FRAMES);
  const frostCoat = frameSets(sheets.get(FROST_COAT_FILE)!, FROST_COAT_FRAMES);
  const miss = frameSets(sheets.get(MISS_FILE)!, MISS_FRAMES);
  const vine = frameSets(sheets.get(VINE_FILE)!, VINE_FRAMES);
  const teleRecolor = Object.fromEntries(FX_RECOLORS.map((s) => [s, frameSets(sheets.get(teleRecolorFile(s))!, TELEPORT_FRAMES)])) as ArtTextures['teleRecolor'];
  const shieldRecolor = Object.fromEntries(FX_RECOLORS.map((s) => [s, frameSets(sheets.get(shieldRecolorFile(s))!, SHIELD_FRAMES)])) as ArtTextures['shieldRecolor'];
  const centred = (r: SkyRect): Texture => cut(skyFx, r.x, r.y, r.w, r.h, { x: 0.5, y: 0.5 });
  loaded = { stills, fire, arcane, frost, teleport, teleStarweaver, teleRecolor, shieldRecolor, cast, hitRing, deathShards, shield, frostCoat, miss, vine, background, clouds: SKY_CLOUDS.map(centred) };
  fxCache = loadFxFiles(loaded, SHARED_FX);
  return loaded;
}

/** Public URL of a sprite file (for DOM `<img>` / CSS, e.g. lobby icons). */
export function spriteUrl(file: string): string {
  return url(SPRITE_DIR, file);
}

/** Public URL of a background file (for DOM / CSS, e.g. the lobby's picture). */
export function backgroundUrl(file: string): string {
  return url(BACKGROUND_DIR, file);
}

/**
 * Wait for the fonts (v2.22.2: Nunito, declared with @font-face in styles.css) so
 * Pixi `Text`, which draws to a canvas once and does not re-render when a font arrives, starts in
 * the right face. Each is one variable file, so loading one weight loads them all. index.html
 * preloads the files, so this mostly waits for the decode. Never rejects; returns false on failure.
 */
export async function loadFonts(): Promise<boolean> {
  if (typeof document === 'undefined' || !document.fonts) return false;
  try {
    const faces = await Promise.all(Object.values(FONTS).map((f) => document.fonts.load(`700 16px '${f.family}'`)));
    return faces.every((f) => f.length > 0);
  } catch {
    return false;
  }
}
