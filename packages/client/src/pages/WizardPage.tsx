import { cn } from 'cn';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { useLocation } from 'wouter-preact';
import {
  ATTACK_BASE,
  COLOR_SLOTS,
  FROST_STACKS_TO_FREEZE,
  FROST_STACK_DECAY_MS,
  FROST_STACK_FREEZE_MS,
  FROST_THAW_SHATTER_DMG,
  NO_COSMETICS,
  SCORCH_DPS,
  WIZARD_COLORS,
  WIZARD_COLOR_DEFAULT,
  SHOP_ITEMS,
  TELEPORT_CHANNEL_PER_STACK_MS,
  VINE_DPS_PER_LAYER,
  VINE_WAKE_MS,
  WEAPONS,
  WEAPON_IDS,
  attackFor,
  fitsSlot,
  hpMaxFor,
  scaledDamage,
  tierOf,
  weaponSkinOf,
  withEquipped,
  type ColorSlot,
  type Cosmetics,
  type EquipSlot,
  type FxSetData,
  type Inventory,
  type OutfitData,
  type Tier,
  type WeaponId,
  type WeaponSkinData,
} from '@typewizard/shared';
import { useLoadout } from '../account/loadout.js';
import { NO_ACCOUNT } from '../account/model.js';
import { spriteUrl } from '../assets/load.js';
import { Frame } from '../components/Frame.js';
import { outfitOf } from '../scene/outfits/index.js';
import { DefaultPartPicture, FxIcon, OutfitPicture, Preview, TIER_STYLE, equipNow, useTryOn } from '../components/ItemCard.js';
import { StaffArt } from '../components/StaffArt.js';
import { WeaponIcon } from '../components/WeaponIcon.js';
import { WizardFigure } from '../components/WizardFigure.js';
import type { FxShow } from '../scene/figureRenderer.js';
import { SoftCurrencyIcon } from '../currency.js';
import { itemText, useT } from '../i18n/index.js';
import type { WeaponNums } from '../i18n/zh-TW.js';
import { rich } from '../components/Cues.js';
import { useServices } from '../services.js';
import { WEAPON_COLOR, hex } from '../theme.js';
import { useRoomHome } from './RoomPage.js';
import { useStore } from '../ui/store.js';
import { usePhone } from '../phone/mode.js';
import { TipBubble, useTapAway } from '../components/TapTip.js';

/** `/wizard?demo` (docs/SPEC-wizard-locker.md §6.1): everything owned, at this level; equipping stays on the page. */
const DEMO_LEVEL = 35;
const ALL_ITEMS = SHOP_ITEMS.map((i) => i.id);
/** A slot's first cell: its default. */
const DEFAULT = 'default';
/** docs/SPEC-shop-wizard-redo.md §4: the panel's tabs, in order; docs/SPEC-fx-slots.md: and 特效 (the teleport and shield effects). */
type Tab = 'weapon' | 'hat' | 'body' | 'fx' | 'colors';
/** docs/SPEC-fx-slots.md: the 特效 tab's rows. */
const FX_SLOTS = ['teleport', 'shield'] as const;
const css = (rgb: number) => `#${rgb.toString(16).padStart(6, '0')}`;
/** A colour of a colour slot (null = as painted). */
const colorOf = (c: Cosmetics, s: ColorSlot): number => (c[s] ? WIZARD_COLORS[s][c[s]]! : WIZARD_COLOR_DEFAULT[s]);

/** A round swatch: the head's colour with two eyes in the eyes' colour. */
function ColorDot(o: { tone: number; eyes: number; size: number }) {
  const eye = { background: css(o.eyes), width: o.size * 0.16, height: o.size * 0.26, boxShadow: `0 0 ${o.size * 0.12}px ${css(o.eyes)}` };
  return (
    <span class="flex items-center justify-center gap-[12%] rounded-full shadow-[inset_0_-3px_6px_rgb(0_0_0/0.3)]" style={{ background: css(o.tone), width: o.size, height: o.size }}>
      <i class="rounded-full" style={eye} />
      <i class="rounded-full" style={eye} />
    </span>
  );
}

const HINT = 'm-0 rounded-md border border-[#e3d3b0] bg-[rgb(255_250_238/0.7)] px-3 py-2 text-center text-[13px] text-amber';
/** The cells wrap (no sideways scroll); more items make the panel scroll down. docs/SPEC-mobile-playable.md §1.7: three to a row on a phone. */
const GRID = 'grid grid-cols-5 gap-2.5 phone:grid-cols-3 phone:gap-2';
/**
 * docs/SPEC-weapon-card.md: the weapon card's bars, 0–20 each (0 = no such thing): damage, speed and control, a judgement tuned by
 * hand (damage weighs the most one basic attack plus the most one ultimate can deal; the vine's builds over time).
 */
const WEAPON_RATING: Record<WeaponId, { damage: number; speed: number; control: number; difficulty: number }> = {
  wand: { damage: 18, speed: 16, control: 0, difficulty: 1 },
  fire: { damage: 20, speed: 8, control: 0, difficulty: 1 },
  frost: { damage: 14, speed: 12, control: 20, difficulty: 4 },
  thunder: { damage: 12, speed: 20, control: 5, difficulty: 3 },
  vine: { damage: 10, speed: 10, control: 0, difficulty: 5 },
  // docs/SPEC-star-staff.md (trial): a word's worth like the wand's, a long stream; the homing ultimate the only control
  star: { damage: 14, speed: 12, control: 3, difficulty: 3 },
  // docs/SPEC-wind-staff.md (trial): hits hard up close, quick to arrive, no control; you have to choose where to stand
  wind: { damage: 15, speed: 14, control: 8, difficulty: 4 },
};
/** The bars' full mark. */
const RATING_MAX = 20;
/** docs/SPEC-weapon-card.md: 上手難度, out of this many stars. */
const DIFFICULTY_MAX = 5;
/** the tabs share the row on a phone, each a thumb high */
const TAB_PHONE = 'phone:min-h-11 phone:min-w-0 phone:flex-1 phone:px-0 phone:text-[13px]';
/** a cell's handlers while hovered; none on a phone (docs/SPEC-mobile-playable.md §1.7: a tap does it, see `tapOf`) */
/**
 * docs/SPEC-weapon-card.md: one of the weapon card's two blocks — a small icon and its title (the ultimate's in the resonance colour,
 * with when it is cast), then what it does (`{w:…}` bold in the weapon's colour).
 */
function Skill(o: { icon: ComponentChildren; title: string; note?: string; body: string; ult?: boolean }) {
  return (
    <div class="rounded-md border border-[#e3d3b0] bg-[rgb(255_250_238/0.7)] px-3 py-1.5" data-skill={o.ult ? 'ult' : 'basic'}>
      <div class="flex items-center gap-1.5">
        {o.icon}
        <b class={cn('text-[14px]', o.ult ? 'text-rage' : 'text-[#3b2f22]')}>{o.title}</b>
        {o.note ? <span class="ml-auto text-[11px] tracking-[1px] text-muted">{o.note}</span> : null}
      </div>
      <p class="m-0 mt-0.5 text-[13px] leading-normal whitespace-pre-line text-[#4a3a22]">{rich(o.body)}</p>
    </div>
  );
}

type Hover = { onMouseEnter: () => void; onMouseLeave: () => void };
const NO_HOVER: Hover = { onMouseEnter: () => {}, onMouseLeave: () => {} };

/**
 * One pickable cell (docs/SPEC-shop-wizard-redo.md §4): a picture, its name and a line under it (a price, a lock). Hovering tries it on,
 * a click wears it (or opens the shop); what is worn has the gold frame, what is not owned is dimmed.
 */
function Cell(o: { k: string; on: boolean; dim?: boolean; small?: boolean; name: string; title?: string; foot?: ComponentChildren; icon?: ComponentChildren; tier?: Tier | null; onClick: () => void; hover: Hover; tip?: boolean; children: ComponentChildren }) {
  return (
    <button
      type="button"
      data-cell={o.k}
      aria-pressed={o.on}
      title={o.title ?? o.name}
      class={cn(
        'focus-ring relative flex min-w-0 cursor-pointer flex-col items-center justify-end gap-1 rounded-md border-2 bg-[linear-gradient(180deg,#fffcf4,#f4ead6)] px-1 pt-2 pb-1.5 font-game text-[12px] leading-tight font-bold text-[#4a3a22]',
        o.small ? 'h-[112px] w-[84px] flex-none' : 'h-[150px] phone:h-[132px]',
        // docs/SPEC-default-staff-recolor.md §10: the tier's border stays; being worn is a gold ring outside it (no overlap)
        o.tier ? cn(TIER_STYLE[o.tier].border, 'border-[3px]') : o.on ? 'border-gold' : 'border-[#e3d3b0] hover:border-[#d9a441]',
        o.on && 'outline-2 outline-offset-2 outline-gold shadow-[0_0_12px_rgb(242_201_76/0.55)]',
      )}
      onClick={o.onClick}
      {...o.hover}
    >
      <span class={cn('flex min-h-0 flex-1 items-center justify-center', o.dim && 'opacity-45 grayscale-[0.7]')}>{o.children}</span>
      <span class="line-clamp-2 max-w-full">{o.name}</span>
      {o.icon ? <span class="absolute top-1 left-1 flex">{o.icon}</span> : null}
      {o.foot ? <span class="line-clamp-2 inline-flex max-w-full items-center gap-0.5 text-[11px] text-[#9a6a12]">{o.foot}</span> : null}
      {/* docs/SPEC-mobile-playable.md §1.7: a phone shows the tooltip (`title`) under the cell after the first tap */}
      {o.tip && o.title ? <TipBubble reveal class="top-[calc(100%+4px)] right-0 left-0">{o.title}</TipBubble> : null}
    </button>
  );
}

/**
 * `/wizard` (docs/SPEC-shop-wizard-redo.md §4, the tabbed locker): the wizard on the left on the magic circle (level, HP and attack); on
 * the right the tabs 法杖 / 帽子 / 衣服 / 特效 / 顏色 (docs/SPEC-fx-slots.md: 特效). Hovering a cell tries it on the wizard, a click wears it; a listed item not owned is
 * dimmed with its price and a click opens the shop. The staff tab also tells what the weapon does (hovering another weapon tells its).
 * 確認, Esc and the backdrop go back.
 */
export function WizardPage() {
  // docs/SPEC-room-spectate.md §1.7 / §1.9: opened from a private room (still a member) — every way back goes to the room
  const home = useRoomHome();
  const [, navigate] = useLocation();
  return <WizardLocker onClose={() => navigate(home, { replace: true })} toShop={() => navigate('/shop')} />;
}

/**
 * docs/SPEC-pve-entry-smooth.md §2: the locker lying over a stage's 備戰室 (`/chapter/<chapter>/<number>/wizard`; pages/
 * ChapterPage.tsx StagePrepPage renders it, the 備戰室 inert under it, as the grimoire lies over the map) — the same locker
 * as `/wizard`, on a dark layer. `onClose` closes it: a click beside the paper, 確認 (`#wizardDone`); Esc is the 備戰室's
 * (its one Esc handler calls the same while the locker is open: two handlers would depend on which was added first), and so
 * is the browser's Back (the address is the 備戰室's again). The keyboard is the locker's while it is open (the 備戰室 gives
 * the button that opened it the focus back).
 */
export function WizardOverlay({ onClose, toShop }: { onClose: () => void; toShop: () => void }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => root.current?.focus({ preventScroll: true }), []);
  return (
    <div
      ref={root}
      id="prepLocker"
      role="dialog"
      aria-modal="true"
      aria-label={t.chapter.changeOutfit}
      tabIndex={-1}
      class="absolute inset-0 z-20 bg-[rgb(3_9_18/0.55)] outline-none motion-safe:animate-[fontsIn_250ms_ease-out]"
    >
      <WizardLocker onClose={onClose} toShop={toShop} esc={false} />
    </div>
  );
}

/**
 * The locker itself, both pages' (above): `onClose` is its every way back (確認, a click beside the paper, Esc unless `esc`
 * is false), `toShop` what a cell not owned opens.
 */
function WizardLocker({ onClose, toShop, esc = true }: { onClose: () => void; toShop: () => void; esc?: boolean }) {
  const { account } = useServices();
  const { enabled, me } = useStore(account?.state ?? NO_ACCOUNT);
  const l = useLoadout();
  const t = useT();
  const demo = new URLSearchParams(location.search).has('demo');
  // docs/SPEC-pve-entrance.md §1.4: a 備戰室 opens the locker on the tab of what was clicked (`?tab=`; anything else: the staffs)
  const [asked, setTab] = useState<Tab>(() => {
    const q = new URLSearchParams(location.search).get('tab');
    return q === 'hat' || q === 'body' || q === 'fx' || q === 'colors' ? q : 'weapon';
  });
  // without the account system the locker has only the staffs (below): a tab asked for that is not there shows them
  const tab: Tab = enabled ? asked : 'weapon';
  const [demoEq, setDemoEq] = useState<Cosmetics>(NO_COSMETICS);
  const [demoWeapon, setDemoWeapon] = useState<WeaponId>('wand');
  /** The cell under the pointer, `<slot>:<id>` (`weapon:<id>` a weapon; the id `default` a slot's default), null = what is worn. */
  const { trying, setTrying, hover } = useTryOn();
  /** docs/SPEC-shop-fx-preview.md §1: the 特效 row last pointed at (its worn effect plays when no cell is under the pointer) */
  const [fxRow, setFxRow] = useState<(typeof FX_SLOTS)[number]>('teleport');
  const close = useRef(onClose);
  close.current = onClose;
  const back = () => close.current();
  /**
   * docs/SPEC-mobile-playable.md §1.7, hover → tap: a phone has no hover. A tap on what a click would wear (or pick) does it at
   * once — the wizard shows it either way. A tap on what a click would not wear (not owned, locked) tries it on the wizard and
   * shows the cell's tooltip; a second tap on it does what the click does (opens the shop); a tap anywhere else takes it off.
   * A colour's name (its tooltip) shows under it after a tap.
   */
  const phone = usePhone();
  const [tip, setTip] = useState<string | null>(null);

  useEffect(() => {
    if (!esc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      back();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const inv: Inventory | null = demo ? { coins: 0, gems: 0, owned: ALL_ITEMS, equipped: demoEq, weapons: [...WEAPON_IDS] } : (me?.inventory ?? null);
  const owned = new Set(inv?.owned ?? []);
  const equipped = inv?.equipped ?? NO_COSMETICS;
  const weapon = demo ? demoWeapon : l.weapon;
  const locks = demo ? {} : l.locks;
  const level = demo ? DEMO_LEVEL : l.level;
  const stats = demo ? { hpMax: hpMaxFor(DEMO_LEVEL), attack: attackFor(DEMO_LEVEL) } : (me?.progression ?? null);

  // what the wizard shows: what is worn, with the cell under the pointer put on over it
  const [trySlot, tryId] = trying ? (trying.split(':') as [EquipSlot | 'weapon', string]) : [null, null];
  const shownWeapon = trySlot === 'weapon' ? (tryId as WeaponId) : weapon;
  const shown = trySlot && trySlot !== 'weapon' ? withEquipped(equipped, trySlot, tryId === DEFAULT ? null : tryId, weapon) : equipped;
  // docs/SPEC-shop-fx-preview.md §1: on the 特效 tab the wizard plays the effect under the pointer, else the last row's worn one
  const fxShown: FxShow | null = tab !== 'fx' ? null : trySlot === 'teleport' || trySlot === 'shield' ? { kind: trySlot, id: tryId === DEFAULT ? null : tryId } : { kind: fxRow, id: equipped[fxRow] };
  useTapAway(phone && (trying !== null || tip !== null), () => {
    setTrying(null);
    setTip(null);
  }, '[data-cell],[data-color]');
  /** On a phone, the click of cell `k`: `ready` — it acts at once (wear, pick); else the first tap tries it on (§1.7). The desktop: `act`. */
  const tapOf = (k: string, ready: boolean, act: () => void, row?: (typeof FX_SLOTS)[number]) => () => {
    if (!phone) return act();
    if (row) setFxRow(row);
    if (ready || trying === k) {
      setTip(null);
      return act();
    }
    setTrying(k);
    setTip(k);
  };
  const hoverOf = (k: string): Hover => (phone ? NO_HOVER : hover(k));
  const fxHover = (s: (typeof FX_SLOTS)[number], k: string) => {
    if (phone) return NO_HOVER;
    const h = hover(k);
    return {
      onMouseEnter: () => {
        setFxRow(s);
        h.onMouseEnter();
      },
      onMouseLeave: h.onMouseLeave,
    };
  };

  const equip = async (s: EquipSlot, item: string | null) => {
    setTrying(null);
    if (demo) setDemoEq(withEquipped(demoEq, s, item, weapon));
    else if (account && inv) await equipNow(account, inv, s, item, weapon, t.wizard.equipFailed);
  };
  const pickWeapon = (w: WeaponId) => {
    setTrying(null);
    if (demo) setDemoWeapon(w);
    else l.setWeapon(w);
  };
  /** A cell's bottom line when the item is not owned: its price. */
  const price = (n: number | null) => (
    <>
      {n} <SoftCurrencyIcon size={12} />
    </>
  );

  /** 法杖: the weapons (a hidden one, off the shelves and not owned, left out), then what the one in hand (or under the pointer) does, and its looks. */
  const weaponTab = () => {
    const w = shownWeapon;
    const s = WEAPONS[w];
    const skins = SHOP_ITEMS.filter((i) => fitsSlot('weaponSkin', i.id) && (i.data as WeaponSkinData).weapon === weapon);
    const worn = weaponSkinOf(equipped, weapon);
    // docs/SPEC-weapon-card.md: every number as the player will deal it (power × their attack), every time in seconds
    const attack = stats?.attack ?? ATTACK_BASE;
    const dmg = (power: number) => scaledDamage(power, attack);
    const sec = (ms: number) => ms / 1000;
    const n: WeaponNums = {
      hit: dmg(s.power),
      ult: dmg(s.ult.power ?? 0),
      burn: dmg(SCORCH_DPS),
      burnSec: sec(s.onHit.scorchMs ?? s.ult.scorchMs ?? 0),
      slowSec: sec(TELEPORT_CHANNEL_PER_STACK_MS),
      stacks: FROST_STACKS_TO_FREEZE,
      freezeSec: sec(FROST_STACK_FREEZE_MS),
      decaySec: sec(FROST_STACK_DECAY_MS),
      shatter: dmg(FROST_THAW_SHATTER_DMG),
      ultFreezeSec: sec(s.ult.freezeMs ?? 0),
      castSec: sec(s.castMs ?? 0),
      markSec: sec(s.ult.markMs ?? 0),
      stunSec: sec(s.ult.stunMs ?? 0),
      vine: dmg(VINE_DPS_PER_LAYER),
      wakeSec: sec(VINE_WAKE_MS),
      rest: dmg(s.power * (s.burst?.restMul ?? 1)),
      ultRest: dmg((s.ult.power ?? 0) * (s.burst?.restMul ?? 1)),
      commitSec: sec(s.burst?.ultCommitMs ?? 0),
      gustDeg: s.gust?.deg ?? 0,
      ultGustDeg: s.gust?.ultDeg ?? 0,
      gustMin: dmg(s.power * (s.gust?.minMul ?? 1)),
      ultGustMin: dmg((s.ult.power ?? 0) * (s.gust?.minMul ?? 1)),
      pinSec: sec(s.ult.pinMs ?? 0),
    };
    const r = WEAPON_RATING[w];
    const bars: [string, number, string | null][] = [
      [t.weapon.rating.damage, r.damage, null],
      // v2.31: a fixed-cast weapon (thunder) has no flight speed — its cast time
      [t.weapon.rating.speed, r.speed, s.castMs ? t.weapon.arriveIn(n.castSec) : `${s.speedMul}×`],
      [t.weapon.rating.control, r.control, null],
    ];
    const text = t.weapon[w];
    return (
      <>
        <div id="weapons" class={GRID}>
          {WEAPON_IDS.filter((id) => !locks[id]?.hidden).map((id) => {
            const lock = locks[id];
            return (
              <Cell key={id} k={`weapon:${id}`} on={!lock && id === weapon} dim={!!lock} name={t.weapon[id].name} title={lock?.text} foot={lock?.text} onClick={tapOf(`weapon:${id}`, !lock, () => (lock ? lock.shop && toShop() : pickWeapon(id)))} hover={hoverOf(`weapon:${id}`)} icon={<WeaponIcon weapon={id} size={24} />}>
                <StaffArt weapon={id} height={phone ? 84 : 104} />
              </Cell>
            );
          })}
        </div>
        <div id="weaponLine" class="flex min-h-0 flex-1 flex-col gap-2 font-game" style={`--wc:${hex(WEAPON_COLOR[w])};--wc-ink:color-mix(in srgb, ${hex(WEAPON_COLOR[w])} 50%, #3b2f22)`}>
          {/* docs/SPEC-weapon-card.md: the name and its two tags, then the basic attack and the ultimate, each in a pale block */}
          <div class="flex flex-wrap items-baseline gap-x-3">
            <h3 class="m-0 text-[22px] font-bold text-(color:--wc) text-shadow-[1px_1px_0_#4a3a22]">{text.name}</h3>
            <span id="weaponTags" class="text-[13px] tracking-[1px] text-(color:--wc-ink)">{text.tags}</span>
            {/* docs/SPEC-weapon-card.md: how hard it is to pick up, in stars, at the card's top right */}
            <span id="weaponDifficulty" class="ml-auto flex items-center gap-1.5 self-center" role="img" aria-label={t.weapon.ratingOf(t.weapon.difficulty, r.difficulty, DIFFICULTY_MAX)}>
              <span class="text-[13px] text-[#4a3a22]">{t.weapon.difficulty}</span>
              <span class="text-[15px] leading-none tracking-[1px]" aria-hidden="true">
                {Array.from({ length: DIFFICULTY_MAX }, (_, i) => (
                  <span key={i} class={i < r.difficulty ? 'text-amber text-shadow-[0_1px_0_#4a3400]' : 'text-[#d9c7a0]'}>{'★'}</span>
                ))}
              </span>
            </span>
          </div>
          {/* docs/SPEC-weapon-card.md: damage, speed and control as bars out of 20 (a judgement, not a formula); speed also as its number */}
          <div id="weaponBars" class="flex flex-wrap items-center gap-x-6 gap-y-1">
            {bars.map(([label, v, num]) => (
              <div key={label} class="flex items-center gap-2" role="img" aria-label={t.weapon.ratingOf(label, v, RATING_MAX) + (num ? ` · ${num}` : '')}>
                <span class="text-[13px] text-[#4a3a22]">{label}</span>
                <span class="relative h-2.5 w-[110px] overflow-hidden rounded-full border border-[#d9c7a0] bg-[#efe3c8]" aria-hidden="true">
                  <i class="absolute inset-y-0 left-0 rounded-full bg-(--wc) shadow-[inset_0_0_0_1px_rgb(74_58_34/0.35)]" style={{ width: `${(v / RATING_MAX) * 100}%` }} />
                </span>
                {num ? <b class="text-[13px] tabular-nums text-[#3b2f22]">{num}</b> : null}
              </div>
            ))}
          </div>
          <div class="flex flex-col gap-1.5">
            <Skill icon={<WeaponIcon weapon={w} size={18} />} title={t.weapon.basic} body={text.basic(n)} />
            <Skill icon={<WeaponIcon weapon={w} size={18} live />} title={t.weapon.ult(text.ultName)} note={t.weapon.ultWhen} body={text.ult(n)} ult />
            {/* the statuses the two blocks name, explained */}
            {text.notes.map((x) => (
              <p key={x} class="m-0 px-1 text-[12px] leading-normal text-muted">{rich(x)}</p>
            ))}
          </div>
          {/* the looks under the description, clear of the confirm button (three looks for the wand reached under it) */}
          {skins.length ? (
            <div id="weaponSkins" class="flex flex-col gap-1">
              <span class="text-xs tracking-[1px] text-muted">{t.shop.group.look}</span>
              <div class="flex flex-wrap gap-2">
                <Cell k={`weaponSkin:${DEFAULT}`} small on={worn === null} name={t.common.default} onClick={() => void equip('weaponSkin', null)} hover={hoverOf(`weaponSkin:${DEFAULT}`)}>
                  <StaffArt weapon={weapon} height={62} />
                </Cell>
                {skins.map((i) => {
                  const own = owned.has(i.id);
                  return (
                    <Cell key={i.id} tier={tierOf(i)} k={`weaponSkin:${i.id}`} small on={worn === i.id} dim={!own} name={itemText(t, i.id).name} title={own ? undefined : t.wizard.toShop} foot={own ? undefined : price(i.price)} tip={tip === `weaponSkin:${i.id}`} onClick={tapOf(`weaponSkin:${i.id}`, own, () => (own ? void equip('weaponSkin', i.id) : toShop()))} hover={hoverOf(`weaponSkin:${i.id}`)}>
                      <Preview item={i} staff={62} />
                    </Cell>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </>
    );
  };

  /** 帽子 / 衣服: the default, then every listed piece (owned or not). */
  const partTab = (s: OutfitData['part']) => (
    <div class={GRID}>
      <Cell k={`${s}:${DEFAULT}`} on={equipped[s] === null} name={t.common.default} onClick={() => void equip(s, null)} hover={hoverOf(`${s}:${DEFAULT}`)}>
        <DefaultPartPicture part={s} size={phone ? 72 : 88} />
      </Cell>
      {SHOP_ITEMS.filter((i) => fitsSlot(s, i.id)).map((i) => {
        const own = owned.has(i.id);
        return (
          <Cell key={i.id} tier={tierOf(i)} k={`${s}:${i.id}`} on={equipped[s] === i.id} dim={!own} name={itemText(t, i.id).name} title={own ? undefined : t.wizard.toShop} foot={own ? undefined : price(i.price)} tip={tip === `${s}:${i.id}`} onClick={tapOf(`${s}:${i.id}`, own, () => (own ? void equip(s, i.id) : toShop()))} hover={hoverOf(`${s}:${i.id}`)}>
            <OutfitPicture id={i.id} part={s} size={phone ? 72 : 88} />
          </Cell>
        );
      })}
    </div>
  );

  /** docs/SPEC-fx-slots.md: 特效 — a row per effect (傳送, 護盾): the default, then every listed one (owned or not), as 帽子 / 衣服. */
  const fxTab = () => (
    <div class="flex flex-col gap-4">
      {FX_SLOTS.map((s) => (
        <div key={s} class="flex flex-col gap-1.5">
          <span class="font-game text-[13px] font-bold text-[#6b5530]">{t.wizard.fxRow[s]}</span>
          <div class={GRID}>
            <Cell k={`${s}:${DEFAULT}`} on={equipped[s] === null} name={t.common.default} onClick={tapOf(`${s}:${DEFAULT}`, true, () => void equip(s, null), s)} hover={fxHover(s, `${s}:${DEFAULT}`)}>
              <FxIcon kind={s} size={72} live />
            </Cell>
            {SHOP_ITEMS.filter((i) => fitsSlot(s, i.id)).map((i) => {
              const own = owned.has(i.id);
              return (
                <Cell key={i.id} tier={tierOf(i)} k={`${s}:${i.id}`} on={equipped[s] === i.id} dim={!own} name={itemText(t, i.id).name} title={own ? undefined : t.wizard.toShop} foot={own ? undefined : price(i.price)} tip={tip === `${s}:${i.id}`} onClick={tapOf(`${s}:${i.id}`, own, () => (own ? void equip(s, i.id) : toShop()), s)} hover={fxHover(s, `${s}:${i.id}`)}>
                  <FxIcon kind={s} set={(i.data as FxSetData).set} size={72} live />
                </Cell>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );

  /** docs/SPEC-wizard-colors.md: 顏色 — a row per colour, the painted one first; free, a click puts it on. */
  const colorTab = () => (
    <div class="flex flex-col gap-3">
      {COLOR_SLOTS.map((s) => (
        <div key={s} class="flex flex-wrap items-center gap-3 phone:gap-y-1.5">
          <span class="w-20 flex-none text-right font-game text-[13px] font-bold text-[#6b5530] phone:w-full phone:text-left">{t.wizard.colorRow[s]}</span>
          {[DEFAULT, ...Object.keys(WIZARD_COLORS[s])].map((id) => {
            const rgb = id === DEFAULT ? WIZARD_COLOR_DEFAULT[s] : WIZARD_COLORS[s][id]!;
            const on = (equipped[s] ?? DEFAULT) === id;
            const name = t.wizard.colorName[s][id] ?? id;
            return (
              <button
                key={id}
                type="button"
                data-color={`${s}:${id}`}
                title={name}
                aria-label={name}
                aria-pressed={on}
                class={cn('focus-ring flex-none cursor-pointer rounded-full border-2 bg-transparent p-0.5 phone:relative', on ? 'border-gold shadow-[0_0_0_1px_#a8791a]' : 'border-transparent hover:border-[#d9a441]')}
                onClick={() => {
                  if (phone) setTip(`${s}:${id}`);
                  void equip(s, id === DEFAULT ? null : id);
                }}
                {...hoverOf(`${s}:${id}`)}
              >
                <ColorDot tone={s === 'tone' ? rgb : colorOf(equipped, 'tone')} eyes={s === 'eyes' ? rgb : colorOf(equipped, 'eyes')} size={40} />
                {phone && tip === `${s}:${id}` ? <TipBubble reveal class="top-[calc(100%+4px)] left-1/2 w-max max-w-[160px] -translate-x-1/2">{name}</TipBubble> : null}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );

  // without the account system only the staffs (nothing to wear); with it but no inventory yet, the other tabs say how to get one
  const tabs: Tab[] = enabled ? ['weapon', 'hat', 'body', 'fx', 'colors'] : ['weapon'];
  const panel = tab === 'weapon' ? weaponTab() : !inv ? <p class={HINT}>{t.wizard.playForLooks}</p> : tab === 'colors' ? colorTab() : tab === 'fx' ? fxTab() : partTab(tab);

  return (
    <Frame id="wizard" paper wide onBackdrop={back}>
      {/* docs/SPEC-mobile-playable.md §1.7: on a phone one column — the wizard on top (level and stats beside it), always in view;
          the tabs, the cells scrolling under them, and 確認 at the bottom */}
      <div id="wizardBody" class="grid h-full grid-cols-[330px_minmax(0,1fr)] gap-[26px] phone:flex phone:flex-col phone:gap-1.5">
        <section class="flex min-h-0 flex-col items-center justify-center gap-1.5 phone:grid phone:flex-none phone:grid-cols-[auto_auto] phone:gap-x-4 phone:gap-y-0.5" aria-label={t.wizard.preview}>
          {demo ? <p class={cn(HINT, 'mb-2 py-1 text-[12px] phone:col-span-2 phone:mb-0')}>{t.wizard.demoNote}</p> : null}
          {/* the magic circle under the feet (the results page's rune ring, laid flat), not lit */}
          <div class="relative isolate flex justify-center px-6 pb-[40px] phone:row-span-2 phone:px-2 phone:pb-[22px]">
            <i
              class="absolute bottom-0 left-1/2 z-[-1] h-[84px] w-[260px] -translate-x-1/2 bg-[length:100%_100%] bg-no-repeat phone:h-[46px] phone:w-[142px]"
              style={{ backgroundImage: `url('${spriteUrl('lobby_runes_only.webp')}')` }}
              aria-hidden="true"
            />
            {/* docs/SPEC-shop-fx-preview.md §4: room for the effects on every tab (switching tabs does not resize or rebuild it) */}
            <WizardFigure weapon={shownWeapon} outfit={outfitOf(shown)} scale={phone ? 6 : 11} bend fx={fxShown} fxFirst={0} fxRoom />
          </div>
          <div class={cn(level !== null ? 'text-[22px] font-bold text-amber text-shadow-[2px_2px_0_#4a3400]' : 'text-[13px] text-muted', 'phone:max-w-[150px]', stats ? 'phone:self-end' : 'phone:row-span-2')}>{level !== null ? `Lv ${level}` : t.wizard.levelHint}</div>
          {stats ? <div class="text-[13px] text-muted phone:max-w-[150px] phone:self-start">{t.profile.stats(stats.hpMax, stats.attack)}</div> : null}
        </section>
        <div class="relative flex min-h-0 min-w-0 flex-col gap-3 phone:flex-1 phone:gap-2">
          <div role="tablist" class="flex flex-none gap-1.5 border-b-2 border-[#e3d3b0] phone:gap-1">
            {tabs.map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                data-tab={k}
                aria-selected={tab === k}
                class={cn(
                  'focus-ring -mb-[2px] cursor-pointer rounded-t-lg border-2 border-b-0 px-5 py-1.5 font-game text-[15px] font-bold',
                  TAB_PHONE,
                  tab === k ? 'border-[#d9a441] bg-[#fffcf4] text-[#3b2f22]' : 'border-[#e3d3b0] bg-[#f4ead6] text-muted hover:text-[#3b2f22]',
                )}
                onClick={() => {
                  setTab(k);
                  setTrying(null);
                }}
              >
                {t.wizard.tab[k]}
              </button>
            ))}
          </div>
          <div id="wizardPanel" role="tabpanel" class={cn('flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-1 pt-1 phone:gap-4 phone:overscroll-contain', tab === 'weapon' ? 'pb-1' : 'pb-14 phone:pb-2')}>
            {panel}
          </div>
          {/* on the row of the numbers (the panel's bottom), in the same place on every tab; on a phone the bar under the panel */}
          <button id="wizardDone" type="button" class="btn-gold2 absolute right-1 bottom-1 w-[200px] phone:static phone:w-full phone:flex-none" onClick={back}>
            {t.common.confirm}
          </button>
        </div>
      </div>
    </Frame>
  );
}
