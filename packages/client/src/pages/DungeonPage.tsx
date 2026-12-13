import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Redirect, useLocation } from 'wouter-preact';
import { DUNGEON_WEAPONS, RAGE_MAX, STAGES, type DungeonWeaponId, type StageId } from '@typewizard/shared';
import { FakeLink, NetLink } from '../dungeon/link.js';
import { inscribed, resultsHoldMs } from '../dungeon/purify.js';
import { bossOf, endNumbers, waveBanner, wpmText } from '../dungeon/model.js';
import { DungeonSession } from '../dungeon/session.js';
import { useT } from '../i18n/index.js';
import type { DungeonScene } from '../scene/dungeon/DungeonScene.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';

const BTN = 'cursor-pointer border-2 border-edge bg-[#0f2038] px-[9px] py-[4px] font-game text-[13px] text-fg hover:border-edge-hi disabled:cursor-default disabled:opacity-40';
const ROW = 'flex flex-wrap items-center gap-1.5';
/** docs/SPEC-pve-stage2.md §6: the stages this page can start (every one with data). */
const STAGE_IDS = Object.keys(STAGES) as StageId[];
/** The wave banner stays this long (ms), its last FADE_MS fading. */
const BANNER_MS = 2200;
const FADE_MS = 500;

/** A panel button that never takes the keyboard's focus (Space / Enter stay the game's). */
function Btn({ on, id, onClick, disabled, children }: { on?: boolean; id?: string; onClick: () => void; disabled?: boolean; children: ComponentChildren }) {
  return (
    <button type="button" id={id} disabled={disabled} class={cn(BTN, on && 'border-self text-self')} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {children}
    </button>
  );
}

const isWeapon = (w: string | null): w is DungeonWeaponId => !!w && (DUNGEON_WEAPONS as readonly string[]).includes(w);
const isStage = (s: string | null): s is StageId => !!s && Object.hasOwn(STAGES, s);
const secs = (ms: number) => `${Math.max(0, ms / 1000).toFixed(1)} s`;
/** m:ss.s */
const clock = (ms: number) => {
  const s = Math.max(0, ms) / 1000;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

/**
 * docs/SPEC-pve-m1-slice.md §2.2: `/dungeon` (dev server, or a build with VITE_DEMO=1, as /demo) — the first stage's waves on
 * the ground map. A tool page like /demo: not in the lobby, not preloaded, English text. Pick one of the five staffs
 * (DUNGEON_WEAPONS, docs/SPEC-pve-staffs.md §1.1; no ownership check on this page), Start;
 * type a monster's name to shoot it, another circle's to teleport, your own to shield, in CAPS with full resonance for the
 * ultimate. The server needs DUNGEON=1 (else one line says so); `?fake=1` plays against the fake room in the page instead
 * (dungeon/fakeRoom.ts, no server). `?weapon=fire` (wand, fire, frost, thunder, vine) picks the staff; with `?fake=1`,
 * `&wave=5` starts at that wave (the boss: the frost and thunder staffs fell a mossling with one bolt, so their pictures show on
 * the stumpback). docs/SPEC-pve-stage2.md §6: `?stage=woods-2` (or the panel's stage keys) picks the stage; the fake room's
 * panel also picks the wave to start at (kept in the address as `wave`, from 1).
 */
export function DungeonPage() {
  if (!import.meta.env.DEV && import.meta.env.VITE_DEMO !== '1') return <Redirect to="/" replace />;
  const { client } = useServices();
  const t = useT();
  const [, navigate] = useLocation();
  const [fake] = useState(() => new URLSearchParams(location.search).get('fake') === '1');
  const [stage, setStage] = useState<StageId>(() => {
    const s = new URLSearchParams(location.search).get('stage');
    return isStage(s) ? s : 'woods-1';
  });
  const [firstWave, setFirstWave] = useState(() => Math.max(0, (Number(new URLSearchParams(location.search).get('wave')) || 1) - 1));
  const fakeLink = useRef<FakeLink | null>(null);
  const [weapon, setWeapon] = useState<DungeonWeaponId>(() => {
    const w = new URLSearchParams(location.search).get('weapon');
    return isWeapon(w) ? w : 'wand';
  });
  const host = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<DungeonSession | null>(null);
  const [, redraw] = useState(0);
  const { connected } = useStore(client.session);

  useEffect(() => {
    const s = new DungeonSession((deliver) => (fake ? (fakeLink.current = new FakeLink(deliver, firstWave)) : new NetLink(client, deliver)));
    let scene: DungeonScene | null = null;
    let alive = true;
    // The stage's code is fetched here, not imported: a build without /dungeon (no VITE_DEMO) drops it whole, and the match's
    // own chunk (GameScene) stays as it was instead of sharing its views with this page.
    void import('../scene/dungeon/DungeonScene.js').then(async ({ DungeonScene }) => {
      if (!alive || !host.current) return; // left before the code came
      // the stage picked now; a run of another stage sets its own ground, camera and fog at its welcome
      const sc = new DungeonScene(stage);
      await sc.init(host.current!);
      if (!alive) return sc.destroy();
      scene = sc;
      handle.scene = sc;
      sc.start((dt) => {
        s.frame();
        sc.render(s.model, { buffer: s.input.buffer, capsLock: s.input.capsLock, ime: s.input.ime, targets: s.targets() }, s.link.now(), dt);
      });
    });
    setSession(s);
    // the status lines and the end card follow the model
    const tick = setInterval(() => redraw((n) => n + 1), 150);
    // a read-only handle for headless checks (scripts reading the page)
    const handle: { session: DungeonSession; scene?: DungeonScene } = { session: s };
    (window as unknown as { __dungeon?: unknown }).__dungeon = handle;
    return () => {
      alive = false;
      clearInterval(tick);
      s.dispose();
      (scene as DungeonScene | null)?.destroy();
      delete (window as unknown as { __dungeon?: unknown }).__dungeon;
      // art.ts's pixel scale is shared with the match's stage: let it measure itself again
      window.dispatchEvent(new Event('resize'));
    };
  }, []);

  // keep the staff, the stage and the wave in the address (a reload keeps them)
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    q.set('weapon', weapon);
    q.set('stage', stage);
    if (fake) q.set('wave', String(firstWave + 1));
    history.replaceState(history.state, '', `/dungeon?${q}`);
  }, [weapon, stage, firstWave]);

  const m = session?.model;
  const w = m?.wizard ?? null;
  const now = session ? session.link.now() : 0;
  const up = fake || connected;
  const start = () => {
    if (!session) return;
    if (fake) {
      if (fakeLink.current) fakeLink.current.firstWave = firstWave;
      return session.start(weapon, stage);
    }
    void client.net.whenOpen().then(() => session.start(weapon, stage));
  };
  // the run's own stage once there is one (the one picked otherwise)
  const runStage = m?.stage ?? stage;
  const def = STAGES[runStage];
  const WAVES = def.waves.length;
  const phase = m?.phase ?? null;
  const ended = phase === 'cleared' || phase === 'failed';
  const end = m?.end ?? null;
  // the result card waits for the run's last moment: cleared, the purification plays first (docs/SPEC-pve-run-polish.md §3); failed, a beat
  const card = ended && !!m && (!end || now - m.endAt >= resultsHoldMs(end.result, inscribed(m.inscription)));
  const nums = end ? endNumbers(end) : null;
  const intro = t.dungeon.stage[runStage];
  // M2 §5: a short banner as each wave starts (the boss wave: the monster's name; a stage with no boss: every wave's number)
  const bannerAge = m && m.wave >= 0 && phase === 'playing' ? now - m.waveAt : Infinity;
  const wb = m ? waveBanner(def, m.wave) : null;
  const banner = bannerAge < BANNER_MS && wb ? (wb.boss ? t.dungeon.monster[wb.boss] : t.dungeon.wave(wb.n)) : null;
  // the run's clock stops when the last wave is cleared (M2 §3.3)
  const runClock = m ? (m.inscriptionSince || now) - m.playingSince : 0;

  return (
    <>
      <div ref={host} id="dungeonStage" class="absolute inset-y-0 left-0 right-[20rem] z-[5] overflow-hidden bg-[#1a2e1d]">
        {/* what the stage does not draw: the wave line (dev), the countdown with the stage's text, the wave banner, the end card */}
        <div class="pointer-events-none absolute left-3 top-3">
          {(phase === 'playing' || phase === 'inscription') && m && (
            <div id="dungeonWave" class="border-2 border-edge bg-[rgb(8_20_38/0.8)] px-3 py-1 font-game text-[13px] text-fg">
              Wave {m.wave + 1} / {WAVES}
              {m.waveEndsAt > 0 && <span class="text-muted"> · next in {secs(m.waveEndsAt - now)}</span>}
              <span class="text-muted"> · {secs(runClock)}</span>
            </div>
          )}
        </div>
        {phase === 'countdown' && m && (
          <>
            <div id="dungeonIntro" class="pointer-events-none absolute inset-x-0 top-[6%] flex flex-col items-center gap-1 px-6 text-center font-game text-fg text-shadow-[2px_2px_0_#02070f]">
              <span class="text-[15px] text-muted">{intro.chapter}</span>
              <span class="font-title text-[40px] font-bold text-gold">{intro.name}</span>
              <span class="text-[17px]">{intro.line1}</span>
              <span class="text-[17px]">{intro.line2}</span>
            </div>
            <div class="pointer-events-none absolute inset-0 flex items-center justify-center font-title text-[96px] font-bold text-gold text-shadow-[4px_4px_0_#02070f]">{Math.max(1, Math.ceil((m.phaseEndsAt - now) / 1000))}</div>
          </>
        )}
        {banner && (
          <div
            id="dungeonBanner"
            class={cn('pointer-events-none absolute inset-x-0 top-[22%] flex justify-center font-title font-bold text-shadow-[4px_4px_0_#02070f]', wb?.boss ? 'text-[56px] text-enemy' : 'text-[48px] text-gold')}
            style={{ opacity: Math.max(0, Math.min(1, (BANNER_MS - bannerAge) / FADE_MS)) }}
          >
            {banner}
          </div>
        )}
        {card && (
          <div class="absolute inset-0 flex items-center justify-center bg-[rgb(3_9_18/0.45)]">
            <div id="dungeonEnd" class="flex w-[22rem] flex-col items-center gap-3 border-2 border-edge bg-panel-solid px-6 py-5 text-fg shadow-[8px_8px_0_rgb(2_7_15/0.7)]">
              <h2 class={cn('m-0 font-title text-[34px] font-bold text-shadow-[3px_3px_0_#02070f]', phase === 'cleared' ? 'text-self' : 'text-enemy')}>{phase === 'cleared' ? t.dungeon.cleared : t.dungeon.failed}</h2>
              {nums && (
                <div class="grid w-full grid-cols-2 gap-x-4 gap-y-0.5 font-game text-[15px]">
                  <span class="text-muted">{t.dungeon.time}</span>
                  <span id="dungeonEndTime">{clock(nums.ms)}</span>
                  <span class="text-muted">{t.dungeon.accuracy}</span>
                  <span id="dungeonEndAccuracy">{nums.accuracy === null ? '—' : `${(nums.accuracy * 100).toFixed(1)}%`}</span>
                  <span class="text-muted">{t.dungeon.wpm}</span>
                  <span id="dungeonEndWpm">{wpmText(nums.wpm)}</span>
                  <span class="text-muted">{t.dungeon.dmgTaken}</span>
                  <span id="dungeonEndDmg">{nums.dmgTaken}</span>
                </div>
              )}
              <div class={ROW}>
                {DUNGEON_WEAPONS.map((x) => (
                  <Btn key={x} on={weapon === x} onClick={() => setWeapon(x)}>
                    {t.weapon[x].shortName}
                  </Btn>
                ))}
              </div>
              <Btn id="dungeonAgain" onClick={start} disabled={!up}>
                {t.dungeon.again}
              </Btn>
            </div>
          </div>
        )}
      </div>

      <div id="dungeonPanel" class="absolute inset-y-0 right-0 z-30 flex w-[20rem] flex-col gap-2 overflow-y-auto border-l-2 border-edge bg-[#050d1a] p-3 font-game text-[13px] text-fg">
        <b class="text-[15px]">Dungeon · {runStage}</b>
        <div class="text-muted">{fake ? 'Fake room in the page (no server)' : 'Server room'}</div>
        {/* M2 §4.7: the stage's name and its two lines (player text, from i18n) */}
        <div id="dungeonStageIntro" class="flex flex-col gap-1 border-2 border-edge bg-[rgb(8_20_38/0.6)] p-2">
          <span class="text-muted">{intro.chapter}</span>
          <b class="font-title text-[20px] text-gold">{intro.name}</b>
          <span>{intro.line1}</span>
          <span>{intro.line2}</span>
        </div>
        {m?.off && <div class="text-[#ff8a80]">{t.error.dungeon_off}</div>}
        {!up && <div class="text-[#ff8a80]">Not connected to the server</div>}
        <b class="text-muted">Stage</b>
        <div class={ROW}>
          {STAGE_IDS.map((x) => (
            <Btn key={x} id={`dungeonStage-${x}`} on={stage === x} onClick={() => (setStage(x), setFirstWave((w) => Math.min(w, STAGES[x].waves.length - 1)))}>
              {x}
            </Btn>
          ))}
        </div>
        {fake && (
          <>
            <b class="text-muted">Start at wave</b>
            <div class={ROW}>
              {STAGES[stage].waves.map((_, i) => (
                <Btn key={i} id={`dungeonFirstWave-${i + 1}`} on={firstWave === i} onClick={() => setFirstWave(i)}>
                  {bossOf(STAGES[stage], i) ? `${i + 1} (boss)` : String(i + 1)}
                </Btn>
              ))}
            </div>
          </>
        )}
        <b class="text-muted">Staff</b>
        <div class={ROW}>
          {DUNGEON_WEAPONS.map((x) => (
            <Btn key={x} id={`dungeonWeapon-${x}`} on={weapon === x} onClick={() => setWeapon(x)}>
              {t.weapon[x].shortName}
            </Btn>
          ))}
        </div>
        <div class={ROW}>
          <Btn id="dungeonStart" onClick={start} disabled={!up}>
            {phase ? 'Restart' : 'Start'}
          </Btn>
          <Btn onClick={() => navigate('/')}>Leave</Btn>
        </div>
        <b class="text-muted">Cheats</b>
        <div class={ROW}>
          <Btn id="dungeonFullRage" disabled={!w || ended} onClick={() => session?.cheat({ rage: RAGE_MAX })}>
            Full resonance
          </Btn>
          <Btn id="dungeonFullHp" disabled={!w || ended} onClick={() => session?.cheat({ hp: w?.hpMax ?? 0 })}>
            Full HP
          </Btn>
        </div>
        <div id="dungeonStatus" class="flex flex-col gap-0.5 border-2 border-edge p-2">
          {w && m ? (
            <>
              <div>
                <span class="text-muted">Phase</span> {phase}
              </div>
              <div>
                <span class="text-muted">HP</span> {w.hp} / {w.hpMax}
              </div>
              <div>
                <span class="text-muted">Resonance</span> <span class={cn(w.rage >= RAGE_MAX && 'text-gold')}>{Math.floor(w.rage)} / {RAGE_MAX}</span>
              </div>
              <div>
                <span class="text-muted">Wave</span> {m.wave < 0 ? '—' : `${m.wave + 1} / ${WAVES}`}
              </div>
              <div>
                <span class="text-muted">Monsters</span> {m.monsters.size}
              </div>
              <div>
                <span class="text-muted">Shield</span> {w.shieldUntil > now && !w.shieldBroken ? `up ${secs(w.shieldUntil - now)}` : w.shieldCdUntil > now ? `cooldown ${secs(w.shieldCdUntil - now)}` : 'ready'}
              </div>
            </>
          ) : (
            <span class="text-muted">Pick a staff and press Start.</span>
          )}
        </div>
        <div class="flex flex-col gap-1 text-muted">
          <span>Type a monster's name and press Space to shoot it.</span>
          <span>Another circle's name: teleport there. Your own circle's: shield.</span>
          <span>Full resonance: the same names in CAPS cast the ultimate (your own circle: on yourself).</span>
        </div>
      </div>
    </>
  );
}
