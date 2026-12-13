import { BitmapFont, BitmapText, Container, Text } from 'pixi.js';
import { COLORS, FONT_GAME, SIZES } from '../theme.js';

const easeOut = (t: number): number => 1 - (1 - t) ** 3;
const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/**
 * The motion of a damage number, `u` 0..1 through its life: it flies up fast and drifts to a stop, pops up from small
 * to a bit larger than normal and settles back without a pause, then fades and shrinks away together, slow at first.
 */
export function numberMotion(u: number, pop: number): { rise: number; scale: number; alpha: number } {
  const peak = 1 + pop;
  const scale = u < 0.12 ? 0.55 + (peak - 0.55) * easeOut(u / 0.12) : u < 0.4 ? peak + (1 - peak) * easeInOut((u - 0.12) / 0.28) : 1;
  const out = u < 0.5 ? 0 : ((u - 0.5) / 0.5) ** 1.6;
  return { rise: easeOut(u), scale: scale * (1 - 0.75 * out), alpha: 1 - out };
}

/**
 * docs/SPEC-frontend-perf.md §2.5: numbers ("123", "+12") are BitmapText, so a new number never rasterises text. Words
 * stay Text. Two fonts with the same metrics, drawn one over the other as a Text strokes then fills: the outline in its
 * own colour, and the fill baked white and tinted (tinting one stroked font would tint its outline too). Installed with
 * the first number (the web font is in by then).
 */
const NUMBER = /^\+?\d+$/;
const BAKE = 48;
const FONTS = ['floater-outline', 'floater-fill'] as const;
let fontsReady = false;
function installFonts(): void {
  fontsReady = true;
  const stroke = { color: COLORS.textStroke, width: (BAKE * 5) / 24, join: 'round' } as const;
  const base = { fontFamily: FONT_GAME, fontWeight: '700', fontSize: BAKE } as const;
  const opts = { chars: [['0', '9'], '+'], resolution: Math.min(window.devicePixelRatio || 1, 2) };
  BitmapFont.install({ name: FONTS[0], style: { ...base, fill: { color: 0xffffff, alpha: 0 }, stroke }, ...opts });
  BitmapFont.install({ name: FONTS[1], style: { ...base, fill: 0xffffff, stroke: { ...stroke, alpha: 0 } }, ...opts });
}

interface Floater {
  /** A Text (words), or a Container of the outline and the fill BitmapText (numbers). */
  t: Container;
  y0: number;
  life: number;
  maxLife: number;
  vy: number;
  pop: number;
  smooth: boolean;
}

export interface FloatOptions {
  color?: number;
  size?: number;
  life?: number;
  /** Rise speed, world units per second. */
  rise?: number;
  /** Start bigger and settle (ultimate numbers). */
  pop?: number;
  /** Damage numbers: the eased motion of `numberMotion` instead of straight lines. */
  smooth?: boolean;
}

/** Pooled floating labels: damage numbers, BLOCKED, MISS… */
export class FloatingText extends Container {
  private readonly items: Floater[] = [];
  private readonly words: Floater[] = [];
  private readonly numbers: Floater[] = [];
  private nextWord = 0;
  private nextNumber = 0;
  /** Multiplies every font size (keeps labels readable when the world is scaled down). */
  textScale = 1;

  constructor() {
    super();
    const add = (t: Container, pool: Floater[]) => {
      t.visible = false;
      this.addChild(t);
      const f = { t, life: 0, maxLife: 1, vy: 0, pop: 0, smooth: false, y0: 0 };
      pool.push(f);
      this.items.push(f);
    };
    for (let i = 0; i < SIZES.maxFloaters; i++) {
      const n = new Container();
      for (const fontFamily of FONTS) n.addChild(new BitmapText({ text: '', style: { fontFamily, fontSize: 24 }, anchor: 0.5 }));
      add(n, this.numbers);
      const t = new Text({
        text: '',
        style: {
          // Damage numbers, BLOCKED / MISS / KO…: bold Nunito (v2.22.2; monospace v2.17–v2.21.3).
          fontFamily: FONT_GAME,
          fontWeight: '700',
          fontSize: 24,
          fill: COLORS.text,
          stroke: { color: COLORS.textStroke, width: 5, join: 'round' },
        },
      });
      t.anchor.set(0.5);
      add(t, this.words);
    }
  }

  spawn(x: number, y: number, text: string, o: FloatOptions = {}): void {
    const isNumber = NUMBER.test(text);
    const pool = isNumber ? this.numbers : this.words;
    const f = pool[(isNumber ? this.nextNumber++ : this.nextWord++) % pool.length]!;
    const t = f.t;
    const color = o.color ?? COLORS.text;
    const fontSize = Math.round((o.size ?? 24) * this.textScale);
    if (t instanceof Text) {
      t.text = text;
      t.style.fontSize = fontSize;
      t.style.fill = color;
    } else {
      if (!fontsReady) installFonts();
      for (const b of t.children as BitmapText[]) {
        b.text = text;
        b.style.fontSize = fontSize;
      }
      t.children[1]!.tint = color;
    }
    t.position.set(x, y);
    t.alpha = 1;
    t.visible = true;
    f.maxLife = f.life = o.life ?? 600;
    f.vy = -(o.rise ?? 60);
    f.pop = o.pop ?? 0;
    f.smooth = o.smooth ?? false;
    f.y0 = y;
    t.scale.set(f.smooth ? numberMotion(0, f.pop).scale : 1 + f.pop);
  }

  update(dtMs: number): void {
    for (const f of this.items) {
      if (!f.t.visible) continue;
      f.life -= dtMs;
      if (f.life <= 0) {
        f.t.visible = false;
        continue;
      }
      const k = f.life / f.maxLife; // 1 → 0
      if (f.smooth) {
        const m = numberMotion(1 - k, f.pop);
        f.t.y = f.y0 - Math.abs(f.vy) * (f.maxLife / 1000) * 0.8 * m.rise;
        f.t.alpha = m.alpha;
        f.t.scale.set(m.scale);
        continue;
      }
      f.t.y += (f.vy * dtMs) / 1000;
      f.t.alpha = Math.min(1, k * 1.8);
      if (f.pop) f.t.scale.set(1 + f.pop * Math.max(0, (k - 0.6) / 0.4));
    }
  }

  clearAll(): void {
    for (const f of this.items) f.t.visible = false;
  }
}
