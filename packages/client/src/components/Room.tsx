import { cn } from 'cn';
import { WeaponIcon } from './WeaponIcon.js';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  MODES,
  ROOM_BOT_WPM,
  ROOM_BOT_WPM_STEP,
  NAME_MAX_LEN,
  NAME_MIN_LEN,
  ROOM_WORDS_MAX,
  V7000_LEVELS,
  WEAPON_IDS,
  WORD_TIER_MIN,
  WORD_TIERS,
  parseWordList,
  wordListId,
  type GameMode,
  type LobbyRoomState,
  type RoomMember,
  type RoomSettings,
  type WeaponId,
  type WordCatalog,
  type WordListPick,
} from '@typewizard/shared';
import { useT, wordListLabel, type Dict } from '../i18n/index.js';
import { WEAPON_COLOR, hex } from '../theme.js';
import type { WeaponLocks } from '../account/loadout.js';
import { WizardFigure } from './WizardFigure.js';
import { outfitOf } from '../scene/outfits/index.js';
import { SavedWordLists } from './WordLists.js';
import { platform } from '../platform.js';
import { roomItems } from '../share.js';
import { ShareMenu } from './ShareMenu.js';
import { usePhone } from '../phone/mode.js';

/** A locked weapon's padlock. */
const LOCK_SVG =
  '<svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M4 7V5a4 4 0 0 1 8 0v2" fill="none" stroke="currentColor" stroke-width="2"/>' +
  '<rect x="2.5" y="7" width="11" height="8" rx="1.5" fill="currentColor"/></svg>';

/** v2.19 private rooms and practice: the pieces of /room/CODE and of the lobby's two panels. */

const CROWN_SVG =
  '<svg viewBox="0 0 10 8" width="20" height="16" aria-hidden="true" shape-rendering="crispEdges">' +
  '<path d="M0 1h1v1h1v1h1V1h1V0h2v1h1v2h1V2h1V1h1v7H0z" fill="#ffd34d"/><path d="M1 6h8v1H1z" fill="#a8791a"/></svg>';

const ON = 'border-(--wc) shadow-[0_0_10px_-2px_var(--wc)]';
const OFF = 'border-edge enabled:hover:border-edge-hi disabled:opacity-45';
export const CARD = 'border-2 border-edge bg-[rgb(5_13_26/0.55)] px-3.5 py-3';
const WBTN = 'relative flex cursor-pointer items-center justify-center rounded-xs border-2 bg-field p-0 focus-ring disabled:cursor-default';
export const RADIO = 'inline-flex cursor-pointer items-center gap-1.5 text-[15px] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-white';
export const RIN = 'm-0 w-auto flex-none p-0 accent-gold disabled:cursor-default';
/** docs/SPEC-mobile-playable.md §1.7: on a phone a thumb's height, and 16 px text (iOS zooms the page into a smaller field). */
const SELECT = 'rounded-xs border-2 border-edge bg-field px-1.5 py-1 text-sm text-fg outline-none focus:border-gold disabled:opacity-60 phone:min-h-11 phone:text-base';
export const TEXTAREA = 'max-h-[220px] min-h-[84px] w-full resize-y rounded-xs border-2 border-edge bg-field px-2.5 py-2 font-game text-sm leading-[1.4] text-fg outline-none phone:text-base read-only:resize-none read-only:text-[#c6cede] focus:border-gold';

export function Crown() {
  const t = useT();
  return <span class="flex flex-none" title={t.room.host} dangerouslySetInnerHTML={{ __html: CROWN_SVG }} />;
}

/** The big code and 邀請: the invite menu (docs/SPEC-share-menu.md §1.4: copy the link, copy the code, X, Reddit, Bluesky). */
export function RoomCode({ code }: { code: string }) {
  const t = useT();
  // docs/SPEC-room-spectate.md: in the frame's header (the seats, the spectators and the word-list tools need the body's height)
  return (
    // docs/SPEC-mobile-playable.md §1.7: on a phone the header's second row — the hint over the code and 邀請
    <div class="flex flex-none items-center gap-3.5 phone:flex-1 phone:basis-full phone:flex-wrap phone:justify-center phone:gap-x-4 phone:gap-y-1 phone:pb-0.5">
      <span class="text-[13px] text-muted phone:basis-full phone:text-center">{t.room.shareHint}</span>
      <b id="roomCode" class="-mr-[0.25em] text-[36px] leading-none phone:text-[32px] font-extrabold tracking-[0.25em] text-gold text-shadow-[2px_2px_0_#4a3400]" aria-label={t.room.codeAria(code.split('').join(' '))}>
        {code}
      </b>
      {/* docs/SPEC-embed-crazygames.md §1.4: the link is the playable site's /room/CODE — the code alone where the platform has no site links */}
      {platform.siteLinks ? <ShareMenu id="roomInvite" label={t.room.inviteButton} items={roomItems(location.origin, code, t.room.invite(code))} class="btn-plain phone:min-h-11" /> : null}
    </div>
  );
}

/** Pixel icons of the seat cards' small buttons (docs/SPEC-room-spectate.md): out of the room, change of outfit, watch, sit down. */
const KICK_SVG =
  '<svg viewBox="0 0 11 9" width="14" height="12" aria-hidden="true" shape-rendering="crispEdges"><path d="M0 0h5v1H1v7h4v1H0z" fill="currentColor"/><path d="M3 4h5V2h1v1h1v1h1v1h-1v1H9v1H8V5H3z" fill="currentColor"/></svg>';
const DRESS_SVG =
  '<svg viewBox="0 0 12 10" width="15" height="13" aria-hidden="true"><path d="M4 0h1.2a.8.8 0 0 0 1.6 0H8l4 3-1.8 2.2L9 4.4V10H3V4.4L1.8 5.2 0 3z" fill="currentColor"/></svg>';
export const EYE_SVG =
  '<svg viewBox="0 0 11 7" width="22" height="14" aria-hidden="true" shape-rendering="crispEdges"><path d="M3 0h5v1h2v1h1v3h-1v1H8v1H3V6H1V5H0V2h1V1h2z" fill="currentColor"/><path d="M3 1h5v1h1v1h1v1H9v1H8v1H3V5H2V4H1V3h1V2h1z" fill="#f4ead2"/><path d="M4 2h3v3H4z" fill="currentColor"/><path d="M5 3h1v1H5z" fill="#f4ead2"/></svg>';
const UP_SVG = '<svg viewBox="0 0 7 7" width="21" height="21" aria-hidden="true" shape-rendering="crispEdges"><path d="M3 0h1v1h1v1h1v1h1v1H5v3H2V4H0V3h1V2h1V1h1z" fill="currentColor"/></svg>';

/**
 * A seat's small corner button: faint until the card is hovered (or the button focused). docs/SPEC-mobile-playable.md §1.7:
 * a phone has no hover — always shown, and a 44 px touch area around the small button (`before`).
 */
const ICON_BTN =
  "tap-frame flex size-6 items-center justify-center rounded-xs border-2 border-edge bg-panel-solid p-0 font-game text-xs leading-none text-muted opacity-35 transition-opacity group-hover:opacity-100 hover:text-fg focus-visible:opacity-100 phone:relative phone:opacity-100 phone:before:absolute phone:before:-inset-2.5 phone:before:content-['']";
const READY_RING = 'border-[#e0a930] shadow-[0_0_0_1px_rgb(242_198_109/0.5),0_0_14px_rgb(242_190_80/0.45)]';

/** What a member's corner buttons do (the room page wires them to the client). */
interface SeatActions {
  onWeapon: (w: WeaponId) => void;
  onBotWeapon: (id: string, w: WeaponId) => void;
  onRemoveBot: (id: string) => void;
  onKick: (id: string) => void;
  onDress: () => void;
}

function Icon({ svg, class: cls }: { svg: string; class?: string }) {
  return <span class={cn('flex', cls)} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** The corner buttons of a member: the host removes a bot or sends a human out, I change my outfit (docs/SPEC-room-spectate.md §1.4, §1.7). */
function Corner({ m, mine, isHost, waiting, a, inline = false }: { m: RoomMember; mine: boolean; isHost: boolean; waiting: boolean; a: SeatActions; inline?: boolean }) {
  const t = useT();
  const kick = isHost && waiting && !mine && !m.isBot;
  const dress = mine && waiting;
  const remove = isHost && m.isBot;
  if (!kick && !dress && !remove) return null;
  return (
    <span class={cn('flex gap-1', inline ? 'ml-1' : 'absolute top-1 right-1')}>
      {dress ? (
        <button type="button" data-dress class={ICON_BTN} title={t.room.dress} aria-label={t.room.dress} onClick={a.onDress}>
          <Icon svg={DRESS_SVG} />
        </button>
      ) : null}
      {kick ? (
        <button type="button" data-kick={m.id} class={cn(ICON_BTN, 'hover:text-[#9b2335]')} title={t.room.kick} aria-label={t.room.kickNamed(m.nick)} onClick={() => a.onKick(m.id)}>
          <Icon svg={KICK_SVG} />
        </button>
      ) : null}
      {remove ? (
        <button type="button" class={ICON_BTN} title={t.room.removeBot} aria-label={t.room.removeNamed(m.nick)} onClick={() => a.onRemoveBot(m.id)}>
          ✕
        </button>
      ) : null}
    </span>
  );
}

/** The name line: crown, name, (you). */
function NameLine({ m, mine, small }: { m: RoomMember; mine: boolean; small?: boolean }) {
  const t = useT();
  return (
    <span class={cn('flex max-w-full items-center gap-1.5 overflow-hidden whitespace-nowrap [&_b]:overflow-hidden [&_b]:text-ellipsis', small ? 'text-[13px]' : 'text-[15px]')}>
      {m.host ? <Crown /> : null}
      <b>{m.nick}</b>
      {mine ? <small class="text-self">{t.room.you}</small> : null}
    </span>
  );
}

/**
 * A member's wizard: in their outfit (docs/SPEC-room-spectate.md §1.7); another human's weapon stays hidden until the start
 * (v2.34.7 §3) — drawn without a staff.
 */
function MemberFigure({ m, mine, scale }: { m: RoomMember; mine: boolean; scale: number }) {
  return <WizardFigure weapon={m.weapon ?? 'wand'} staff={!!m.weapon} outfit={outfitOf(m.cosmetics)} scale={scale} animate={mine} />;
}

/** A battle seat taken: the wizard standing on it, name, level (a bot: its speed), the weapon. */
function SeatCard({ m, mine, isHost, waiting, locks, a }: { m: RoomMember; mine: boolean; isHost: boolean; waiting: boolean; locks: WeaponLocks; a: SeatActions }) {
  // I pick my own weapon; the host picks each bot's own.
  const canPick = mine || (m.isBot && isHost);
  const pick = (w: WeaponId) => (mine ? a.onWeapon(w) : a.onBotWeapon(m.id, w));
  const t = useT();
  // docs/SPEC-mobile-playable.md §1.7: a phone has no hover for a locked weapon's tooltip — a tap shows the same words under
  // the weapons, a tap anywhere else hides them
  const phone = usePhone();
  const [tip, setTip] = useState<WeaponId | null>(null);
  useEffect(() => {
    if (!tip) return;
    const off = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.(`[data-member="${m.id}"] [data-weapon="${tip}"]`)) setTip(null);
    };
    document.addEventListener('pointerdown', off, true);
    return () => document.removeEventListener('pointerdown', off, true);
  }, [tip]);
  const tipLock = phone && tip ? locks[tip] : undefined;
  return (
    <div
      class={cn(
        'group relative flex min-w-0 flex-col items-center gap-1 border-2 bg-[rgb(5_13_26/0.6)] px-2 pt-2 pb-2 transition-[border-color,box-shadow] duration-200 phone:flex-row phone:gap-2',
        // docs/SPEC-room-ready.md: a ready player's card turns gold for everyone (no words)
        m.ready ? READY_RING : mine ? 'border-[rgb(94_224_160/0.45)]' : 'border-rule',
      )}
      data-member={m.id}
      data-ready={m.ready ? '1' : undefined}
    >
      <Corner m={m} mine={mine} isHost={isHost} waiting={waiting} a={a} />
      <span class="flex h-[94px] items-end justify-center phone:-mx-1.5">
        <MemberFigure m={m} mine={mine} scale={3} />
      </span>
      {/* docs/SPEC-mobile-playable.md §1.7: on a phone the card lies on its side — the wizard, then name, level and the
          weapons (thumb-size) beside it; `contents` on the desktop */}
      <div class="contents phone:flex phone:min-w-0 phone:flex-1 phone:flex-col phone:items-start phone:gap-0.5 phone:[&>span:first-child]:pr-7">
        <NameLine m={m} mine={mine} />
        <small class="-mt-0.5 text-xs text-muted">{m.isBot ? `${m.wpm ?? '?'} WPM · Lv ${m.level}` : `Lv ${m.level}`}</small>
        <span class="mt-1 flex h-8 items-center gap-1 phone:h-auto phone:flex-wrap">
          {canPick ? (
            // docs/SPEC-shop-wizard-redo.md §2: a weapon off the shelves I do not have is not offered (a bot may still get it)
            WEAPON_IDS.filter((w) => !(mine && locks[w]?.hidden)).map((w) => {
              const lock = mine ? locks[w] : undefined;
              const chosen = w === m.weapon;
              return (
                <button
                  key={w}
                  type="button"
                  class={cn(WBTN, 'size-8 [&>span:first-child]:scale-90 phone:size-11 phone:[&>span:first-child]:scale-110', chosen ? ON : OFF, lock && 'opacity-45')}
                  style={`--wc:${hex(WEAPON_COLOR[w])}`}
                  disabled={!!lock && !phone}
                  aria-disabled={phone && lock ? true : undefined}
                  title={lock ? t.room.lockedWeapon(t.weapon[w].name, lock.text) : t.weapon[w].name}
                  aria-pressed={chosen}
                  data-weapon={w}
                  onClick={() => (lock ? setTip(tip === w ? null : w) : pick(w))}
                >
                  <WeaponIcon weapon={w} size={26} live={chosen && !lock} />
                  {lock ? <span class="absolute -right-1 -bottom-1 flex text-muted [&_svg]:size-3.5" dangerouslySetInnerHTML={{ __html: LOCK_SVG }} /> : null}
                </button>
              );
            })
          ) : m.weapon ? (
            // Weapon I cannot change: just the one chosen, still (nothing to click, nothing to show off).
            <span class="flex p-0.5" title={t.weapon[m.weapon].name}>
              <WeaponIcon weapon={m.weapon} size={28} />
            </span>
          ) : (
            <span class="flex size-8 items-center justify-center font-game text-[22px] font-bold text-muted" title={t.room.hiddenWeapon} aria-label={t.room.hiddenWeapon}>
              ?
            </span>
          )}
        </span>
        {tip && tipLock ? (
          <p data-locktip class="m-0 text-[13px] leading-snug text-muted" role="status">
            {t.room.lockedWeapon(t.weapon[tip].name, tipLock.text)}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** A free battle seat: a spectator may take it (上場); the host may put a bot on it. */
function EmptySeat({ sit, addBot }: { sit: (() => void) | null; addBot: (() => void) | null }) {
  const t = useT();
  return (
    <div class="flex min-h-[196px] min-w-0 flex-col items-stretch gap-1.5 border-2 border-dashed border-edge bg-[rgb(5_13_26/0.55)] p-2 phone:min-h-[114px]" data-seat="empty">
      {sit ? (
        <button
          type="button"
          id="sitDown"
          class="flex flex-1 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xs border-2 border-transparent bg-transparent font-game text-[17px] font-bold text-gold hover:border-[#e0a930] hover:bg-panel-solid focus-ring"
          onClick={sit}
        >
          <Icon svg={UP_SVG} />
          {t.room.sitDown}
        </button>
      ) : (
        <span class="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted phone:flex-row phone:gap-3">
          <WizardFigure weapon="wand" staff={false} alpha={0.2} scale={3} animate={false} />
          {t.room.waitingFriend}
        </span>
      )}
      {addBot ? (
        <button id="addBot" type="button" class="btn-text self-center text-sm text-gold phone:min-h-11" onClick={addBot}>
          {t.room.addBot}
        </button>
      ) : null}
    </div>
  );
}

/** A spectator in the strip under the battle seats: a small figure and the name. */
function Watcher({ m, mine, isHost, waiting, a }: { m: RoomMember; mine: boolean; isHost: boolean; waiting: boolean; a: SeatActions }) {
  return (
    <li
      class={cn('group flex h-[44px] items-center gap-1 border-2 bg-[rgb(5_13_26/0.6)] pr-2 pl-0.5', mine ? 'border-[rgb(94_224_160/0.45)]' : 'border-rule')}
      data-member={m.id}
      data-spectator="1"
    >
      <span class="flex h-[40px] w-10 flex-none items-end justify-center overflow-hidden">
        <MemberFigure m={m} mine={false} scale={1.5} />
      </span>
      <NameLine m={m} mine={mine} small />
      <Corner m={m} mine={mine} isHost={isHost} waiting={waiting} a={a} inline />
    </li>
  );
}

/**
 * docs/SPEC-room-spectate.md §1.6: the battle seats (a duel: two cards facing each other across a VS; the free one can be
 * taken or given a bot), then the spectators as a strip of name tags (shown once there is one, or when I could stand up).
 */
export function RoomSlots({
  room,
  locks,
  onWeapon,
  onBotWeapon,
  onAddBot,
  onRemoveBot,
  onSeat,
  onKick,
  onDress,
}: {
  room: LobbyRoomState;
  locks: WeaponLocks;
  onWeapon: (w: WeaponId) => void;
  onBotWeapon: (id: string, w: WeaponId) => void;
  onAddBot: () => void;
  onRemoveBot: (id: string) => void;
  onSeat: (seat: boolean) => void;
  onKick: (id: string) => void;
  onDress: () => void;
}) {
  const cfg = MODES[room.settings.mode];
  const t = useT();
  const isHost = room.members.some((m) => m.host && m.id === room.youId);
  const waiting = room.status === 'waiting';
  const seated = room.members.filter((m) => !m.spectator);
  const watchers = room.members.filter((m) => m.spectator);
  const me = room.members.find((m) => m.id === room.youId);
  const canMove = waiting && !room.practice;
  const seats = [...seated, ...Array.from({ length: Math.max(0, cfg.maxPlayers - seated.length) }, () => null)];
  const duel = cfg.maxPlayers === 2;
  const a: SeatActions = { onWeapon, onBotWeapon, onRemoveBot, onKick, onDress };
  const standUp = !!me && !me.spectator && canMove;
  let firstFree = true;
  return (
    <section class={cn(CARD, 'flex flex-col gap-3 phone:px-3')} aria-label={t.room.players}>
      <h4 class="m-0 flex items-baseline gap-1.5 text-[13px] font-semibold tracking-[1.5px] text-muted">
        {t.room.battle} <span class="text-fg">{`${seated.length}/${cfg.maxPlayers}`}</span>
      </h4>
      {room.status === 'playing' ? <p class="-mt-1 m-0 text-[13px] text-amber">{t.room.playingNote}</p> : null}
      <div id="battleSeats" class={cn('grid items-stretch', duel ? 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-2' : 'grid-cols-2 gap-3', 'phone:grid-cols-1 phone:gap-1')}>
        {seats.map((m, i) => {
          const vs =
            duel && i === 1 ? (
              <span key="vs" class="flex items-center justify-center px-1 font-title text-[34px] leading-none font-bold text-gold text-shadow-[2px_2px_0_#4a3400] phone:text-[26px]" aria-hidden="true">
                {t.room.vs}
              </span>
            ) : null;
          if (m) return [vs, <SeatCard key={m.id} m={m} mine={m.id === room.youId} isHost={isHost} waiting={waiting} locks={locks} a={a} />];
          const first = firstFree;
          firstFree = false;
          return [
            vs,
            <EmptySeat key={`e${i}`} sit={canMove && me?.spectator ? () => onSeat(true) : null} addBot={isHost && first && waiting ? onAddBot : null} />,
          ];
        })}
      </div>
      {watchers.length || standUp ? (
        <div id="spectatorSeats">
          <h5 class="m-0 mb-2 flex items-center gap-1.5 text-[12px] font-semibold tracking-[1.5px] text-muted">
            <Icon svg={EYE_SVG} class="scale-75" />
            {t.room.spectators} <span class="text-fg">{watchers.length}</span>
          </h5>
          <ul class="m-0 flex list-none flex-wrap gap-2 p-0">
            {watchers.map((m) => (
              <Watcher key={m.id} m={m} mine={m.id === room.youId} isHost={isHost} waiting={waiting} a={a} />
            ))}
            {standUp ? (
              <li>
                <button
                  id="standUp"
                  type="button"
                  class="tap-frame flex h-[44px] items-center gap-1.5 border-2 border-dashed border-edge bg-transparent px-3 font-game text-[14px] font-bold text-muted hover:text-fg"
                  onClick={() => onSeat(false)}
                >
                  <Icon svg={EYE_SVG} />
                  {t.room.standUp}
                </button>
              </li>
            ) : null}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/** The bot's weapon: random (each bot draws) or one of the three. */
export function BotWeaponPicker({ value, disabled, onPick }: { value: WeaponId | 'random'; disabled?: boolean; onPick: (w: WeaponId | 'random') => void }) {
  const opts: (WeaponId | 'random')[] = ['random', ...WEAPON_IDS];
  const t = useT();
  return (
    // docs/SPEC-mobile-playable.md §1.7: six thumb-size buttons in a phone's card (wrapping only on a narrower one)
    <div class="flex gap-1.5 phone:flex-wrap phone:justify-between phone:gap-0" role="radiogroup" aria-label={t.room.botWeapon}>
      {opts.map((w) => (
        <button
          key={w}
          type="button"
          role="radio"
          aria-checked={w === value}
          class={cn(WBTN, 'size-10 phone:size-11', w === value ? ON : OFF)}
          style={w === 'random' ? '--wc:#ffd34d' : `--wc:${hex(WEAPON_COLOR[w])}`}
          disabled={disabled}
          title={w === 'random' ? t.room.randomEach : t.weapon[w].name}
          data-botweapon={w}
          onClick={() => onPick(w)}
        >
          {w === 'random' ? <span class="font-game text-[22px] font-bold text-gold">?</span> : <WeaponIcon weapon={w} size={30} />}
        </button>
      ))}
    </div>
  );
}

/** A bot-speed slider (20–100, step 5). */
export function WpmSlider({ value, disabled, onInput, onCommit, id }: { value: number; disabled?: boolean; onInput: (v: number) => void; onCommit?: (v: number) => void; id?: string }) {
  const t = useT();
  return (
    <div class="flex items-center gap-2.5">
      <input
        id={id}
        class="min-w-0 flex-1 bg-transparent p-0 accent-gold phone:h-11"
        type="range"
        min={ROOM_BOT_WPM[0]}
        max={ROOM_BOT_WPM[1]}
        step={ROOM_BOT_WPM_STEP}
        value={value}
        disabled={disabled}
        aria-label={t.room.botSpeed}
        onInput={(e) => onInput(Number(e.currentTarget.value))}
        onChange={(e) => onCommit?.(Number(e.currentTarget.value))}
      />
      <b class="min-w-16 text-right text-sm">{`${value} WPM`}</b>
    </div>
  );
}

/** What a custom list text makes, as one or two lines under the textarea. */
export function wordListStatus(t: Dict, text: string, mode: GameMode): { ok: boolean; line: string; ignored: string | null } {
  const r = parseWordList(text, mode);
  const n = r.words.length;
  const line = !text.trim()
    ? t.room.wordsMin(r.min)
    : !r.ok
      ? t.room.wordsMinHave(r.min, n)
      : t.room.wordsOk(n, r.minLen === r.maxLen ? `${r.minLen}` : `${r.minLen}–${r.maxLen}`, r.tooMany ? ROOM_WORDS_MAX : null);
  const ignored = r.ignoredCount ? t.room.ignored(r.ignoredCount, r.ignored.join(', '), r.ignoredCount > r.ignored.length) : null;
  return { ok: r.ok, line, ignored };
}

/** The custom word list: a textarea checked as you type (parseWordList, same as the server). */
export function WordListField({ text, mode, onText, readOnly = false, id }: { text: string; mode: GameMode; onText?: (t: string) => void; readOnly?: boolean; id?: string }) {
  const t = useT();
  const st = useMemo(() => wordListStatus(t, text, mode), [t, text, mode]);
  return (
    <div class="self-stretch">
      <textarea
        id={id}
        // docs/SPEC-mobile-playable.md §1.7: 16 px on a phone (iOS zooms the page into a smaller field)
        class={cn(TEXTAREA, 'phone:text-base')}
        rows={4}
        spellcheck={false}
        autoComplete="off"
        readOnly={readOnly}
        placeholder={t.room.customPlaceholder(NAME_MIN_LEN, NAME_MAX_LEN)}
        value={text}
        onInput={(e) => onText?.(e.currentTarget.value)}
      />
      {readOnly ? null : (
        <div class={cn('mt-1 text-[13px]', st.ok ? 'text-self' : 'text-amber')} role="status">
          {st.line}
          {st.ignored ? <div class="text-xs text-muted [overflow-wrap:anywhere]">{st.ignored}</div> : null}
        </div>
      )}
    </div>
  );
}

/** v2.23: GET /api/words once per page load (null until it answers, or when it fails). */
let catalogLoad: Promise<WordCatalog | null> | null = null;
export function useWordCatalog(): WordCatalog | null {
  const [cat, setCat] = useState<WordCatalog | null>(null);
  useEffect(() => {
    catalogLoad ??= fetch('/api/words')
      .then((r) => (r.ok ? (r.json() as Promise<WordCatalog>) : null))
      .catch(() => null);
    let live = true;
    void catalogLoad.then((c) => live && setCat(c));
    return () => void (live = false);
  }, []);
  return cat;
}

const fmt = (n: number) => n.toLocaleString('en-US');

type ListKind = WordListPick['kind'];
interface Range {
  from: number;
  to: number;
}
const rangeOf = (p: WordListPick): Range => (p.kind === 'tier' || p.kind === 'v7000' ? { from: p.from, to: p.to } : { from: 1, to: 1 });

/** From–to of a tier / 7000 range (`min`..`max`; docs/SPEC-first-match-teaches.md §1.3: tiers from 0): two drop-downs; moving one past the other drags it along. */
function RangePicker({ ids, min = 1, max, prefix, value, disabled, onPick }: { ids: [string, string]; min?: number; max: number; prefix: string; value: Range; disabled: boolean; onPick: (r: Range) => void }) {
  const t = useT();
  const opts = Array.from({ length: max - min + 1 }, (_, i) => (
    <option key={i} value={i + min}>
      {`${prefix}${i + min}`}
    </option>
  ));
  return (
    <span class="inline-flex items-center gap-1.5 text-sm">
      <select id={ids[0]} class={SELECT} aria-label={t.room.rangeFrom} value={value.from} disabled={disabled} onChange={(e) => {
        const from = Number(e.currentTarget.value);
        onPick({ from, to: Math.max(from, value.to) });
      }}>
        {opts}
      </select>
      –
      <select id={ids[1]} class={SELECT} aria-label={t.room.rangeTo} value={value.to} disabled={disabled} onChange={(e) => {
        const to = Number(e.currentTarget.value);
        onPick({ from: Math.min(value.from, to), to });
      }}>
        {opts}
      </select>
    </span>
  );
}

/**
 * The settings card: the host changes them (each change is sent at once; the list after a
 * short pause in typing), everyone else sees the same card read-only.
 */
export function RoomSettingsCard({
  room,
  hostNick,
  initialText,
  onChange,
  onText,
  onPick,
}: {
  room: LobbyRoomState;
  hostNick: string;
  /** What the host last typed as a custom list (prefs). */
  initialText: string;
  onChange: (patch: Partial<RoomSettings>) => void;
  onText: (text: string) => void;
  /** v2.23: the host picked a list (remembered for practice). */
  onPick?: (pick: WordListPick) => void;
}) {
  const s = room.settings;
  const isHost = room.members.some((m) => m.host && m.id === room.youId);
  const ro = !isHost;
  const cat = useWordCatalog();
  const t = useT();
  const [wpm, setWpm] = useState(s.botWpm);
  const [kind, setKind] = useState<ListKind>(s.words.kind);
  const [range, setRange] = useState<Range>(rangeOf(s.words));
  const [text, setText] = useState(s.words.kind === 'custom' ? s.words.words.join(' ') : initialText);
  /** docs/SPEC-lobby-mode-panel.md: the rules row (looks only, see there) */
  const [bo3, setBo3] = useState(false);
  const [noRepeat, setNoRepeat] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Others follow the server; the host keeps what he is typing.
  useEffect(() => setWpm(s.botWpm), [s.botWpm]);
  const serverId = wordListId(s.words);
  const serverWords = s.words.kind === 'custom' ? s.words.words.join(' ') : '';
  useEffect(() => {
    if (!isHost) {
      setKind(s.words.kind);
      setRange(rangeOf(s.words));
      setText(serverWords);
    }
  }, [serverId, serverWords, isHost]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const makePick = (k: ListKind, r: Range, t: string): WordListPick => {
    if (k === 'custom') return { kind: 'custom', words: parseWordList(t, s.mode).words };
    if (k === 'std') return { kind: 'std' };
    const [min, max] = k === 'tier' ? [WORD_TIER_MIN, WORD_TIERS] : [1, V7000_LEVELS];
    const to = Math.max(min, Math.min(r.to, max));
    return { kind: k, from: Math.max(min, Math.min(r.from, to)), to };
  };
  const send = (k: ListKind, r: Range, t: string) => {
    const pick = makePick(k, r, t);
    onChange({ words: pick });
    onPick?.(pick);
  };
  const typed = (t: string) => {
    setText(t);
    onText(t);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => send('custom', range, t), 400);
  };
  const pickKind = (k: ListKind) => {
    const max = k === 'tier' ? WORD_TIERS : k === 'v7000' ? V7000_LEVELS : 0;
    const min = k === 'tier' ? WORD_TIER_MIN : 1;
    const r = max ? { from: Math.max(min, Math.min(range.from, max)), to: Math.max(min, Math.min(range.to, max)) } : range;
    setKind(k);
    setRange(r);
    send(k, r, text);
  };
  const pickRange = (r: Range) => {
    setRange(r);
    send(kind, r, text);
  };

  // The size: exact once the server has the same pick, else (a range just changed) the sum of the files' sizes.
  const local = makePick(kind, range, text);
  // docs/SPEC-first-match-teaches.md §1.3: tier sizes from Tier 0 (index = tier; an older server without tier0: 26), 7000 words from L1
  const files = local.kind === 'tier' ? (cat ? [cat.tier0 ?? 26, ...cat.tiers] : null) : local.kind === 'v7000' ? (cat?.v7000 ? [0, ...cat.v7000] : null) : null;
  const sizeLine =
    local.kind === 'custom'
      ? null
      : wordListId(local) === serverId
        ? t.room.wordCount(fmt(room.wordCount))
        : local.kind === 'std'
          ? cat
            ? t.room.wordCount(fmt(cat.std))
            : ''
          : files
            ? t.room.wordCountMax(fmt(files.slice(local.from, local.to + 1).reduce((a, b) => a + b, 0)))
            : '';
  // 7000 words only when the server has them (the room's own pick is always listed).
  const v7000 = !!cat?.v7000 || s.words.kind === 'v7000';

  return (
    <section class={cn(CARD, 'phone:px-3')} aria-label={t.room.settings}>
      <h4 class="m-0 mb-2.5 text-[13px] font-semibold tracking-[1.5px] text-muted">{isHost ? t.room.settingsHost : t.room.settingsOf(hostNick)}</h4>
      {/* docs/SPEC-small-window-fit.md: no folded one-line summary for narrow windows any more (the page is laid out at
          UI_BASE and scaled), so the settings always show */}
      {/* docs/SPEC-mobile-playable.md §1.7: on a phone each label sits over its controls (the card is one column wide) */}
      <div class="flex flex-col gap-3">
        <div class="grid grid-cols-[64px_minmax(0,1fr)] items-start gap-2.5 phone:grid-cols-1 phone:gap-1">
          <span class="pt-0.5 text-[13px] font-semibold tracking-[1px] text-muted">{t.room.mode}</span>
          <div class="flex flex-wrap gap-x-3.5 gap-y-1.5" role="radiogroup" aria-label={t.room.mode}>
            {/* v2.29.1: FFA is no longer offered in rooms (the mode stays in MODES for sim / tests). */}
            {(['duel'] as const).map((m) => (
              <label key={m} class={cn(RADIO, 'phone:min-h-11', s.mode === m ? 'text-fg' : 'text-muted')}>
                <input class={RIN} type="radio" name="rmode" checked={s.mode === m} disabled={ro} onChange={() => onChange({ mode: m })} />
                {t.room.duelTwo}
              </label>
            ))}
          </div>
        </div>
        {/* docs/SPEC-lobby-mode-panel.md: the rules — looks only for now: not in RoomSettings, not sent, and a room match is
            still one game with any staff; each viewer sees their own choice (others' cards stay read-only) */}
        <div class="grid grid-cols-[64px_minmax(0,1fr)] items-start gap-2.5 phone:grid-cols-1 phone:gap-1">
          <span class="pt-0.5 text-[13px] font-semibold tracking-[1px] text-muted">{t.room.rules}</span>
          <div class="flex flex-col gap-1.5">
            <div class="flex flex-wrap gap-x-3.5 gap-y-1.5" role="radiogroup" aria-label={t.room.rules}>
              {([false, true] as const).map((v) => (
                <label key={String(v)} class={cn(RADIO, 'phone:min-h-11', bo3 === v ? 'text-fg' : 'text-muted')}>
                  <input class={RIN} type="radio" name="rbo" checked={bo3 === v} disabled={ro} onChange={() => setBo3(v)} />
                  {v ? t.room.rulesBo3 : t.room.rulesSingle}
                </label>
              ))}
            </div>
            <div class="flex flex-wrap gap-x-3.5 gap-y-1.5" role="radiogroup" aria-label={t.room.rules}>
              {([false, true] as const).map((v) => (
                <label key={String(v)} class={cn(RADIO, 'phone:min-h-11', noRepeat === v ? 'text-fg' : 'text-muted')}>
                  <input class={RIN} type="radio" name="rstaff" checked={noRepeat === v} disabled={ro} onChange={() => setNoRepeat(v)} />
                  {v ? t.room.staffNoRepeat : t.room.staffFree}
                </label>
              ))}
            </div>
          </div>
        </div>
        <div class="grid grid-cols-[64px_minmax(0,1fr)] items-start gap-2.5 phone:grid-cols-1 phone:gap-1">
          <span class="pt-0.5 text-[13px] font-semibold tracking-[1px] text-muted">{t.room.bots}</span>
          <div class="flex flex-col gap-2">
            <WpmSlider id="roomWpm" value={wpm} disabled={ro} onInput={setWpm} onCommit={(v) => onChange({ botWpm: v })} />
            <BotWeaponPicker value={s.botWeapon} disabled={ro} onPick={(w) => onChange({ botWeapon: w })} />
          </div>
        </div>
        <div class="grid grid-cols-[64px_minmax(0,1fr)] items-start gap-2.5 phone:grid-cols-1 phone:gap-1">
          <span class="pt-0.5 text-[13px] font-semibold tracking-[1px] text-muted">{t.room.wordList}</span>
          {/* docs/SPEC-mobile-playable.md §1.7: one line on a phone, so the word-list tools stretch to the card's width, not past it */}
          <div class="flex flex-col flex-wrap items-start gap-1.5 phone:flex-nowrap">
            <div class="flex flex-wrap items-center gap-2">
              <select id="roomWordList" class={SELECT} aria-label={t.room.wordList} value={kind} disabled={ro} onChange={(e) => pickKind(e.currentTarget.value as ListKind)}>
                <option value="std">{cat ? t.room.stdOption(fmt(cat.std)) : t.words.std}</option>
                <option value="tier">{t.room.tierOption(WORD_TIER_MIN, WORD_TIERS)}</option>
                {v7000 ? <option value="v7000">{t.room.v7000Option(V7000_LEVELS)}</option> : null}
                <option value="custom">{t.room.customOption}</option>
              </select>
              {kind === 'tier' ? <RangePicker ids={['roomTierFrom', 'roomTierTo']} min={WORD_TIER_MIN} max={WORD_TIERS} prefix="Tier " value={range} disabled={ro} onPick={pickRange} /> : null}
              {kind === 'v7000' ? <RangePicker ids={['roomLevelFrom', 'roomLevelTo']} max={V7000_LEVELS} prefix="L" value={range} disabled={ro} onPick={pickRange} /> : null}
              {sizeLine ? (
                <span id="roomWordCount" class="text-[13px] text-muted">
                  {sizeLine}
                </span>
              ) : null}
            </div>
            {kind === 'custom' ? (
              // docs/SPEC-word-lists.md §1.5: the host's saved lists around the text box (picking one types it in)
              <SavedWordLists host={!ro} text={text} onFill={typed}>
                <WordListField id="roomWords" text={text} mode={s.mode} readOnly={ro} onText={typed} />
              </SavedWordLists>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
