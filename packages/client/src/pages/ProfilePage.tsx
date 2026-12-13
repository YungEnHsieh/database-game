import { cn } from 'cn';
import { useEffect, useState } from 'preact/hooks';
import { Redirect, useLocation } from 'wouter-preact';
import { AVATAR_FRAMES, CHAPTER_IDS, CHAPTERS, NO_COSMETICS, WEAPON_IDS, chapterFlawless, type MeDungeon, type WeaponId } from '@typewizard/shared';
import { spriteUrl } from '../assets/load.js';
import { api, PROVIDER_NAME, type Me, type Profile } from '../auth.js';
import { AVATARS, shownAvatar } from '../avatars.js';
import { ArenaLadder } from '../components/Arena.js';
import { equipNow } from '../components/ItemCard.js';
import { PlayerAvatar } from '../components/PlayerAvatar.js';
import { NO_ACCOUNT } from '../account/model.js';
import { PROVIDER_ICON } from '../account/AccountMenu.js';
import { BackToLobby, Frame } from '../components/Frame.js';
import { TapWhy } from '../components/TapWhy.js';
import { WeaponIcon as PaintedIcon } from '../components/WeaponIcon.js';
import { WpmTrend } from '../components/WpmTrend.js';
import { pct } from '../format.js';
import { useT } from '../i18n/index.js';
import { cached, remember } from '../pageCache.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';

/** v2.28.6: the painted weapon icon (16 px per `scale`, as the pixel icons were sized). */
const WeaponIcon = ({ w, scale }: { w: string; scale: number }) =>
  (WEAPON_IDS as readonly string[]).includes(w) ? <PaintedIcon weapon={w as WeaponId} size={16 * scale} /> : null;

const isWeapon = (w: string): w is WeaponId => (WEAPON_IDS as readonly string[]).includes(w);

/** v2.39.3 §1.3: one row — avatar, name, Lv (the lobby card's badge), linked providers. SPEC-guest-name-and-pages §1.6:
 *  the account menu moved to the settings page. */
function IdentityRow({ me, nick, profile }: { me: Me; nick: string; profile: Profile | null }) {
  const t = useT();
  const u = me.user;
  const full = u.kind === 'full';
  const name = u.handle ?? (nick || 'anon');
  const prog = profile?.progression ?? me.progression ?? null;
  const linked = [...new Set(me.identities.map((i) => i.provider))];
  // docs/SPEC-avatar-picker.md: the avatar is a button opening the picker; the pick is the account's (prefs.avatar; docs/SPEC-avatar-per-account.md)
  const { prefs, account } = useServices();
  const picked = useStore(prefs.avatar);
  // docs/SPEC-avatar-frames.md: frames are the account's (none without a session or the account API)
  const inv = me.inventory ?? null;
  const ownedFrames = new Set(inv?.owned ?? []);
  const wornFrame = (inv?.equipped ?? NO_COSMETICS).frame;
  const wearFrame = (id: string | null) => {
    if (account && inv && id !== wornFrame) void equipNow(account, inv, 'frame', id, 'wand', t.wizard.equipFailed);
  };
  // docs/SPEC-avatar-art.md: no pick = the default avatar, whose cell is then the current one
  const current = shownAvatar(picked);
  const [pickOpen, setPickOpen] = useState(false);
  useEffect(() => {
    if (!pickOpen) return;
    // Esc closes the picker only (not the page: this runs first and stops it)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setPickOpen(false);
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [pickOpen]);
  const pick = (id: string) => {
    prefs.setAvatar(id);
    setPickOpen(false);
  };
  // each cell: a 3 px ring (gold = the current one) hugging a 58 px avatar
  const CELL = 'focus-ring relative block cursor-pointer rounded-full border-[3px] bg-transparent p-0 hover:brightness-[1.08]';
  return (
    // docs/SPEC-mobile-playable.md §1.7: on a phone the avatar stays at the left and the rest wraps beside it — the name on
    // its own line, then the guest tag, Lv, the stats and the providers
    // (docs/SPEC-pve-flawless.md §5: pt-2.5 and pl-2, room above and left of the avatar for its frame's top — the scrolling body cuts what reaches past it)
    <div id="identityRow" class="relative flex items-center gap-3 pt-2.5 pl-2 phone:min-h-[72px] phone:flex-wrap phone:content-center phone:gap-x-2 phone:gap-y-1 phone:pl-[82px]">
      <button
        id="avatarButton"
        type="button"
        class="focus-ring group relative block flex-none cursor-pointer rounded-full border-[3px] border-edge bg-transparent p-0 hover:border-edge-hi phone:absolute phone:top-2.5 phone:left-2"
        title={t.profile.avatar.change}
        aria-label={t.profile.avatar.change}
        aria-expanded={pickOpen}
        onClick={() => setPickOpen(!pickOpen)}
      >
        <PlayerAvatar size={56} />
        <span class="absolute -right-1 -bottom-1 flex size-6 items-center justify-center rounded-full border-2 border-edge bg-panel-solid text-xs opacity-70 group-hover:opacity-100" aria-hidden="true">
          ✎
        </span>
      </button>
      {pickOpen ? (
        <>
          <button type="button" class="fixed inset-0 z-20 cursor-default bg-transparent" aria-hidden="true" tabIndex={-1} onClick={() => setPickOpen(false)} />
          <div id="avatarPicker" role="dialog" aria-label={t.profile.avatar.title} class="absolute top-full left-0 z-30 mt-2 rounded-xl phone:max-w-full border-2 border-edge bg-panel-solid p-3 shadow-[0_12px_30px_-10px_rgb(40_30_15/0.5)]">
            <b class="mb-2 block text-sm">{t.profile.avatar.title}</b>
            <div class="grid grid-cols-4 gap-2.5">
              {AVATARS.map((a) => (
                <button key={a.id} type="button" class={cn(CELL, current === a.id ? 'border-gold' : 'border-transparent')} aria-pressed={current === a.id} onClick={() => pick(a.id)}>
                  <PlayerAvatar size={58} pick={a.id} frame={null} />
                </button>
              ))}
            </div>
            {/* docs/SPEC-avatar-frames.md: the frames — "none", then each one; a locked one says how it is obtained */}
            <b class="mt-3 mb-2 block text-sm">{t.profile.frame.title}</b>
            <div id="framePicker" class="grid grid-cols-4 gap-2.5">
              <button type="button" class={cn(CELL, wornFrame === null ? 'border-gold' : 'border-transparent')} title={t.profile.frame.none} aria-pressed={wornFrame === null} onClick={() => wearFrame(null)}>
                <PlayerAvatar size={58} frame={null} />
                <span class="absolute -bottom-1.5 left-1/2 -translate-x-1/2 rounded-sm bg-panel-solid px-1 text-[10px] leading-tight font-bold">{t.profile.frame.none}</span>
              </button>
              {AVATAR_FRAMES.map((f, i) => {
                const owned = ownedFrames.has(f.id);
                const name = t.profile.frame.name[f.id] ?? f.id;
                // docs/SPEC-pve-flawless.md §4: an achievement frame also says which one (`how`)
                const how = t.profile.frame.how[f.id];
                const title = owned ? name : `${name} · ${how ? t.profile.frame.sourceHow(t.profile.frame.source[f.source], how) : t.profile.frame.source[f.source]}`;
                // docs/SPEC-mobile-playable.md §1.7: a locked frame's hover title (how it is obtained) is a tap on a phone
                return (
                  <TapWhy key={f.id} why={owned ? '' : title} align={(i + 1) % 4 < 2 ? 'left' : 'right'}>
                    <button
                      type="button"
                      class={cn(CELL, wornFrame === f.id ? 'border-gold' : 'border-transparent', !owned && 'cursor-not-allowed hover:brightness-100')}
                      title={title}
                      aria-pressed={wornFrame === f.id}
                      aria-disabled={!owned}
                      onClick={() => owned && wearFrame(f.id)}
                    >
                      <PlayerAvatar size={58} frame={f.id} fit class={owned ? undefined : 'opacity-45 grayscale'} />
                      {owned ? null : (
                        <span class="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full border-2 border-edge bg-panel-solid text-[10px]" aria-hidden="true">
                          🔒
                        </span>
                      )}
                    </button>
                  </TapWhy>
                );
              })}
            </div>
          </div>
        </>
      ) : null}
      <b class="min-w-0 overflow-hidden text-[22px] text-ellipsis whitespace-nowrap phone:basis-full">{name}</b>
      {full ? null : <span class="rounded-md border border-edge px-1.5 py-px text-xs text-muted">{t.common.guest}</span>}
      {prog ? (
        <span class="rounded-md border-2 border-[#ffe29a] bg-amber px-2 py-px text-sm leading-tight font-bold whitespace-nowrap text-[#1b1300]">{`Lv ${prog.level}`}</span>
      ) : null}
      {prog ? <span class="text-xs whitespace-nowrap text-muted">{t.profile.stats(prog.hpMax, prog.attack)}</span> : null}
      {full
        ? linked.map((p) => (
            <span key={p} class="inline-flex size-[18px] items-center justify-center text-[15px] font-extrabold text-muted" title={PROVIDER_NAME[p]} dangerouslySetInnerHTML={{ __html: PROVIDER_ICON[p] }} />
          ))
        : null}
    </div>
  );
}

const H4 = 'mt-4 mb-1.5 text-[11px] font-semibold tracking-[1px] text-muted uppercase';

/**
 * docs/SPEC-pve-flawless.md §4: /me's dungeon block (only with `/api/me`'s `dungeon`) — per chapter its stages cleared and
 * cleared flawless ("無傷 2／3"), the gold seal once every stage is.
 */
function DungeonBlock({ d }: { d: MeDungeon }) {
  const t = useT();
  const cleared = Object.entries(d.stages).flatMap(([id, p]) => (p.clearedAt !== null ? [id] : []));
  return (
    <section id="profileDungeon" class="my-3 flex flex-col gap-1">
      <h3 class="m-0 text-[15px] font-bold">{t.profile.dungeon.title}</h3>
      {CHAPTER_IDS.map((id) => {
        const first = CHAPTERS[id].nodes[0].stage;
        const c = chapterFlawless(id, cleared);
        const f = chapterFlawless(id, d.flawless ?? []);
        return (
          <p key={id} data-chapter={id} class="m-0 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[14px]">
            <span class="font-bold">{t.dungeon.stage[first].chapter}</span>
            <span class="tabular-nums text-muted">{t.profile.dungeon.cleared(c.done, c.total)}</span>
            <span id={`profileFlawless-${id}`} class={cn('flex items-center gap-1 tabular-nums', f.done > 0 ? 'font-bold text-[#9a6a00]' : 'text-muted')}>
              {f.done > 0 ? <img src={spriteUrl('flawless_seal.webp')} alt="" draggable={false} class="size-[18px]" /> : null}
              {t.profile.dungeon.flawless(f.done, f.total)}
            </span>
          </p>
        );
      })}
    </section>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div class="flex flex-col rounded-xs border border-edge bg-[rgb(5_13_26/0.6)] px-2.5 py-2 [&_b]:text-[22px]">
      <span class="text-xs text-muted">{label}</span>
      <b>{value}</b>
    </div>
  );
}

/** v2.39.3 §1.5–1.7: three tiles, the weapons played (most played first), the WPM trend. */
function Content({ p }: { p: Profile }) {
  const t = useT();
  const tot = p.totals;
  if (tot.matches === 0) return <p class="mt-4 text-center text-muted">{t.profile.none}</p>;
  const best = p.records.bestWpm;
  const weapons = p.weapons.filter((w) => w.matches > 0).sort((a, b) => b.matches - a.matches);
  const drawn = p.recent.filter((m) => m.wpm !== null).length;
  return (
    <>
      <h4 class={H4}>{t.profile.overview}</h4>
      <div class="grid grid-cols-3 gap-2">
        <Tile label={t.profile.matches} value={String(tot.matches)} />
        <Tile label={t.profile.winRate} value={pct(tot.wins, tot.matches)} />
        <Tile label={t.profile.bestWpm} value={best ? String(Math.round(best.value)) : '—'} />
      </div>
      {weapons.length ? (
        <table class="mt-4 w-full border-collapse text-[13px] [&_.n]:text-right [&_td]:border-t [&_td]:border-rule [&_td]:px-1.5 [&_td]:py-1 [&_th]:px-1.5 [&_th]:py-[3px] [&_th]:text-left [&_th]:text-[11px] [&_th]:font-normal [&_th]:text-muted">
          <tbody>
            <tr>
              <th>{t.profile.weapon}</th>
              <th class="n">{t.profile.matches}</th>
              <th class="n">{t.profile.winRate}</th>
              <th class="n">{t.profile.avgWpm}</th>
            </tr>
            {weapons.map((w) => (
              <tr key={w.weapon}>
                <td class="flex items-center gap-2">
                  <WeaponIcon w={w.weapon} scale={2} />
                  <span>{isWeapon(w.weapon) ? t.weapon[w.weapon].name : w.weapon}</span>
                </td>
                <td class="n">{w.matches}</td>
                <td class="n">{pct(w.wins, w.matches)}</td>
                <td class="n">{w.avgWpm === null ? '—' : Math.round(w.avgWpm)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {drawn ? <h4 class={H4}>{t.profile.trend(drawn)}</h4> : null}
      <WpmTrend recent={p.recent} />
    </>
  );
}

/**
 * `/me`: the character panel (spec v2.16 §5.3; v2.39.3: identity row, three tiles, the weapons played and the WPM
 * trend of the last 40 matches), from GET /api/me/profile. Drawn as a
 * panel over the sea; Esc, the backdrop or the close button go back to the lobby.
 */
export function ProfilePage() {
  const { account, prefs } = useServices();
  const { me } = useStore(account?.state ?? NO_ACCOUNT);
  const nick = useStore(prefs.lobby).nick.trim();
  const [, navigate] = useLocation();
  const [profile, setProfile] = useState<Profile | 'error' | null>(cached<Profile>(account?.me?.user.id, 'profile'));
  const [fresh] = useState(profile === null);
  /** No account (?auto=1, or no session once /api/me answered). */
  const [noAccount, setNoAccount] = useState(!account);
  const close = () => navigate('/', { replace: true });
  const t = useT();

  useEffect(() => {
    if (!account) return;
    let live = true;
    void account.ready.then(async () => {
      if (!live) return;
      if (!account.me) return setNoAccount(true);
      const r = await api.profile();
      if (r.ok) remember(account.me.user.id, 'profile', r.data);
      if (live) setProfile(r.ok ? r.data : 'error');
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

  if (noAccount) return <Redirect to="/" replace />;
  return (
    <Frame
      id="profile"
      paper
      wide
      onBackdrop={close}
      head={
        <>
          <h2 class="frame-title en:font-heading en:font-medium">{t.common.stats}</h2>
          <BackToLobby id="profileClose" close />
        </>
      }
    >
      <div id="profileBody" class="pb-2">
        {me ? <IdentityRow me={me} nick={nick} profile={profile !== 'error' ? profile : null} /> : null}
        {me?.progression?.trophies !== undefined ? (
          <div class="my-3">
            <ArenaLadder trophies={me.progression.trophies} arena={me.progression.arena ?? 1} season={me.ranked?.season} />
          </div>
        ) : me?.ranked && me.ranked.season !== null ? (
          /* docs/SPEC-ranked-season.md §5: not placed this season yet — the unlock progress, or that the first ranked match decides */
          <section id="arenaUnplaced" class="my-3 flex flex-col gap-1">
            <h3 class="m-0 text-[15px] font-bold">
              {t.arena.ladder}
              <span class="ml-2 font-normal text-muted">{t.arena.season.label(me.ranked.season)}</span>
            </h3>
            <p class="m-0 text-[14px] text-muted">
              {me.ranked.weapons < me.ranked.need ? t.lobby.rankedLocked(me.ranked.weapons, me.ranked.need) : t.arena.season.unplaced}
            </p>
          </section>
        ) : null}
        {me?.dungeon ? <DungeonBlock d={me.dungeon} /> : null}
        {profile === null ? (
          <div class="min-h-[160px]" aria-busy="true" />
        ) : profile === 'error' ? (
          <p class="text-center text-muted">{t.common.loadFailed}</p>
        ) : (
          <div class={cn(fresh && 'animate-[fontsIn_180ms_ease-out]')}>
            <Content p={profile} />
          </div>
        )}
      </div>
    </Frame>
  );
}
