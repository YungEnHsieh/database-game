import { cn } from 'cn';
import { useEffect, useState } from 'preact/hooks';
import { Redirect } from 'wouter-preact';
import { BO3_PICK_MS, WEAPON_IDS, arenaOfTrophies, type SeriesView, type WeaponId } from '@typewizard/shared';
import { ArenaBadge, TrophyResult, useRankName } from '../components/Arena.js';
import { WeaponIcon } from '../components/WeaponIcon.js';
import { WizardFigure, feetStyle } from '../components/WizardFigure.js';
import { spriteUrl } from '../assets/load.js';
import { useT } from '../i18n/index.js';
import { usePhone } from '../phone/mode.js';
import { outfitOf } from '../scene/outfits/index.js';
import { useServices } from '../services.js';
import { WEAPON_COLOR, hex } from '../theme.js';
import { useStore } from '../ui/store.js';

type Side = SeriesView['players'][number];

/** The weapon a side last played (its colour lights its half of the room). */
const lastUsed = (p: Side): WeaponId | null => p.used.at(-1) ?? null;

/**
 * docs/SPEC-ranked-arena.md §2: the ranked room between a series' games — a dark hall of its own (no map): a slow rune
 * circle, motes, each side's light in its weapon's colour; both wizards facing each other (mine holds the weapon I am picking,
 * the opponent's pick stays hidden until it locks); the score and the pick's clock in the middle; the weapon cards and 鎖定
 * below. The last game's result shows here between games, and a series given up between games ends here. The games are /play.
 */
export function SeriesPage() {
  const { client, prefs } = useServices();
  const t = useT();
  const phone = usePhone();
  const { phase } = useStore(client.session);
  const s = useStore(client.series);
  const lobbyWeapon = useStore(prefs.lobby).weapon;
  const [sel, setSel] = useState<WeaponId | null>(null);
  const [asking, setAsking] = useState(false);
  const [, tick] = useState(0);
  const v = s?.view;
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 200);
    return () => clearInterval(id);
  }, []);
  // a new pick: preselect the lobby's weapon in game 1, else the first one still allowed
  const pickKey = v && v.phase === 'pick' ? `${v.game}:${v.players[0]!.used.length}` : '';
  useEffect(() => {
    if (!v || v.phase !== 'pick') return;
    setSel(v.mine ?? (v.game === 1 && v.choices.includes(lobbyWeapon) ? lobbyWeapon : (v.choices[0] ?? null)));
  }, [pickKey]);

  if (phase === 'match') return <Redirect to="/play" replace />;
  if (phase === 'ended') return <Redirect to="/results" replace />;
  if (phase !== 'series' || !v) return <Redirect to="/" replace />;

  const [me, opp] = v.players as [Side, Side];
  const left = v.until === null ? 0 : Math.max(0, (v.until - client.net.serverNow()) / 1000);
  const over = v.phase === 'over';
  const last = v.results.at(-1);
  const pool = WEAPON_IDS.filter((w) => v.choices.includes(w) || me.used.includes(w));
  const myWeapon = v.phase === 'pick' ? (v.mine ?? sel) : lastUsed(me);
  const myColor = hex(WEAPON_COLOR[myWeapon ?? 'wand']);
  const oppColor = hex(WEAPON_COLOR[lastUsed(opp) ?? 'frost']);
  const title = over ? t.series.overTitle : v.phase === 'gap' ? t.series.gameOver(v.replay ? v.game : v.results.length) : t.series.title(v.game);

  return (
    <div
      id="series"
      class="absolute inset-0 z-10 overflow-x-hidden overflow-y-auto bg-[#090616] font-game text-[#f2ecff]"
      style={`--me:${myColor};--opp:${oppColor}`}
    >
      {/* the hall: the turning rune circle, the motes (drawn behind, never scrolled away) */}
      <div class="pointer-events-none fixed inset-0" aria-hidden="true">
        <div class="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_35%,#2a1b5c_0%,#120a2e_45%,#06040f_100%)]" />
        <i
          class="absolute top-1/2 left-1/2 size-[min(92vmin,760px)] -translate-1/2 bg-contain bg-center bg-no-repeat opacity-30 motion-safe:animate-[results-spin_90s_linear_infinite]"
          style={{ backgroundImage: `url('${spriteUrl('lobby_runes_glow.webp')}')` }}
        />
        <i
          class="absolute inset-0 opacity-60 motion-safe:animate-[arena-motes_24s_linear_infinite]"
          style={{
            backgroundImage:
              'radial-gradient(circle at 20% 30%, rgb(255 230 160 / 0.9) 0 1.5px, transparent 2.5px), radial-gradient(circle at 70% 60%, rgb(190 170 255 / 0.8) 0 1px, transparent 2px)',
            backgroundSize: '220px 240px, 160px 160px',
          }}
        />
      </div>

      <div class="relative mx-auto flex min-h-full w-[min(1100px,100%)] flex-col items-center gap-4 px-4 py-6 phone:gap-3 phone:px-3 phone:py-4">
        <h2 class="m-0 text-center font-title text-[30px] leading-tight tracking-[1px] text-[#ffd76a] text-shadow-[0_0_14px_rgb(255_200_80/0.55),0_3px_0_#3a2208] phone:text-[24px]">{title}</h2>

        {/* the two sides and, between them, the score and the clock */}
        <div class="grid w-full grid-cols-[1fr_auto_1fr] items-start gap-4 phone:grid-cols-[1fr_1fr] phone:gap-2">
          <Fighter p={me} weapon={myWeapon} me phone={phone} results={v.results} index={0} />
          <div class="flex flex-col items-center gap-3 self-center phone:order-first phone:col-span-2">
            <b id="seriesScore" class="font-title text-[64px] leading-none tabular-nums text-shadow-[0_0_20px_rgb(160_120_255/0.6),0_4px_0_#1a0f3a] phone:text-[48px]">
              {me.wins}
              <span class="mx-3 text-[#b9aed0]">:</span>
              {opp.wins}
            </b>
            {v.phase === 'pick' ? <Clock left={left} /> : null}
          </div>
          <Fighter p={opp} weapon={lastUsed(opp)} hidden={v.phase === 'pick'} phone={phone} results={v.results} index={1} />
        </div>

        {v.phase === 'gap' ? (
          <div id="seriesGap" class="flex flex-col items-center gap-1">
            <b class={cn('text-[26px]', v.replay ? 'text-[#dfe4ee]' : last === 0 ? 'text-[#7ee2a8]' : 'text-[#ff8f8f]')}>
              {v.replay ? t.series.draw : last === 0 ? t.series.won : last === 1 ? t.series.lost : t.series.nobody}
            </b>
            <span class="text-[15px] text-[#c8bfe0]">{t.series.next(Math.ceil(left))}</span>
          </div>
        ) : v.phase === 'pick' ? (
          <div id="seriesPick" class="flex w-full flex-col items-center gap-3">
            <div class="flex flex-wrap justify-center gap-3 phone:gap-2">
              {pool.map((w) => {
                const used = !v.choices.includes(w);
                const on = (v.mine ?? sel) === w;
                return (
                  <button
                    key={w}
                    id={`pick-${w}`}
                    type="button"
                    disabled={used || v.mine !== null}
                    aria-pressed={on}
                    class={cn(
                      'focus-ring relative flex w-[112px] cursor-pointer flex-col items-center gap-1.5 rounded-xl border-2 bg-[rgb(20_12_45/0.72)] px-2 py-3 font-game text-[#f2ecff] backdrop-blur-sm transition-transform disabled:cursor-not-allowed phone:w-[88px] phone:py-2',
                      on ? 'scale-105 border-[#ffd76a] shadow-[0_0_18px_rgb(255_215_106/0.55)]' : 'border-[rgb(190_170_255/0.35)] hover:-translate-y-0.5 hover:border-[rgb(190_170_255/0.8)]',
                      used && 'opacity-35 grayscale',
                      on && v.mine !== null && 'motion-safe:animate-[arena-lock_0.7s_ease-out]',
                    )}
                    onClick={() => setSel(w)}
                  >
                    <WeaponIcon weapon={w} size={phone ? 40 : 52} live={on} />
                    <span class="text-[15px] font-bold">{t.weapon[w].shortName}</span>
                    {used ? <small class="text-[11px] text-[#b9aed0]">{t.series.used}</small> : null}
                  </button>
                );
              })}
            </div>
            {v.mine ? (
              <p class="m-0 text-[15px] text-[#c8bfe0]">{t.series.waiting(t.weapon[v.mine].name)}</p>
            ) : (
              <button id="seriesConfirm" type="button" class="btn-gold2 min-w-[200px] text-[20px]" disabled={!sel} onClick={() => sel && client.pickWeapon(sel)}>
                {t.series.confirm}
              </button>
            )}
          </div>
        ) : over ? (
          <div id="seriesOver" class="flex w-full max-w-[520px] flex-col items-center gap-3">
            <b class={cn('text-[24px]', v.winner === 0 ? 'text-[#7ee2a8]' : 'text-[#ff8f8f]')}>{v.winner === 0 ? t.series.oppGaveUp : t.series.gaveUp}</b>
            {s?.award?.trophies ? (
              <div class="theme-paper panel w-full">
                <TrophyResult award={s.award} />
              </div>
            ) : null}
            <button id="seriesBack" type="button" class="btn-gold2 min-w-[200px]" onClick={() => client.leaveSeries()}>
              {t.series.back}
            </button>
          </div>
        ) : null}

        {!over ? (
          <div class="mt-auto pt-2">
            {asking ? (
              <div class="flex flex-col items-center gap-2">
                <span class="text-[14px] text-[#ff8f8f]">{t.series.giveUpAsk}</span>
                <span class="flex gap-2">
                  <button type="button" class="btn-plain" onClick={() => setAsking(false)}>
                    {t.series.stay}
                  </button>
                  <button id="seriesGiveUp" type="button" class="btn-plain text-[#c92a2a]" onClick={() => client.leaveSeries()}>
                    {t.series.giveUp}
                  </button>
                </span>
              </div>
            ) : (
              <button type="button" class="cursor-pointer border-0 bg-transparent text-[13px] text-[#9c91b8] underline-offset-4 hover:underline phone:min-h-11" onClick={() => setAsking(true)}>
                {t.series.giveUp}
              </button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** One side of the room: the wizard on its lit floor (the opponent's mirrored to face mine), name, level, rank, the weapons it played. */
function Fighter({ p, weapon, me = false, hidden = false, phone, results, index }: { p: Side; weapon: WeaponId | null; me?: boolean; hidden?: boolean; phone: boolean; results: (number | null)[]; index: number }) {
  const t = useT();
  const rankName = useRankName();
  const arena = p.trophies === null ? null : arenaOfTrophies(p.trophies);
  // the opponent's pick is hidden: no staff until the game starts
  const show = hidden ? null : weapon;
  return (
    <div class="flex min-w-0 flex-col items-center gap-2" data-side={me ? 'me' : 'opp'}>
      {/* the player's colour comes off the wizard (as in the VS): an aura behind it and a lit floor under its feet */}
      <div class="relative flex items-end justify-center" style={`--glow:${me ? 'var(--me)' : 'var(--opp)'}`}>
        <i
          class="absolute top-1/2 left-1/2 size-[140%] -translate-1/2 rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--glow)_45%,transparent)_0%,color-mix(in_srgb,var(--glow)_14%,transparent)_45%,transparent_70%)] transition-[background] duration-500"
          aria-hidden="true"
        />
        <i
          class="absolute h-[10%] w-[90%] -translate-x-1/2 translate-y-1/2 rounded-[50%] bg-[radial-gradient(ellipse,color-mix(in_srgb,var(--glow)_75%,transparent)_0%,transparent_70%)]"
          style={feetStyle(phone ? 4 : 7, !me)}
          aria-hidden="true"
        />
        <span class={cn('relative', !me && '-scale-x-100')}>
          <WizardFigure weapon={show ?? 'wand'} staff={show !== null} outfit={outfitOf(p.cosmetics)} scale={phone ? 4 : 7} />
        </span>
      </div>
      <b class="max-w-full truncate text-[20px] text-shadow-[0_2px_0_#02070f] phone:text-[16px]">{p.nick}</b>
      <span class="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[14px] phone:text-[12px]">
        <span class="font-bold text-[#ffd76a]">Lv {p.level}</span>
        {arena !== null ? (
          <span class="flex items-center gap-1 font-bold">
            <ArenaBadge arena={arena} size={18} />
            {rankName(p.trophies!)}
          </span>
        ) : null}
      </span>
      <span class="flex min-h-[30px] gap-1">
        {p.used.map((w, g) => (
          <span key={g} class={cn('rounded-md p-0.5', results[g] === index ? 'bg-[rgb(255_215_106/0.35)] shadow-[0_0_8px_rgb(255_215_106/0.5)]' : 'opacity-50')} title={t.weapon[w].name}>
            <WeaponIcon weapon={w} size={24} />
          </span>
        ))}
      </span>
      {/* the opponent's pick status (my side keeps the same room, so both wizards stand level) */}
      {!hidden ? <span class="h-[26px]" aria-hidden="true" /> : null}
      {hidden ? (
        <span class={cn('rounded-full px-3 py-0.5 text-[13px] font-bold', p.picked ? 'bg-[rgb(255_215_106/0.25)] text-[#ffd76a] motion-safe:animate-[arena-lock_0.7s_ease-out]' : 'bg-[rgb(255_255_255/0.08)] text-[#c8bfe0]')}>
          {p.picked ? t.series.oppPicked : t.series.oppPicking}
        </span>
      ) : null}
    </div>
  );
}

/** The pick's clock: a ring that empties over BO3_PICK_MS, the seconds inside (red for the last five). */
function Clock({ left }: { left: number }) {
  const k = Math.min(1, (left * 1000) / BO3_PICK_MS);
  const r = 34;
  const c = 2 * Math.PI * r;
  const hot = left <= 5;
  return (
    <span class="relative flex size-[84px] items-center justify-center" aria-label={`${Math.ceil(left)}`}>
      <svg class="absolute inset-0 -rotate-90" viewBox="0 0 84 84" aria-hidden="true">
        <circle cx="42" cy="42" r={r} fill="none" stroke="rgb(255 255 255 / 0.12)" stroke-width="6" />
        <circle cx="42" cy="42" r={r} fill="none" stroke={hot ? '#ff6b6b' : '#ffd76a'} stroke-width="6" stroke-linecap="round" stroke-dasharray={`${c * k} ${c}`} />
      </svg>
      <b class={cn('font-title text-[30px] tabular-nums', hot ? 'text-[#ff8f8f]' : 'text-[#ffe9b0]')}>{Math.ceil(left)}</b>
    </span>
  );
}
