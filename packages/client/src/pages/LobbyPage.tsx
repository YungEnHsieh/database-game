import { cn } from 'cn';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { Redirect } from 'wouter-preact';
import { COIN_TAG_COINS, MODES, QUEST_HITS, QUEST_MATCHES, ROOM_CODE_LEN, normalizeRoomCode, questsDone, type WeaponId } from '@typewizard/shared';
import { useLocation, useSearch } from 'wouter-preact';
import { AccountMenu } from '../account/AccountMenu.js';
import { useLoadout } from '../account/loadout.js';
import { outfitOf } from '../scene/outfits/index.js';
import { NO_ACCOUNT } from '../account/model.js';
import { SeasonDialog, TrophyChip } from '../components/Arena.js';
import { api } from '../auth.js';
import { LobbyNav, VERSION } from '../components/Nav.js';
import { type CircleFx, FOUND_MS, LobbyCircle, shootBolt } from '../components/LobbyCircle.js';
import { SPELL_BUFFER, matchSpell } from '../lobbySpells.js';
import { veil } from '../ui/CloudVeil.js';
import { loadWeaponFx, spriteUrl } from '../assets/load.js';
import { ShardPill } from '../components/CurrencyPill.js';
import { SoftCurrencyIcon } from '../currency.js';
import { PlayerAvatar } from '../components/PlayerAvatar.js';
import { WeaponIcon } from '../components/WeaponIcon.js';
import { FIGURE_FEET, WizardFigure, figureRate } from '../components/WizardFigure.js';
import { onFrame } from '../ui/frameClock.js';
import { QUEST_ICON, rewards } from '../rewards.js';
import { FLOAT, FLOAT_MS, RIG_K } from '../scene/wizardRig.js';
import { staticPageUrl, useT } from '../i18n/index.js';
import { useServices } from '../services.js';
import { WEAPON_COLOR, hex } from '../theme.js';
import { useStore } from '../ui/store.js';
import { LOCKED_PATH, useMatchLocked } from '../ui/matchLock.js';
import { openPage } from '../ui/zoom.js';
import { platform } from '../platform.js';
import { visitStart } from '../visit.js';
import { keyboardNoticeOk, phoneMode } from '../phone/mode.js';
import type { LobbyModePref } from '../prefs.js';
import { dungeonCardShown } from '../lobbyEntries.js';

const params = new URLSearchParams(location.search);
const AUTO = params.get('auto') === '1';
/** ?auto=1 (screenshots / dev): press Play once, 0.7 s after connecting (the script captures the lobby at 0.5 s). */
let autoPending = AUTO;

/** Right of the magic circle: the equipped wizard standing on a floating island, and under it the change-weapon button;
 *  both → /wizard. Lives inside the circle's box (a size container): its left edge sits just right of the circle's 45°
 *  lower-right point (52cqw right of the centre; v2.35.1: +40px, clear of the layered circle's rim) and its bottom on
 *  the circle's bottom (70cqw below the centre; the circle is 140cqw wide). v2.35.1: swings its staff for the
 *  TYPEWIZARD egg (`swing`).
 *  docs/SPEC-no-newcomer-gates.md §1.1: the wizard is always clickable and the plate always drawn, newcomer or not. */
function CharacterCorner({ swing }: { swing: { current: number } }) {
  const [, navigate] = useLocation();
  const l = useLoadout();
  const locked = useMatchLocked(); // docs/SPEC-match-lock-panels.md §1.2
  const t = useT();
  const island = useRef<HTMLDivElement>(null);
  const figScale = (6 * 1.6) / PANEL_SCALE;
  // The island follows the wizard's idle float: the same beat as wizardRig's rigPose (−FLOAT·sin(2πt/FLOAT_MS + phase),
  // figure px → css px by RIG_K × the figure's scale), on the same clock (rAF time), with the phase fixed to IDLE_PHASE.
  // The figure is not inside the island (it floats on its own canvas), so feet and ground move together.
  useEffect(() => {
    if (reducedMotion()) return;
    const amp = FLOAT * RIG_K * figScale;
    const tick = (now: number) => {
      const s = Math.sin(((now * IDLE_SPEED) / FLOAT_MS) * Math.PI * 2 + IDLE_PHASE); // 1 = top
      if (island.current) island.current.style.translate = `0 ${(-amp * s).toFixed(2)}px`;
    };
    // the wizard's own rate (WizardFigure figureRate), so the island and the feet are moved on the same frames
    return onFrame(tick, figureRate(swing));
  }, [figScale]);
  return (
    <aside class="absolute bottom-[calc(50%-70cqw-105px)] left-[calc(50%+52cqw+40px)] flex flex-col items-center gap-1 phone:top-[calc(100%+170px)] phone:bottom-auto phone:left-[calc(50%-130px)]" style={`--wc:${hex(WEAPON_COLOR[l.weapon])}`}>
      {/* the floating island (the scene's sprites/islands.webp, first frame: 552×408 of the 3-frame sheet), floating in
          step with the wizard's idle motion (see the effect above); the wizard stands on its top surface — feet on the frame's surface
          anchor (23/46, 15/34 = 50%, 44%), a little sunk in — with the scene's soft shadow under the feet, and turned to
          face the circle (the art faces right).
          The whole group sits 110px below the circle's bottom (-105px × the panel's 1.04). The island casts no shadow on the plaza. */}
      <div class="relative w-[260px]">
        <div id="charIsland" ref={island} class="relative aspect-[552/408] bg-no-repeat will-change-[translate]" style={{ backgroundImage: `url('${spriteUrl('islands.webp')}')`, backgroundSize: '300% 100%', backgroundPosition: '0% 0%' }}>
          {/* the feet shadow: centred right under the feet (the island anchor), an ellipse 3:1 like the scene's */}
          <i class="absolute top-[47%] left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-[radial-gradient(closest-side,rgb(2_8_18/0.5),rgb(2_8_18/0))]" style={{ width: `${figScale * 9}px`, height: `${figScale * 3}px` }} aria-hidden="true" />
        </div>
        {/* no box around the figure: no border/background, and keyboard focus glows along the figure instead of a square outline */}
        {/* placed by its feet, not its canvas: the feet land on the anchor (the art is mirrored, so their dx flips) */}
        <button
          id="charFigure"
          type="button"
          class="absolute isolate flex -translate-x-1/2 -translate-y-full cursor-pointer items-end border-0 bg-transparent p-0 outline-none hover:brightness-[1.08] focus-visible:drop-shadow-[0_0_6px_#fff]"
          title={t.lobby.character}
          style={`left:calc(50% + ${(FIGURE_FEET.dx * figScale).toFixed(1)}px);top:calc(47% + ${(FIGURE_FEET.up * figScale).toFixed(1)}px)`}
          disabled={locked}
          onClick={(e) => !locked && openPage(e.currentTarget, () => navigate('/wizard'))}
        >
          <span class="block -scale-x-100">
            <WizardFigure weapon={l.weapon} outfit={outfitOf(l.equipped)} scale={figScale} phase={IDLE_PHASE} speed={IDLE_SPEED} swing={swing} bend />
          </span>
        </button>
      </div>
      {/* the owner's plate (sprites/weapon_button.webp, 440 × 152: gold stars, ◀ ▶ painted at the ends); the weapon's icon
          and short name (t.weapon.*.shortName: Fire, not Fire Staff; the full name is its tooltip) in its paper middle.
          -150px (was -144px with the 44px-tall box) keeps its middle where it was. */}
      <button
        id="charWeapon"
        type="button"
        class="theme-paper group focus-ring relative mt-[52px] aspect-[440/152] w-[160px] -translate-y-[150px] cursor-pointer border-0 bg-transparent bg-contain bg-no-repeat p-0 font-game text-[15px] leading-none whitespace-nowrap text-fg hover:brightness-[1.08]"
        style={{ backgroundImage: `url('${spriteUrl('weapon_button.webp')}')` }}
        title={`${t.weapon[l.weapon].name} · ${t.lobby.changeWeapon}`}
        disabled={locked}
        onClick={(e) => !locked && openPage(e.currentTarget, () => navigate('/wizard'))}
      >
        {/* the icon takes one full-width character (1em = the text's 15px), and icon + name are centred together */}
        <span class="absolute top-[37%] right-[18%] bottom-[15%] left-[18%] flex items-center justify-center gap-0.5">
          {/* docs/SPEC-default-staff-recolor.md §11: the weapon's own icon */}
          <span class="flex size-[1em] flex-none items-center justify-center">
            <WeaponIcon weapon={l.weapon} size={15} />
          </span>
          <b id="charWeaponName" class="font-bold text-fg">{t.weapon[l.weapon].shortName}</b>
        </span>
      </button>
    </aside>
  );
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** the lobby wizard's idle beat offset, shared with its island so they float together */
const IDLE_PHASE = 0;
/** the lobby wizard's idle runs this fast (1 = as in the scene; 0.6 → one float every ~3.3 s), its island likewise */
const IDLE_SPEED = 0.6;

/** the circle, everything on it and the character beside it are drawn this much bigger on desktop (the `scale-[1.04]`
 *  on <main> must match) */
const PANEL_SCALE = 1.04;
/** v2.35.1 the egg's bolt leaves the staff this far into the swing (ms), from about here on the figure (share of its
 *  box: x from the left, y from the top) */
const EGG_HIT_DELAY_MS = 170;
const EGG_TIP = [0.278, 0.41] as const; // the staff's orb, measured on the 1440×900 lobby (figure box incl. its swing room)

/**
 * "Join a room": the five-letter code, typed into the START box itself. The caret is fixed on the first empty cell (or the
 * last cell when all five are filled) and cannot be moved; letters past five are ignored. 加入 (or Enter) goes to
 * `/room/CODE`; typing the last letter does not.
 */
function JoinPanel({ go, back }: { go: (code: string) => void; back: () => void }) {
  const [code, setCode] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const t = useT();
  const clean = (v: string) => v.toUpperCase().replace(/[^A-Z]/g, '').slice(0, ROOM_CODE_LEN);
  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      back();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const submit = () => {
    const n = normalizeRoomCode(code);
    if (n) go(n);
  };
  const cur = Math.min(code.length, ROOM_CODE_LEN - 1);
  return (
    <div class="theme-paper flex flex-col gap-3.5">
      <div class="text-center text-[22px] font-bold">{t.lobby.joinRoom}</div>
      <div class="group/code relative grid cursor-text grid-cols-5 gap-1.5" onMouseDown={(e) => { e.preventDefault(); input.current?.focus(); }}>
        <input
          id="joinCode"
          ref={input}
          class="absolute inset-0 w-full border-0 text-base opacity-0 outline-none"
          autoComplete="off"
          autoCapitalize="characters"
          spellcheck={false}
          aria-label={t.lobby.roomCode}
          // The input only catches the keys (it stays empty): the code lives in state and every key updates it from the
          // latest value, so fast typing never loses a letter and the caret cannot be moved.
          onKeyDown={(e) => {
            if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'Tab' || e.key === 'Escape') return; // paste is handled below
            e.preventDefault();
            if (e.key === 'Enter') submit();
            else if (e.key === 'Backspace') setCode((c) => c.slice(0, -1));
            else if (/^[a-zA-Z]$/.test(e.key)) setCode((c) => clean(c + e.key));
          }}
          // Soft keyboards that do not report letter keys: take what landed in the input, then empty it.
          onInput={(e) => {
            const v = e.currentTarget.value;
            e.currentTarget.value = '';
            setCode((c) => clean(c + v));
          }}
          onPaste={(e) => {
            e.preventDefault();
            const t = e.clipboardData?.getData('text') ?? '';
            setCode((c) => clean(c + t));
          }}
        />
        {Array.from({ length: ROOM_CODE_LEN }, (_, i) => (
          <span key={i} class={cn(CODE_CELL, i === cur && 'group-focus-within/code:border-edge-hi')} aria-hidden="true">
            {code[i] ?? ''}
          </span>
        ))}
      </div>
      <button id="joinGo" type="button" class="btn-paint btn-paint-start mb-3" disabled={!normalizeRoomCode(code)} onClick={submit}>
        {t.lobby.join}
      </button>
      <button id="joinBack" type="button" class="btn-paint btn-paint-room" onClick={back}>
        {t.common.back}
      </button>
    </div>
  );
}

/** One cell of the room code: the cell being typed into also gets a gold edge while the box has focus. */
const CODE_CELL = 'pointer-events-none relative flex h-[58px] items-center justify-center rounded-xl border-2 border-edge bg-panel-solid text-[30px] font-bold text-gold transition-[border-color,background] duration-[120ms]';
/**
 * v2.32.11 the lobby's modes (spec §1.3): one entry per card on the mode panel; a new mode = a new entry.
 * docs/SPEC-shop-wizard-redo.md §5: only modes that can be played are listed. No FFA (hidden since v2.6).
 * Icons are stand-ins (the painted weapon icons, sprites/weapon_icons.png) until the modes get their own.
 */
interface LobbyMode {
  /** also the key of its text in the dictionary (t.lobby.modes) */
  id: 'duel' | 'ranked' | 'dungeon';
  icon: WeaponId;
  /** the remembered mode it stands for (prefs.lobbyMode) */
  pref: LobbyModePref;
}
/**
 * docs/SPEC-ranked-season.md §1: 一般賽 (casual) and 排位賽 (ranked; only while a season runs, locked under RANKED_MIN_WEAPONS
 * weapons). docs/SPEC-pve-entrance.md §1.3: 副本 after them, only when /api/me has `dungeon` (docs/SPEC-pve-open-entry-art.md
 * §1: or, with no session yet, /api/auth/providers does) — START then opens the chapter map.
 */
const LOBBY_MODES: readonly LobbyMode[] = [
  { id: 'duel', icon: 'fire', pref: 'casual' },
  { id: 'ranked', icon: 'frost', pref: 'ranked' },
  { id: 'dungeon', icon: 'vine', pref: 'dungeon' },
];
/**
 * docs/SPEC-lobby-mode-panel.md: the owner's art per mode — the banner over its card (sprites/mode_<x>.webp, 480 × 240, cut
 * from the 1086 × 1448 paintings) and its icon (sprites/mode_icon_<x>.webp, 192²: in the 模式 button's round slot and faint
 * behind 開始; scripts/build-mode-icons.py). docs/SPEC-pve-open-entry-art.md §2: 副本 has both too (mode_dungeon.webp,
 * mode_icon_dungeon.webp); the phone's plain 副本 card keeps its gradient banner (PHONE_MODE_ART).
 */
const MODE_ART: Record<LobbyMode['id'], string> = { duel: 'casual', ranked: 'ranked', dungeon: 'dungeon' };
const PHONE_MODE_ART: Partial<Record<LobbyMode['id'], string>> = { duel: 'casual', ranked: 'ranked' };
/** the fallback banners when 副本's painting or icon does not load (and the phone's 副本 / 自訂 banners): the mode's colour as a gradient */
const MODE_GRADIENT: Record<'dungeon' | 'custom', string> = {
  dungeon: 'bg-[radial-gradient(circle_at_50%_60%,#a8f0c6,#2f9a68_60%,#164a3a)]',
  custom: 'bg-[radial-gradient(circle_at_50%_60%,#f3a6d8,#b0408f_60%,#5a1f63)]',
};
/** docs/SPEC-lobby-mode-panel.md: each mode tints the circle's sigil (LobbyCircle `hue`, degrees from its painted gold, hue
 *  41°): 一般賽 sky blue (≈200°), 排位賽 the gold itself, 副本 emerald (≈150°) */
const MODE_HUE: Record<LobbyMode['id'], number> = { duel: 160, ranked: 0, dungeon: 110 };
/**
 * Each card is the owner's frame (sprites/mode_frame_<x>[_on].webp, 858 × 1295 trimmed; scripts/build-mode-cards.py: gold,
 * its bands and gems in the mode's colour — casual blue, ranked violet, dungeon emerald, custom coffee; the picked mode's
 * gems gold) with the mode's painting (sprites/mode_<x>.webp, cut to 767 : 597) in its upper window and the text in its
 * lower one. The windows as % of the frame, each grown 0.4% under the gold bars; corners about 60 px round like the
 * frame's. The phone keeps the plain cards.
 */
const MODE_FRAME: Record<LobbyMode['id'] | 'custom', string> = { duel: 'casual', ranked: 'ranked', dungeon: 'dungeon', custom: 'custom' };
/** a card's two rules (t.lobby.modes[id].rules, in order) each with a small line icon in front (RuleIcon) */
type RuleIconName = 'target' | 'staff' | 'trophy' | 'noRepeat' | 'solo' | 'chapters' | 'friends' | 'list';
const RULE_ICONS: Record<LobbyMode['id'] | 'custom', readonly RuleIconName[]> = {
  duel: ['target', 'staff'], // 一局定勝負 · 法杖任選
  ranked: ['trophy', 'noRepeat'], // 三戰兩勝 · 法杖不重複
  dungeon: ['solo', 'chapters'], // 單人闖關 · 逐章解鎖
  custom: ['friends', 'list'], // 邀請好友 · 自選單字表
};
const RULE_PATHS: Record<RuleIconName, string> = {
  target: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8M12 11.5v1',
  staff: 'M4 20L14 10M17 3l1.2 2.8L21 7l-2.8 1.2L17 11l-1.2-2.8L13 7l2.8-1.2z',
  trophy: 'M7 4h10v5a5 5 0 0 1-10 0zM7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4M12 14v3M8 20h8M9.5 17h5',
  noRepeat: 'M6 18l8-8M17 4l1 2.2 2.2 1L18 8.2 17 10.4 16 8.2 13.8 7.2 16 6.2zM3 3l18 18',
  solo: 'M12 4a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7M5 20a7 7 0 0 1 14 0',
  chapters: 'M3 5h6a3 3 0 0 1 3 3v12a2.5 2.5 0 0 0-2.5-2.5H3zM21 5h-6a3 3 0 0 0-3 3v12a2.5 2.5 0 0 1 2.5-2.5H21z',
  friends: 'M9 5a3 3 0 1 0 0 6a3 3 0 1 0 0-6M3 19a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.5M18 13.5a6 6 0 0 1 3 5.5',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
};
/** a rule's line icon: 14 px, the card's warm brown, drawn in the text's line height (every card lists its rules one per line) */
function RuleIcon({ name }: { name: RuleIconName }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" class="size-3.5 flex-none text-[#9c6a2c]" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d={RULE_PATHS[name]} />
    </svg>
  );
}
const CARD_ART = { left: '5.3%', top: '10.1%', width: '89.8%', height: '46.5%', borderRadius: '7.8% / 10%' };
const CARD_TEXT = { left: '5.3%', top: '57.3%', width: '89.8%', height: '38.9%', borderRadius: '7.8% / 12%' };
/** the pick's two beats (pickMode): the card confirms, then the picker shrinks away */
const PICK_CONFIRM_MS = 160;
const PICK_CLOSE_MS = 150;

/**
 * v2.32.11 the right column's 活動 list (spec §1.6). Static for now — no events backend yet: entries point at what
 * exists. With `to` a row is a link; with `pick` a click picks that mode; with neither, it is shown dimmed
 * (docs/SPEC-shop-wizard-redo.md §5: nothing announced before it exists). Replace with real events (and their dates)
 * before they are promised to players. docs/SPEC-daily-quests.md: `daily` is real — with an account it lists today's
 * quests (me.quests) under its row. docs/SPEC-dungeon-new-badge.md §1.1: `dungeon` picks 副本 (only while its card is
 * shown); its NEW goes once the chapter map has been entered (prefs.dungeonSeen).
 */
interface LobbyEvent {
  /** also the key of its text in the dictionary (t.lobby.eventList) */
  id: 'dungeon' | 'daily';
  /** its painted icon (sprites/event_*.webp, scripts/build-event-icons.py; 副本 borrows the 模式 button's icon) */
  icon: string;
  to?: string;
  pick?: LobbyMode['id'];
}
const LOBBY_EVENTS: readonly LobbyEvent[] = [
  { id: 'dungeon', icon: 'mode_icon_dungeon.webp', pick: 'dungeon' },
  { id: 'daily', icon: 'event_daily.webp' },
];
/** docs/SPEC-dungeon-new-badge.md §1.2: the NEW corner tag, the look of the mail icon's unread count (components/Nav.tsx); never takes a click */
const NEW_BADGE = 'pointer-events-none absolute flex h-5 min-w-5 items-center justify-center rounded-full bg-amber px-1 font-game text-[11px] leading-none font-bold text-[#1b1300]';

/**
 * docs/SPEC-mobile-playable.md §1.7, phone mode (`phone:` classes only; the desktop's are untouched). The lobby is one
 * column that scrolls itself: a wrapping flex row (one block per line; the player card and the coins share one), the
 * desktop's blocks taken out of their corners (#leftColumn and #topRight become `display: contents`) and put in order
 * with `order` — the logo; the player card with the coins; <main> (the circle with START, the mode button under it, the
 * wizard and the change-weapon plate under that); the events panel; the footer (`order` also sets the painting order, so
 * the card and the coins are lifted over the circle's floating debris). LobbyNav is a row fixed at the bottom
 * (about 80 px with the safe area under it), which the page's 84 px bottom padding keeps clear. Grid would be the
 * obvious tool, but Chrome sized the events panel's row by its min-height only (its content spilled into the footer).
 *
 * The first screen ends with the mode button just above that row, so START sits in the lower half where a thumb reaches
 * it. Measured at 390 wide: the logo and the card end 152 px down, the row takes 82 px, the mode button and the status
 * line under the circle 90 px — 324 px in all; the rest of the window (in stage px: 100dvh / --fit-k) is the circle's.
 * <main> is that rest plus what hangs under the circle (its 350 px bottom padding: the mode button, the status line, the
 * wizard and its plate), with the circle at the bottom of its box. The circle's box `--pw` (its art is 1.26× as wide; START
 * and the anchors follow it in cqw) shrinks on a short window so the circle and the mode button still fit on that screen.
 * The card is 84 px of those 324 when its lines fit; with the rank and 登入以保留戰績 it grows (its content sets its height),
 * so its measured height (`--lobby-card`, phoneCardRef) takes the place of the 84.
 */
const PHONE_LOBBY =
  'phone:flex phone:flex-wrap phone:content-start phone:items-center phone:gap-x-3 phone:gap-y-2 phone:overflow-x-hidden phone:overflow-y-auto phone:overscroll-contain phone:px-4 phone:pt-[max(8px,env(safe-area-inset-top))] phone:pb-[calc(84px+env(safe-area-inset-bottom))]';
const PHONE_MAIN =
  'phone:relative phone:top-auto phone:left-auto phone:translate-none phone:scale-none phone:order-4 phone:basis-full phone:flex phone:flex-col phone:items-center phone:justify-end phone:[--pw:clamp(190px,calc((100dvh/var(--fit-k)_-_240px_-_var(--lobby-card,84px))/1.26),280px)] phone:min-h-[calc(100dvh/var(--fit-k)_-_240px_-_var(--lobby-card,84px)_+_350px)] phone:pb-[350px]';
/** …the join-by-code parchment in the circle's place: right under the player card */
const PHONE_MAIN_JOIN = 'phone:relative phone:top-auto phone:left-auto phone:translate-none phone:scale-none phone:order-4 phone:basis-full phone:flex phone:flex-col phone:items-center phone:pt-4';
/** …and the nav row at the bottom */
const PHONE_NAV =
  'phone:fixed phone:inset-x-0 phone:bottom-0 phone:z-20 phone:justify-center phone:gap-3 phone:pt-1 phone:pb-[max(4px,env(safe-area-inset-bottom))] phone:bg-[linear-gradient(rgb(8_10_30/0),rgb(8_10_30/0.55)_40%)]';

/** START: glowing text in the middle of the sigil (was a gold double-ring seal, docs/SPEC-lobby-start-seal.md). */
const START = 'btn-paint btn-paint-seal';
/** docs/SPEC-newcomer-lobby-entry.md §1.4: START is this word (the START spell, lobbySpells.ts) */
const START_WORD = 'start';
/** §1.4: START typed in full bursts this long before it is pressed */
const START_BURST_MS = 450;
/** §1.4: START's burst once typed in full, and a newcomer's breathing with the seal's glow (docs/SPEC-no-newcomer-gates.md §1.2) */
const START_BURST_ANIM = 'animate-[start-burst_450ms_ease-out_forwards] motion-reduce:animate-[start-flash_450ms_ease-out_forwards]';
const START_BREATHE = 'motion-safe:animate-[seal-grow_3.2s_ease-in-out_infinite]';
/** §1.4: how many letters of START_WORD the typed letters end with (0–5) */
function startPrefix(typed: string): number {
  for (let n = START_WORD.length; n > 0; n--) if (typed.endsWith(START_WORD.slice(0, n))) return n;
  return 0;
}
/**
 * docs/SPEC-queue-weapon.md §1.3: the pages one may visit while queued without cancelling (the lobby's panels).
 * docs/SPEC-pve-entrance.md §1.3: not the chapter pages — the dungeon is another mode; going there leaves the queue (entering a
 * stage would anyway).
 */
const PANEL_PATH = /^\/(?:me|shop|wizard|settings|mail)$|^\/mail\//;
/** set by MatchFoundReturn when a match is found on a panel page; the lobby takes it once as it mounts */
let foundAway = false;
function takeFoundAway(): boolean {
  const v = foundAway;
  foundAway = false;
  return v;
}

/**
 * docs/SPEC-queue-weapon.md §1.4: a match found while on a panel page (queued from the lobby) — straight back to the
 * lobby, which plays the circle's opening (the weapon is settled from here) and then goes to the match.
 * docs/SPEC-match-lock-panels.md §1.1: not only at that moment — whenever a match is found and a panel page is open (a
 * button during the intro, the back button, a typed address), back to the lobby.
 */
export function MatchFoundReturn() {
  const { client } = useServices();
  const { phase } = useStore(client.session);
  const [loc, navigate] = useLocation();
  useEffect(() => {
    if (phase === 'match' && LOCKED_PATH.test(loc)) {
      // docs/SPEC-room-spectate.md §1.7: a room member changing outfit goes back to the room (it rolls into the match from there)
      const room = client.lobbyRoom.get();
      if (room && !room.practice) return navigate(`/room/${room.code}`, { replace: true });
      foundAway = true;
      navigate('/', { replace: true });
    }
  }, [phase, loc]);
  return null;
}

/**
 * `/` (spec v2.20): one screen, the game itself as the background. A name field, the wizard card and START in the
 * middle, then "create room" and "join room". START turns into "matching…" in place (no queue page): it waits for a real
 * opponent, and v2.24: a lone ticket gets a bot after botFillAfterMs (7 s), XP and coins as usual. The places are on the
 * left, the account top right. Rooms never give XP or coins; only this matchmaking does.
 */
/**
 * Phone mode (PHONE_MAIN): the player card's height as `--lobby-card` on #lobby, kept up to date while the card is mounted.
 * Nothing on the desktop.
 */
function usePhoneCardHeight(): (el: HTMLElement | null) => void {
  const ro = useRef<ResizeObserver | null>(null);
  useEffect(() => () => ro.current?.disconnect(), []);
  return useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el || !phoneMode.get() || typeof ResizeObserver === 'undefined') return;
    const set = () => el.closest<HTMLElement>('#lobby')?.style.setProperty('--lobby-card', `${el.offsetHeight}px`);
    ro.current = new ResizeObserver(set);
    ro.current.observe(el);
    set();
  }, []);
}

export function LobbyPage() {
  const t = useT();
  const { client, account, prefs, sfx } = useServices();
  const phoneCardRef = usePhoneCardHeight();
  const p = useStore(prefs.lobby);
  const { connected, phase, full } = useStore(client.session);
  const splashDone = useStore(prefs.splashDone);
  const accountState = useStore(account?.state ?? NO_ACCOUNT);
  const { enabled, providers, me, card } = accountState;
  /** docs/SPEC-no-newcomer-gates.md §1.2: every lobby is the full lobby; a newcomer (newcomer matches left, or a fresh
   *  visitor with no session yet) only gets START's guidance — the arrow, the breathing and the line under it. False while
   *  /api/me is pending (it comes late, never early then gone), without the account API, with ?auto=1 (no account object)
   *  and from a server that sends no `newcomerLeft`. */
  const newcomer = !!account && accountState.loaded && enabled && (me ? (me.newcomerLeft ?? 0) > 0 : true);
  // the newcomer period may have just ended without a results screen (a surrender comes straight back here, and only a
  // finished match's award re-reads /api/me): a newcomer's lobby re-reads it as it mounts, so START's guidance goes away
  useEffect(() => {
    if ((account?.me?.newcomerLeft ?? 0) > 0) void account?.reload();
  }, []);
  const rewardsUp = useStore(rewards).length > 0;
  // docs/SPEC-ranked-season.md §5: the season (none: no 排位賽 card) and whether this account may play ranked
  const rk = me?.ranked;
  const season = rk?.season ?? null;
  const rankedReady = season !== null && !!rk && rk.weapons >= rk.need;
  // docs/SPEC-pve-entrance.md §1.3: 副本 only while /api/me has `dungeon` (the server's flag; docs/SPEC-no-newcomer-gates.md §1.4);
  // docs/SPEC-pve-open-entry-art.md §1: a visitor with no session yet goes by /api/auth/providers' `dungeon`
  const dungeonOpen = dungeonCardShown(me, accountState.dungeon);
  /** docs/SPEC-dungeon-new-badge.md: the NEW tags (模式 button, 副本 card, the 活動 row) until the chapter map is first entered */
  const dungeonSeen = useStore(prefs.dungeonSeen);
  const dungeonNew = dungeonOpen && !dungeonSeen;
  const events = LOBBY_EVENTS.filter((ev) => ev.id !== 'dungeon' || dungeonOpen);
  /** docs/SPEC-pve-open-entry-art.md §2: 副本's painting / icon did not load — its gradient and weapon icon instead */
  const [dungeonArtBad, setDungeonArtBad] = useState({ card: false, icon: false });
  useEffect(() => {
    if (!dungeonOpen) return;
    // the icon is a CSS background (no error event of its own): probe it once
    const img = new Image();
    img.onerror = () => setDungeonArtBad((b) => ({ ...b, icon: true }));
    img.src = spriteUrl('mode_icon_dungeon.webp');
    return () => void (img.onerror = null);
  }, [dungeonOpen]);
  /** a mode's icon file name part (MODE_ART), or undefined: show its weapon icon */
  const iconArt = (id: LobbyMode['id']): string | undefined => (id === 'dungeon' && dungeonArtBad.icon ? undefined : MODE_ART[id]);
  const currentMode: LobbyMode['id'] = p.lobbyMode === 'ranked' && rankedReady ? 'ranked' : p.lobbyMode === 'dungeon' && dungeonOpen ? 'dungeon' : 'duel';
  // docs/SPEC-ranked-season.md §5: once per account and season, past the newcomer matches (docs/SPEC-no-newcomer-gates.md
  // §1.3: no `newcomerLeft` counts as 0), nothing else up; not once placed this season (it already plays ranked, e.g. from
  // another browser)
  const [seasonClosed, setSeasonClosed] = useState(false);
  const phoneNow = useStore(phoneMode);
  const noticeOk = useStore(keyboardNoticeOk);
  const noticeUp = phoneNow && !noticeOk; // the phone's keyboard notice first
  const seasonOpen = !seasonClosed && season !== null && !!rk && !rk.seen && !rk.placed && !noticeUp && (me?.newcomerLeft ?? 0) <= 0 && splashDone && !rewardsUp && phase === 'idle';
  const closeSeason = () => {
    setSeasonClosed(true);
    void api.seasonSeen().then(() => account?.reload());
  };
  const l = useLoadout();
  const locked = useMatchLocked(); // docs/SPEC-match-lock-panels.md §1.2
  // my staff's effect sheets, ahead of the match (the opponents' load as the match starts; assets/load.ts loadWeaponFx)
  useEffect(() => void loadWeaponFx([l.weapon]), [l.weapon]);
  const room = useStore(client.lobbyRoom);
  const roomErr = useStore(client.roomError);
  const [, navigate] = useLocation();
  const nickEl = useRef<HTMLInputElement>(null);
  const [creating, setCreating] = useState(false);
  /** the 活動 row shown opened (its ▾), one at a time */
  const [openEvent, setOpenEvent] = useState<string | null>(null);
  /** main: name + START; modes: the "rooms / modes" layer on the same circle; join: the room-code parchment */
  /** ?custom=1 (leaving a private room, RoomPage BACK): the picker opens on its 自訂 layer, as 加入房間's back leaves it */
  const [fromRoom] = useState(() => new URLSearchParams(location.search).get('custom') === '1');
  const [view, setView] = useState<'main' | 'modes' | 'join'>(fromRoom ? 'modes' : 'main');
  // once: the address goes back to /
  useEffect(() => {
    if (fromRoom) history.replaceState(history.state, '', '/');
  }, []);
  /** docs/SPEC-lobby-mode-panel.md: the picker shows the 自訂 card's layer (建立房間 / 加入房間) instead of the mode cards */
  const [customOpen, setCustomOpen] = useState(fromRoom);
  const joining = view === 'join';
  const picking = view === 'modes';
  /**
   * Picking a mode, in two beats before the picker closes: the picked card confirms (a pulse, its gems flash, the tick pops,
   * the others fade; PICK_CONFIRM_MS), then the panel shrinks into the 模式 button below it (PICK_CLOSE_MS) while the
   * button takes the new mode (its icon flips in inside a gold burst, the name slides up: `heldMode` lets go and
   * `buttonSwap` replays those) and the magic circle takes the mode's colour as its runes flash round the ring
   * (circleFx.modeSweep). The mode already picked skips the first beat; reduced motion closes at once. `id` null = no
   * confirm beat.
   */
  const [pickAnim, setPickAnim] = useState<{ id: LobbyMode['id'] | null; closing: boolean } | null>(null);
  /** the mode the 模式 button and the circle still show while the picked card confirms */
  const [heldMode, setHeldMode] = useState<LobbyMode['id'] | null>(null);
  const [buttonSwap, setButtonSwap] = useState(0);
  const pickTimers = useRef<number[]>([]);
  const clearPickTimers = () => {
    pickTimers.current.forEach(clearTimeout);
    pickTimers.current = [];
  };
  useEffect(() => {
    if (picking) {
      // the gold-gem frames, so the confirm beat does not wait for them
      for (const f of Object.values(MODE_FRAME)) new Image().src = spriteUrl(`mode_frame_${f}_on.webp`);
      return;
    }
    clearPickTimers();
    setPickAnim(null);
    setHeldMode(null);
  }, [picking]);
  useEffect(() => clearPickTimers, []);
  const queued = phase === 'queue';
  /** v2.32.10 §1.1 queue → match: hold the redirect through the intro. v2.35.1: the circle's 'found' sequence first
   *  (rings stop, debris into the ruins, gold flash: FOUND_MS), then the clouds roll in ('cover', 0.5 s). */
  const [intro, setIntro] = useState<'none' | 'found' | 'cover'>('none');
  // docs/SPEC-queue-weapon.md §1.4: matched while on a panel page, MatchFoundReturn sent us back here — play the intro
  const [cameBack] = useState(takeFoundAway);
  const wasQueued = useRef(cameBack);
  let holding = intro !== 'none';
  if (queued) wasQueued.current = true;
  else if (wasQueued.current) {
    wasQueued.current = false;
    if (phase === 'match') {
      holding = true; // this very render must not redirect yet
      setIntro('found');
    }
  }
  useEffect(() => {
    if (intro === 'found') {
      const t = setTimeout(() => setIntro('cover'), FOUND_MS);
      return () => clearTimeout(t);
    }
    if (intro === 'cover') void veil.cover().then(() => setIntro('none'));
  }, [intro]);
  /** START with 副本 picked, or a newcomer's first START: the same opening as a found match (the circle's FOUND_MS, then the
   *  clouds), then the chapter map or the tutorial (each drifts the clouds apart once it is up). */
  const [toPage, setToPage] = useState<'/chapter' | '/tutorial' | null>(null);
  useEffect(() => {
    if (!toPage) return;
    const t = setTimeout(() => void veil.cover().then(() => navigate(toPage)), FOUND_MS);
    return () => clearTimeout(t);
  }, [toPage]);
  /** docs/SPEC-pve-open-entry-art.md §1: START with 副本 and no session is making the guest account (a second START does nothing) */
  const toDungeon = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  /** The circle is opening (a found match, or on the way to the dungeon / tutorial): START, the mode and room buttons step aside. */
  const opening = intro !== 'none' || toPage !== null;
  /** v2.35.1 the magic circle: its START gem's anchor (parallax, hover / press cues) and its effects handle */
  const gemAnchor = useRef<HTMLDivElement>(null);
  const circleFx = useRef<CircleFx | null>(null);
  const pickMode = (id: LobbyMode['id']) => {
    if (pickAnim) return;
    const changed = id !== currentMode;
    prefs.setLobbyMode(LOBBY_MODES.find((md) => md.id === id)!.pref);
    if (reducedMotion()) return setView('main');
    const close = () => {
      setPickAnim({ id: changed ? id : null, closing: true });
      if (changed) {
        setHeldMode(null);
        setButtonSwap((n) => n + 1);
        circleFx.current?.modeSweep();
      }
      pickTimers.current.push(window.setTimeout(() => setView('main'), PICK_CLOSE_MS));
    };
    if (!changed) return close();
    setHeldMode(currentMode);
    setPickAnim({ id, closing: false });
    pickTimers.current.push(window.setTimeout(close, PICK_CONFIRM_MS));
  };
  /** docs/SPEC-dungeon-new-badge.md §1.1: an event row's mode (副本) picked straight from the lobby — the picker stays shut;
   *  the button and the circle take it as after a pick (buttonSwap, modeSweep) */
  const pickFromEvent = (id: LobbyMode['id']) => {
    if (pickAnim || queued || opening) return;
    const changed = id !== currentMode;
    prefs.setLobbyMode(LOBBY_MODES.find((md) => md.id === id)!.pref);
    if (picking) setView('main');
    if (!changed || reducedMotion()) return;
    setButtonSwap((n) => n + 1);
    circleFx.current?.modeSweep();
  };
  /** what the 模式 button and the circle show: the picked mode, once its confirm beat is over */
  const shownMode = heldMode ?? currentMode;
  /** v2.35.1 the TYPEWIZARD egg: the wizard swings its staff (CharacterCorner reads the start), a bolt flies from the
   *  staff tip into the gem, and on the hit the circle plays its part (LobbyCircle fx.egg). Without the wizard (phones)
   *  or under reduced motion, the circle's part only. */
  const charSwing = useRef(-1e9);
  const castEgg = () => {
    const fig = document.getElementById('charFigure');
    const gem = document.getElementById('play');
    if (reducedMotion() || !fig || !gem || !fig.offsetParent) {
      circleFx.current?.egg();
      return;
    }
    charSwing.current = performance.now();
    setTimeout(() => {
      // the staff tip: the figure faces the circle (mirrored), the staff high on its circle side
      const r = fig.getBoundingClientRect();
      shootBolt({ x: r.left + r.width * EGG_TIP[0], y: r.top + r.height * EGG_TIP[1] }, gem, () => circleFx.current?.egg());
    }, EGG_HIT_DELAY_MS);
  };
  /** docs/SPEC-lobby-weapon-spell.md: a typed weapon name equips it — the wizard swings, the circle's runes light in the
   *  weapon's colour; a locked weapon only shows its lock (as on /wizard) */
  const castWeapon = (w: WeaponId) => {
    const lock = l.locks[w];
    if (lock) {
      sfx.play('deny');
      account?.flash(lock.text, true);
      return;
    }
    l.setWeapon(w);
    sfx.play('ultReady');
    charSwing.current = performance.now();
    circleFx.current?.weapon(hex(WEAPON_COLOR[w]));
  };
  const circleMode = queued ? 'queue' : opening ? 'found' : 'idle';
  // v2.35.1 entering the lobby (once the splash is gone, or back from a match): the hexagram's lines shoot out
  useEffect(() => {
    if (splashDone) circleFx.current?.awaken();
  }, [splashDone]);

  // SPEC-guest-name-and-pages §1.2: a session plays under its handle (a guest's is Guest_XXXX); with the account API on
  // there is no name field (before the first PLAY the card says 訪客). The field stays without it (old server,
  // MATCH_DB=0) and for ?auto=1.
  const u = me?.user;
  const handle = u?.handle ?? null;
  const nickField = !enabled || AUTO;
  const avatarUrl = u?.kind === 'full' && handle !== null ? (u.avatarUrl ?? null) : null;
  /** the level for the player card (none without a session) */
  const prog = u ? (me?.progression ?? null) : null;
  /** v2.39.3 §1.1: a guest's 登入以保留戰績 on the card, opening the provider list */
  // docs/SPEC-embed-crazygames.md §1.4: no 登入以保留戰績 where the platform has no external login.
  const canSignIn = platform.externalLogin && !!account && enabled && u?.kind !== 'full' && providers.length > 0;
  const [signInOpen, setSignInOpen] = useState(false);

  /** Join matchmaking under the right name (a guest session first if needed); bots fill in after 7 s (v2.24). */
  const startMatch = async () => {
    if (client.session.get().phase === 'queue') return;
    if (account && !(await account.beforePlay())) return;
    const pr = prefs.lobby.get();
    const nick = account?.me?.user.handle ?? (pr.nick.trim() || 'anon');
    // docs/SPEC-ranked-season.md §1: 排位賽 only when it can be played now (else casual)
    void client.join(nick, pr.mode, pr.weapon, pr.lobbyMode === 'ranked' && rankedReady);
  };
  /** START (the button, the START / PLAY spell): docs/SPEC-pve-entrance.md §1.3 — with 副本 picked, the chapter map, no queue. */
  const play = () => {
    if (currentMode !== 'dungeon') return playMatch();
    if (toPage || toDungeon.current) return;
    visitStart();
    void sfx.resume();
    // docs/SPEC-pve-entry-smooth.md §1.1: the map's code and pictures load while the circle opens and the clouds roll in
    void import('../dungeon/mapEntry.js').then((m) => m.prepareMapArrival(account?.me?.dungeon), () => {});
    // docs/SPEC-pve-open-entry-art.md §1: a visitor with no session — the guest account first (as before a match), and
    // only with /api/me's `dungeon` read back the opening and the map; else stay here (the account's notice says why)
    if (!account || account.me?.dungeon) return setToPage('/chapter');
    toDungeon.current = true;
    void account
      .enterDungeon()
      .then((ok) => {
        if (ok && alive.current) setToPage('/chapter');
      })
      .finally(() => (toDungeon.current = false));
  };
  /** Into matchmaking. The shortcuts that start it by themselves (?go=1, ?auto=1, the results' play again) come here: PvP only. */
  const playMatch = () => {
    if (toPage) return;
    // docs/SPEC-ref-tracking.md §1.2: `start` (beforePlay sends it otherwise; once per tab).
    visitStart();
    void sfx.resume();
    if (handle === null && nickField) prefs.commit();
    // docs/SPEC-first-match-teaches.md §1.2: START always matchmakes (no detour to /tutorial); an account's game-guide matches are
    // the server's to decide (docs/SPEC-game-guide.md §1.2).
    startMatch();
  };
  /** The name a room is entered under (the session's handle, else the field, remembered like START). */
  const playName = () => {
    void sfx.resume();
    const h = account?.me?.user.handle;
    if (h) return h;
    return nickField ? prefs.commit() : 'anon';
  };
  const createRoom = async () => {
    if (creating) return;
    setCreating(true);
    if (account && !(await account.beforePlay())) {
      setCreating(false);
      return;
    }
    void client.createRoom({ nick: playName(), weapon: l.weapon });
  };
  useEffect(() => {
    if (creating && room && !room.practice) navigate(`/room/${room.code}`);
  }, [creating, room]);
  useEffect(() => {
    if (creating && roomErr) setCreating(false);
  }, [roomErr]);

  // v2.35.1 keys on the lobby: Esc cancels matching; with no text field focused, each letter lights a rune and a typed
  // spell (lobbySpells.ts) casts — v2.36.3: START / PLAY start matching, STOP / CANCEL / QUIT / BACK cancel it; a weapon's
  // name (WAND / FIRE / FROST / ICE / THUNDER / VINE) equips it.
  const typed = useRef('');
  /** docs/SPEC-queue-weapon.md §1.4: matched (the intro plays): the weapon is settled */
  const settled = intro !== 'none' || phase === 'match';
  // docs/SPEC-newcomer-lobby-entry.md §1.4: a newcomer's START breathes (`newcomer`,
  // docs/SPEC-no-newcomer-gates.md §1.2); docs/SPEC-lobby-start-keys.md: typing START and Enter / Space start in every lobby
  /** §1.4: how many of START's letters are sunk (the typed letters end with that much of `start`) */
  const [startTyped, setStartTyped] = useState(0);
  /** §1.4: START typed in full — its burst (a counter, so each one replays); 0 = none */
  const [startBurst, setStartBurst] = useState(0);
  const burstTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (burstTimer.current && clearTimeout(burstTimer.current)), []);
  /** §1.4: the burst plays out (START_BURST_MS), then START is pressed */
  const castStart = () => {
    if (burstTimer.current) return;
    setStartTyped(0);
    setStartBurst((n) => n + 1);
    circleFx.current?.press();
    burstTimer.current = setTimeout(() => {
      burstTimer.current = null;
      setStartBurst(0);
      keyState.current.play();
    }, START_BURST_MS);
  };
  const keyState = useRef({ view, queued, settled, play, castWeapon, playMatch, rewardsUp, castStart });
  keyState.current = { view, queued, settled, play, castWeapon, playMatch, rewardsUp, castStart };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keyState.current;
      // docs/SPEC-lobby-start-keys.md: in every lobby Enter / Space is START (while queued: cancel), unless a control has
      // the focus (its own Enter / Space) or something is over the lobby
      if ((e.key === 'Enter' || e.key === ' ') && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const a = document.activeElement;
        if (k.view !== 'main' || k.settled || k.rewardsUp || (a && a !== document.body) || document.querySelector('#splash:not([hidden]):not(.out)')) return;
        e.preventDefault();
        if (k.queued) client.cancel();
        else if (!burstTimer.current) {
          circleFx.current?.press();
          k.play();
        }
        return;
      }
      if (e.key === 'Escape' && k.view === 'modes') {
        e.preventDefault();
        setView('main');
        return;
      }
      if (e.key === 'Escape' && k.queued) {
        e.preventDefault();
        client.cancel();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || !/^[a-z]$/i.test(e.key)) return;
      if (k.view !== 'main' || document.querySelector('#splash:not([hidden]):not(.out)')) return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return;
      circleFx.current?.flashRune(e.key.toLowerCase());
      typed.current = (typed.current + e.key.toLowerCase()).slice(-SPELL_BUFFER);
      // docs/SPEC-newcomer-lobby-entry.md §1.4 (docs/SPEC-lobby-start-keys.md: every lobby): START's letters sink as far as
      // the typed letters spell it; a wrong one lifts them
      if (!k.queued) setStartTyped(startPrefix(typed.current));
      const spell = matchSpell(typed.current);
      if (!spell) return;
      typed.current = '';
      if (spell.action === 'play' && !k.queued) k.castStart();
      else if (spell.action === 'cancel' && k.queued) client.cancel();
      else if (spell.action === 'egg' && !k.queued) castEgg();
      // docs/SPEC-queue-weapon.md: also while queued (the ticket takes it), not once matched;
      // docs/SPEC-no-newcomer-gates.md §1.1: newcomer or not
      else if (spell.action === 'weapon' && spell.weapon && !k.settled) k.castWeapon(spell.weapon);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Leaving the lobby while still queued cancels (matched → /play keeps the ticket's room). docs/SPEC-queue-weapon.md
  // §1.3: not for a panel page (the wizard, shop, profile, settings, mail) — the wait goes on there.
  useEffect(
    () => () => {
      if (client.session.get().phase === 'queue' && !PANEL_PATH.test(location.pathname)) client.cancel();
    },
    [],
  );

  // Caret in the nickname field once the splash is gone (and again when the handle card closes). v2.35.1: only while the
  // name is still empty — with a name, the caret stays out so typed letters go to the lobby spells (lobbySpells.ts).
  const nickEmpty = () => !prefs.lobby.get().nick.trim();
  useEffect(() => {
    if (nickField && splashDone && handle === null && !card && !queued && nickEmpty()) nickEl.current?.focus();
  }, [splashDone, handle, card]);

  // ?auto=1 (and "play again" from a public result; v2.34 ?go=1 presses START, full intro): start matchmaking once connected.
  // docs/SPEC-newcomer-path.md §1.8: the wand reward's main button goes to /?go=1 while the lobby is already showing, so
  // the query string is watched too (not only the mount).
  const search = useSearch();
  useEffect(() => {
    if (new URLSearchParams(location.search).get('go') === '1') {
      history.replaceState(history.state, '', '/');
      autoPending = true;
    }
    if (!connected) return;
    if (autoPending) {
      autoPending = false;
      setTimeout(() => keyState.current.playMatch(), 700);
    } else if (prefs.autoQueue) {
      prefs.autoQueue = false;
      void startMatch();
    }
  }, [connected, search]);

  // Matched from the queue: the clouds roll in first, then the match screen under them.
  if (phase === 'match' && !holding) return <Redirect to="/play" replace />;
  // docs/SPEC-ranked-bo3.md §2: a ranked series starts with its first pick
  if (phase === 'series') return <Redirect to="/series" replace />;
  // docs/SPEC-server-guard.md §1.3: refused as full — said where "Connecting…" stands, until let in.
  const status = full ? t.error[full] : !connected ? t.common.connecting : creating && roomErr ? t.error[roomErr.code] : '';
  return (
    <div
      id="lobby"
      class={cn('absolute inset-0 z-10 overflow-hidden [body:has(#splash:not([hidden]):not(.out))_&]:invisible', PHONE_LOBBY)}
    >
      <main class={cn('absolute top-[calc(50%-50px)] left-1/2 -translate-x-1/2 -translate-y-1/2 scale-[1.04]', joining ? PHONE_MAIN_JOIN : PHONE_MAIN, (picking || joining) && 'z-30')}>
        {/* 加入房間: a click beside its panel goes back, as its ← and Esc do (an invisible sheet over the whole screen, under the panel) */}
        {joining ? <div id="joinBackdrop" class="absolute -inset-[200vmax]" aria-hidden="true" onClick={() => setView('modes')} /> : null}
        {/* v2.23.13: the lobby itself on the rune tablet; "join a room" is a sub-screen, so it gets the pages' leafy parchment */}
        {/* On the circle (main + modes) the box has a fixed height, so the circle (centred on the box) never moves; it is also a
            size container, so the buttons' anchors below can be placed in cqw (= 1% of the box width, the circle being 140cqw). */}
        <div class={cn(joining ? 'ui-panel phone:w-full phone:max-w-[364px]' : 'ui-panel-main @container min-h-[502px] phone:min-h-[calc(var(--pw)*1.26)] phone:w-(--pw)', 'relative flex w-[364px] flex-col items-stretch gap-3.5 px-[38px] pt-[36px] pb-[44px] text-[#3b2a1e]')}>
          {joining ? (
            <JoinPanel
              go={(code) => {
                playName();
                navigate(`/room/${code}`);
              }}
              back={() => setView('modes')}
            />
          ) : (
            <>
              {/* The two big buttons sit on points of the circle, each centred on a zero-size anchor: move the anchor (left/top)
                  to move a button; START's size is in styles.css (.btn-paint-seal), the mode button's in its own classes. */}
              {/* anchor: the circle's centre */}
              <div ref={gemAnchor} class="absolute top-1/2 left-1/2 z-10 flex size-0 items-center justify-center">
              {/* While matching, START itself is the way out: a small "配對中…" over 取消配對, and a click (or Esc) cancels.
                  No ring: its text itself breathes (a glowing text-shadow) and lights fully on hover / keyboard focus; the text
                  hides while a found match plays out. */}
              {/* a mouse click lets go of the focus: the lobby is typed into right after (spells, Esc), and a key pressed while a
                  clicked button keeps the focus makes Chrome show its keyboard ring (:focus-visible); Tab + Enter keeps it */}
              <button
                id="play"
                type="button"
                class={cn(START, opening && '[&>span]:opacity-0', picking && 'pointer-events-none opacity-50')}
                disabled={picking}
                onClick={(e) => {
                  if (e.detail > 0) e.currentTarget.blur();
                  if (queued) client.cancel();
                  else play();
                }}
              >
                {queued ? (
                  <span class="flex flex-col items-center gap-2">
                    <span class="flex items-center gap-1 text-[16px] tracking-normal">
                      {t.lobby.matching}
                      <span class="dots [&_i]:bg-current" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                    </span>
                    <span class="text-[22px]">{t.lobby.cancelMatch}</span>
                  </span>
                ) : (
                  /* 開始 over the picked mode's icon (faint, behind the text; docs/SPEC-lobby-mode-panel.md) */
                  <>
                    {iconArt(currentMode) ? (
                      <span aria-hidden="true" class="pointer-events-none absolute inset-[4%] -z-10 bg-contain bg-center bg-no-repeat opacity-45" style={{ backgroundImage: `url('${spriteUrl(`mode_icon_${iconArt(currentMode)}.webp`)}')` }} />
                    ) : null}
                    {/* docs/SPEC-newcomer-lobby-entry.md §1.4–1.5 (docs/SPEC-lobby-start-keys.md: every lobby): in Chinese 開始, in
                        English the word to type (each typed letter sinks, the whole word bursts); a newcomer's breathes
                        with the seal's glow; the phone keeps 開始 */}
                    <span class="flex flex-col items-center gap-2 phone:hidden">
                      <span key={`zh${startBurst}`} class={cn('text-[44px] en:hidden', startBurst > 0 ? START_BURST_ANIM : newcomer && START_BREATHE)}>
                        {t.common.start}
                      </span>
                      <span key={`burst${startBurst}`} id="startWord" aria-label="START" class={cn('hidden text-[44px] font-heading font-medium tracking-[3px] en:flex', startBurst > 0 ? START_BURST_ANIM : newcomer && START_BREATHE)}>
                        {START_WORD.toUpperCase()
                          .split('')
                          .map((c, i) => (
                            <span key={i} aria-hidden="true" data-sunk={i < startTyped || undefined} class={cn('inline-block transition-[translate,color] duration-75', i < startTyped && 'translate-y-[6px] text-[#cdb57c] [text-shadow:var(--seal-text-dim)] motion-reduce:translate-y-0')}>
                              {c}
                            </span>
                          ))}
                      </span>
                    </span>
                    <span class={cn('text-[44px] nophone:hidden', newcomer && START_BREATHE)}>{t.common.start}</span>
                  </>
                )}
              </button>
              </div>
              {/* anchor: under the circle (its bottom is 70cqw below the centre; +72px clears the layered circle's ruins, v2.35.1). Hidden while matching. */}
              {/* while the mode picker is open: a click anywhere else (an invisible sheet over the whole screen, as the pages'
                  backdrop) closes it and does nothing else; <main> is raised above the side columns for it */}
              {picking ? (
                <div
                  id="modePickerBackdrop"
                  class={cn('absolute -inset-[200vmax] z-[25] bg-black/20', pickAnim?.closing && 'animate-[mode-fade-out_150ms_ease-in_forwards]')}
                  aria-hidden="true"
                  onClick={() => !creating && !pickAnim && setView('main')}
                />
              ) : null}
              <div class={cn('absolute top-[calc(50%+70cqw+72px)] left-1/2 flex size-0 items-center justify-center phone:top-[calc(100%+28px)]', picking && 'z-30')}>
                {queued || opening ? null : (
                  /* the owner's stone-and-gold plate (sprites/mode_button.webp, 480 × 192: the mode's icon in the round slot on the left, ▲▼ on the
                     right); in its dark slot a small 模式 over the mode's name. The full 模式：… stays as its name / tooltip. */
                  <button
                    id="roomModes"
                    type="button"
                    class="focus-ring relative aspect-[480/192] w-[240px] flex-none phone:w-[200px] cursor-pointer border-0 bg-transparent bg-contain bg-no-repeat p-0 hover:brightness-[1.08]"
                    style={{ backgroundImage: `url('${spriteUrl('mode_button.webp')}')` }}
                    title={t.lobby.modeButton(t.lobby.modes[shownMode].name)}
                    aria-label={t.lobby.modeButton(t.lobby.modes[shownMode].name)}
                    aria-expanded={picking}
                    onClick={() => {
                      setCustomOpen(false);
                      setView(picking ? 'main' : 'modes');
                    }}
                  >
                    {/* the picked mode's icon in the round slot (scripts/build-mode-icons.py erased the swords there: its centre
                        117, 112 of 480 × 192, about 110 px across inside the gold) */}
                    {/* a new pick (buttonSwap): the icon flips in inside a gold burst, the name slides up (keyed, so each swap replays) */}
                    {buttonSwap ? (
                      <span key={`burst${buttonSwap}`} aria-hidden="true" class="pointer-events-none absolute top-[58.5%] left-[24.1%] aspect-square w-[30%] -translate-1/2 rounded-full bg-[radial-gradient(circle,rgb(255_236_170/0.9)_0%,rgb(255_210_110/0.45)_38%,transparent_46%,rgb(255_214_120/0.95)_52%,transparent_60%)] opacity-0 animate-[mode-burst_320ms_ease-out]" />
                    ) : null}
                    <span
                      key={`icon${buttonSwap}`}
                      aria-hidden="true"
                      class={cn('absolute top-[36.5%] left-[15.3%] flex h-[44%] w-[17.6%] items-center justify-center bg-contain bg-center bg-no-repeat', buttonSwap && 'animate-[mode-icon-in_240ms_cubic-bezier(0.3,1.4,0.5,1)]')}
                      style={iconArt(shownMode) ? { backgroundImage: `url('${spriteUrl(`mode_icon_${iconArt(shownMode)}.webp`)}')` } : undefined}
                    >
                      {iconArt(shownMode) ? null : <WeaponIcon weapon={LOBBY_MODES.find((md) => md.id === shownMode)!.icon} size={30} />}
                    </span>
                    <span class="absolute top-[39%] right-[23%] bottom-[19%] left-[39%] flex flex-col items-center justify-center overflow-hidden font-game leading-none font-bold whitespace-nowrap text-[#ffe9b0] text-shadow-[0_2px_0_rgb(20_8_40/0.6)]">
                      <span class="text-[13px] tracking-[0.15em] text-[#d9c08a]">{t.lobby.modeLabel}</span>
                      <span key={`name${buttonSwap}`} class={cn('mt-0.5 text-base', buttonSwap && 'animate-[mode-name-in_200ms_ease-out]')}>
                        {t.lobby.modes[shownMode].name}
                      </span>
                    </span>
                    {dungeonNew ? <b class={cn(NEW_BADGE, 'top-[9%] right-[4%]')}>{t.lobby.newBadge}</b> : null}
                  </button>
                )}
                {/* the mode picker (spec v2.32.11 §1.3, now a still panel right above the 模式 button instead of a screen over the
                    circle): docs/SPEC-lobby-mode-panel.md — the modes as cards side by side (picking one sets it and closes), then 自訂, whose
                    card opens 建立房間 / 加入房間 in the same panel. No 配對 here — the match
                    starts only from 開始, which is off while this is open. ✕, the 模式 button again or Esc closes it. */}
                {picking && !queued && !opening ? (
                  /* the desktop panel is the owner's parchment (sprites/mode_panel.webp, 1613 × 915: its aspect at least, stretched
                     if the content is taller; the padding keeps clear of the gold rim and its centre stars); the phone keeps the
                     plain box */
                  <div
                    id="modePicker"
                    class={cn(
                      'theme-paper absolute bottom-[54px] left-1/2 flex origin-bottom -translate-x-1/2 flex-col gap-4 font-game text-fg',
                      phoneNow
                        ? 'w-max rounded-2xl border-2 border-edge bg-panel-solid p-4 shadow-[0_4px_0_rgb(2_7_15/0.45)] phone:max-h-[70vh] phone:w-[min(92vw,340px)] phone:overflow-y-auto phone:p-3'
                        : 'aspect-[1613/915] w-max min-w-[840px] bg-[length:100%_100%] bg-no-repeat px-12 pt-11 pb-10 drop-shadow-[0_4px_6px_rgb(2_7_15/0.45)]',
                      pickAnim && 'pointer-events-none',
                      pickAnim?.closing && 'animate-[mode-picker-out_150ms_ease-in_forwards]',
                    )}
                    style={phoneNow ? undefined : { backgroundImage: `url('${spriteUrl('mode_panel.webp')}')` }}
                  >
                    <div class={cn('relative flex items-center justify-center', !phoneNow && 'top-2')}>
                      {customOpen ? (
                        <button id="customBack" type="button" class="tap-bare absolute left-8 rounded-xs border-0 bg-transparent px-1 text-2xl phone:left-0 phone:-ml-2 phone:min-h-11 phone:min-w-11 leading-none font-bold text-[#9c6a2c]" title={t.common.back} aria-label={t.common.back} disabled={creating} onClick={() => setCustomOpen(false)}>
                          ←
                        </button>
                      ) : null}
                      <h2 class="m-0 text-[22px] font-bold en:font-heading en:font-medium">{customOpen ? t.lobby.modes.custom.name : t.lobby.chooseMode}</h2>
                      <button id="modesBack" type="button" class="tap-bare absolute right-8 rounded-xs border-0 bg-transparent px-1 text-2xl phone:right-0 phone:-mr-2 phone:min-h-11 phone:min-w-11 leading-none font-bold text-[#9c6a2c]" title={t.common.back} aria-label={t.common.back} disabled={creating} onClick={() => setView('main')}>
                        ✕
                      </button>
                    </div>
                    {customOpen ? (
                      /* the 自訂 layer: two big buttons, each with a line on what it does */
                      <div id="customRoom" class="my-auto grid w-full grid-cols-2 gap-6 px-4 pb-2 phone:grid-cols-1 phone:gap-3 phone:px-0 phone:pb-0">
                        <button
                          id="createRoom"
                          type="button"
                          class="focus-ring flex h-[220px] cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-edge bg-panel px-6 font-game text-fg hover:-translate-y-0.5 hover:border-edge-hi disabled:cursor-not-allowed disabled:text-muted phone:h-auto phone:gap-1.5 phone:rounded-xl phone:py-4"
                          disabled={creating}
                          onClick={() => void createRoom()}
                        >
                          <b class="text-[32px] phone:text-2xl">{creating ? t.lobby.creating : t.lobby.createRoom}</b>
                          <span class="text-base text-muted phone:text-sm">{t.lobby.createRoomDesc}</span>
                        </button>
                        <button
                          id="joinRoom"
                          type="button"
                          class="focus-ring flex h-[220px] cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-edge bg-panel px-6 font-game text-fg hover:-translate-y-0.5 hover:border-edge-hi phone:h-auto phone:gap-1.5 phone:rounded-xl phone:py-4"
                          onClick={() => setView('join')}
                        >
                          <b class="text-[32px] phone:text-2xl">{t.lobby.joinRoom}</b>
                          <span class="text-base text-muted phone:text-sm">{t.lobby.joinRoomDesc}</span>
                        </button>
                      </div>
                    ) : (
                      (() => {
                        /* a card on the desktop: the owner's frame (MODE_FRAME) round the painting and the text (CARD_ART / CARD_TEXT) */
                        const desktopCard = (id: LobbyMode['id'] | 'custom') => {
                          const lockedRanked = id === 'ranked' && !rankedReady;
                          const art = id === 'custom' ? 'custom' : id === 'dungeon' && dungeonArtBad.card ? undefined : MODE_ART[id];
                          const picked = id === currentMode;
                          return (
                            <button
                              key={id}
                              id={`mode-${id}`}
                              type="button"
                              aria-pressed={id === 'custom' ? undefined : picked}
                              disabled={lockedRanked}
                              class={cn(
                                'focus-ring relative block aspect-[858/1295] cursor-pointer border-0 bg-transparent p-0 text-left font-game text-fg transition-[transform,scale,translate,filter,opacity] duration-[160ms] disabled:cursor-not-allowed disabled:opacity-60',
                                /* the picked card lifts and glows; the others step back (dimmer, greyer) until hovered */
                                picked
                                  ? '-translate-y-1 scale-[1.03] [filter:drop-shadow(0_0_4px_rgb(240_169_58/0.6))_drop-shadow(0_0_15px_rgb(240_169_58/0.35))]'
                                  : 'brightness-90 saturate-[0.8] enabled:hover:-translate-y-0.5 enabled:hover:brightness-100 enabled:hover:saturate-100',
                                pickAnim?.id === id && 'animate-[mode-card-pick_160ms_ease-out]',
                                pickAnim?.id && id !== pickAnim.id && 'opacity-40',
                              )}
                              onClick={() => (id === 'custom' ? setCustomOpen(true) : pickMode(id))}
                            >
                              {/* the painting in the frame's upper window (副本's did not load: its colour and weapon icon), the text in its lower one */}
                              {art ? (
                                <img src={spriteUrl(`mode_${art}.webp`)} alt="" class="absolute object-cover" style={CARD_ART} draggable={false} onError={id === 'dungeon' ? () => setDungeonArtBad((b) => ({ ...b, card: true })) : undefined} />
                              ) : (
                                <span class={cn('absolute flex items-center justify-center text-white/90', MODE_GRADIENT[id as 'dungeon'])} style={CARD_ART} aria-hidden="true">
                                  <WeaponIcon weapon={LOBBY_MODES.find((md) => md.id === id)!.icon} size={64} />
                                </span>
                              )}
                              <span class="absolute flex flex-col gap-1 bg-panel-solid px-[6%] pt-[5%] pb-[6%]" style={CARD_TEXT}>
                                <span class="flex items-baseline justify-between gap-2">
                                  <b class="text-xl leading-tight">{t.lobby.modes[id].name}</b>
                                  <span class="text-sm text-muted">{t.lobby.modes[id].players}</span>
                                </span>
                                <span class="text-sm leading-snug text-muted">{lockedRanked && rk ? t.lobby.rankedLocked(rk.weapons, rk.need) : t.lobby.modes[id].desc}</span>
                                <span class="mt-auto flex flex-col gap-1 pt-1">
                                  {t.lobby.modes[id].rules.map((r, k) => (
                                    <span key={r} class="flex items-center gap-1 text-[12px] leading-tight font-bold whitespace-nowrap">
                                      <RuleIcon name={RULE_ICONS[id][k]!} />
                                      {r}
                                    </span>
                                  ))}
                                </span>
                              </span>
                              {pickAnim?.id === id
                                ? /* the confirm beat: a white flash on each gem (top and bottom centre of the frame) */
                                  ['top-[7.4%]', 'top-[96.4%]'].map((top) => (
                                    <span key={top} aria-hidden="true" class={cn('pointer-events-none absolute left-1/2 aspect-square w-[22%] -translate-1/2 rounded-full bg-[radial-gradient(circle,#fff_0%,rgb(255_244_200/0.85)_30%,transparent_68%)] opacity-0 animate-[mode-gem-flash_220ms_ease-out]', top)} />
                                  ))
                                : null}
                              <img src={spriteUrl(`mode_frame_${MODE_FRAME[id]}${picked ? '_on' : ''}.webp`)} alt="" class="pointer-events-none absolute inset-0 h-full w-full" draggable={false} />
                              {picked ? (
                                /* the picked mode: a gold disc with a white tick in the painting's top-right corner (pops in on the confirm beat) */
                                <svg aria-hidden="true" viewBox="0 0 32 32" class={cn('pointer-events-none absolute top-[12.5%] right-[8.5%] h-[9%] w-auto drop-shadow-[0_2px_3px_rgb(59_42_30/0.45)]', pickAnim?.id === id && 'animate-[mode-tick-pop_200ms_cubic-bezier(0.3,1.6,0.5,1)]')}>
                                  <defs>
                                    <linearGradient id="modeTickGold" x1="0" y1="0" x2="0" y2="1">
                                      <stop offset="0" stop-color="#ffe08a" />
                                      <stop offset="1" stop-color="#d9962e" />
                                    </linearGradient>
                                  </defs>
                                  <circle cx="16" cy="16" r="14.5" fill="url(#modeTickGold)" stroke="#9c6a2c" stroke-width="2" />
                                  <circle cx="16" cy="16" r="11.5" fill="none" stroke="#fff4c8" stroke-width="1" opacity="0.7" />
                                  <path d="M9.5 16.5l4.5 4.5 8.5-9" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />
                                </svg>
                              ) : null}
                              {id === 'dungeon' && dungeonNew ? <b class={cn(NEW_BADGE, 'top-1 -right-1')}>{t.lobby.newBadge}</b> : null}
                            </button>
                          );
                        };
                        const cards = [
                          ...LOBBY_MODES.filter((md) => (md.id !== 'ranked' || season !== null) && (md.id !== 'dungeon' || dungeonOpen)).map((md) => md.id),
                          'custom' as const,
                        ];
                        return (
                          <div
                            id="modeCards"
                            class={cn('grid gap-3 phone:grid-cols-1', phoneNow ? 'grid-cols-[repeat(var(--cols),210px)]' : 'mx-auto grid-cols-[repeat(var(--cols),230px)]')}
                            style={{ '--cols': String(cards.length) }}
                          >
                            {cards.map((id) => {
                              if (!phoneNow) return desktopCard(id);
                              const lockedRanked = id === 'ranked' && !rankedReady;
                              const art = id === 'custom' ? undefined : PHONE_MODE_ART[id];
                              return (
                                <button
                                  key={id}
                                  id={`mode-${id}`}
                                  type="button"
                                  aria-pressed={id === 'custom' ? undefined : id === currentMode}
                                  disabled={lockedRanked}
                                  class={cn(
                                    'focus-ring relative flex cursor-pointer flex-col overflow-hidden rounded-xl border-2 bg-transparent p-0 text-left font-game text-fg transition-[transform,border-color] duration-[120ms] hover:-translate-y-0.5 hover:bg-[rgb(59_42_30/0.05)] disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0 disabled:hover:bg-transparent',
                                    id === currentMode ? 'border-gold shadow-[0_0_0_3px_rgb(255_209_102/0.5)]' : 'border-edge hover:border-edge-hi',
                                  )}
                                  onClick={() => (id === 'custom' ? setCustomOpen(true) : pickMode(id))}
                                >
                                  {art ? (
                                    <img src={spriteUrl(`mode_${art}.webp`)} alt="" class="block aspect-[2/1] w-full object-cover phone:aspect-[3/1]" draggable={false} />
                                  ) : (
                                    /* no painting on the phone's card for this mode: its colour as a gradient */
                                    <span class={cn('flex aspect-[2/1] w-full items-center justify-center text-5xl text-white/90 phone:aspect-[3/1]', MODE_GRADIENT[id as 'dungeon' | 'custom'])} aria-hidden="true">
                                      {id === 'custom' ? '✦' : <WeaponIcon weapon={LOBBY_MODES.find((md) => md.id === id)!.icon} size={56} />}
                                    </span>
                                  )}
                                  <span class="flex flex-1 flex-col gap-1 px-3 pt-2.5 pb-3">
                                    <span class="flex items-baseline justify-between gap-2">
                                      <b class="text-xl leading-tight">{t.lobby.modes[id].name}</b>
                                      <span class="text-sm text-muted">{t.lobby.modes[id].players}</span>
                                    </span>
                                    <span class="text-sm leading-snug text-muted">{lockedRanked && rk ? t.lobby.rankedLocked(rk.weapons, rk.need) : t.lobby.modes[id].desc}</span>
                                    <span class="mt-auto flex flex-wrap gap-1.5 pt-1">
                                      {t.lobby.modes[id].rules.map((r) => (
                                        <span key={r} class="rounded-full border border-edge bg-[rgb(59_42_30/0.06)] px-2 py-0.5 text-[13px] leading-tight font-bold">
                                          {r}
                                        </span>
                                      ))}
                                    </span>
                                  </span>
                                  {id === 'dungeon' && dungeonNew ? <b class={cn(NEW_BADGE, 'top-1.5 right-1.5')}>{t.lobby.newBadge}</b> : null}
                                </button>
                              );
                            })}
                          </div>
                        );
                      })()
                    )}
                  </div>
                ) : null}
              </div>
              {/* v2.35.1 under the mode button (its anchor + half its 48px height + 12px), not the panel's bottom it now overlaps */}
              {status ? (
                <div class="absolute inset-x-0 top-[calc(50%+70cqw+108px)] text-center text-[13px] text-muted phone:top-[calc(100%+72px)]" role="status">
                  {status}
                </div>
              ) : null}
            </>
          )}
          {joining ? null : <LobbyCircle mode={circleMode} hue={MODE_HUE[shownMode]} fillMs={MODES[p.mode].botFillAfterMs} gem={gemAnchor} fx={circleFx} />}
          {joining ? null : <CharacterCorner swing={charSwing} />}
        </div>
      </main>
      {/* the left column, from the top-left corner down: the player card, then the 活動 panel under it */}
      <div id="leftColumn" class="absolute top-4 left-[22px] flex w-[272px] flex-col gap-2.5 phone:contents">
        {/* the player card on the owner's gold strip (sprites/player_card.webp, drawn whole at its own 2045:610, so the
             round left end and the star / rune corner never stretch; the avatar sits in the round end).
             At the top of the left column: an avatar (the account
             picture, else the wizard's head) beside the name (the session's handle; a name field only without the account API or with ?auto=1) with the level under it. v2.39.3:
             no XP bar (the results screen has it); a guest with providers gets 登入以保留戰績 under the name. */}
        {/* the whole card opens 戰績 (/me), zooming into it — except clicks / keys in the name field, the sign-in
             button and its menu. Hover / press like the nav buttons under it (.btn-paint: a touch brighter, sinks 2px
             while pressed) */}
          <div
            id="playerCard"
            ref={phoneCardRef}
            role="button"
            tabIndex={0}
            title={t.lobby.viewStats}
            class={cn('theme-paper focus-ring relative flex aspect-[2045/610] cursor-pointer flex-col justify-center phone:z-10 phone:order-2 phone:min-w-0 phone:flex-1 phone:max-w-[272px] bg-no-repeat pt-[7px] pr-9 pl-3 font-game text-fg hover:brightness-[1.08] active:translate-y-0.5', signInOpen && 'z-20', locked && 'cursor-default')}
            style={{ backgroundImage: `url('${spriteUrl('player_card.webp')}')`, backgroundSize: '100% 100%' }}
            aria-disabled={locked || undefined}
            onClick={(e) => {
              if (locked || (e.target as HTMLElement).closest('input, #signInToKeep, #accountMenu')) return;
              openPage(e.currentTarget, () => navigate('/me'));
            }}
            onKeyDown={(e) => {
              if (locked || e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
              e.preventDefault();
              openPage(e.currentTarget, () => navigate('/me'));
            }}
          >
            <div class="flex items-center gap-3">
              {/* docs/SPEC-avatar-picker.md: the avatar picked on /me, else the default avatar (PlayerAvatar); no overflow-hidden here: the frame (docs/SPEC-avatar-frames.md) spills out */}
              <div id="playerAvatar" class="relative size-14 flex-none rounded-full border-[3px] border-rim shadow-[0_2px_0_rgb(2_7_15/0.35)]">
                <PlayerAvatar size={50} fill />
                {/* the level tag sits on the avatar's bottom edge, so the name keeps the whole width and the text stays two lines
                    (name, then rank or sign-in): the card's art has room for two */}
                {prog ? (
                  <span
                    id="playerLevel"
                    class="absolute -bottom-2 left-1/2 flex h-[20px] -translate-x-1/2 items-center border-0 border-solid px-2.5 text-xs leading-none font-bold whitespace-nowrap text-[#4a2f00]"
                    style={{ borderImageSource: `url('${spriteUrl('level_tag.webp')}')`, borderImageSlice: '0 30 fill', borderImageWidth: '0 9px', borderImageRepeat: 'stretch' }}
                  >
                    Lv {prog.level}
                  </span>
                ) : null}
              </div>
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                {nickField ? (
                <input
                  id="nick"
                  class="w-full min-w-0 border-0 border-b-2 border-[#c9a96b] bg-transparent px-0.5 py-0.5 text-left font-game text-xl font-bold text-fg outline-none placeholder:font-medium placeholder:text-faint focus:border-[#9a6a00]"
                  ref={nickEl}
                  maxLength={12}
                  placeholder={t.lobby.yourNick}
                  aria-label={t.lobby.nick}
                  autoComplete="off"
                  spellcheck={false}
                  hidden={handle !== null}
                  disabled={queued}
                  value={p.nick}
                  onInput={(e) => prefs.set({ nick: e.currentTarget.value })}
                  onKeyDown={(e) => e.key === 'Enter' && play()}
                />
                ) : null}
                {handle !== null ? (
                  <b id="handleName" class="block overflow-hidden text-lg leading-tight text-ellipsis whitespace-nowrap">
                    {handle}
                  </b>
                ) : nickField ? null : (
                  <b id="handleName" class="block text-lg leading-tight font-medium text-faint">
                    {t.common.guest}
                  </b>
                )}
                {/* the rank or 登入以保留戰績 under the name (the level is on the avatar): the card's art is one fixed-height strip */}
                <span class="flex flex-wrap items-center gap-1.5 empty:hidden">
                {prog && prog.trophies !== undefined ? <TrophyChip trophies={prog.trophies} arena={prog.arena ?? 1} /> : null}
                {canSignIn ? (
                  <button id="signInToKeep" type="button" class="tap-frame self-start rounded-md border-2 border-edge bg-transparent px-2 py-px font-game text-sm font-bold text-fg" onClick={() => setSignInOpen(!signInOpen)}>
                    {/* docs/SPEC-newcomer-lobby-entry.md §1.1: before the tutorial / any match, likely an old player on a new browser */}
                    {account?.tutorialDone ? t.account.signInToKeep : t.account.haveAccount}
                  </button>
                ) : null}
                </span>
              </div>
            </div>
            {signInOpen && canSignIn ? <AccountMenu account={account!} onClose={() => setSignInOpen(false)} class="absolute top-full left-0" /> : null}
          </div>
        {/* the 活動 panel's frame: the owner's parchment (sprites/event_frame.webp, 561 × 701) as a 9-slice at 272/561 —
            the ribbon, gem, quill and seal stay whole in the 215px top and bottom slices, only the plain paper between stretches.
            Each row's title gets the room: its tag sits on the icon's corner, and the title may take two lines (only the
            subtitle is cut, the ▾ shows it whole) */}
        <section
          id="events"
          class={cn('theme-paper phone:order-5 phone:basis-full phone:mt-2 flex min-h-[214px] w-full flex-col gap-4 border-0 border-solid px-[27px] pt-[43px] pb-[66px] font-game text-fg')}
          style={{ borderImageSource: `url('${spriteUrl('event_frame.webp')}')`, borderImageSlice: '215 55 fill', borderImageWidth: '104px 26.5px', borderImageRepeat: 'stretch' }}
          aria-label={t.lobby.events}
        >
          {/* the title centred on the parchment; the count stays at the right */}
          <h2 class="relative m-0 -mt-2.5 flex items-center justify-center text-2xl font-bold en:font-heading en:font-medium">
            {t.lobby.events}
            <span class="absolute right-0 font-game text-xs font-normal text-muted">{t.lobby.eventCount(events.length)}</span>
          </h2>
          {/* each event is one line (its subtitle cut with …); its ▾ opens it — the subtitle in full and, for 每日任務, the
              quest list — one at a time. A row with a page still goes there on a click of its text; 副本開放 picks 副本. */}
          {events.map((ev) => {
            const q = ev.id === 'daily' ? me?.quests : undefined;
            const badge = q ? `${questsDone(q)}/3` : ev.id === 'dungeon' && !dungeonNew ? '' : t.lobby.eventList[ev.id].badge;
            const open = openEvent === ev.id;
            const toggle = () => setOpenEvent(open ? null : ev.id);
            const text = t.lobby.eventList[ev.id];
            const main = (
              <>
                {/* the icon on its purple box; the tag (NEW, 1/3) on a gold pill at the box's top-left corner */}
                <span class="relative flex size-10 flex-none items-center justify-center bg-contain bg-no-repeat" style={{ backgroundImage: `url('${spriteUrl('event_icon_box.webp')}')` }}>
                  <img class="size-8 object-contain" src={spriteUrl(ev.icon)} alt="" draggable={false} />
                  {badge ? (
                    <span class="absolute -top-2 -left-2 bg-no-repeat px-1.5 py-px text-[10px] leading-tight font-bold whitespace-nowrap text-[#1b1300]" style={{ backgroundImage: `url('${spriteUrl('event_tag.webp')}')`, backgroundSize: '100% 100%' }}>
                      {badge}
                    </span>
                  ) : null}
                </span>
                <span class="flex min-w-0 flex-1 flex-col gap-1">
                  <b class={cn('text-[15px] leading-tight', !open && 'line-clamp-2')} title={open ? undefined : text.title}>
                    {text.title}
                  </b>
                  <span class={cn('text-xs text-muted', !open && 'overflow-hidden text-ellipsis whitespace-nowrap')} title={open ? undefined : text.sub}>
                    {text.sub}
                  </span>
                </span>
              </>
            );
            const mainClass = 'flex min-w-0 flex-1 cursor-pointer items-center gap-3 border-0 bg-transparent p-0 text-left font-game text-fg';
            return (
              /* the row on its plate (sprites/event_row.webp, 619 × 112, a 9-slice: the purple end caps keep their shape) */
              <div
                key={ev.id}
                id={`event-${ev.id}`}
                class={cn('flex w-full flex-col border-0 border-solid py-2.5 pr-3 pl-3.5 hover:brightness-[1.08]', !ev.to && !ev.pick && !q && 'opacity-75')}
                style={{ borderImageSource: `url('${spriteUrl('event_row.webp')}')`, borderImageSlice: '40 70 fill', borderImageWidth: '18px 31px', borderImageRepeat: 'stretch' }}
              >
                <div class="flex items-center gap-1">
                  {ev.pick ? (
                    <button type="button" class={cn(mainClass, 'focus-ring')} onClick={() => pickFromEvent(ev.pick!)}>
                      {main}
                    </button>
                  ) : ev.to ? (
                    <button type="button" class={cn(mainClass, 'focus-ring')} onClick={(e) => openPage(e.currentTarget, () => navigate(ev.to!))}>
                      {main}
                    </button>
                  ) : (
                    <div class={mainClass} onClick={toggle}>
                      {main}
                    </div>
                  )}
                  <button
                    type="button"
                    class="focus-ring flex size-5 flex-none cursor-pointer items-center justify-center rounded-md phone:-m-3 phone:size-11 border-0 bg-transparent p-0 text-muted hover:text-fg"
                    aria-expanded={open}
                    aria-label={open ? t.lobby.eventCollapse : t.lobby.eventExpand}
                    title={open ? t.lobby.eventCollapse : t.lobby.eventExpand}
                    onClick={toggle}
                  >
                    <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" class={cn('transition-transform duration-150', open && 'rotate-180')} aria-hidden="true">
                      <path d="M2 4l4 4 4-4" />
                    </svg>
                  </button>
                </div>
                {/* the quest list slides open and shut (its row's height eases between 0 and its own; reduced motion: at once) */}
                {q ? (
                  <div
                    class={cn('grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none', open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}
                    inert={!open}
                    aria-hidden={!open}
                  >
                  <div class="min-h-0 overflow-hidden">
                  <ul id="dailyQuests" class="m-0 flex w-full list-none flex-col gap-2 p-0 pt-2 text-xs">
                    {(
                      [
                        ['daily', Number(q.won), 1, COIN_TAG_COINS.daily],
                        ['matches', q.matches, QUEST_MATCHES, COIN_TAG_COINS.questMatches],
                        ['hits', q.hits, QUEST_HITS, COIN_TAG_COINS.questHits],
                        ['all', questsDone(q), 3, COIN_TAG_COINS.questAll],
                      ] as const
                    ).map(([k, n, of, coins]) => (
                      <li key={k} class={cn('flex items-center gap-1.5', n >= of && 'text-muted line-through')}>
                        <img class={cn('size-5 flex-none object-contain', n >= of && 'opacity-60')} src={spriteUrl(QUEST_ICON[k])} alt="" draggable={false} />
                        <span class="flex-1">{t.lobby.quests[k]}</span>
                        <span>
                          {Math.min(n, of)}/{of}
                        </span>
                        <span class="flex items-center gap-0.5 font-bold">
                          +{coins}
                          <SoftCurrencyIcon size={14} />
                        </span>
                      </li>
                    ))}
                  </ul>
                  </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </section>
      </div>
      {/* the logo: top centre, above the magic circle */}
      <header class="pointer-events-none absolute -top-1.5 left-1/2 flex -translate-x-1/2 items-center phone:relative phone:top-auto phone:left-auto phone:order-1 phone:basis-full phone:translate-x-0 phone:justify-center">
        <h1 class="logo w-[205px] phone:w-[132px]">
          <img src="/assets/logo.svg" alt="TypeWizard" />
        </h1>
      </header>
      <footer class="absolute right-[22px] bottom-4 flex gap-2 text-xs text-muted phone:relative phone:right-auto phone:bottom-auto phone:order-6 phone:basis-full phone:flex-wrap phone:items-center phone:justify-center phone:gap-y-0 phone:pt-2 phone:[text-shadow:0_0_3px_rgb(2_7_15/0.9),0_1px_2px_rgb(2_7_15/0.9)] phone:[&_a]:py-2.5">
        <span id="lobbyVersion">{VERSION}</span>
        <span aria-hidden="true">·</span>
        {/* SPEC-seo-basics §3: the static help pages are English only (no #en half), so no staticPageUrl.
            docs/SPEC-embed-crazygames.md §1.4: they link back to the playable site — not where the platform has no site links. */}
        {platform.siteLinks ? (
          <>
            <a id="lobbyHowToPlay" class="text-muted no-underline hover:text-fg hover:underline" href="/how-to-play.html" target="_blank" rel="noopener">
              {t.common.howToPlay}
            </a>
            <span aria-hidden="true">·</span>
            <a id="lobbyFaq" class="text-muted no-underline hover:text-fg hover:underline" href="/faq.html" target="_blank" rel="noopener">
              {t.common.faq}
            </a>
            <span aria-hidden="true">·</span>
          </>
        ) : null}
        <a id="lobbyFoot"class="text-muted no-underline hover:text-fg hover:underline" href={staticPageUrl('/privacy.html')} target="_blank" rel="noopener">
          {t.common.privacy}
        </a>
        <span aria-hidden="true">·</span>
        <a id="lobbyTerms" class="text-muted no-underline hover:text-fg hover:underline" href={staticPageUrl('/terms.html')} target="_blank" rel="noopener">
          {t.common.terms}
        </a>
      </footer>
      {/* v2.32.11 top right: the coins (魔力碎片, earned in play; docs/SPEC-shop-wizard-redo.md §3: no gems), then to their
          right a row of bare icons — 商店, 信件, (GM,) 設定 (components/Nav.tsx LobbyNav).
          v2.39.3: no account button (sign-in is on the player card; SPEC-guest-name-and-pages §1.6: the account's management on /settings) */}
      <div id="topRight" class="absolute top-[26px] right-4 z-12 flex items-start gap-3 phone:contents">
        {/* the icon tiles' gold rims (their art starts ~4px into the 74px buttons) and the coin pill line up with the top of
            the player card's gold rim (~30px down; its star sticks out above), not the star */}
        {account && me ? <ShardPill value={me.inventory?.coins ?? 0} class="mt-1 phone:relative phone:z-10 phone:order-3 phone:ml-auto phone:mt-0" /> : null}
        <LobbyNav class={PHONE_NAV} />
      </div>
      {seasonOpen && rk && season !== null ? (
        <SeasonDialog
          season={season}
          ready={rankedReady}
          seed={rk.seed}
          weapons={rk.weapons}
          need={rk.need}
          onRanked={() => {
            prefs.setLobbyMode('ranked');
            closeSeason();
          }}
          onClose={closeSeason}
        />
      ) : null}
    </div>
  );
}
