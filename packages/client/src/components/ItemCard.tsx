import { cn } from 'cn';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { WEAPON_IDS, withEquipped, type EquipSlot, type FxSetData, type Inventory, type OutfitData, type ShopItem, type Tier, type WeaponId, type WeaponSkinData } from '@typewizard/shared';
import type { Account } from '../account/model.js';
import { api } from '../auth.js';
import { spriteUrl } from '../assets/load.js';
import { NO_OUTFIT, outfitItemArt, type Outfit } from '../scene/outfits/index.js';
import { RIG_FILE, RIG_FRONTS, RIG_PARTS } from '../scene/wizardRigData.js';
import { useT } from '../i18n/index.js';
import { COLORS, WEAPON_COLOR, hex } from '../theme.js';
import { WeaponIcon } from './WeaponIcon.js';
import { StaffArt, hasSkinStaff } from './StaffArt.js';
import { WizardFigure, reducedMotion } from './WizardFigure.js';
import { FxCanvas } from './FxCanvas.js';
import { usePhone } from '../phone/mode.js';

/** The weapon a `weapon_<id>` shop item is (null: not a weapon item). */
export const WEAPON_OF_ITEM = (id: string): WeaponId | null => {
  const w = id.replace(/^weapon_/, '');
  return (WEAPON_IDS as readonly string[]).includes(w) ? (w as WeaponId) : null;
};

/** An outfit piece has no art yet: a plain silhouette of it (docs/SPEC-outfit-slots.md: a hat, or a body — a cape over a robe). */
export function PartIcon({ part, size = 52 }: { part: OutfitData['part']; size?: number }) {
  const d = part === 'hat' ? 'M24 4 L38 36 H10 Z M6 36 H42 V42 H6 Z' : 'M18 6 H30 L33 14 L44 40 Q24 34 4 40 L15 14 Z M18 6 L24 14 L30 6 M15 14 H33 M12 40 L10 45 H38 L36 40';
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <path d={d} fill="rgb(150 118 72 / 0.28)" stroke="rgb(150 118 72 / 0.75)" stroke-width="2" stroke-linejoin="round" />
    </svg>
  );
}

/** Width of the outfit and wizard atlases (scripts/build-outfit.py, build-wizard-rig.py ATLAS_W). */
const ATLAS_W = 1024;

type Layer = { x: number; y: number; w: number; h: number; ox: number; oy: number };

/** Atlas layers (back to front) stacked at their figure-px places and fitted in a `size` square. */
function LayersPicture({ file, layers, size }: { file: string; layers: readonly Layer[]; size: number }) {
  const x0 = Math.min(...layers.map((l) => l.ox));
  const y0 = Math.min(...layers.map((l) => l.oy));
  const w = Math.max(...layers.map((l) => l.ox + l.w)) - x0;
  const h = Math.max(...layers.map((l) => l.oy + l.h)) - y0;
  const k = Math.min(size / w, size / h);
  return (
    <span class="relative inline-block" style={`width:${w * k}px;height:${h * k}px`} aria-hidden="true">
      {layers.map((l, i) => (
        <span
          key={i}
          class="absolute bg-no-repeat"
          style={`left:${(l.ox - x0) * k}px;top:${(l.oy - y0) * k}px;width:${l.w * k}px;height:${l.h * k}px;background-image:url('${spriteUrl(file)}');background-size:${ATLAS_W * k}px auto;background-position:${-l.x * k}px ${-l.y * k}px`}
        />
      ))}
    </span>
  );
}

/**
 * docs/SPEC-outfit-art.md: an outfit piece's own picture, fitted in a `size` square (the silhouette when it has no art yet). A body is its
 * layers stacked at their figure-px places (the robe, the cape over it, the robe seen through the cape's opening).
 */
export function OutfitPicture({ id, part, size = 52 }: { id: string; part: OutfitData['part']; size?: number }) {
  const art = outfitItemArt(id);
  if (!art) return <PartIcon part={part} size={size} />;
  return <LayersPicture file={art.file} layers={art.layers} size={size} />;
}

/** The default wizard's own hat, or its body (robe, cape, the robe seen through the cape's opening), from its atlas. */
export function DefaultPartPicture({ part, size = 52 }: { part: OutfitData['part']; size?: number }) {
  const layers = part === 'hat' ? [RIG_PARTS.hat] : [RIG_PARTS.robe, RIG_PARTS.cape, RIG_FRONTS.robe];
  return <LayersPicture file={RIG_FILE} layers={layers} size={size} />;
}

/**
 * The left column of /shop: the wizard with its weapon, the ring under its feet (the shield colour), and `children` (the level line)
 * below. No frame, no background, no name (docs/SPEC-shop-wizard-redo.md §1).
 */
export function WizardPreview({ weapon, outfit = NO_OUTFIT, children }: { weapon: WeaponId; outfit?: Outfit; children: ComponentChildren }) {
  const t = useT();
  // docs/SPEC-mobile-playable.md §1.7: on a phone the wizard is a smaller block on top of the goods (its ring to match)
  const phone = usePhone();
  return (
    <section class="flex flex-col items-center justify-center gap-3 py-6 phone:flex-none phone:flex-row phone:gap-4 phone:py-0" aria-label={t.wizard.preview}>
      <div class="relative isolate flex flex-col items-center gap-1.5" style={`--fx:${hex(COLORS.shield)};--wc:${hex(WEAPON_COLOR[weapon])}`}>
        <span class="block">
          <WizardFigure weapon={weapon} outfit={outfit} scale={phone ? 5 : 9} />
        </span>
        <span class="absolute bottom-2.5 left-1/2 z-[-1] h-[46px] w-[172px] -translate-x-1/2 rounded-[50%] border-[3px] border-(--fx) opacity-85 shadow-[0_0_14px_var(--fx),inset_0_0_10px_var(--fx)] phone:bottom-1.5 phone:h-[26px] phone:w-[96px] phone:border-2" />
      </div>
      {children}
    </section>
  );
}

/** The effect sets that have a card picture in sprites/fx_icons/ (scripts/build-fx-icons.py); any other set shows the default's. */
const FX_ICON_SETS: ReadonlySet<string> = new Set(['default', 'starweaver', 'white', 'black', 'gold', 'red']);

/** The shop item id of an effect set (scene/fxSkins.ts keys; the default is null). */
const fxItemId = (kind: 'teleport' | 'shield', set: string): string | null => (set === 'default' ? null : kind === 'teleport' ? `tele_${set}` : `shield_${set}`);

/**
 * docs/SPEC-fx-slots.md: a teleport or shield effect's picture, cut from the effect's own sheet (scripts/build-fx-icons.py):
 * the teleport its ring with the swirl standing on it; the shield its dome (the starweaver's the diamond shell).
 * docs/SPEC-shop-fx-preview.md §2: `live` — while the card it is on (a shop card's `data-item`, a /wizard cell's `data-cell`) is
 * hovered or focused, the effect plays over it (FxCanvas); not with reduced motion.
 */
export function FxIcon({ kind, set = 'default', size = 52, live = false }: { kind: 'teleport' | 'shield'; set?: string; size?: number; live?: boolean }) {
  const s = FX_ICON_SETS.has(set) ? set : 'default';
  const ref = useRef<HTMLSpanElement>(null);
  const [playing, setPlaying] = useState(false);
  /** the effect is drawn over the still picture, which hides meanwhile */
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const me = ref.current;
    if (!live || !me || reducedMotion()) return;
    const card = me.closest<HTMLElement>('[data-item],[data-cell]') ?? me;
    let hovered = false;
    const sync = () => setPlaying(hovered || card.matches(':focus-visible'));
    // docs/SPEC-mobile-playable.md §1.7: a touch is not a hover (it would play only while the finger is down); on a phone the
    // tap's own preview plays it (the shop's item page, /wizard's wizard)
    const enter = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      hovered = true;
      sync();
    };
    const leave = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      hovered = false;
      sync();
    };
    // focus that only follows a click is not a keyboard focus: the card plays while hovered, as any other
    const blur = () => queueMicrotask(sync);
    card.addEventListener('pointerenter', enter);
    card.addEventListener('pointerleave', leave);
    card.addEventListener('focus', sync);
    card.addEventListener('blur', blur);
    return () => {
      card.removeEventListener('pointerenter', enter);
      card.removeEventListener('pointerleave', leave);
      card.removeEventListener('focus', sync);
      card.removeEventListener('blur', blur);
    };
  }, [live]);
  return (
    <span ref={ref} class="relative inline-flex">
      <img src={spriteUrl(`fx_icons/${kind}_${s}.webp`)} width={size} height={size} alt="" draggable={false} class={cn('pointer-events-none object-contain select-none', playing && shown && 'invisible')} />
      {playing ? <FxCanvas show={{ kind, id: fxItemId(kind, s) }} size={size} onShown={setShown} /> : null}
    </span>
  );
}

/**
 * A shop item's picture on its card (docs/SPEC-shop-wizard-redo.md §2: a weapon's own staff; `staff`: the staff's height). `size`: the
 * other pictures' square (docs/SPEC-mail-ops.md §1.4: a mail's item chip draws it small).
 */
export function Preview({ item, staff = 64, size = 52, live = false }: { item: ShopItem; staff?: number; size?: number; live?: boolean }) {
  switch (item.kind) {
    case 'outfit':
      return <OutfitPicture id={item.id} part={(item.data as OutfitData).part} size={size} />;
    case 'teleport':
    case 'shield':
      return <FxIcon kind={item.kind} set={(item.data as FxSetData).set} size={size} live={live} />;
    case 'weaponSkin':
      // docs/SPEC-starry-staff.md: a skin with its staff painted shows the staff
      return hasSkinStaff(item.id) ? (
        <StaffArt weapon={(item.data as WeaponSkinData).weapon} skin={item.id} height={staff} />
      ) : (
        <WeaponIcon weapon={(item.data as WeaponSkinData).weapon} size={size} live />
      );
    default: {
      const w = WEAPON_OF_ITEM(item.id);
      return w ? <StaffArt weapon={w} height={staff} /> : null;
    }
  }
}

const LockGlyph = () => (
  <svg width="10" height="12" viewBox="0 0 30 34" aria-hidden="true">
    <path d="M8 15 V10 a7 7 0 0 1 14 0 V15" fill="none" stroke="currentColor" stroke-width="4.5" />
    <rect x="3" y="14" width="24" height="18" rx="3" fill="currentColor" />
  </svg>
);

/** A card's plain bottom-line note (a price that is not a button, 免費取得, 需先獲得武器). */
export const Note = ({ children }: { children: ComponentChildren }) => <span class="inline-flex items-center gap-1 font-game text-[12px] font-bold text-[#9a8462]">{children}</span>;

/** The top-right tag on a card: the level lock, or 已擁有. */
const TAG = 'inline-flex items-center gap-1 rounded-full bg-[rgb(58_42_18/0.82)] px-1.5 py-[2px] font-game text-[11px] font-bold text-[#fff3d6]';

/** How long the wizard keeps a card on after the pointer leaves it (the next card's hover cancels it). */
const TRY_OFF_MS = 250;

/**
 * The card under the pointer, tried on by the wizard on the left (null = what is equipped). Leaving a card takes it off only after
 * TRY_OFF_MS, so moving across the gap to the next card does not flash what is equipped. `hover(k)` goes on card `k`.
 */
export function useTryOn() {
  const [trying, setTrying] = useState<string | null>(null);
  const off = useRef(0);
  const hover = (k: string) => ({
    onMouseEnter: () => {
      clearTimeout(off.current);
      setTrying(k);
    },
    onMouseLeave: () => {
      clearTimeout(off.current);
      off.current = window.setTimeout(() => setTrying((cur) => (cur === k ? null : cur)), TRY_OFF_MS);
    },
  });
  return { trying, setTrying, hover };
}

/** Puts `item` on at once and lets the server's answer confirm it (or put the old one back): no loading state. */
export async function equipNow(account: Account, inv: Inventory, slot: EquipSlot, item: string | null, weapon: WeaponId, failed: string): Promise<void> {
  account.applyInventory({ ...inv, equipped: withEquipped(inv.equipped, slot, item, weapon) });
  const r = await api.equip(slot, item, weapon);
  if (r.ok) account.applyInventory(r.data.inventory);
  else {
    account.applyInventory(inv);
    account.flash(failed, true);
  }
}

/** docs/SPEC-default-staff-recolor.md §6 / §10: a tier's badge and border colour (shop cards and /wizard cells). */
export const TIER_STYLE: Readonly<Record<Tier, { badge: string; border: string }>> = {
  common: { badge: 'bg-[#7d7466]', border: 'border-[#b9ad98]' },
  rare: { badge: 'bg-[#2f6fc0]', border: 'border-[#6f9ee0]' },
  epic: { badge: 'bg-[#7a45c2]', border: 'border-[#a983e0]' },
  legendary: { badge: 'bg-[#d0731c]', border: 'border-[#eaa35a]' },
};

/**
 * A shop card (docs/SPEC-shop.md §1.3): the picture, the name, the bottom line; a lock tag below the item's level. `owned` (docs/SPEC-shop-owned-price.md §2): greyed like a locked card, with an 已擁有 tag where the lock tag goes. `small`: a weapon's look
 * under its weapon (docs/SPEC-shop-wizard-redo.md §2). docs/SPEC-default-staff-recolor.md §6: `tier` colours the border (§10: every tiered look) and, with
 * `tierLabel`, puts a tier badge top left; `sub` is a small line under the name; `fx` a highlighted line under it (the look's own effects); `icon` sits top left (a weapon's own icon, §8). A click on the card (or Enter / Space on it) calls `onOpen` with the card (docs/SPEC-shop-owned-price.md §4: the item page); hovering tries it on (`useTryOn`).
 */
/** the own-effects pop-out's widest (CSS px) */
const FX_POP_W = 170;

export function ItemCard(o: {
  id: string;
  lockAt: number | null;
  owned?: boolean;
  small?: boolean;
  preview: ComponentChildren;
  name: string;
  foot: ComponentChildren;
  tier?: Tier;
  tierLabel?: string;
  sub?: string;
  fx?: string;
  icon?: ComponentChildren;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onOpen: (card: HTMLElement) => void;
}) {
  const t = useT();
  // docs/SPEC-mobile-playable.md §1.7: no hover on a phone (a tap's compatibility mouse events would leave the line stuck out); the tap opens the
  // item page, which carries the same line
  const phone = usePhone();
  // the own-effects star (top right): its line pops out beside the card while the card is hovered
  const [hovered, setHovered] = useState(false);
  const [left, setLeft] = useState(false);
  const el = useRef<HTMLDivElement>(null);
  const fxOpen = !!o.fx && hovered;
  /** greyed: below its level, or already owned (docs/SPEC-shop-owned-price.md §2: the same look) */
  const dim = o.lockAt !== null || !!o.owned;
  /** out to the right unless the scrolling box it sits in has no room there (the last column): then to the left */
  const placeFx = () => {
    const card = el.current;
    if (!card) return;
    let box: HTMLElement | null = card.parentElement;
    while (box && !/auto|scroll|hidden/.test(getComputedStyle(box).overflowX)) box = box.parentElement;
    const edge = box ? box.getBoundingClientRect().right : innerWidth;
    setLeft(card.getBoundingClientRect().right + FX_POP_W + 8 > edge);
  };
  return (
    <div
      ref={el}
      data-item={o.id}
      role="button"
      tabIndex={0}
      aria-haspopup="dialog"
      aria-label={o.name}
      class={cn(
        'group focus-ring relative flex min-w-0 cursor-pointer flex-col items-center rounded-md border px-2 pt-2.5 pb-2 text-center transition-[transform,box-shadow,border-color] duration-150',
        fxOpen && 'z-20',
        'bg-[linear-gradient(180deg,#fffcf4,#f4ead6)] shadow-[0_1px_0_#fff_inset,0_1px_2px_rgb(90_60_20/0.10),0_4px_10px_rgb(90_60_20/0.06)] hover:-translate-y-px hover:shadow-[0_1px_0_#fff_inset,0_3px_10px_rgb(90_60_20/0.16)]',
        o.tier ? cn(TIER_STYLE[o.tier].border, 'border-[3px]') : 'border-[#e3d3b0] hover:border-[#d9a441]',
        o.small ? 'min-h-[120px]' : 'min-h-[150px]',
      )}
      onMouseEnter={() => {
        if (o.fx && !phone) {
          placeFx();
          setHovered(true);
        }
        o.onMouseEnter?.();
      }}
      onMouseLeave={() => {
        setHovered(false);
        o.onMouseLeave?.();
      }}
      onClick={(e) => o.onOpen(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        o.onOpen(e.currentTarget);
      }}
    >
      {/* the picture takes whatever height the name and the bottom line leave, centred in it */}
      <div class="relative flex min-h-[64px] w-full flex-1 items-center justify-center">
        <div class={cn('flex size-full items-center justify-center rounded-sm bg-[radial-gradient(circle_at_50%_50%,rgb(255_236_190/0.9),transparent_62%)]', dim && 'opacity-45 grayscale-[0.7]')}>{o.preview}</div>
      </div>
      <div class={cn('mt-1 line-clamp-2 text-[13px] leading-[1.2] font-bold text-[#4a3a22]', dim && 'text-[#8f7c5c]')}>{o.name}</div>
      {o.sub ? <div class="mt-0.5 line-clamp-2 text-[11px] leading-[1.2] text-[#8a6a32]">{o.sub}</div> : null}
      <div class="mt-1 flex min-h-[26px] items-center">{o.foot}</div>
      {o.icon ? <span class="absolute top-1 left-1 flex">{o.icon}</span> : null}
      {o.tier && o.tierLabel ? (
        <span class={cn('absolute top-1.5 left-1.5 rounded-full px-1.5 py-[2px] text-[11px] leading-none font-bold text-white', TIER_STYLE[o.tier].badge)}>{o.tierLabel}</span>
      ) : null}
      {/* top right: the own-effects star, then the level lock or the 已擁有 tag */}
      {o.fx || o.lockAt !== null || o.owned ? (
        <span class="absolute top-1.5 right-1.5 flex items-center gap-1">
          {o.fx ? (
            <span class={cn('flex size-[18px] items-center justify-center text-[17px] leading-none text-[#7a45c2] [text-shadow:0_0_2px_#fff,0_0_4px_#fff] transition-transform', fxOpen && 'scale-110')} aria-label={o.fx} title={o.fx}>
              ✦
            </span>
          ) : null}
          {o.lockAt !== null ? (
            <span class={TAG}>
              <LockGlyph />
              Lv {o.lockAt}
            </span>
          ) : o.owned ? (
            <span class={TAG}>{t.shop.owned}</span>
          ) : null}
        </span>
      ) : null}
      {/* the star's line, popped out beside the card (hidden until hovered / clicked) */}
      {fxOpen ? (
        <div
          role="tooltip"
          class={cn(
            'pointer-events-none absolute top-1 z-30 w-max rounded-md border-2 border-[#b48be6] bg-[#fbf6ff] px-2.5 py-1.5 text-left text-[12px] leading-[1.35] font-bold break-keep text-[#5b2f9a] shadow-[0_4px_12px_rgb(60_20_110/0.22)]',
            'animate-[fx-pop_0.14s_ease-out]',
            left ? 'right-[calc(100%+6px)] origin-top-right' : 'left-[calc(100%+6px)] origin-top-left',
          )}
          style={{ maxWidth: `${FX_POP_W}px` }}
        >
          {o.fx}
        </div>
      ) : null}
    </div>
  );
}
