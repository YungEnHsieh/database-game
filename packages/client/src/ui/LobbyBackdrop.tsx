import { useMemo } from 'preact/hooks';
import { backgroundUrl } from '../assets/load.js';
import { BACKGROUND_FILE, SKY_CLOUDS, SKY_FX_FILE } from '../assets/manifest.js';

/**
 * v2.32.11 the lobby's background, three layers (all `bg-cover` pinned to the top — a too-tall picture loses its bottom first — so the sky and the plaza line up):
 * 1. the far view — sky, floating islands, the academy (`lobby_sky.webp`, the owner's 大廳後v3, mirrored left–right), bobbing slowly;
 * 2. clouds drifting left to right like the scene's (scene/SkyFx.ts: same sheet, same depth rule — nearer = bigger,
 *    brighter, faster; mostly the top and bottom bands), as CSS animations;
 * 3. the plaza in front (`lobby_plaza.webp`, the owner's 大廳前v3, mirrored left–right, transparent above the ground), still.
 * Everything moves by `translate` only, on its own layer, so it costs no repaints.
 * `open`: out over the open sky instead (the dungeon's chapter map and 備戰室 — away from the academy): the match's painted
 * sky (`sky.jpg`, floating islands among the clouds) as the far view, the same drifting clouds, no plaza.
 */
const REF_H = 880;
const CLOUDS = 10;
const SHEET_W = 2048;
const SHEET_H = 388;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A tiny seeded random, so the clouds are the same on every visit (and between renders). */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export function LobbyBackdrop({ open = false }: { open?: boolean }) {
  const clouds = useMemo(() => {
    const r = rng(7);
    const calm = reducedMotion() ? 0.3 : 1;
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const u = Math.max(0.5, Math.min(1.8, vh / REF_H));
    return Array.from({ length: CLOUDS }, (_, i) => {
      const d = r(); // 0 far … 1 near
      const rect = SKY_CLOUDS[Math.floor(r() * SKY_CLOUDS.length)]!;
      const base = 0.4 + 0.8 * d * (0.85 + 0.3 * r());
      const w = rect.w * base * u; // px
      const speed = (6 + 22 * d) * u * calm; // px/s
      const band = r();
      const fy = band < 0.4 ? 0.02 + 0.3 * r() : band < 0.8 ? 0.62 + 0.36 * r() : 0.3 + 0.32 * r();
      const dur = (vw + w) / speed; // s for one crossing
      return { i, d, rect, w, fy, dur, delay: -r() * dur, alpha: 0.35 + 0.5 * d };
    }).sort((a, b) => a.d - b.d);
  }, []);

  return (
    <div id="shellBg" class="absolute inset-0 z-[1] overflow-hidden" aria-hidden="true">
      {/* 1. the far sky: a slow bob (scaled up a little so its edges never show) */}
      <div
        class="absolute inset-0 bg-cover bg-top will-change-[translate] motion-safe:animate-[lobby-sky-float_16s_ease-in-out_infinite_alternate]"
        style={{ backgroundImage: `url('${backgroundUrl(open ? BACKGROUND_FILE : 'lobby_sky.webp')}')`, scale: '1.04' }}
      />
      {/* 2. the drifting clouds */}
      {clouds.map((c) => (
        <div
          key={c.i}
          class="absolute left-0 bg-no-repeat will-change-[translate]"
          style={{
            top: `${c.fy * 100}%`,
            width: `${c.w}px`,
            aspectRatio: `${c.rect.w} / ${c.rect.h}`,
            marginTop: `${(-c.w * c.rect.h) / c.rect.w / 2}px`,
            opacity: c.alpha,
            backgroundImage: `url('${backgroundUrl(SKY_FX_FILE)}')`,
            backgroundSize: `${(SHEET_W / c.rect.w) * 100}% auto`,
            backgroundPosition: `${(c.rect.x / (SHEET_W - c.rect.w)) * 100}% ${(c.rect.y / Math.max(1, SHEET_H - c.rect.h)) * 100}%`,
            animation: `lobby-cloud ${c.dur.toFixed(1)}s linear ${c.delay.toFixed(1)}s infinite`,
          }}
        />
      ))}
      {/* 3. the plaza in front */}
      {open ? null : <div class="absolute inset-0 bg-cover bg-top" style={{ backgroundImage: `url('${backgroundUrl('lobby_plaza.webp')}')` }} />}
    </div>
  );
}
