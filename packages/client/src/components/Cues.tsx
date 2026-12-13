import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import type { GameClient } from '../client.js';
import { toStage } from '../ui/FitStage.js';

/**
 * The scene cues (docs/SPEC-tutorial-split.md §1.5, moved here from the tutorial): framed name plates and paper labels
 * that follow the islands, plus the big headline in the middle (docs/SPEC-tutorial-headline.md). Used by /tutorial and
 * by a newcomer's first real matches (docs/SPEC-tutorial-headline.md §5).
 */

export type Pt = { x: number; y: number };
export type Box = { x0: number; y0: number; x1: number; y1: number };
/** docs/SPEC-tutorial-split.md §1.5: a cue's colour — the island kinds' own (enemy red, self green, shield, rage) or a warning. */
export type Tone = 'enemy' | 'self' | 'shield' | 'rage' | 'warn';
const CUE_BORDER: Record<Tone, string> = { enemy: 'border-enemy', self: 'border-self', shield: 'border-shield', rage: 'border-rage', warn: 'border-amber' };
/** the word's colour (on paper: .theme-paper makes the accents deep enough to read) */
const CUE_TEXT: Record<Tone, string> = { enemy: 'text-enemy', self: 'text-self', shield: 'text-shield', rage: 'text-rage', warn: 'text-amber' };

/**
 * docs/SPEC-tutorial-headline.md §18: every label is the same light parchment tag — #F8F0DF, a thin warm-brown rim
 * (#B5A184, 1.5 px) and cut corners, a soft shadow; only the word keeps its tone's colour. Pointers are the same paper
 * with the same rim.
 */
export const TAG_FILL = '#F8F0DF';
export const TAG_RIM = '#B5A184';
/** a cut-corner (chamfer) outline for clip-path, `c` px off each corner */
export const chamfer = (c: number) =>
  `polygon(${c}px 0, calc(100% - ${c}px) 0, 100% ${c}px, 100% calc(100% - ${c}px), calc(100% - ${c}px) 100%, ${c}px 100%, 0 calc(100% - ${c}px), 0 ${c}px)`;
/** The tag's paper (rim, then fill 1.5 px in), under its content: clip-path would cut a box-shadow, so the shadow is a drop-shadow filter on this layer only. */
export function TagPaper({ cut = 5 }: { cut?: number }) {
  return (
    <span aria-hidden="true" class="absolute inset-0 drop-shadow-[0_2px_5px_rgba(62,45,28,0.18)]">
      <span class="absolute inset-0" style={{ background: TAG_RIM, clipPath: chamfer(cut) }} />
      <span class="absolute inset-[1.5px]" style={{ background: TAG_FILL, clipPath: chamfer(cut - 0.6) }} />
    </span>
  );
}
/** One parchment tag (a label on the scene, or a line of help in a newcomer's match). `wrap`: a sentence that may break. */
export function PaperTag({ children, tone, wrap = false, class: cls, id }: { children: ComponentChildren; tone?: Tone; wrap?: boolean; class?: string; id?: string }) {
  return (
    <span id={id} class={cn('theme-paper relative inline-block', wrap ? 'max-w-full' : 'whitespace-nowrap')}>
      <TagPaper />
      <span class={cn('relative block px-[11px] py-[6px] font-game text-[15px] leading-tight font-bold phone:px-2.5 phone:py-[5px] phone:text-[13px]', tone ? CUE_TEXT[tone] : 'text-fg', wrap && 'text-center', cls)}>{children}</span>
    </span>
  );
}
/** The tag's pointer, up (under a plate) or right (beside a bar): paper with the rim on its two slanted sides; it overlaps the tag by its rim so the seam does not show. */
function Pointer({ dir }: { dir: 'up' | 'down' | 'left' | 'right' }) {
  if (dir === 'down')
    return (
      <svg class="relative z-10 -mt-[1.5px] block" width="18" height="11" viewBox="0 0 18 11" aria-hidden="true">
        <polygon points="0,0 9,10 18,0" fill={TAG_FILL} />
        <polyline points="0.5,0.5 9,10 17.5,0.5" fill="none" stroke={TAG_RIM} stroke-width="1.5" stroke-linejoin="round" />
      </svg>
    );
  if (dir === 'left')
    return (
      <svg class="relative z-10 -mr-[1.5px] block" width="11" height="16" viewBox="0 0 11 16" aria-hidden="true">
        <polygon points="11,0 1,8 11,16" fill={TAG_FILL} />
        <polyline points="10.5,0.5 1,8 10.5,15.5" fill="none" stroke={TAG_RIM} stroke-width="1.5" stroke-linejoin="round" />
      </svg>
    );
  return dir === 'up' ? (
    <svg class="relative z-10 -mb-[1.5px] block" width="18" height="11" viewBox="0 0 18 11" aria-hidden="true">
      <polygon points="0,11 9,1 18,11" fill={TAG_FILL} />
      <polyline points="0.5,10.5 9,1 17.5,10.5" fill="none" stroke={TAG_RIM} stroke-width="1.5" stroke-linejoin="round" />
    </svg>
  ) : (
    <svg class="relative z-10 -ml-[1.5px] block" width="11" height="16" viewBox="0 0 11 16" aria-hidden="true">
      <polygon points="0,0 10,8 0,16" fill={TAG_FILL} />
      <polyline points="0.5,0.5 10,8 0.5,15.5" fill="none" stroke={TAG_RIM} stroke-width="1.5" stroke-linejoin="round" />
    </svg>
  );
}
/**
 * docs/SPEC-tutorial-headline.md §22: the pointer stretched from the label's right edge at (−dx, −dy) to (0, 0) — one long
 * paper triangle with the rim on its two slanted sides (like Pointer, no shaft); its base overlaps the label by the rim.
 */
function LeadArrow({ dx, dy }: { dx: number; dy: number }) {
  // its base overlaps the label by the rim (on the label's right edge, or its left one when mirrored: dx < 0)
  const x0 = -dx - Math.sign(dx || 1) * 1.5;
  const y0 = -dy;
  return (
    <svg class="absolute top-0 left-0 z-10 overflow-visible" width="1" height="1" aria-hidden="true">
      <polygon points={`${x0},${y0 - 8} 0,0 ${x0},${y0 + 8}`} fill={TAG_FILL} />
      <polyline points={`${x0},${y0 - 7.5} 0,0 ${x0},${y0 + 7.5}`} fill="none" stroke={TAG_RIM} stroke-width="1.5" stroke-linejoin="round" />
    </svg>
  );
}
export interface Cue {
  id: string;
  tone: Tone;
  /** the island whose plate it is about (the send cue takes that plate's label) */
  isl?: number;
  frame?: Box;
  at?: Pt;
  text?: string;
  /** the label left of `at`, its tip pointing right (a bar: the label must not cover the name above it) */
  side?: boolean;
  /** with `side`: the label sits this far up-left of `at`, a long arrow from it to `at` (docs/SPEC-tutorial-headline.md §8: the hp bar's label, clear of the resonance label just under it) */
  lead?: { dx: number; dy: number };
  /** §26: the label goes over its plate instead (`at` is then the plate's top middle, the tip pointing down) — it would sit under the title */
  flip?: boolean;
  /** §28: a side label's spot on the bar's other side (right of it, the tip pointing left), taken when the title is in the way */
  alt?: Pt;
  /** §28: the side label is drawn on the right (set by keepClear) */
  mirror?: boolean;
  /** docs/SPEC-tutorial-phone-fit.md §1: a label over / under a plate pushed this many px sideways to stay on screen (its pointer stays on the plate; set by fit) */
  shift?: number;
  /** docs/SPEC-first-match-teaches.md §1.6: fades in (180 ms; reduced motion: at once) when it appears — a new `id` is a new cue */
  appear?: boolean;
}
/** docs/SPEC-tutorial-phone-fit.md §1: the tag pushed sideways (its pointer stays put) */
const Shifted = ({ by, children }: { by?: number; children: ComponentChildren }) => (by ? <span style={{ transform: `translateX(${by}px)` }}>{children}</span> : <>{children}</>);

/**
 * docs/SPEC-tutorial-split.md §1.5: the cues drawn where the player is looking (the islands, their name plates, the
 * wizards) instead of a line of text up top: a frame that pulses round the plate to type, and a short label that bobs
 * over the spot it is about. Positions are window px from the scene (`GameScene.plateBox` / `anchor`), followed every
 * frame; on the desktop they are turned into stage px (docs/SPEC-small-window-fit.md §1.4), on a phone they stay window
 * px. Nothing here takes clicks; reduced motion keeps them still.
 */
export function CueLayer({ cues }: { cues: Cue[] }) {
  return (
    <>
      {cues.map((c) => (
        <div key={c.id} data-cue={c.id} class={cn('tutorialCue', c.appear && 'motion-safe:animate-[cue-fade_180ms_ease-out_both]')}>
          {c.frame ? (
            <div
              class={cn('pointer-events-none fixed z-30 rounded-lg border-[3px] shadow-[0_0_10px_rgb(0_0_0/0.45)] motion-safe:animate-[cue-pulse_0.9s_ease-in-out_infinite]', CUE_BORDER[c.tone])}
              style={{ left: `${c.frame.x0 - 7}px`, top: `${c.frame.y0 - 6}px`, width: `${c.frame.x1 - c.frame.x0 + 14}px`, height: `${c.frame.y1 - c.frame.y0 + 12}px` }}
            />
          ) : null}
          {c.at && c.text && c.side && c.lead ? (
            <div class="pointer-events-none fixed z-30 size-0" style={{ left: `${c.at.x}px`, top: `${c.at.y}px` }}>
              <div class="relative motion-safe:animate-[cue-nudge_0.7s_ease-in-out_infinite_alternate]">
                <span class={cn('absolute -translate-y-1/2', !c.mirror && '-translate-x-full')} style={{ left: `${-c.lead.dx}px`, top: `${-c.lead.dy}px` }}>
                  <PaperTag tone={c.tone}>{c.text}</PaperTag>
                </span>
                <LeadArrow dx={c.lead.dx} dy={c.lead.dy} />
              </div>
            </div>
          ) : c.at && c.text && c.side && c.mirror ? (
            <div class="pointer-events-none fixed z-30 -translate-y-1/2" style={{ left: `${c.at.x}px`, top: `${c.at.y}px` }}>
              <div class="flex items-center motion-safe:animate-[cue-nudge_0.7s_ease-in-out_infinite_alternate-reverse]">
                <Pointer dir="left" />
                <PaperTag tone={c.tone}>{c.text}</PaperTag>
              </div>
            </div>
          ) : c.at && c.text && c.side ? (
            <div class="pointer-events-none fixed z-30 -translate-x-full -translate-y-1/2" style={{ left: `${c.at.x}px`, top: `${c.at.y}px` }}>
              <div class="flex items-center motion-safe:animate-[cue-nudge_0.7s_ease-in-out_infinite_alternate]">
                <PaperTag tone={c.tone}>{c.text}</PaperTag>
                <Pointer dir="right" />
              </div>
            </div>
          ) : c.at && c.text && c.flip ? (
            <div class="pointer-events-none fixed z-30 -translate-x-1/2 -translate-y-full" style={{ left: `${c.at.x}px`, top: `${c.at.y}px` }}>
              <div class="flex flex-col items-center motion-safe:animate-[cue-bob_0.7s_ease-in-out_infinite_alternate]">
                <Shifted by={c.shift}>
                  <PaperTag tone={c.tone}>{c.text}</PaperTag>
                </Shifted>
                <Pointer dir="down" />
              </div>
            </div>
          ) : c.at && c.text ? (
            <div class="pointer-events-none fixed z-30 -translate-x-1/2" style={{ left: `${c.at.x}px`, top: `${c.at.y}px` }}>
              <div class="flex flex-col items-center motion-safe:animate-[cue-bob_0.7s_ease-in-out_infinite_alternate]">
                <Pointer dir="up" />
                <Shifted by={c.shift}>
                  <PaperTag tone={c.tone}>{c.text}</PaperTag>
                </Shifted>
              </div>
            </div>
          ) : null}
        </div>
      ))}
    </>
  );
}

/** Window px from the scene → px for a `fixed` cue: the desktop's are on the scaled stage (toStage), a phone's stay window px. */
export function cueGeometry(client: GameClient, phone: boolean) {
  const at = phone ? (q: Pt) => ({ x: Math.round(q.x), y: Math.round(q.y) }) : (q: Pt) => { const p = toStage(q); return { x: Math.round(p.x), y: Math.round(p.y) }; };
  const box = (id: number): Box | undefined => {
    const b = client.scene.plateBox(id);
    if (!b) return undefined;
    const p = at({ x: b.x0, y: b.y0 });
    const q = at({ x: b.x1, y: b.y1 });
    return { x0: p.x, y0: p.y, x1: q.x, y1: q.y };
  };
  /** §1.5: a label sits under the plate it is about, its tip pointing up at the name (never at a wizard's name) */
  const under = (b: Box | undefined): Pt | undefined => (b ? { x: Math.round((b.x0 + b.x1) / 2), y: b.y1 + 8 } : undefined);
  /** §26: the middle title's box (its lines), in the cues' px; undefined while there is none */
  const titleBox = (): Box | undefined => {
    const el = document.querySelector('[data-title-box]');
    if (!el) return undefined;
    const r = el.getBoundingClientRect();
    if (!r.width) return undefined;
    const p = at({ x: r.left, y: r.top });
    const q = at({ x: r.right, y: r.bottom });
    return { x0: p.x, y0: p.y, x1: q.x, y1: q.y };
  };
  /**
   * §26: a label under a plate that would run into the middle title goes over its plate instead (the plate's top
   * middle, tip down). Its size is the text's width in the tag's font plus padding, and the pointer and paddings in height.
   */
  const keepClear = (cues: Cue[]): Cue[] => {
    const tb = titleBox();
    if (!tb) return cues;
    // §28: the bar labels (left of my bars) move together to the bars' right side when any of them is in the title's way
    const sides = cues.filter((c) => c.side && c.at && c.text && c.alt);
    const sideHit = sides.some((c) => {
      const w = textWidth(c.text!, phone) + 26;
      const x1 = c.at!.x - (c.lead ? c.lead.dx : 11);
      const y = c.at!.y - (c.lead ? c.lead.dy : 0);
      return x1 > tb.x0 - 4 && x1 - w < tb.x1 + 4 && y + 16 > tb.y0 - 4 && y - 16 < tb.y1 + 4;
    });
    if (sideHit) mirrorSides(sides);
    for (const c of cues) {
      if (!c.at || !c.text || c.side || c.isl === undefined) continue;
      const w = textWidth(c.text, phone) + 26;
      const h = (phone ? 36 : 40);
      const hit = c.at.x + w / 2 > tb.x0 - 4 && c.at.x - w / 2 < tb.x1 + 4 && c.at.y + h > tb.y0 - 4 && c.at.y < tb.y1 + 4;
      const b = hit ? box(c.isl) : undefined;
      if (b) {
        c.at = { x: Math.round((b.x0 + b.x1) / 2), y: b.y0 - 8 };
        c.flip = true;
      }
    }
    return cues;
  };
  /**
   * docs/SPEC-tutorial-phone-fit.md §1 (a phone only; the desktop's cues are as before): every label kept on screen — the
   * bar labels move to the bars' right side when one would run off the left edge, a label under a plate that would reach
   * the on-screen keyboard goes over its plate, and a label still past the left or right edge is pushed in (its pointer
   * stays on the plate). Run after keepClear.
   */
  const fit = (cues: Cue[]): Cue[] => {
    if (!phone) return cues;
    const W = window.innerWidth;
    const kb = document.getElementById('phoneKeyboard')?.getBoundingClientRect();
    const floor = kb && kb.height ? kb.top : window.innerHeight;
    const sides = cues.filter((c) => c.side && c.at && c.text && c.alt && !c.mirror);
    if (sides.some((c) => c.at!.x - (c.lead ? c.lead.dx : 11) - (textWidth(c.text!, true) + 26) < EDGE)) mirrorSides(sides);
    for (const c of cues) {
      if (!c.at || !c.text || c.side) continue;
      const w = textWidth(c.text, true) + 26;
      if (!c.flip && c.isl !== undefined && c.at.y + 36 > floor - 4) {
        const b = box(c.isl);
        if (b) {
          c.at = { x: Math.round((b.x0 + b.x1) / 2), y: b.y0 - 8 };
          c.flip = true;
        }
      }
      const l = c.at.x - w / 2;
      const r = c.at.x + w / 2;
      const want = l < EDGE ? EDGE - l : r > W - EDGE ? W - EDGE - r : 0;
      // no further than keeps the pointer (18 px wide) on the tag
      const max = Math.max(0, w / 2 - 16);
      const s = Math.round(Math.max(-max, Math.min(max, want)));
      if (s) c.shift = s;
    }
    return cues;
  };
  return { at, box, under, keepClear, fit };
}

/** docs/SPEC-tutorial-phone-fit.md §1: a phone label's least gap to the screen's left / right edge */
const EDGE = 8;
/** §28: the bar labels to their spots on the bars' right side (the lead's arrow mirrored) */
function mirrorSides(sides: Cue[]) {
  for (const c of sides) {
    c.at = c.alt;
    c.mirror = true;
    if (c.lead) c.lead = { dx: -c.lead.dx, dy: c.lead.dy };
  }
}

let measureCtx: CanvasRenderingContext2D | null = null;
/** A label's text width in its font (Nunito 700, 15 px; a phone's 13 px). */
function textWidth(text: string, phone: boolean): number {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * (phone ? 13 : 15);
  measureCtx.font = `700 ${phone ? 13 : 15}px Nunito, 'Noto Sans TC', 'Microsoft JhengHei', 'PingFang TC', sans-serif`;
  return measureCtx.measureText(text).width;
}

/**
 * docs/SPEC-tutorial-headline.md: the big line in the middle (`n` restarts its fade); takes no clicks. §19: Nunito 800,
 * its tone's colour with a thin cream rim (#FFF1D5) and a faint shadow, no plate; see-through (60%) and drawn over the
 * scene's labels, so neither hides the other; it fades in (220 ms). `stay`: the tutorial's title for the stage on screen;
 * otherwise a moment's flash (a newcomer's match).
 */
export function Headline({ text, tone, n, stay = false, sub, id = 'cueHeadline' }: { text: string; tone: Tone; n: number | string; stay?: boolean; sub?: ComponentChildren; id?: string }) {
  return (
    <div
      key={n}
      id={id}
      class={cn(
        // the stroke is painted under the fill (paint-order), so half of it — 1.5 px — shows outside the letters
        'pointer-events-none fixed inset-x-0 top-[45%] z-[35] phone:top-[40%] text-center font-game text-[34px] leading-tight font-extrabold opacity-60 [paint-order:stroke_fill] [-webkit-text-stroke:3px_#FFF1D5] [text-shadow:0_2px_4px_rgba(45,35,25,0.25)] phone:text-[24px] phone:[-webkit-text-stroke:2.5px_#FFF1D5]',
        stay ? 'motion-safe:animate-[cue-fade_220ms_ease-out_both]' : 'motion-safe:animate-[cue-banner_1400ms_ease-out_both]',
        CUE_TEXT[tone],
      )}
    >
      {/* §26: the title's lines in one box the labels measure (to keep clear of it) */}
      <span data-title-box class="inline-block max-w-full">
      {text}
      {/* §13: a subtitle under the title (how to do it), smaller, in the page's ink with the same cream rim; its key words in their colours */}
      {sub ? <div class="mt-1 text-[20px] leading-snug font-bold text-[#3b2f22] phone:mx-3 phone:text-[15px] phone:[-webkit-text-stroke:2px_#FFF1D5]">{sub}</div> : null}
      </span>
    </div>
  );
}

/**
 * docs/SPEC-tutorial-split.md §1.12: the captions mark their key words — `{e:…}` enemy, `{s:…}` empty island, `{h:…}` shield,
 * `{r:…}` resonance, `{k:…}` a key — drawn bold in that colour; the rest is plain text. docs/SPEC-weapon-card.md: `{w:…}` the weapon's
 * colour (the `--wc` an enclosing element sets).
 */
const RICH: Record<string, string> = { e: 'text-enemy', s: 'text-self', h: 'text-shield', r: 'text-rage', k: 'text-amber', w: 'text-(color:--wc)' };
export function rich(text: string) {
  const out: (string | preact.JSX.Element)[] = [];
  const re = /\{([eshrkw]):([^}]*)\}/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(<b key={m.index} class={cn('font-bold', RICH[m[1]!])}>{m[2]}</b>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
