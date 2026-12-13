import { useEffect, useRef } from 'preact/hooks';
import { Store, useStore } from './store.js';
import { backgroundUrl } from '../assets/load.js';
import { SKY_CLOUDS, SKY_FX_FILE } from '../assets/manifest.js';

/**
 * v2.32.10 §1.1 the cloud veil: a full-screen layer of clouds over every page, used to cross into a match.
 * `veil.cover()` rolls the clouds in from the edges (resolves once the screen is fully hidden — switch pages then);
 * `veil.reveal()` drifts them apart again (PlayPage does it when the countdown starts; the match intro shows on top of
 * the clouds meanwhile). Covered for FALLBACK_MS with nobody revealing → it reveals itself.
 */
type VeilState = 'off' | 'cover' | 'covered' | 'reveal';

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const COVER_MS = () => (reducedMotion() ? 200 : 500);
const REVEAL_MS = () => (reducedMotion() ? 250 : 500);
/** longer than the server's READY_TIMEOUT_MS (the latest a countdown can start) */
const FALLBACK_MS = 6000; // v2.35.1: 5 s → 6 s, with READY_TIMEOUT_MS now 5.75 s

const state = new Store<VeilState>('off');
let covered: Promise<void> | null = null;
let fallback: ReturnType<typeof setTimeout> | undefined;
let revealWanted = false;
/** ms the clouds wait before rolling in (cover still completes at COVER_MS) — the lobby's rush is seen first */
let lead = 0;

/** The veil's state, for pages that look different over the clouds (the match intro). */
export const useVeil = () => useStore(state);

export const veil = {
  /** Roll the clouds in; resolves when the screen is fully covered (at once if it already is). `opts.lead`: ms the clouds
   *  hold back first (the cover still completes at COVER_MS). */
  cover(opts?: { lead?: number }): Promise<void> {
    if (covered && (state.get() === 'cover' || state.get() === 'covered')) return covered;
    revealWanted = false;
    lead = reducedMotion() ? 0 : Math.min(opts?.lead ?? 0, COVER_MS() - 200);
    state.set('cover');
    covered = new Promise((resolve) => {
      setTimeout(() => {
        state.set('covered');
        resolve();
        clearTimeout(fallback);
        fallback = setTimeout(() => veil.reveal(), FALLBACK_MS);
        if (revealWanted) veil.reveal();
      }, COVER_MS());
    });
    return covered;
  },
  /** Drift the clouds apart (no-op when not covered; waits for a cover still rolling in). */
  reveal(): void {
    const s = state.get();
    if (s === 'cover') {
      revealWanted = true;
      return;
    }
    if (s !== 'covered') return;
    clearTimeout(fallback);
    covered = null;
    state.set('reveal');
    setTimeout(() => {
      if (state.get() === 'reveal') state.set('off');
    }, REVEAL_MS());
  },
};

/** The clouds: the scene sky's big clouds (sky_fx.webp, SKY_CLOUDS 0–7), evenly round the screen, each with its own
 *  landing radius and width (vmax). They are drawn lying flat, so they are never rotated. */
const PUFFS = Array.from({ length: 12 }, (_, i) => {
  const a = (i / 12) * Math.PI * 2 + (i % 2 ? 0.16 : -0.12);
  const r = SKY_CLOUDS[i % 8]!;
  return {
    r,
    cos: Math.cos(a),
    sin: Math.sin(a) * 0.8,
    land: [6, 22, 14, 28][i % 4]!,
    size: [88, 74, 100, 80][i % 4]!,
    delay: (i % 4) * 30,
  };
});

/**
 * Transparent sheet pixels round each cloud's own picture. Each cloud is a small canvas of its own: its rect cut out of
 * sky_fx.webp once, at the sheet's size, and only moved, scaled and faded by the compositor after that. (It used to be
 * a box as wide as the screen showing the whole sheet as a background: the browser rasterized each of the 12 in tiles at
 * the animation's largest scale — up to 2.2 × 100 vmax — and re-rasterized them all as the clouds began to drift apart,
 * while the page under them was being built; tiles not ready in time were drawn empty: blank squares and clouds cut
 * along straight lines.)
 */
const PAD = 2;
let sheet: Promise<HTMLImageElement | null> | null = null;
/** sky_fx.webp decoded (the lobby has it already: tier 2); null when it cannot be (no clouds then, only the fog). */
function loadSheet(): Promise<HTMLImageElement | null> {
  sheet ??= new Promise((resolve) => {
    const img = new Image();
    img.src = backgroundUrl(SKY_FX_FILE);
    img.decode().then(
      () => resolve(img),
      () => {
        sheet = null; // the next mount tries again
        resolve(null);
      },
    );
  });
  return sheet;
}

/** One cloud: its rect of the sheet drawn once into a canvas of the sheet's size (plus PAD all round). */
function Puff({ p, style }: { p: (typeof PUFFS)[number]; style: Record<string, string | number> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    void loadSheet().then((img) => {
      const c = ref.current;
      // a CPU canvas (willReadFrequently): drawn once and handed to the compositor as it is; never a GPU context to lose
      const g = live && img && c ? c.getContext('2d', { willReadFrequently: true }) : null;
      g?.drawImage(img!, p.r.x, p.r.y, p.r.w, p.r.h, PAD, PAD, p.r.w, p.r.h);
    });
    return () => void (live = false);
  }, []);
  const w = p.r.w + 2 * PAD;
  const h = p.r.h + 2 * PAD;
  const vw = (p.size * w) / p.r.w; // the cloud itself stays p.size vmax wide
  return (
    <canvas
      ref={ref}
      width={w}
      height={h}
      class="absolute top-1/2 left-1/2 block will-change-[transform,opacity]"
      style={{ width: `${vw}vmax`, height: `${(vw * h) / w}vmax`, marginLeft: `${-vw / 2}vmax`, marginTop: `${(-vw * h) / w / 2}vmax`, ...style }}
    />
  );
}

export function CloudVeil() {
  const s = useStore(state);
  const on = s === 'cover' || s === 'covered';
  const rm = reducedMotion();
  const coverMs = COVER_MS();
  const revealMs = REVEAL_MS();
  return (
    <div id="cloudVeil" class={`fixed inset-0 z-[100] overflow-hidden ${on ? 'pointer-events-auto' : 'pointer-events-none'}`} aria-hidden="true">
      {/* the fog under the clouds: fills the gaps between them, so nothing shows through once covered */}
      <div
        class="absolute inset-0 bg-[radial-gradient(circle,#ffffff_0%,#eef4ff_50%,#c4d6f0_100%)]"
        style={{
          opacity: on ? 1 : 0,
          // in step with the clouds: the screen behind fades out over the whole roll-in, and back in over the whole drift-apart
          transition: s === 'off' ? 'none' : on ? `opacity ${coverMs - lead}ms ease-in-out ${lead}ms` : `opacity ${revealMs}ms ease-in-out`,
        }}
      />
      {rm
        ? null
        : PUFFS.map((p, i) => {
            const r = s === 'off' ? 85 : on ? p.land : 115;
            const k = s === 'off' ? 0.7 : on ? 1.6 : 2.2;
            return (
              <Puff
                key={i}
                p={p}
                style={{
                  transform: `translate(${p.cos * r}vmax, ${p.sin * r}vmax) scale(${k})`,
                  opacity: s === 'off' || s === 'reveal' ? 0 : 1,
                  transition:
                    s === 'off'
                      ? 'none'
                      : on
                        ? `transform ${coverMs - lead - p.delay}ms cubic-bezier(.2,.7,.3,1) ${lead + p.delay}ms, opacity ${(coverMs - lead - p.delay) * 0.5}ms linear ${lead + p.delay}ms`
                        : `transform ${revealMs}ms cubic-bezier(.5,0,.8,.4), opacity ${revealMs}ms ease-in`,
                }}
              />
            );
          })}
    </div>
  );
}
