import { cn } from 'cn';
import { GRIMOIRE_FULL, grimoireMax, grimoirePercent, type DungeonAward, type GrimoireBook, type GrimoireCount } from '@typewizard/shared';
import { BAR_FRAME, BOOK_ART, artBox, barMoved, bookIndex, letterPage, percentTenths, type BookView } from '../dungeon/grimoire.js';
import { i18n, type Dict } from '../i18n/index.js';

/**
 * docs/SPEC-pve-grimoire.md §4: the grimoire's pieces — the map's key, the result card's block, the book's spread. None of
 * them uses a hook (the texts come in as `t`), so a test can read the tree each returns. Proficiency only: no count of
 * times typed is ever shown (§3).
 *
 * docs/SPEC-pve-open-entry-art.md §3: their art and effects — the open book under the spread (desktop; a phone keeps the
 * paper column), the framed bar and its starlight fill, the closed-book icon, the wax-seal star, sparkles. All of it is
 * classes (styles.css `grim-*`, the `grim-*` keyframes under `motion-safe:`), so there is still no hook here: an effect
 * plays when its element is mounted, and what must know a value changed asks dungeon/grimoire.ts `barMoved`.
 */

/** A number with the language's thousands separators (6,977). */
const num = (n: number) => n.toLocaleString(i18n.intl);

/** The closed violet book (sprites/grimoire_icon.webp) on the map's key and the card's block. */
export function BookGlyph({ size = 20 }: { size?: number }) {
  return <span aria-hidden="true" class="block flex-none grim-icon" style={{ width: `${size}px`, height: `${size}px` }} />;
}

/** The wax-seal star (sprites/grimoire_star.webp) standing for "full"; `class` sizes it and may animate it. No text of its own. */
function Seal({ class: c }: { class?: string }) {
  return <span aria-hidden="true" class={cn('block flex-none grim-seal', c)} />;
}

/**
 * Three sparkles at a bar's end, once (reduced motion: none — they rest invisible). The box is the bar's track and
 * `--grim-w` the fill's width; `ride`: on the result card they follow the gained part as it grows from `--grim-from`.
 */
function Sparks({ style, class: c, ride = false }: { style: Record<string, string>; class?: string; ride?: boolean }) {
  const one = 'absolute grim-spark opacity-0';
  return (
    <b aria-hidden="true" class={cn('pointer-events-none absolute z-10 block', c)} style={style}>
      <b class={cn('absolute top-1/2 left-[var(--grim-w)] block size-0', ride && 'motion-safe:animate-[grim-slide_800ms_ease-out_400ms_both]')}>
        <span class={cn(one, '-top-[15px] -left-[11px] size-[22px] [--dx:8px] [--dy:-14px]', ride ? 'motion-safe:animate-[grim-twinkle_900ms_ease-out_500ms_both]' : 'motion-safe:animate-[grim-twinkle_900ms_ease-out_both]')} />
        <span class={cn(one, '-top-[3px] -left-[2px] size-[14px] [--dx:12px] [--dy:9px]', ride ? 'motion-safe:animate-[grim-twinkle_900ms_ease-out_850ms_both]' : 'motion-safe:animate-[grim-twinkle_900ms_ease-out_250ms_both]')} />
        <span class={cn(one, '-top-[17px] -left-[20px] size-[16px] [--dx:-9px] [--dy:-10px]', ride ? 'motion-safe:animate-[grim-twinkle_900ms_ease-out_1200ms_both]' : 'motion-safe:animate-[grim-twinkle_900ms_ease-out_550ms_both]')} />
      </b>
    </b>
  );
}

/** The gold frame's hole (sprites/grimoire_bar_frame.webp), where a framed bar's track lies. */
const HOLE = artBox(BAR_FRAME.hole, BAR_FRAME);

/**
 * A bar: `part` of `whole` filled (its fill's width, a share of the track; the starlight picture shows through it,
 * clipped — styles.css grim-fill; `fill` is the colour under it). `frame`: the big bar in its gold frame, a band of
 * light crossing the fill; without, the small bar (the fill only: the frame cannot be read that small). `spark`: a name
 * for this bar — its end sparkles when it is drawn at another value than before (barMoved).
 */
function bar(part: number, whole: number, track: string, fill: string, h: string, id?: string, { frame = false, spark }: { frame?: boolean; spark?: string } = {}) {
  const w = `${whole > 0 ? (part * 100) / whole : 0}%`;
  const moved = spark !== undefined && barMoved(spark, part);
  if (frame) {
    return (
      <span id={id} class="relative block aspect-[512/63] w-full flex-none">
        <span class={cn('grim-box grim-track rounded-full', track)} style={HOLE}>
          <i class={cn('relative block h-full rounded-full grim-fill grim-sheen motion-safe:transition-[width] motion-safe:duration-[250ms]', fill)} style={{ width: w }} />
        </span>
        <span class="pointer-events-none absolute inset-0 grim-frame" />
        {moved ? Sparks({ class: 'grim-box', style: { ...HOLE, '--grim-w': w } }) : null}
      </span>
    );
  }
  const small = (
    <span id={id} class={cn('block w-full flex-none overflow-hidden rounded-full grim-track', h, track)}>
      <i class={cn('block h-full grim-fill motion-safe:transition-[width] motion-safe:duration-[250ms]', fill)} style={{ width: w }} />
    </span>
  );
  if (spark === undefined) return small;
  return (
    <span class="relative block w-full flex-none">
      {small}
      {moved ? Sparks({ class: 'inset-0', style: { '--grim-w': w } }) : null}
    </span>
  );
}

/** §4 入口: the chapter map's gold key 「魔導書 39.9%」 (one decimal, rounded down: a run moves it) with a thin bar under it (left of the coins), opening the book. */
export function GrimoireKey({ count, t, onOpen }: { count: GrimoireCount; t: Dict; onOpen: () => void }) {
  const max = grimoireMax(count.total);
  return (
    <button id="grimoireKey" type="button" class="btn-gold2 flex-none text-[16px] tracking-normal tabular-nums [--btn-h:38px] phone:[--btn-h:44px]" onClick={onOpen}>
      <span class="flex flex-col gap-[3px]">
        <span class="flex items-center gap-2">
          <BookGlyph size={24} />
          {t.grimoire.name}
          <span id="grimoireKeyPercent">{`${percentTenths(count.points, max)}%`}</span>
        </span>
        {bar(count.points, max, 'bg-[rgb(58_36_8/0.55)]', 'bg-[#3a2408]', 'h-[5px]', 'grimoireKeyBar', { spark: 'key' })}
      </span>
    </button>
  );
}

/**
 * §4 結算卡: the grimoire's block (only when the run's award has `grimoire`) — 「魔導書熟練度 +gained　39.9%」 (the book after
 * the run, one decimal, rounded down), a bar whose part from before the run is dark gold and whose part this run grew is
 * bright, then 「新字 fresh 個　練滿 filled 個」 (zeros too).
 */
export function GrimoireBlock({ g, t }: { g: NonNullable<DungeonAward['grimoire']>; t: Dict }) {
  const max = grimoireMax(g.total);
  const before = Math.max(0, g.points - g.gained);
  const w = (p: number) => `${max > 0 ? (p * 100) / max : 0}%`;
  return (
    <div id="runGrimoire" class="flex w-full flex-col gap-1.5 text-[15px]">
      <div class="flex flex-wrap items-center justify-center gap-x-2">
        <BookGlyph size={28} />
        {t.grimoire.gain}
        <b id="runGrimoireGained" class="text-amber tabular-nums">{`+${num(g.gained)}`}</b>
        <span id="runGrimoirePercent" class="text-muted tabular-nums">{`${percentTenths(g.points, max)}%`}</span>
      </div>
      {/* docs/SPEC-pve-open-entry-art.md §3: the framed bar (medium); the gained part grows from the old value, sparkles riding its end */}
      <span id="runGrimoireBar" class="relative mx-auto block aspect-[512/63] w-[min(300px,100%)]">
        <span class="grim-box grim-track rounded-full bg-[#150d26]" style={{ ...HOLE, '--grim-from': w(before) }}>
          <i id="runGrimoireNew" class="absolute inset-y-0 left-0 rounded-full bg-amber grim-fill grim-sheen motion-safe:animate-[grim-grow_800ms_ease-out_400ms_both]" style={{ width: w(g.points) }} />
          <i id="runGrimoireOld" class="absolute inset-y-0 left-0 rounded-full bg-gold-deep grim-fill brightness-[0.78]" style={{ width: w(before) }} />
        </span>
        <span class="pointer-events-none absolute inset-0 grim-frame" />
        {g.gained > 0 ? Sparks({ class: 'grim-box', style: { ...HOLE, '--grim-w': w(g.points), '--grim-from': w(before) }, ride: true }) : null}
      </span>
      <div class="flex flex-wrap items-center justify-center gap-x-4 text-[13px] text-muted tabular-nums">
        <span id="runGrimoireFresh">{t.grimoire.fresh(num(g.fresh))}</span>
        <span class="flex items-center gap-1.5">
          <span id="runGrimoireFilled">{t.grimoire.filled(num(g.filled))}</span>
          {/* words were filled this run: the seal stamps down beside their number, after the bar has grown */}
          {g.filled > 0 ? <Seal class="size-[22px] motion-safe:animate-[grim-stamp_450ms_ease-out_1300ms_both]" /> : null}
        </span>
      </div>
    </div>
  );
}

/**
 * §4 書: the spread. Left, the book's proficiency — the big percent (one decimal, rounded down) and `points／max`, a thick bar,
 * the words met and full; a cell per first letter the book has words under (its percent, a thin bar; the letter shown
 * inverted; ★ once every word of it is full); the line saying how proficiency comes in. Right, the letter `view` shows —
 * its percent, words met and full, then its words held, alphabetical, each with one bar of proficiency ÷ GRIMOIRE_FULL
 * (gold when full), GRIMOIRE_PER_PAGE to a page in 3 columns × 14 rows filled column by column (phone: 2 × 21), ← → between
 * its pages; none held, a line saying so. Phone: the index above the letter. `onClose`: a ✕ in the corner (the book over the map).
 *
 * docs/SPEC-pve-open-entry-art.md §3: on the desktop the spread is the open book's picture at its own proportions
 * (BOOK_WIDTH wide), each section laid on its page's paper (BOOK_ART `safe`) and scrolling inside it if its content is
 * ever taller — the book is never stretched. A full letter or word wears the wax seal; `fresh`: the words filled since
 * the book was last read, whose seals flash once. A new letter or page fades in (the list is keyed by them).
 */
export function BookSpread({
  book,
  view,
  t,
  onPick,
  onFlip,
  onClose,
  fresh,
}: {
  book: GrimoireBook;
  view: BookView;
  t: Dict;
  onPick: (letter: string) => void;
  onFlip: (step: -1 | 1) => void;
  onClose?: () => void;
  fresh?: ReadonlySet<string>;
}) {
  const ix = bookIndex(book);
  const lp = letterPage(book, view);
  return (
    <div
      id="grimoireBook"
      class="panel theme-paper relative grid w-[min(1120px,calc(100%-48px))] grid-cols-[minmax(0,5fr)_minmax(0,7fr)] text-left font-game motion-safe:animate-[grim-open_250ms_ease-out] nophone:w-[min(1240px,calc(100%-48px))] nophone:flex-none nophone:grim-book phone:max-h-none phone:w-full phone:self-start phone:grid-cols-1 phone:overflow-visible phone:px-4"
    >
      {/* docs/SPEC-pve-run-polish.md §4: the book lies over the chapter map; its own way to close it, in its top right corner */}
      {onClose ? (
        <button
          id="grimoireClose"
          type="button"
          title={t.grimoire.close}
          aria-label={t.grimoire.close}
          class="tap-bare absolute top-3 right-4 z-10 rounded-xs border-0 bg-transparent px-1.5 py-0.5 text-[22px] leading-none font-bold text-fg nophone:-top-2 nophone:-right-3 nophone:flex nophone:size-11 nophone:items-center nophone:justify-center nophone:rounded-full nophone:border-2 nophone:border-solid nophone:border-[#e2b354] nophone:bg-[#4a2570] nophone:p-0 nophone:text-[20px] nophone:text-[#fbeecb] nophone:shadow-[0_3px_0_rgb(2_7_15/0.5)] nophone:enabled:hover:bg-[#5d3189] phone:top-1.5 phone:right-2 phone:flex phone:min-h-11 phone:min-w-11 phone:items-center phone:justify-center"
          onClick={onClose}
        >
          ✕
        </button>
      ) : null}
      {/* the index */}
      <section
        id="grimoireIndex"
        class="flex min-w-0 flex-col gap-3.5 border-r-2 border-rule bg-[linear-gradient(to_right,transparent_80%,rgb(120_100_70/0.1))] pr-6 nophone:grim-box nophone:gap-3 nophone:overflow-y-auto nophone:border-r-0 nophone:bg-none nophone:pr-0 phone:border-r-0 phone:border-b-2 phone:bg-none phone:pr-0 phone:pb-4"
        style={artBox(BOOK_ART.left.safe)}
      >
        <h2 class="m-0 font-title text-[26px] leading-tight font-bold en:font-heading en:font-medium">{t.grimoire.index}</h2>
        <div class="flex flex-col gap-1.5">
          <div class="flex flex-wrap items-baseline gap-2">
            <b id="grimoirePercent" class="text-[34px] leading-none tabular-nums">{`${percentTenths(ix.points, ix.max)}%`}</b>
            <span id="grimoirePoints" class="text-muted tabular-nums">
              {t.grimoire.of(num(ix.points), num(ix.max))}
            </span>
          </div>
          {bar(ix.points, ix.max, 'bg-[#2a1b3f]', 'bg-gold-deep', 'h-3.5', 'grimoireBar', { frame: true, spark: 'book' })}
          <div class="flex flex-wrap gap-x-4 text-[13px] text-muted tabular-nums">
            <span id="grimoireMet">{t.grimoire.metWords(num(ix.seen), num(ix.all))}</span>
            <span id="grimoireFull">{t.grimoire.fullWords(num(ix.filled))}</span>
          </div>
        </div>
        <div id="grimoireLetters" class="grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-1.5 nophone:grid-cols-7 nophone:gap-1">
          {ix.cells.map((c) => {
            const on = c.letter === view.letter;
            return (
              <button
                key={c.letter}
                id={`grimoire-${c.letter}`}
                type="button"
                aria-pressed={on}
                data-full={c.full}
                class={cn(
                  'tap-frame flex flex-col gap-[3px] rounded border px-[7px] pt-1 pb-1.5 text-left nophone:px-1.5',
                  on ? 'border-fg bg-fg text-panel-solid' : 'border-rule bg-transparent text-fg',
                )}
                onClick={() => onPick(c.letter)}
              >
                <span class="flex items-center text-[20px] leading-none font-bold">
                  {c.letter.toUpperCase()}
                  {/* every word of the letter full: the wax seal, over the ★ it replaces (kept as text) */}
                  {c.full ? <span class={cn('ml-1 block size-4 flex-none overflow-hidden text-center text-[10px] leading-4 grim-seal', on ? 'text-[#ffd166]' : 'text-gold-deep')}>★</span> : null}
                </span>
                <span class="text-[11px] tabular-nums opacity-80">{`${grimoirePercent(c.points, c.max)}%`}</span>
                {bar(c.points, c.max, on ? 'bg-[#6b5a43]' : 'bg-rule', on ? 'bg-[#ffd166]' : 'bg-gold-deep', 'h-1')}
              </button>
            );
          })}
        </div>
        <p class="m-0 text-[13px] text-muted">{t.grimoire.hint(GRIMOIRE_FULL)}</p>
      </section>

      {/* the letter */}
      <section
        id="grimoirePage"
        data-letter={view.letter}
        data-page={lp.page}
        class="flex min-w-0 flex-col gap-3.5 pl-6 nophone:grim-box nophone:overflow-hidden nophone:pl-0 phone:pt-4 phone:pl-0"
        style={artBox(BOOK_ART.right.safe)}
      >
        <div class="flex flex-wrap items-baseline gap-3 border-b-2 border-rule pb-2">
          <span id="grimoireLetter" class="font-title text-[44px] leading-none font-bold">
            {view.letter.toUpperCase()}
          </span>
          <span id="grimoireLetterPercent" class="text-[18px] font-bold tabular-nums">{`${grimoirePercent(lp.points, lp.max)}%`}</span>
          <span class="flex gap-x-3 text-[13px] text-muted tabular-nums">
            <span id="grimoireLetterMet">{t.grimoire.met(num(lp.seen), num(lp.all))}</span>
            <span id="grimoireLetterFull">{t.grimoire.full(num(lp.filled))}</span>
          </span>
          <span class="ml-auto flex items-center gap-2 text-muted tabular-nums">
            <button id="grimoirePrev" type="button" class="tap-bare h-7 w-[30px] rounded border border-faint font-bold text-fg disabled:opacity-35" aria-label={t.grimoire.prev} disabled={lp.page === 0} onClick={() => onFlip(-1)}>
              ←
            </button>
            <span id="grimoirePageNo">{t.grimoire.of(num(lp.page + 1), num(lp.pages))}</span>
            <button id="grimoireNext" type="button" class="tap-bare h-7 w-[30px] rounded border border-faint font-bold text-fg disabled:opacity-35" aria-label={t.grimoire.next} disabled={lp.page >= lp.pages - 1} onClick={() => onFlip(1)}>
              →
            </button>
          </span>
        </div>
        {lp.words.length ? (
          <ul
            // a new letter or page is a new list: it fades in
            key={`${view.letter}-${lp.page}`}
            id="grimoireWords"
            class="m-0 grid min-h-[440px] list-none grid-flow-col grid-cols-3 grid-rows-[repeat(14,auto)] content-start gap-x-[22px] gap-y-[3px] p-0 motion-safe:animate-[fontsIn_150ms_ease-out] nophone:min-h-0 nophone:flex-1 nophone:grid-rows-[repeat(14,minmax(26px,1fr))] nophone:overflow-y-auto phone:min-h-0 phone:grid-cols-2 phone:grid-rows-[repeat(21,auto)] phone:gap-x-4"
          >
            {lp.words.map(([w, p]) => {
              const full = p >= GRIMOIRE_FULL;
              return (
                <li key={w} data-word={w} data-full={full} class={cn('flex min-w-0 items-center gap-2 border-0 border-b border-dotted border-rule py-px text-[17px]', full && 'font-bold text-gold')}>
                  {full ? <Seal class={cn('-mr-0.5 size-[18px]', fresh?.has(w) && 'motion-safe:animate-[grim-shine_900ms_ease-out_350ms_both]')} /> : null}
                  <span class="truncate tracking-[0.04em]">{w}</span>
                  <span
                    role="progressbar"
                    data-proficiency={p}
                    aria-valuemin={0}
                    aria-valuemax={GRIMOIRE_FULL}
                    aria-valuenow={p}
                    aria-label={t.grimoire.of(num(p), num(GRIMOIRE_FULL))}
                    class="ml-auto flex w-14 flex-none"
                  >
                    {bar(p, GRIMOIRE_FULL, 'bg-rule', full ? 'bg-gold' : 'bg-muted', 'h-1.5')}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p id="grimoireEmpty" key={`${view.letter}-none`} class="m-0 min-h-[440px] py-[30px] text-muted motion-safe:animate-[fontsIn_150ms_ease-out] nophone:min-h-0 phone:min-h-0">
            {t.grimoire.empty}
          </p>
        )}
      </section>
    </div>
  );
}
