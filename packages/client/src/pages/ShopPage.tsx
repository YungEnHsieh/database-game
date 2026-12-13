import { cn } from 'cn';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Redirect, useLocation } from 'wouter-preact';
import {
  NO_COSMETICS,
  SHOP_BY_ID,
  SHOP_ITEMS,
  SLOTS,
  WEAPON_IDS,
  LEVEL_CAP,
  WEAPON_UNLOCK,
  fitsSlot,
  tierOf,
  unlockedWeapons,
  withEquipped,
  type EquipSlot,
  type Inventory,
  type Tier,
  type OutfitData,
  type ShopItem,
  type SlotId,
  type WeaponId,
  type WeaponSkinData,
} from '@typewizard/shared';
import { api } from '../auth.js';
import { NO_ACCOUNT } from '../account/model.js';
import { useLoadout } from '../account/loadout.js';
import { ShardPill } from '../components/CurrencyPill.js';
import { SoftCurrencyIcon } from '../currency.js';
import { BackToLobby, Frame } from '../components/Frame.js';
import { outfitOf } from '../scene/outfits/index.js';
import { ItemCard, Note, Preview, WEAPON_OF_ITEM, WizardPreview, useTryOn } from '../components/ItemCard.js';
import { ShopItemDialog, type ItemOffer } from '../components/ShopItemDialog.js';
import { StaffArt } from '../components/StaffArt.js';
import { WizardFigure, reducedMotion } from '../components/WizardFigure.js';
import { WeaponIcon } from '../components/WeaponIcon.js';
import { STAFF_SKIN_FX } from '../scene/staffSkinFx.js';
import { OUTFIT_SWAY } from '../scene/outfits/sway.js';
import { itemText, useT } from '../i18n/index.js';
import { useServices } from '../services.js';
import { useRoomHome } from './RoomPage.js';
import { useStore } from '../ui/store.js';
import { completedSet, pushReward } from '../rewards.js';
import { usePhone } from '../phone/mode.js';
import { TipBubble, useTapAway } from '../components/TapTip.js';

/** The `SLOTS` row an item goes in (-1: none, e.g. a weapon or an unlisted trail). */
const slotIndex = (i: ShopItem) => SLOTS.findIndex((s) => s.id !== 'weapon' && s.of(i));
/** The slot a cosmetic item is equipped in (null: not a cosmetic). */
const equipSlot = (i: ShopItem): EquipSlot | null => (SLOTS[slotIndex(i)]?.id as EquipSlot | undefined) ?? null;
const listed = (ids: SlotId[]) => SHOP_ITEMS.filter((i) => !i.unlisted && ids.some((id) => fitsSlot(id, i.id)));

/**
 * The right column's sections (docs/SPEC-shop.md §1.3), from `SLOTS` (docs/SPEC-wizard-locker.md §3.2). docs/SPEC-shop-wizard-redo.md §2:
 * two — the staffs (each weapon a card, its listed looks under it) and the outfits (the hat and body slots, set by set); docs/SPEC-fx-slots.md:
 * and the effects (the teleport and shield slots in one section).
 */
const LOOKS = listed(['weaponSkin']);
/** docs/SPEC-default-staff-recolor.md §7: the parts of a look's own effects, in the order a shot shows them. */
/** docs/SPEC-default-staff-recolor.md §8: the weapon icon on a weapon card (CSS px). */
const WEAPON_ICON_PX = 24;
const FX_PARTS = ['charge', 'cast', 'trail', 'hit'] as const;
/** docs/SPEC-default-staff-recolor.md §9: an outfit piece's own effects, by part (a cape that only flows, like every cape, is not one). */
const OUTFIT_FX_PARTS = { hat: ['hatStars'], body: ['capeStars'] } as const;
const looksOf = (w: WeaponId) => LOOKS.filter((i) => (i.data as WeaponSkinData).weapon === w);
const byLevel = (ids: SlotId[]) => listed(ids).sort((a, b) => a.level - b.level);
/** The goods by tab, as /wizard sorts them: the hats, the bodies, and the effects row by row (傳送, 護盾). */
const PARTS = { hat: byLevel(['hat']), body: byLevel(['body']) } as const;
const FX_SLOTS = ['teleport', 'shield'] as const;
const FX = { teleport: byLevel(['teleport']), shield: byLevel(['shield']) } as const;
/** The panel's tabs, as /wizard's (its 顏色 is free, not sold, so not here). */
type Tab = 'weapon' | 'hat' | 'body' | 'fx';
const TABS: readonly Tab[] = ['weapon', 'hat', 'body', 'fx'];
/** docs/SPEC-mobile-playable.md §1.7: a phone's column is narrow — two cards to a row (about the desktop card's width, so a tier badge
 *  and the 已擁有 / level tag still fit side by side) */
const GRID = 'grid grid-cols-5 items-start gap-2.5 phone:grid-cols-2 phone:gap-2';
/** the category tabs (as /wizard's); on a phone they share the row, each a thumb high */
const TAB_PHONE = 'phone:min-h-11 phone:min-w-0 phone:flex-1 phone:px-0.5 phone:text-[14px]';

/** `/shop?demo` (docs/SPEC-shop.md §1.3): a player with nothing bought and this many coins (the level is a slider, 1 at first); buying stays on the page. */
const DEMO_COINS = 1000;
const DEMO_INVENTORY: Inventory = { coins: DEMO_COINS, gems: 0, owned: [], equipped: { ...NO_COSMETICS }, weapons: ['wand'] };

/** A card's price, drawn as a gold button (docs/SPEC-shop-owned-price.md §4.2-5: a click anywhere on the card opens the item page). */
const BUY =
  'inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#e9c46a] bg-[linear-gradient(180deg,#ffe08a,#f2b84b)] px-3 py-[3px] font-game text-[12px] font-bold text-gold-ink shadow-[0_1px_0_rgb(255_255_255/0.6)_inset,0_1px_3px_rgb(120_80_10/0.3)] transition-[filter] hover:brightness-[1.08]';
/** the price button when it cannot buy (short of coins, or no shop / a purchase in flight) — its old disabled look */
const BUY_OFF = 'cursor-default brightness-90 hover:brightness-90';
const HINT = 'mt-0 mb-3 rounded-md border border-[#e3d3b0] bg-[rgb(255_250_238/0.7)] px-3 py-2 text-center text-[13px] text-amber';


// ---------------------------------------------------------------- page

/**
 * `/shop` (spec v2.18 §5.4, docs/SPEC-shop.md): as big as /wizard — the wizard on the left (what a card tries on), the goods on the
 * right (docs/SPEC-shop-wizard-redo.md §2): the staffs with their looks under them, the outfits. A card the level does not reach
 * carries a lock; what is off the shelves is not shown (an owned vine staff is). A click on a card opens its item page (docs/SPEC-shop-owned-price.md §4), where one press buys and puts the item on at once; changing what is equipped happens
 * on /wizard only (docs/SPEC-shop-owned-price.md: an owned card is greyed, tagged 已擁有 and shows its price; the hat, body and effect
 * tabs put what was owned when the page opened last). `?demo`: a player with nothing bought, at a level picked with a slider (nothing is sent to the server).
 */
export function ShopPage() {
  const { account, prefs, sfx } = useServices();
  const { enabled, me } = useStore(account?.state ?? NO_ACCOUNT);
  const l = useLoadout();
  const [, navigate] = useLocation();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bump, setBump] = useState(0);
  /** The card under the pointer, tried on (an item id, or `weapon:<id>` for the wand / fire staff), null = what is equipped. */
  const { trying, setTrying, hover } = useTryOn();
  const demo = new URLSearchParams(location.search).has('demo');
  const [demoInv, setDemoInv] = useState<Inventory>(DEMO_INVENTORY);
  const [demoLevel, setDemoLevel] = useState(1);
  const [demoWeapon, setDemoWeapon] = useState<WeaponId>('wand');
  const [tab, setTab] = useState<Tab>('weapon');
  /** docs/SPEC-shop-owned-price.md §4: the card whose item page is open (its `data-item` key) and the card to give the focus back to. */
  const [page, setPage] = useState<{ k: string; card: HTMLElement } | null>(null);
  /** docs/SPEC-shop-owned-price.md §1.4: what was owned when the page opened (sorted last); a card bought here stays where it is. */
  const ownedAtOpen = useRef<ReadonlySet<string> | null>(null);
  // docs/SPEC-room-spectate.md §1.9: opened from a private room (still a member) — every way back goes to the room
  const home = useRoomHome();
  const close = () => navigate(home, { replace: true });
  const t = useT();
  /**
   * docs/SPEC-mobile-playable.md §1.7, hover → tap: a phone has no hover, so a card is not tried on the wizard while pointed
   * at — a tap opens its item page (as a click does on the desktop), which shows the wizard wearing it, its own effects and
   * plays an effect; buying is that page's own button, never the first tap. The balance's tooltip shows on a tap of it.
   */
  const phone = usePhone();
  const [pillTip, setPillTip] = useState(false);
  useTapAway(pillTip, () => setPillTip(false), '#shards');

  useEffect(() => {
    if (!account) return;
    let live = true;
    // Re-read /api/me so the balance is current (no live push while the page is open).
    void account.ready.then(async () => {
      if (account.state.get().enabled && account.me) await account.refresh();
      if (live) setReady(true);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  if (!account || (ready && !enabled)) return <Redirect to={home} replace />;

  // demo: the weapons follow the slider's level (the fire staff at Lv 3)
  const inv: Inventory | null = demo ? { ...demoInv, weapons: unlockedWeapons(demoLevel, demoInv.owned) } : (me?.inventory ?? null);
  const owned = new Set(inv?.owned ?? []);
  const equipped = inv?.equipped ?? NO_COSMETICS;
  const canAct = !!inv && !busy;
  const level = demo ? demoLevel : (me?.progression?.level ?? 1);
  const unlocked = new Set<WeaponId>(inv?.weapons ?? ['wand']);
  // docs/SPEC-shop-owned-price.md §1.4: the hat, body and effect tabs go buyable → level-locked → owned (when the page opened), each group
  // in its own order; switching tabs keeps it, only opening the page again re-sorts
  if (!ownedAtOpen.current && inv && (demo || ready)) ownedAtOpen.current = new Set(inv.owned);
  const ownedFirst = ownedAtOpen.current ?? owned;
  const rank = (i: ShopItem) => (ownedFirst.has(i.id) ? 2 : level < i.level ? 1 : 0);
  const shelf = (items: readonly ShopItem[]) => [...items].sort((a, b) => rank(a) - rank(b));

  /** v2.18.5: whatever is bought is put on right away (a cosmetic in its slot, a weapon as the weapon). Equipping otherwise lives on /wizard. */
  const buy = async (item: ShopItem) => {
    if (demo) {
      setPage(null);
      const own = [...demoInv.owned, item.id];
      const slot = equipSlot(item);
      setDemoInv({
        ...demoInv,
        coins: demoInv.coins - (item.price ?? 0),
        owned: own,
        equipped: slot ? withEquipped(demoInv.equipped, slot, item.id) : demoInv.equipped,
        weapons: unlockedWeapons(level, own),
      });
      const w = item.kind === 'weapon' ? WEAPON_OF_ITEM(item.id) : null;
      if (w) setDemoWeapon(w);
      sfx.play('purchase');
      setBump((n) => n + 1);
      setTrying(null);
      // docs/SPEC-newcomer-path.md §1.3: the demo shows the set page too (nothing is stored either way)
      const set = completedSet(item.id, demoInv.owned, own);
      if (set) pushReward({ theme: 'set', set });
      return;
    }
    setBusy(true);
    const ownedBefore = inv?.owned ?? [];
    const r = await api.buy(item.id);
    if (!r.ok) {
      setBusy(false);
      // §4.2-4: the same message, the page closes and the account is read again
      setPage(null);
      account.flash(r.error === 'insufficient_coins' ? t.shop.noCoins : r.error === 'level_locked' ? t.shop.levelLocked : t.shop.buyFailed, true);
      void account.refresh();
      return;
    }
    account.applyInventory(r.data.inventory);
    setPage(null);
    sfx.play('purchase');
    setBump((n) => n + 1);
    setTrying(null);
    if (item.kind === 'weapon') {
      const w = WEAPON_OF_ITEM(item.id);
      if (w) l.setWeapon(w); // docs/SPEC-queue-weapon.md: while queued the ticket takes it too
    } else if (equipSlot(item)) {
      const e = await api.equip(equipSlot(item)!, item.id);
      if (e.ok) account.applyInventory(e.data.inventory);
      else account.flash(t.shop.equipFailedAfterBuy, true);
    }
    setBusy(false);
    // docs/SPEC-newcomer-path.md §1.3: this purchase made a hat and a body of one set owned together for the first time
    const set = completedSet(item.id, ownedBefore, r.data.inventory.owned);
    if (set) pushReward({ theme: 'set', set });
  };

  // ---- the wizard on the left: what is equipped, with the card being tried on over it
  const wornWeapon = demo ? (unlocked.has(demoWeapon) ? demoWeapon : 'wand') : l.weapon;
  /** The wizard with card `k` put on (an item id or `weapon:<id>`; null = what is equipped): its weapon and outfit. */
  const lookOf = (k: string | null) => {
    const item = k && !k.startsWith('weapon:') ? SHOP_BY_ID[k] : undefined;
    const w: WeaponId | null = k?.startsWith('weapon:') ? (k.slice(7) as WeaponId) : item?.kind === 'weapon' ? WEAPON_OF_ITEM(item.id) : null;
    // docs/SPEC-outfit-art.md: what is worn, with an outfit or look card put on over it (a look on its own weapon)
    const part = item ? equipSlot(item) : null;
    return {
      weapon: item?.kind === 'weaponSkin' ? (item.data as WeaponSkinData).weapon : (w ?? wornWeapon),
      outfit: outfitOf(part ? withEquipped(equipped, part, item!.id) : equipped),
    };
  };
  const { weapon: weaponShown, outfit } = lookOf(trying);

  // ---- cards
  const coins = (n: number) => (
    <>
      {n} <SoftCurrencyIcon size={12} />
    </>
  );
  const note = (text: ComponentChildren) => <Note>{text}</Note>;

  /** A card and its item page: what the card shows, and what the page offers (docs/SPEC-shop-owned-price.md §4.2-2). */
  interface View {
    k: string;
    item?: ShopItem;
    lockAt: number | null;
    owned: boolean;
    small?: boolean;
    preview: ComponentChildren;
    name: string;
    foot: ComponentChildren;
    tier?: Tier;
    tierLabel?: string;
    sub?: string;
    fx?: string;
    icon?: ComponentChildren;
    price: number | null;
    offer: ItemOffer;
  }

  /** What the item page offers for `item`, by the card's state. */
  const offerOf = (item: ShopItem, locked: boolean): ItemOffer => {
    if (owned.has(item.id) || item.price === null) return { kind: 'owned' };
    if (item.kind === 'weaponSkin' && !unlocked.has((item.data as WeaponSkinData).weapon)) return { kind: 'needWeapon' };
    if (locked) return { kind: 'locked', level: item.level };
    const have = inv?.coins ?? 0;
    return inv && item.price > have ? { kind: 'short', need: item.price - have } : { kind: 'buy', coins: have };
  };

  /** The bottom line of a card: the price (a plain note when owned or locked) or the price button. Never the level or 已擁有 (those are tags). */
  const footer = (item: ShopItem, offer: ItemOffer) => {
    // docs/SPEC-shop-owned-price.md §1.2: owned — its current price as a plain note (nothing when it has none)
    if (item.price === null) return null;
    if (offer.kind === 'owned' || offer.kind === 'locked') return note(coins(item.price));
    // a weapon skin for a weapon not got yet (whatever the level; the lock tag still shows the level)
    if (offer.kind === 'needWeapon') return note(t.shop.needWeapon);
    // §4.2-5: the price on the gold button, greyed when short (no "N short"); a click on it opens the item page like the rest of the card
    return <span class={cn(BUY, (offer.kind === 'short' || !canAct) && BUY_OFF)}>{coins(item.price)}</span>;
  };

  const card = (v: View) => (
    <ItemCard
      key={v.k}
      id={v.k}
      lockAt={v.lockAt}
      owned={v.owned}
      small={v.small}
      preview={v.preview}
      name={v.name}
      foot={v.foot}
      tier={v.tier}
      tierLabel={v.tierLabel}
      sub={v.sub}
      fx={v.fx}
      icon={v.icon}
      onOpen={(el) => setPage({ k: v.k, card: el })}
      {...(phone ? {} : hover(v.k))}
    />
  );

  const itemView = (item: ShopItem, small = false): View => {
    const locked = !owned.has(item.id) && level < item.level;
    // docs/SPEC-default-staff-recolor.md §6: a weapon look shows its tier and whose look it is, so it does not read as another weapon
    // §10: every tiered look gets the tier's border; only a weapon look the badge too
    const tier = tierOf(item) ?? undefined;
    const sub = item.kind === 'weaponSkin' ? t.shop.lookOf(t.weapon[(item.data as WeaponSkinData).weapon].name) : undefined;
    // docs/SPEC-default-staff-recolor.md §7: a look with its own effects (staffSkinFx.ts) says which
    const own = item.kind === 'weaponSkin' && Object.hasOwn(STAFF_SKIN_FX, item.id) ? STAFF_SKIN_FX[item.id]! : null;
    // §9: an outfit piece with its own effects (outfits/sway.ts OUTFIT_SWAY: the starweaver's starry sky, the hat's lining and the cape) says which too
    const set = item.kind === 'outfit' ? (item.data as OutfitData) : null;
    const sway = set && Object.hasOwn(OUTFIT_SWAY, set.set) ? OUTFIT_SWAY[set.set]! : null;
    const fxParts = own
      ? FX_PARTS.filter((k) => own[k]).map((k) => t.shop.skinFxPart[k])
      : sway
        ? OUTFIT_FX_PARTS[set!.part].filter((k) => sway[k]).map((k) => t.shop.outfitFxPart[k])
        : [];
    const fx = fxParts.length ? t.shop.skinFx(fxParts.join(t.shop.skinFxSep)) : undefined;
    const offer = offerOf(item, locked);
    return {
      k: item.id,
      item,
      lockAt: locked ? item.level : null,
      owned: owned.has(item.id),
      small,
      // docs/SPEC-shop-fx-preview.md §2: an effect's card plays it while hovered or focused
      preview: <Preview item={item} staff={small ? 48 : 64} live />,
      name: itemText(t, item.id).name,
      foot: footer(item, offer),
      tier,
      tierLabel: tier && item.kind === 'weaponSkin' ? t.shop.tier[tier] : undefined,
      sub,
      fx,
      // docs/SPEC-default-staff-recolor.md §8: a weapon card carries its weapon's own icon
      icon: item.kind === 'weapon' && WEAPON_OF_ITEM(item.id) ? <WeaponIcon weapon={WEAPON_OF_ITEM(item.id)!} size={WEAPON_ICON_PX} /> : undefined,
      price: item.price,
      offer,
    };
  };

  /** A weapon: a shop item (frost, thunder; an owned vine), or the wand / fire staff (nothing to buy). */
  const weaponView = (w: WeaponId): View => {
    const gate = WEAPON_UNLOCK[w];
    if (gate && 'item' in gate) {
      const item = SHOP_BY_ID[gate.item];
      if (item) return itemView(item);
    }
    const lockAt = gate && 'level' in gate && !unlocked.has(w) ? gate.level : null;
    return {
      k: `weapon:${w}`,
      lockAt,
      preview: <StaffArt weapon={w} height={64} />,
      name: t.weapon[w].name,
      icon: <WeaponIcon weapon={w} size={WEAPON_ICON_PX} />,
      // docs/SPEC-shop-owned-price.md §1.2: got (nothing to buy) — tagged 已擁有, an empty bottom line
      owned: lockAt === null,
      foot: lockAt !== null ? note(t.shop.free) : null,
      price: null,
      offer: lockAt !== null ? { kind: 'locked', level: lockAt } : { kind: 'owned' },
    };
  };
  const itemCard = (item: ShopItem, small = false) => card(itemView(item, small));
  const weaponCard = (w: WeaponId) => card(weaponView(w));
  /** The view behind a card key (the open item page's). */
  const viewOf = (k: string): View | null => (k.startsWith('weapon:') ? weaponView(k.slice(7) as WeaponId) : SHOP_BY_ID[k] ? itemView(SHOP_BY_ID[k]) : null);

  /** docs/SPEC-shop-wizard-redo.md §2: a staff's column — its card, then its listed looks (smaller, titled 造型). Off the shelves and not owned (the vine staff): none. */
  const staffColumn = (w: WeaponId) => {
    const gate = WEAPON_UNLOCK[w];
    if (gate && 'item' in gate && SHOP_BY_ID[gate.item]?.unlisted && !unlocked.has(w)) return null;
    const looks = looksOf(w);
    return (
      <div key={w} class="flex min-w-0 flex-col gap-2">
        {weaponCard(w)}
        {looks.length ? (
          <>
            <span class="text-center text-[11px] font-bold tracking-[1px] text-[#8a6a32]">{t.shop.group.look}</span>
            {looks.map((i) => itemCard(i, true))}
          </>
        ) : null}
      </div>
    );
  };

  // docs/SPEC-shop-owned-price.md §4: the open item page
  const pageView = page ? viewOf(page.k) : null;
  const pageLook = page ? lookOf(page.k) : null;
  /** docs/SPEC-shop-fx-preview.md §1: an effect's item page — the wizard plays it (not with reduced motion: its still picture beside the wizard, §5) */
  const pageFx = pageView?.item && (pageView.item.kind === 'teleport' || pageView.item.kind === 'shield') ? { kind: pageView.item.kind, id: pageView.item.id } : null;

  /** the open tab's goods: the staffs (each with its looks under it), the hats, the bodies, or the effects in two rows */
  const panel =
    tab === 'weapon' ? (
      <div class={GRID}>{WEAPON_IDS.map(staffColumn)}</div>
    ) : tab === 'fx' ? (
      <div class="flex flex-col gap-4">
        {FX_SLOTS.map((s) => (
          <div key={s} class="flex flex-col gap-1.5">
            <span class="font-game text-[13px] font-bold text-[#6b5530]">{t.wizard.fxRow[s]}</span>
            <div class={GRID}>{shelf(FX[s]).map((i) => itemCard(i))}</div>
          </div>
        ))}
      </div>
    ) : (
      <div class={GRID}>{shelf(PARTS[tab]).map((i) => itemCard(i))}</div>
    );

  return (
    <Frame
      id="shop"
      paper
      wide
      onBackdrop={close}
      head={
        <>
          <h2 class="frame-title en:font-heading en:font-medium">{t.common.shop}</h2>
          {inv ? (
            phone ? (
              <span class="relative flex-none" onClick={() => setPillTip((v) => !v)}>
                <ShardPill key={bump} value={inv.coins} class={cn(bump && 'animate-[sh-bump_0.4s_ease-out]')} />
                {pillTip ? <TipBubble class="top-[calc(100%+6px)] right-0 w-max max-w-[200px]">{t.lobby.shardsTip}</TipBubble> : null}
              </span>
            ) : (
              <ShardPill key={bump} value={inv.coins} class={cn(bump && 'animate-[sh-bump_0.4s_ease-out]')} />
            )
          ) : null}
          <BackToLobby id="shopClose" to={home} close />
        </>
      }
    >
      {/* docs/SPEC-mobile-playable.md §1.7: on a phone one column — the wizard on top, staying in view; the tabs and the goods under it, the goods scrolling */}
      <div id="shopBody" class="grid min-h-full grid-cols-[250px_minmax(0,1fr)] h-full gap-6 phone:flex phone:flex-col phone:gap-1.5">
        <WizardPreview weapon={weaponShown} outfit={outfit}>
          <div class="text-[22px] font-bold text-amber text-shadow-[2px_2px_0_#4a3400]">Lv {level}</div>
        </WizardPreview>
        <div class="flex min-h-0 min-w-0 flex-col gap-3 phone:flex-1 phone:gap-2">
          {/* the category tabs, as /wizard's */}
          <div role="tablist" class="flex flex-none gap-1.5 border-b-2 border-[#e3d3b0]">
            {TABS.map((k) => (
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
          <div id="shopPanel" role="tabpanel" class="min-h-0 flex-1 overflow-y-auto px-1 pt-1 pb-2 phone:overscroll-contain phone:px-0.5">
            {demo ? (
              <div class={cn(HINT, 'flex flex-wrap items-center justify-center gap-x-4 gap-y-1')}>
                <span>{t.shop.demoNote(DEMO_COINS)}</span>
                <label class="inline-flex items-center gap-2 font-game font-bold text-[#7a5a26]">
                  Lv
                  <input type="range" min={1} max={LEVEL_CAP} value={demoLevel} class="w-40 accent-[#d9a441]" onInput={(e) => setDemoLevel(Number((e.target as HTMLInputElement).value))} />
                  <span class="w-6 text-left">{demoLevel}</span>
                </label>
              </div>
            ) : null}
            {!demo && ready && !me ? <p class={HINT}>{t.shop.guestHint}</p> : null}
            {!demo && ready && me && !inv ? <p class={HINT}>{t.shop.noShop}</p> : null}
            {panel}
            <p class="mt-5 mb-0 text-center text-[11px] text-muted">{t.shop.footer}</p>
          </div>
        </div>
      </div>
      {pageView && page ? (
        <ShopItemDialog
          key={pageView.k}
          figure={
            pageFx && !reducedMotion() ? (
              // §3: the first round's sounds only
              <WizardFigure weapon={pageLook!.weapon} outfit={pageLook!.outfit} scale={7} fx={pageFx} fxRoom onFxCue={(c) => sfx.play(c)} />
            ) : (
              <>
                <WizardFigure weapon={pageLook!.weapon} outfit={pageLook!.outfit} scale={7} />
                {/* reduced motion: the effect's still picture beside the standing wizard */}
                {pageFx ? <Preview item={pageView.item!} size={96} /> : null}
              </>
            )
          }
          name={pageView.name}
          tier={pageView.tier}
          sub={pageView.sub}
          fx={pageView.fx}
          price={pageView.price}
          offer={pageView.offer}
          canBuy={canAct}
          returnTo={page.card}
          host={page.card.closest<HTMLElement>('#shop') ?? document.body}
          onBuy={() => pageView.item && void buy(pageView.item)}
          onClose={() => setPage(null)}
          onWizard={() => navigate('/wizard')}
        />
      ) : null}
    </Frame>
  );
}
