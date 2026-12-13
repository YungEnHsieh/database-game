import { cn } from 'cn';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Redirect, useLocation } from 'wouter-preact';
import { RAGE_MAX, WEAPON_IDS, scorchHurts, type PlayerState, type WeaponId } from '@typewizard/shared';
import type { SfxName } from '../audio/sfx.js';
import { Hud } from '../components/Hud.js';
import { Scenes, demoCosmetics, type SceneId } from '../demo/scenes.js';
import { SAVED_PREFIXES, SoundsTab, auditionWho, mixerAudition, type Manifest } from '../demo/SoundsTab.js';
import { Btn, TuneBar, Tuner, tuneApply, tuneRestore } from '../demo/Tuner.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';

/** The panel's column (what the game stage leaves free on the right): wider on the Sounds tab. */
const STAGE_RIGHT = { narrow: 'right-[26rem]', wide: 'right-[min(48rem,60vw)]' } as const;
const TABS = ['scenes', 'sounds', 'fx'] as const;
type Tab = (typeof TABS)[number];
/** SPEC-demo-workbench §1.5: the effect tables of each staff (FX tab), TRAIL_FX folded under them. */
const FX_OF: Record<WeaponId, string> = { wand: 'ARCANE_FX', fire: 'FIRE_FX', frost: 'FROST_FX', thunder: 'THUNDER_FX', vine: 'VINE_FX', star: 'ARCANE_FX', wind: 'ARCANE_FX' };
const isWeapon = (w: string | null): w is WeaponId => !!w && (WEAPON_IDS as string[]).includes(w);
const ROW = 'flex flex-wrap items-center gap-1.5';
/** docs/SPEC-demo-sandbox.md §1.5: the Scenes tab's staged scenes (demo/scenes.ts). */
const SCENE_BUTTONS: readonly (readonly [SceneId, string])[] = [
  ['blockMe', 'Block me'],
  ['dodge', 'Dodge → splash'],
  ['burnMe', 'Scorch me'],
  ['killMe', 'Kill me'],
  ['kill', 'Kill bot'],
  ['freezeMe', 'Freeze me'],
  ['thaw', 'Freeze + shatter'],
  ['thunderChase', 'Thunder ULT + teleport'],
  ['rename', 'Rename island'],
  ['shieldReadyMe', 'Shield ready'],
  ['ultReadyMe', 'Ult ready'],
];
const VINE_BUTTONS: readonly (readonly [SceneId, string])[] = [
  ['vinesAll', 'Vines everywhere (bot ULT)'],
  ['vines1', 'Bot vines on me: 1'],
  ['vines2', '2'],
  ['vines3', '3'],
  ['vines6', '6'],
];

/** One wizard's line in the status block. */
function status(p: PlayerState | undefined, now: number, stun: number, vines: string): string {
  if (!p) return '—';
  const s = (until: number) => (until > now ? ((until - now) / 1000).toFixed(1) : '');
  return [
    p.weapon,
    p.alive ? `HP ${p.hp}/${p.hpMax}` : 'dead',
    `rage ${p.rage}`,
    p.frostStacks ? `ice ${p.frostStacks}` : '',
    s(p.frozenUntil) && `frozen ${s(p.frozenUntil)}s`,
    s(stun) && `stun ${s(stun)}s`,
    p.rooted ? (now >= p.rooted.awakeAt ? 'rooted' : 'rooting') : '',
    vines && `vines ${vines}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * `/demo` (dev server, or a build with `VITE_DEMO=1` — `npm run dev:private`): you and one bot, to look at the game screen,
 * the HUD and every effect. docs/SPEC-demo-sandbox.md: it plays on the server's real Room in a sandbox room (the server
 * needs SANDBOX=1, as `npm run dev` sets) — you play the first wizard: type an island's name and press Space / Enter like in
 * a match; the panel's buttons are sandbox commands and the scenes short sequences of them (demo/scenes.ts).
 * SPEC-demo-workbench: a status block, Reset / Pause, and Scenes / Sounds / FX tabs with live tuning; the settings are
 * kept in the URL (`?fight=1&me=fire&bot=frost&tab=sounds`).
 */
export function DemoPage() {
  if (!import.meta.env.DEV && import.meta.env.VITE_DEMO !== '1') return <Redirect to="/" replace />; // v2.26: dev:private builds with VITE_DEMO=1
  const { client, sfx } = useServices();
  const [, navigate] = useLocation();
  const [cfg, setCfg] = useState(() => {
    const q = new URLSearchParams(location.search);
    const tab = q.get('tab');
    return {
      auto: q.get('fight') === '1',
      safe: q.get('safe') === '1',
      me: isWeapon(q.get('me')) ? (q.get('me') as WeaponId) : 'wand',
      bot: isWeapon(q.get('bot')) ? (q.get('bot') as WeaponId) : 'vine',
      // docs/SPEC-wind-staff.md §4: ?watch=70 — both wizards are 70 WPM bots (Auto on), to watch them fight
      watch: Number(q.get('watch')) || undefined,
      tab: (TABS as readonly string[]).includes(tab ?? '') ? (tab as Tab) : 'scenes',
    };
  });
  /** null: the FX tab follows the bot's staff. */
  const [fxWeapon, setFxWeapon] = useState<WeaponId | null>(null);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [, redraw] = useState(0);
  const bump = () => redraw((n) => n + 1);
  const set = (patch: Partial<typeof cfg>) => setCfg({ ...cfg, ...patch });
  const sb = useStore(client.sandbox);
  const { connected } = useStore(client.session);
  const cfgNow = useRef(cfg);
  cfgNow.current = cfg;

  useEffect(() => {
    // Only while candidates are being picked; a 404 (or the SPA's HTML) hides them.
    fetch('/assets/sfx-cand/manifest.json')
      .then((r) => (r.ok ? (r.json() as Promise<Manifest>) : null))
      .then(setManifest, () => setManifest(null));
  }, []);

  /** A fresh sandbox room with the current staffs, Auto and No damage (also Reset, Countdown → GO and every reconnect). */
  const boot = (countdown = false) => {
    const c = cfgNow.current;
    scenes.current?.stop();
    void client.startSandbox({ t: 'sandbox', op: 'start', me: c.me, bot: c.bot, countdown, cosmetics: demoCosmetics(), ...(c.watch ? { watch: c.watch } : {}) }).then(() => {
      if (c.auto || c.watch) client.sandboxSend({ t: 'sandbox', op: 'auto', on: true });
      if (c.safe) client.sandboxSend({ t: 'sandbox', op: 'god', on: true });
    });
  };
  const scenes = useRef<Scenes | null>(null);
  scenes.current ??= new Scenes(client, boot);
  const sc = scenes.current;
  const play = (id: SceneId) => void sc.run(id);

  useEffect(() => {
    // v2.26: the panel gets its own right column; the game letterboxes into the rest (GameScene resizes to #stage).
    const stage = document.getElementById('stage');
    tuneApply();
    sfx.audition = mixerAudition; // docs/SPEC-demo-sound-mixer.md §1.2: the group faders
    const tick = setInterval(bump, 200); // the status block
    return () => {
      clearInterval(tick);
      sc.stop();
      client.leaveSandbox(); // the room closes; the clock is the server's own again
      // Every other page draws the source values, but the mixer's picks, volumes and group faders stay on until the page is
      // reloaded: the interface sounds can only be judged where they play (docs/SPEC-demo-sound-mixer.md §1.12).
      tuneRestore(false, SAVED_PREFIXES);
      stage?.classList.remove(...Object.values(STAGE_RIGHT));
      window.dispatchEvent(new Event('resize'));
    };
  }, []);
  // The mixer's rows need the width (one sound, one line): the Sounds tab takes a wider column, the game letterboxes into the rest.
  const wide = cfg.tab === 'sounds';
  useEffect(() => {
    const stage = document.getElementById('stage');
    stage?.classList.remove(...Object.values(STAGE_RIGHT));
    stage?.classList.add(STAGE_RIGHT[wide ? 'wide' : 'narrow']);
    window.dispatchEvent(new Event('resize'));
  }, [wide]);
  // On entering, and again after a reconnect (a restarted dev server has no sandbox any more).
  useEffect(() => {
    if (connected) boot();
  }, [connected]);

  // The settings in the URL (a reload keeps them).
  useEffect(() => {
    const q = new URLSearchParams({ fight: cfg.auto ? '1' : '0', safe: cfg.safe ? '1' : '0', me: cfg.me, bot: cfg.bot, tab: cfg.tab });
    // docs/SPEC-starry-staff.md, docs/SPEC-fx-slots.md: the looks worn (`skin`, `outfit`, `tele`, `shield`) stay in the address
    const was = new URLSearchParams(location.search);
    for (const k of ['skin', 'outfit', 'tele', 'shield']) if (was.get(k)) q.set(k, was.get(k)!);
    history.replaceState(history.state, '', `/demo?${q}`);
  }, [cfg]);

  // The staffs as they are now (a scene may have changed the bot's): the pickers follow.
  const room = client.state.room;
  const me = client.state.self;
  const bot = room?.players.find((p) => p.id !== me?.id);
  if (bot && me && (bot.weapon !== cfg.bot || me.weapon !== cfg.me)) setCfg({ ...cfg, bot: bot.weapon, me: me.weapon });
  const now = client.net.serverNow();
  const line = (p: PlayerState | undefined) => {
    if (!p || !room) return '—';
    const isl = room.islands[p.islandId];
    const vines = (isl?.vines ?? []).filter((v) => v.layers > 0).map((v) => `${room.players.find((x) => x.id === v.by)?.nick ?? v.by}×${v.layers}`).join(' ');
    const burn = isl && p.alive && scorchHurts(isl, now, p.id) ? ' · burning' : '';
    return status(p, now, Math.max(p.stunnedUntil, client.state.thunderUntil(p.id)), vines) + burn;
  };
  const off = sb === 'off' || !connected;
  const paused = typeof sb === 'object' && !!sb?.paused;

  /** The pickers show the server's staffs (the snapshot after this `set` moves them; Reset keeps them). */
  const pickStaff = (who: 'me' | 'bot', w: WeaponId) => sc.send({ op: 'set', who, weapon: w });
  const staffs = (who: 'me' | 'bot') => (
    <div class={ROW}>
      {WEAPON_IDS.map((w) => (
        <Btn key={w} on={cfg[who] === w} onClick={() => pickStaff(who, w)}>
          {w}
        </Btn>
      ))}
    </div>
  );

  /** Whoever "Audition as" says takes staff `w` and fires (or casts its ultimate). */
  const shot = (w: WeaponId, ult = false) => void sc.act(auditionWho(), ult ? 'ult' : 'shot', w);

  /** Sounds tab: the scene that makes each sound (none: no "in scene" button). */
  const inScene = (n: SfxName): (() => void) | undefined => {
    const [kind, w, w2] = n.split('.') as [string, string | undefined, string | undefined];
    // SPEC-sfx-round2 §2.2: the bot takes that staff and casts its ultimate.
    if (kind === 'ultShoot' && isWeapon(w ?? null)) return () => shot(w as WeaponId, true);
    if ((kind === 'flight' || kind === 'hit') && w === 'ult' && isWeapon(w2 ?? null)) return () => shot(w2 as WeaponId, true);
    if (n === 'shoot.staff') return () => shot('wand');
    if ((kind === 'shoot' || kind === 'hit' || kind === 'flight') && isWeapon(w ?? null)) return () => shot(w as WeaponId);
    const acts: Partial<Record<SfxName, 'shield' | 'teleport'>> = { shield: 'shield', teleportOut: 'teleport', teleportIn: 'teleport' };
    const act = acts[n];
    if (act) return () => void sc.act(auditionWho(), act);
    // A vine wizard's vines wake VINE_WAKE_MS after landing: a jump to another island starts that again.
    if (n === 'vineWake') return () => void sc.act(auditionWho(), 'teleport', 'vine');
    const scene: Partial<Record<SfxName, SceneId>> = {
      ultWarn: 'ultWarn',
      block: 'blockMe',
      splash: 'dodge',
      freeze: 'freezeMe',
      shieldReady: 'shieldReadyMe',
      ultReady: 'ultReadyMe',
      shatter: 'thaw',
      burn: 'burnMe',
      death: 'killMe',
      kill: 'kill',
      countdown: 'countdown',
      go: 'countdown',
    };
    const a = scene[n];
    // The attacker is whoever "Audition as" says (the other scenes have no attacker).
    if (a) return () => void sc.run(a, auditionWho());
    // Your own keys: a shot (key), a word naming no island (miss), capitals without rage (deny).
    if (n === 'key') return () => sc.myShot(false);
    if (n === 'miss') return () => void sc.typeWord('zzz');
    if (n === 'deny') return () => sc.myIslandCaps(0);
    return undefined;
  };
  const fxW = fxWeapon ?? cfg.bot;

  return (
    <>
      <div class={cn('absolute inset-y-0 left-0', STAGE_RIGHT[wide ? 'wide' : 'narrow'])}>
        <Hud />
      </div>
      <div
        id="demoPanel"
        class={cn('absolute inset-y-0 right-0 z-30 flex flex-col gap-1.5 overflow-y-auto border-l-2 border-edge bg-[#050d1a] p-2 text-[12px]', wide ? 'w-[min(48rem,60vw)]' : 'w-[26rem]')}
        // A number box keeps its keys (Backspace, digits); Enter / Esc hand the keyboard back to the game.
        onKeyDown={(e) => {
          const el = e.target as HTMLInputElement;
          if (el.type !== 'number') return;
          e.stopPropagation();
          if (e.key === 'Enter' || e.key === 'Escape') el.blur();
        }}
      >
        {off && <div class="text-[#ff8a80]">Sandbox is off — start the server with SANDBOX=1 (npm run dev)</div>}
        <div class={cn(ROW, off && 'pointer-events-none opacity-40')}>
          <Btn
            id="demoAuto"
            on={cfg.auto}
            onClick={() => {
              sc.send({ op: 'auto', on: !cfg.auto });
              set({ auto: !cfg.auto });
            }}
          >
            Auto fight {cfg.auto ? 'on' : 'off'}
          </Btn>
          <Btn
            id="demoSafe"
            on={cfg.safe}
            title="every tick ends with both at full hp (a hit bigger than full hp still kills, and Kill / Kill me do)"
            onClick={() => {
              sc.send({ op: 'god', on: !cfg.safe });
              set({ safe: !cfg.safe });
            }}
          >
            No damage {cfg.safe ? 'on' : 'off'}
          </Btn>
          <Btn id="demoPause" on={paused} onClick={() => sc.send({ op: paused ? 'resume' : 'pause' })}>
            {paused ? 'Resume' : 'Pause'}
          </Btn>
          <Btn id="demoReset" onClick={() => boot()}>
            Reset
          </Btn>
        </div>
        <div class={ROW}>
          <Btn onClick={() => navigate('/')}>Leave</Btn>
          {room?.phase === 'ended' && <span class="text-muted">match over — Reset to play again</span>}
        </div>
        <div id="demoStatus" class="flex flex-col gap-0.5 border-2 border-edge p-1 text-fg">
          <div>
            <b class="text-self">You</b> {line(me)}
          </div>
          <div>
            <b class="text-enemy">Bot</b> {line(bot)}
          </div>
        </div>
        <div class={ROW}>
          {TABS.map((tab) => (
            <Btn key={tab} id={`demoTab-${tab}`} on={cfg.tab === tab} onClick={() => set({ tab })}>
              {tab === 'fx' ? 'FX' : tab[0]!.toUpperCase() + tab.slice(1)}
            </Btn>
          ))}
        </div>

        {cfg.tab === 'scenes' && (
          <div class={cn('flex flex-col gap-1.5', off && 'pointer-events-none opacity-40')}>
            <b class="text-muted">Me</b>
            {staffs('me')}
            <div class={ROW}>
              <Btn onClick={() => sc.myShot(false)}>Shot</Btn>
              <Btn onClick={() => sc.myShot(true)}>ULT</Btn>
              <Btn onClick={() => sc.myIslandCaps(RAGE_MAX)}>ULT on me</Btn>
              <Btn onClick={() => sc.send({ op: 'set', who: 'me', rage: RAGE_MAX })}>Full rage</Btn>
            </div>
            <b class="text-muted">Bot</b>
            {staffs('bot')}
            <div class={ROW}>
              <Btn id="demoBotShot" onClick={() => sc.bot('shot')}>
                Shot
              </Btn>
              <Btn id="demoBotUlt" onClick={() => sc.bot('ult')}>
                ULT
              </Btn>
              <Btn onClick={() => sc.bot('shield')}>Shield</Btn>
              <Btn onClick={() => sc.bot('teleport')}>Teleport</Btn>
              <Btn onClick={() => sc.send({ op: 'set', who: 'bot', rage: RAGE_MAX })}>Full rage</Btn>
            </div>
            <b class="text-muted">Scenes</b>
            <div class={ROW}>
              {SCENE_BUTTONS.map(([a, label]) => (
                <Btn key={a} id={`demo-${a}`} onClick={() => play(a)}>
                  {label}
                </Btn>
              ))}
            </div>
            <div class={ROW}>
              {/* The real countdown (a new sandbox room) and the real end (the result music; Reset plays on). */}
              <Btn onClick={() => play('countdown')}>Countdown → GO</Btn>
              <Btn onClick={() => play('win')}>Win</Btn>
              <Btn onClick={() => play('lose')}>Lose</Btn>
            </div>
            <details>
              <summary class="cursor-pointer text-muted">Vines</summary>
              <div class={cn(ROW, 'pt-1')}>
                {VINE_BUTTONS.map(([a, label]) => (
                  <Btn key={a} onClick={() => play(a)}>
                    {label}
                  </Btn>
                ))}
              </div>
            </details>
          </div>
        )}

        {cfg.tab === 'sounds' && <SoundsTab sfx={sfx} manifest={manifest} inScene={inScene} shot={shot} onChange={bump} />}

        {cfg.tab === 'fx' && (
          <>
            <TuneBar onChange={bump} />
            <div class={ROW}>
              {WEAPON_IDS.map((w) => (
                <Btn key={w} on={fxW === w} onClick={() => setFxWeapon(w)}>
                  {w}
                </Btn>
              ))}
            </div>
            <Tuner names={[FX_OF[fxW]]} onChange={bump} />
            <details>
              <summary class="cursor-pointer font-bold text-fg">TRAIL_FX</summary>
              <Tuner names={['TRAIL_FX']} onChange={bump} />
            </details>
          </>
        )}
      </div>
    </>
  );
}
