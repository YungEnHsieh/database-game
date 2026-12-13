import { cn } from 'cn';
import { WeaponIcon } from '../components/WeaponIcon.js';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Redirect, useLocation } from 'wouter-preact';
import { REPORT_REASONS, REPORT_TEXT_MAX, type Cosmetics, type WeaponId, type MatchRecord, type PlayerAward, type PlayerRecord, type RecordKind, type ReportReason, type SeriesView } from '@typewizard/shared';
import { SignInHint } from '../account/SignInHint.js';
import { NO_ACCOUNT } from '../account/model.js';
import { type Profile, api } from '../auth.js';
import { Compose } from './MailPage.js';
import { GuestSignIn } from './MailThreadPage.js';
import { backgroundUrl, spriteUrl } from '../assets/load.js';
import { WizardFigure, feetStyle } from '../components/WizardFigure.js';
import { outfitOf } from '../scene/outfits/index.js';
import { usePhone } from '../phone/mode.js';
import { RADIO, RIN, TEXTAREA } from '../components/Room.js';
import { RecentWpm } from '../components/RecentWpm.js';
import { Radar, type RadarAxis } from '../components/Radar.js';
import { NewRecord, RewardBlock, XpBar } from '../components/XpBar.js';
import { mmss } from '../format.js';
import { RankHero, TrophyResult } from '../components/Arena.js';
import { ShareButton } from '../components/ShareButton.js';
import { matchRewards, pushReward } from '../rewards.js';
import { type Dict, useT } from '../i18n/index.js';
import type { ClientState } from '../state.js';
import { WEAPON_COLOR, hex } from '../theme.js';
import { platform } from '../platform.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';

/** v2.33.3 the hotkeys (Enter / Esc) wake up this long after the screen shows: the player may still be typing. */
const HOTKEY_DELAY_MS = 800;

interface ResultRow {
  pid: string;
  mine: boolean;
  nick: string;
  weaponColor: string;
  /** docs/SPEC-results-secondary-actions.md §8: the full-body wizard under the name — this match's weapon and what it wore (null: none known) */
  weapon: WeaponId;
  cosmetics: Cosmetics | null;
  /** §12: this match's result for the player (the winner's name glows, the loser's wizard fades); null: unknown */
  result: 'win' | 'loss' | 'draw' | null;
  /** v2.33.3: the level after this match (award.levelAfter; bots / no account: the record's). null: unknown. */
  level: number | null;
  kills: number;
  hp: number;
}

type Outcome = 'win' | 'loss' | 'draw';

interface ResultsView {
  outcome: Outcome;
  me: ResultRow | null;
  opp: ResultRow | null;
  /** v2.16: my XP award (null: no account, MATCH_DB=0 or a failed write → no bar). */
  award: PlayerAward | null;
  /** My record row and the opponent's (the radar). */
  mine: PlayerRecord | null;
  oppRec: PlayerRecord | null;
  records: Set<RecordKind>;
  /** spec results-radar §6.2: both HP lines as fractions of each one's max (null: no record → no curve). */
  hp: { t: number; a: number; b: number }[] | null;
  durationMs: number;
}

/** The outcome (win / loss / draw), the two players and my XP award, from the finished match. */
function resultsView(state: ClientState): ResultsView {
  // docs/SPEC-room-spectate.md §1.3: a spectator gets the watched player's side (the winner's when that one left), without the 你 tag
  const watching = state.spectating;
  const ranking = state.lastRanking;
  const me = watching && !ranking.some((r) => r.pid === state.selfId) ? (ranking[0]?.pid ?? null) : state.selfId;
  const place = ranking.findIndex((r) => r.pid === me) + 1;
  const awards = state.lastAward ?? {};
  const award = (me ? awards[me] : undefined) ?? null;
  const rec = new Map((state.lastRecord?.players ?? []).map((p) => [p.pid, p]));
  const mine = me ? rec.get(me) : undefined;
  // v2.33.3: a draw is its own outcome (it used to show as VICTORY or DEFEAT by placement)
  const outcome: Outcome = mine?.result ?? (place === 1 ? 'win' : 'loss');
  const rows: ResultRow[] = ranking.map((r) => {
    // v2.33.3: the record's level is the one at the start; whoever has an award shows the level after it
    const after = awards[r.pid]?.levelAfter;
    const lv = rec.get(r.pid)?.level;
    return {
      pid: r.pid,
      mine: r.pid === me && !watching,
      nick: r.nick,
      weaponColor: hex(WEAPON_COLOR[r.weapon] ?? 0xffffff),
      weapon: r.weapon,
      cosmetics: state.room?.players.find((p) => p.id === r.pid)?.cosmetics ?? null,
      result: rec.get(r.pid)?.result ?? null,
      level: typeof after === 'number' ? after : typeof lv === 'number' ? lv : null,
      kills: r.kills,
      hp: r.hp,
    };
  });
  const meRow = rows.find((r) => r.pid === me) ?? rows[0] ?? null;
  const opp = rows.find((r) => r !== meRow) ?? null;
  return {
    outcome,
    me: meRow,
    opp,
    award,
    mine: mine ?? null,
    oppRec: (opp && rec.get(opp.pid)) ?? null,
    records: new Set<RecordKind>(award?.newRecords ?? []),
    hp: state.lastRecord ? hpPoints(state.lastRecord, mine?.pid ?? null, opp?.pid ?? null) : null,
    durationMs: state.lastRecord?.durationMs ?? 0,
  };
}

/**
 * spec results-radar §6.2: hpTimeline ([ms, hp… in players order]) → each one's HP over their own max, null (gone)
 * as 0, starting from full at 0:00 when the first sample comes later.
 */
function hpPoints(rec: MatchRecord, me: string | null, opp: string | null): { t: number; a: number; b: number }[] {
  const col = (pid: string | null) => {
    const i = rec.players.findIndex((p) => p.pid === pid);
    const max = rec.players[i]?.hpMax ?? 0;
    return (row: MatchRecord['hpTimeline'][number]) => (i < 0 || max <= 0 ? 0 : (row[i + 1] ?? 0) / max);
  };
  const a = col(me);
  const b = col(opp);
  const pts = rec.hpTimeline.map((row) => ({ t: row[0], a: a(row), b: b(row) }));
  if (!pts.length || pts[0]!.t > 0) pts.unshift({ t: 0, a: 1, b: 1 });
  return pts;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const pct = (v: number) => `${Math.round(v * 100)}%`;

/**
 * spec results-radar §1: the five skill axes (clockwise from the top), each squeezed to 0..1 on a fixed scale. A
 * missing value (no record, no shots, never shot at, no reaction sample) draws as 0 and shows "–".
 */
type AxisId = keyof Dict['results']['axis'];
/** A radar axis with its id and whether each side has a value (the verdict skips an axis either side lacks). */
type SkillAxis = RadarAxis & { id: AxisId; both: boolean };

function radarAxes(me: PlayerRecord | null, opp: PlayerRecord | null, records: Set<RecordKind>, labels: Dict['results']['axis']): SkillAxis[] {
  type Val = [value: number, text: string] | null;
  const axis = (id: AxisId, f: (p: PlayerRecord) => Val, aRecord?: boolean): SkillAxis => {
    const a = me ? f(me) : null;
    const b = opp ? f(opp) : null;
    return { id, both: !!a && !!b, label: labels[id], a: a ? clamp01(a[0]) : 0, b: b ? clamp01(b[0]) : 0, aText: a?.[1] ?? '–', bText: b?.[1] ?? '–', aRecord };
  };
  return [
    axis('speed', (p) => (p.wpm === null ? null : [p.wpm / 90, String(Math.round(p.wpm))]), records.has('wpm')),
    axis('accuracy', (p) => (p.accuracy === null ? null : [p.accuracy, pct(p.accuracy)]), records.has('accuracy')),
    axis('hit', (p) => (p.shots === 0 ? null : [p.hits / p.shots, pct(clamp01(p.hits / p.shots))])),
    axis('dodge', (p) => (p.ignoreRate === null ? null : [1 - p.ignoreRate, pct(1 - p.ignoreRate)])),
    axis('reaction', (p) => (p.reaction === null ? null : [(2000 - p.reaction.median) / 1500, `${(p.reaction.median / 1000).toFixed(1)} s`])),
  ];
}

/** docs/SPEC-results-secondary-actions.md §7: a gap on the radar's 0..1 scale smaller than this is "even". */
const VERDICT_GAP = 0.08;

/**
 * docs/SPEC-results-secondary-actions.md §7: my clearest edge (the axis where I lead the opponent most) and my clearest gap
 * (where I trail most), each only past VERDICT_GAP; neither → the even line. Axes either side lacks are skipped.
 */
type VerdictLine = { kind: 'strong' | 'weak' | 'even'; text: string };

function battleVerdict(axes: readonly SkillAxis[], v: Dict['results']['verdict']): VerdictLine[] {
  const d = axes.filter((x) => x.both).map((x) => ({ id: x.id, d: x.a - x.b }));
  const top = d.reduce<(typeof d)[number] | null>((m, x) => (x.d > (m?.d ?? VERDICT_GAP) ? x : m), null);
  const low = d.reduce<(typeof d)[number] | null>((m, x) => (x.d < (m?.d ?? -VERDICT_GAP) ? x : m), null);
  const lines: VerdictLine[] = [
    ...(top ? [{ kind: 'strong' as const, text: v.strong[top.id] }] : []),
    ...(low ? [{ kind: 'weak' as const, text: v.weak[low.id] }] : []),
  ];
  return lines.length ? lines : d.length ? [{ kind: 'even', text: v.even }] : [];
}

/**
 * §19: each verdict line starts with a small tag that says what it is in words and a mark: 優勢 (a check in a circle, muted ink green)
 * or 可加強 (an up arrow in a circle, warm brown — something to raise, never a red warning). The even line has none.
 */
const VERDICT_CHECK = (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" class="flex-none">
    <circle cx="8" cy="8" r="7" fill="currentColor" />
    <path d="M4.6 8.3 7 10.6l4.5-5" fill="none" stroke="#fbf3e2" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);
const VERDICT_UP = (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" class="flex-none">
    <circle cx="8" cy="8" r="7" fill="currentColor" />
    <path d="M8 11.6V4.6M4.9 7.6 8 4.5l3.1 3.1" fill="none" stroke="#fbf3e2" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

function VerdictTag({ kind }: { kind: 'strong' | 'weak' }) {
  const t = useT();
  return (
    <span
      class={cn(
        'flex flex-none items-center gap-1 rounded-full border px-1.5 py-px text-[11px] leading-tight font-bold whitespace-nowrap phone:text-xs',
        kind === 'strong' ? 'border-[#4f7a5c]/45 bg-[#4f7a5c]/12 text-[#3f6b4c]' : 'border-[#9a6b3c]/45 bg-[#9a6b3c]/12 text-[#8a5d31]',
      )}
    >
      {kind === 'strong' ? VERDICT_CHECK : VERDICT_UP}
      {kind === 'strong' ? t.results.verdictStrong : t.results.verdictWeak}
    </span>
  );
}

/** docs/SPEC-results-secondary-actions.md §7: the radar with its legend (whose colour is whose) on top and the verdict under it. */
function SkillPanel({ axes, meName, oppName, verdict }: { axes: SkillAxis[]; meName: string; oppName: string | null; verdict: boolean }) {
  const t = useT();
  const lines = verdict ? battleVerdict(axes, t.results.verdict) : [];
  return (
    <div class="relative flex w-full max-w-[380px] flex-col items-center gap-1 justify-self-center phone:max-w-[340px]">
      {/* §18: the legend in the chart's top-right corner, stacked (the top axis label keeps the middle) */}
      <div id="radarLegend" class="absolute top-0 right-0 z-[1] flex flex-col items-start gap-0.5 text-xs font-bold">
        <span class="flex items-center gap-1.5 text-self">
          <i class="size-2.5 rounded-sm bg-(--self)" aria-hidden="true" />
          {meName}
        </span>
        {oppName !== null ? (
          <span class="flex min-w-0 items-center gap-1.5 text-enemy">
            <i class="size-2.5 flex-none rounded-sm bg-(--enemy)" aria-hidden="true" />
            <span class="max-w-[96px] overflow-hidden text-ellipsis whitespace-nowrap">{oppName}</span>
          </span>
        ) : null}
      </div>
      <Radar axes={axes} />
      {/* two lines' room always (the panel keeps one size from match to match); no card of its own on the parchment */}
      {verdict ? (
        <div id="battleVerdict" class="-mt-2 flex min-h-[46px] flex-col items-center gap-0.5 text-[13px] leading-[1.6] phone:min-h-[49px] phone:text-sm">
          {lines.map((l) => (
            <p key={l.text} data-kind={l.kind} class={cn('m-0 flex items-center gap-1.5', l.kind === 'even' ? 'text-[#8a7b68]' : 'text-fg')}>
              {l.kind === 'even' ? null : <VerdictTag kind={l.kind} />}
              {l.text}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A small flag (the report button, docs/SPEC-mail-ops.md §1.5). */
const FlagGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 1.5 V15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    <path d="M3.5 2.5 H13 L10.5 5.75 L13 9 H3.5 Z" fill="currentColor" />
  </svg>
);

/** A player's name card (spec results-radar §2: the lobby's paper colours), HP left underneath. `onReport`: the flag beside the name. */
function NameCard({ row, side, onReport, reported = false }: { row: ResultRow; side: 'l' | 'r'; onReport?: () => void; reported?: boolean }) {
  const t = useT();
  const won = row.result === 'win';
  return (
    // docs/SPEC-results-secondary-actions.md §12: no button frame — a plain dark strip, just enough for the name to read on the sky
    <div class={cn('flex w-full min-w-0 items-center gap-2.5 rounded-lg bg-[rgb(10_4_20/0.55)] px-3.5 py-1.5 font-game phone:gap-1.5 phone:px-2.5', side === 'r' && 'flex-row-reverse text-right')}>
      <span class="size-3 flex-none rounded-sm bg-(--wc)" style={`--wc:${row.weaponColor}`} />
      <span class="flex min-w-0 flex-col">
        <span class={cn('flex min-w-0 items-center gap-1.5', side === 'r' && 'flex-row-reverse')}>
          <b
            data-won={won ? '1' : undefined}
            class={cn(
              // -m/p: room inside the clipping box (the ellipsis) for the glow
              '-mx-1.5 -my-1 overflow-hidden px-1.5 py-1 text-[17px] leading-tight text-ellipsis whitespace-nowrap',
              // the winner's name glows gold
              won ? 'text-[#ffd76a] text-shadow-[0_0_5px_rgb(255_200_80/0.9),0_0_9px_rgb(255_170_40/0.5)]' : 'text-[#f3e3b5]',
            )}
          >
            {row.nick}
          </b>
          {onReport ? (
            <span class="group/tip relative flex flex-none">
              <button
                id="reportFlag"
                type="button"
                class="tap-bare rounded-xs border-0 bg-transparent p-0.5 text-[#b9aed0] hover:text-[#ff8fa3] phone:relative phone:before:absolute phone:before:-inset-[15px] phone:before:h-auto phone:before:content-['']"
                aria-label={reported ? t.report.flagDone : t.report.flag}
                disabled={reported}
                onClick={onReport}
              >
                <FlagGlyph />
              </button>
              {/* the hint: shown at once on hover or keyboard focus (the wrapper hovers even when the button is disabled) */}
              <span
                id="reportTip"
                aria-hidden="true"
                class="pointer-events-none invisible absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 rounded-xs border-2 border-[#7a6450] bg-[#fff4d6] px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-[#3b2a1e] group-focus-within/tip:visible group-hover/tip:visible"
              >
                {reported ? t.report.flagDone : t.report.flag}
              </span>
            </span>
          ) : null}
        </span>
        <span class={cn('flex items-center gap-1.5 text-xs font-semibold text-[#b9aed0]', side === 'r' && 'flex-row-reverse')}>
          {row.level !== null ? <span>{`Lv ${row.level}`}</span> : null}
          {row.mine ? <span class="rounded bg-[#9a6a00] px-1 font-bold text-[#fff4d6]">{t.results.you}</span> : null}
        </span>
      </span>
    </div>
  );
}

/**
 * docs/SPEC-results-secondary-actions.md §20: 回報這場對局 first asks what about — 檢舉 the opponent (the flag's dialog) or a
 * game problem (寫信 to the GM, §13). Only the choices this match has; a reported opponent's is shown done and cannot be picked.
 */
function ReportChooser({ oppName, reported, onReport, onMail, onClose }: { oppName: string | null; reported: boolean; onReport: (() => void) | null; onMail: (() => void) | null; onClose: () => void }) {
  const t = useT();
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
    // capture: before the results page's Enter (again) / Esc (lobby); Enter still presses the focused choice
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      e.stopPropagation();
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const OPT = 'tap-bare flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-md border-2 border-edge bg-transparent px-3.5 py-2.5 text-left font-game text-fg hover:bg-[rgb(233_185_73/0.15)] focus-visible:bg-[rgb(233_185_73/0.15)] disabled:cursor-default disabled:opacity-55 disabled:hover:bg-transparent';
  return (
    <div id="reportChooser" class="theme-paper fixed inset-0 z-30 flex items-center justify-center bg-[rgb(10_4_20/0.5)] p-4" role="dialog" aria-modal="true" aria-labelledby="reportChooserTitle" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="flex w-[min(400px,100%)] flex-col gap-2.5 border-2 border-edge bg-panel-solid px-5 pt-4 pb-3.5 text-left font-game text-fg shadow-[6px_6px_0_rgb(2_7_15/0.5)]">
        <h2 id="reportChooserTitle" class="m-0 text-xl font-bold">
          {t.results.reportMatch}
        </h2>
        {onReport && oppName !== null ? (
          <button id="chooseReport" ref={first} type="button" class={OPT} disabled={reported} onClick={onReport}>
            <b class="text-base">{reported ? `${t.results.reportMenu.opp(oppName)} · ${t.report.flagDone}` : t.results.reportMenu.opp(oppName)}</b>
            <span class="text-[13px] text-muted">{t.results.reportMenu.oppSub}</span>
          </button>
        ) : null}
        {onMail ? (
          <button id="chooseMail" ref={onReport && !reported ? undefined : first} type="button" class={OPT} onClick={onMail}>
            <b class="text-base">{t.results.reportMenu.problem}</b>
            <span class="text-[13px] text-muted">{t.results.reportMenu.problemSub}</span>
          </button>
        ) : null}
        <div class="flex justify-end">
          <button id="reportChooserCancel" type="button" class="btn-plain px-3.5 py-1 text-[15px] phone:min-h-11" onClick={onClose}>
            {t.common.cancel}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * docs/SPEC-results-secondary-actions.md §13: 回報這場對局 opens 寫信 over the results (the match attached), so 取消 comes back
 * here (the results would be gone after a trip to /mail). Sent → that thread on /mail, as before. A guest gets the sign-in line.
 */
function MailDialog({ matchId, onClose }: { matchId: string; onClose: () => void }) {
  const { account } = useServices();
  const { me } = useStore(account?.state ?? NO_ACCOUNT);
  const [, navigate] = useLocation();
  const t = useT();
  const guest = !me || me.user.kind === 'guest';
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div id="mailDialog" class="theme-paper fixed inset-0 z-30 flex items-center justify-center bg-[rgb(10_4_20/0.5)] p-4" role="dialog" aria-modal="true" aria-labelledby="mailDialogTitle" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="flex max-h-full w-[min(520px,100%)] flex-col gap-3 overflow-y-auto border-2 border-edge bg-panel-solid px-5 pt-4 pb-3.5 text-left font-game text-fg shadow-[6px_6px_0_rgb(2_7_15/0.5)]">
        <div class="flex items-center justify-between gap-3">
          <h2 id="mailDialogTitle" class="m-0 text-xl font-bold">
            {t.results.reportMenu.problem}
          </h2>
          <button id="mailDialogCancel" type="button" class="btn-plain px-3.5 py-1 text-[15px] phone:min-h-11" onClick={onClose}>
            {t.common.cancel}
          </button>
        </div>
        {guest ? (
          <GuestSignIn />
        ) : (
          <Compose
            matchId={matchId}
            onSent={(id) => {
              void account?.refresh();
              navigate(`/mail/${id}`);
            }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * docs/SPEC-mail-ops.md §1.5: the report dialog — a reason, optional details, send; a guest gets 「檢舉需要先登入」 and the sign-in buttons.
 * The same for a bot's seat as a human's. While it is open, Enter and Esc are its own (the page's hotkeys wait).
 */
function ReportDialog({ name, matchId, pid, onClose, onReported }: { name: string; matchId: string; pid: string; onClose: () => void; onReported: () => void }) {
  const { account } = useServices();
  const { me } = useStore(account?.state ?? NO_ACCOUNT);
  const t = useT();
  const [reason, setReason] = useState<ReportReason>('cheat');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const guest = !me || me.user.kind === 'guest';
  useEffect(() => {
    first.current?.focus();
    // capture: before the results page's Enter (again) / Esc (lobby); the textarea still gets its newline
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      e.stopPropagation();
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const send = async () => {
    setBusy(true);
    setErr(null);
    const r = await api.reportMatch(matchId, pid, reason, text.trim() || undefined);
    setBusy(false);
    if (r.ok || r.error === 'reported') {
      onReported();
      setDone(r.ok ? t.report.sent : t.report.reported);
      if (r.ok) void account?.refresh();
    } else setErr(r.error === 'daily_limit' ? t.report.dailyLimit : t.report.failed);
  };
  const BTN = 'btn-plain px-3.5 py-1 text-[15px] phone:min-h-11';
  return (
    <div id="reportDialog" class="theme-paper fixed inset-0 z-30 flex items-center justify-center bg-[rgb(10_4_20/0.5)] p-4" role="dialog" aria-modal="true" aria-labelledby="reportTitle" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="flex w-[min(400px,100%)] flex-col gap-3 border-2 border-edge bg-panel-solid px-5 pt-4 pb-3.5 text-left font-game text-fg shadow-[6px_6px_0_rgb(2_7_15/0.5)]">
        <h2 id="reportTitle" class="m-0 text-xl font-bold">
          {guest ? t.report.guestTitle : t.report.title(name)}
        </h2>
        {guest ? (
          <>
            {/* docs/SPEC-embed-crazygames.md §1.4: SignInHint (the dialog never opens without external login: no flag) */}
            <SignInHint
              text={t.report.guestText}
              textClass="m-0 text-[15px]"
              buttonsClass="flex flex-wrap items-center justify-end gap-2"
              lead={
                <button type="button" class={BTN} onClick={onClose}>
                  {t.common.cancel}
                </button>
              }
            />
          </>
        ) : done ? (
          <>
            <p class="m-0 text-[15px]">{done}</p>
            <div class="flex justify-end">
              <button type="button" class={BTN} onClick={onClose}>
                {t.common.gotIt}
              </button>
            </div>
          </>
        ) : (
          <>
            <div class="flex flex-wrap gap-x-3.5 gap-y-1" role="radiogroup" aria-label={t.report.reasonLabel}>
              {REPORT_REASONS.map((r, i) => (
                <label key={r} class={cn(RADIO, 'phone:min-h-11', reason === r ? 'text-fg' : 'text-muted')}>
                  <input ref={i === 0 ? first : undefined} class={RIN} type="radio" name="reportReason" checked={reason === r} onChange={() => setReason(r)} />
                  {t.mail.reason[r]}
                </label>
              ))}
            </div>
            <label class="flex flex-col gap-1 text-[13px] text-muted">
              {t.report.textLabel(REPORT_TEXT_MAX)}
              <textarea id="reportText" class={cn(TEXTAREA, 'min-h-[72px]')} rows={3} maxLength={REPORT_TEXT_MAX} value={text} onInput={(e) => setText(e.currentTarget.value)} />
            </label>
            {err ? <p class="m-0 text-sm text-enemy">{err}</p> : null}
            <div class="flex items-center gap-2 phone:flex-wrap phone:justify-end">
              <span class="mr-auto text-xs text-muted phone:w-full">{t.report.attached}</span>
              <button type="button" class={BTN} onClick={onClose}>
                {t.common.cancel}
              </button>
              <button id="reportSend" type="button" class="btn-plain" disabled={busy} onClick={() => void send()}>
                {t.report.send}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** §1.3: after the XP bar's run, this long before the level-up page (the bar's 升級！ pop is seen first). */
const REWARD_AFTER_MS = 500;

/** One big number (WPM or ACC): gold, a band of light across it (not with reduced motion) and 新紀錄 over it when it is a personal best. */
function BigStat({ id, value, label, record }: { id: string; value: string | null; label: string; record: boolean }) {
  const t = useT();
  const gold = record && value !== null;
  return (
    <span class="relative flex flex-col items-center overflow-hidden px-3 pt-4 phone:px-2">
      {gold ? (
        <span id={`${id}Record`} class="absolute top-0 rounded-sm bg-amber px-1.5 py-px text-[11px] font-bold tracking-[0.5px] whitespace-nowrap text-[#1b1300] shadow-[0_0_12px_rgb(255_209_102/0.6)]">
          {t.results.newRecord}
        </span>
      ) : null}
      <b
        id={`${id}Value`}
        class={cn(
          'font-title text-[72px] leading-none font-bold tabular-nums phone:text-[52px]',
          gold ? 'text-[#ffd76a] text-shadow-[0_0_14px_rgb(255_200_80/0.7),0_3px_0_#6b4410]' : 'text-[#f3e3b5] text-shadow-[0_3px_0_#2a1020]',
        )}
      >
        {value ?? '–'}
      </b>
      <span class={cn('text-xs font-bold tracking-[2px]', gold ? 'text-[#f3e3b5]' : 'text-[#b9aed0]')}>{label}</span>
      {gold ? (
        <i
          class="pointer-events-none absolute inset-y-0 left-0 hidden w-1/2 -skew-x-12 bg-[linear-gradient(90deg,rgb(255_250_225/0),rgb(255_250_225/0.85),rgb(255_250_225/0))] mix-blend-screen motion-safe:block motion-safe:animate-[wpm-sweep_900ms_ease-in-out_250ms_both]"
          aria-hidden="true"
        />
      ) : null}
    </span>
  );
}

/**
 * docs/SPEC-newcomer-path.md §1.7: my WPM this match, big ("–" without one); docs/SPEC-results-secondary-actions.md §10: my
 * accuracy beside it, as big. A personal best goes gold with 新紀錄 over it. Under both: this match's honour titles (§11);
 * §16: the comparison with my latest duels moved to the WPM trend's caption.
 */
function StatBlock({ wpm, acc, wpmRecord, accRecord, honors, feats }: { wpm: number | null; acc: number | null; wpmRecord: boolean; accRecord: boolean; honors: HonorId[]; /** §18: the other records this match set (最長連勝, 最快獲勝 m:ss) */ feats: string[] }) {
  const t = useT();
  const { sfx } = useServices();
  const n = wpm === null ? null : Math.round(wpm);
  useEffect(() => {
    if ((wpmRecord && n !== null) || (accRecord && acc !== null)) sfx.play('levelUp');
  }, []);
  return (
    <div id="wpmBlock" class="flex flex-col items-center">
      {/* §16: two equal columns (each as wide as the wider number), so the gap between them is the page's centre */}
      <div class="grid grid-cols-[1fr_1fr] items-end gap-10 phone:gap-6">
        <BigStat id="wpm" value={n === null ? null : String(n)} label={t.results.wpm} record={wpmRecord} />
        <BigStat id="acc" value={acc === null ? null : pct(acc)} label={t.results.acc} record={accRecord} />
      </div>
      {/* §18: the records (最長連勝 …) and the honour titles in one row, centred together */}
      {honors.length || feats.length ? (
        <div id="honors" class="relative z-20 mt-1.5 flex flex-wrap items-center justify-center gap-2">
          {feats.map((f) => (
            <span key={f} data-feat class="flex items-center gap-1.5 rounded-md bg-[rgb(10_4_20/0.55)] px-2.5 py-1 text-[13px] font-bold whitespace-nowrap text-[#f3e3b5]">
              <NewRecord />
              {f}
            </span>
          ))}
          {/* §26: hover or keyboard focus shows how the title is earned (a tap on the phone: focus) */}
          {honors.map((h) => (
            <span
              key={h}
              data-honor={h}
              tabIndex={0}
              aria-describedby={`honorHow-${h}`}
              class="group/honor relative flex cursor-help items-baseline gap-1.5 rounded-md border border-[rgb(255_215_106/0.55)] bg-[rgb(40_24_8/0.6)] px-2.5 py-0.5 shadow-[0_0_12px_rgb(255_200_80/0.25)] outline-none focus-visible:ring-2 focus-visible:ring-[#ffd76a] motion-safe:animate-[fontsIn_400ms_ease-out_both] phone:flex-col phone:items-center phone:gap-0 phone:px-3 phone:py-1"
            >
              <b class="text-[14px] leading-tight whitespace-nowrap text-[#ffd76a] phone:text-[15px]">{t.results.honor[h].name}</b>
              <span class="text-[11px] leading-tight whitespace-nowrap text-[#e8dcc0]">{t.results.honor[h].desc}</span>
              <span
                id={`honorHow-${h}`}
                role="tooltip"
                class="pointer-events-none absolute top-full left-1/2 z-20 mt-1.5 hidden w-max max-w-[240px] -translate-x-1/2 rounded-md bg-[rgb(10_4_20/0.92)] px-2.5 py-1.5 text-left text-xs leading-snug font-normal whitespace-normal text-[#f3e3b5] shadow-[0_4px_12px_rgb(0_0_0/0.4)] group-hover/honor:block group-focus/honor:block"
              >
                {t.results.honor[h].how}
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

type HonorId = keyof Dict['results']['honor'];
/** docs/SPEC-results-secondary-actions.md §11/§26: at most this many titles a match, in this order of rank (the tiers below). */
const HONOR_MAX = 2;
const HONOR_ORDER: readonly HonorId[] = [
  // 1. the match itself
  'untouchable', 'comeback',
  // 2. key tactics
  'impenetrable', 'absolute',
  // 3. peak skill
  'flawless', 'unerring', 'brink', 'newHeights',
  // 4. a fine showing
  'battleMaster', 'phantom', 'reflexes', 'unbreakable', 'swift', 'precision',
];
/** §11: a match too short or with too few submits earns nothing. */
const HONOR_MIN_MS = 30_000;
const HONOR_MIN_SUBMITS = 10;

/**
 * docs/SPEC-results-secondary-actions.md §11/§26: the honour titles this match earned (none is the usual case). `prior`: whether I
 * have enough earlier public duels for a record to mean something. Hit rate and dodge rate are the radar's (hits / shots,
 * 1 − ignoreRate); dmgTaken counts every source (scorch, vine, shatter), and healing does not take it back.
 */
function matchHonors(me: PlayerRecord | null, opp: PlayerRecord | null, hp: ResultsView['hp'], durationMs: number, records: Set<RecordKind>, prior: boolean): HonorId[] {
  if (!me || !opp || durationMs < HONOR_MIN_MS || me.submits < HONOR_MIN_SUBMITS) return [];
  const won = me.result === 'win';
  const hit = me.shots > 0 ? me.hits / me.shots : null;
  const dodge = me.ignoreRate === null ? null : 1 - me.ignoreRate;
  const got = new Set<HonorId>();
  if (won && me.incoming >= 6 && me.dmgTaken === 0) got.add('untouchable');
  if (won && hp && hp.some((p) => p.a <= 0.35 && p.b - p.a >= 0.3)) got.add('comeback');
  if (me.ultsBlocked >= 2) got.add('impenetrable');
  else if (me.ultsBlocked >= 1) got.add('absolute');
  if (me.accuracy !== null && me.submits >= 25 && me.accuracy >= 1) got.add('flawless');
  else if (me.accuracy !== null && me.submits >= 15 && me.accuracy >= 0.95) got.add('precision');
  if (hit !== null && me.shots >= 10 && hit >= 1) got.add('unerring');
  if (won && me.hpMax > 0 && me.finalHp > 0 && me.finalHp / me.hpMax <= 0.05) got.add('brink');
  // §27: the WPM record only — accuracy tops out at 100%, after which it can never be beaten
  if (prior && records.has('wpm')) got.add('newHeights');
  if (hit !== null && dodge !== null && me.shots >= 10 && me.incoming >= 10 && hit >= 0.75 && dodge >= 0.75) got.add('battleMaster');
  if (dodge !== null && me.incoming >= 6 && dodge >= 0.85) got.add('phantom');
  // §28: from prod (60 days, 2307 human duels ≥ 30 s with ≥ 8 samples): median reaction p10 ≈ 510 ms; me / opponent p20 ≈ 0.6
  if (me.reaction && opp.reaction && me.reaction.samples >= 8 && me.reaction.median <= 500 && me.reaction.median <= opp.reaction.median * 0.6) got.add('reflexes');
  if (me.shieldBlocks >= 5) got.add('unbreakable');
  if (me.wpm !== null && (me.wpm >= 90 || (me.wpm >= 60 && opp.wpm !== null && me.wpm >= opp.wpm * 1.2))) got.add('swift');
  return HONOR_ORDER.filter((h) => got.has(h)).slice(0, HONOR_MAX);
}

/** docs/SPEC-results-secondary-actions.md §1: the share button's mark — three linked dots, one colour (the button's text colour). */
const SHARE_ICON = (
  <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" class="flex-none">
    <path d="M11.5 4.2 4.8 7.4M4.8 8.6l6.7 3.2" fill="none" stroke="currentColor" stroke-width="1.6" />
    <circle cx="12" cy="3.5" r="2.2" fill="currentColor" />
    <circle cx="4" cy="8" r="2.2" fill="currentColor" />
    <circle cx="12" cy="12.5" r="2.2" fill="currentColor" />
  </svg>
);

/**
 * docs/SPEC-results-secondary-actions.md §8: a player's whole wizard under its name, bigger than the name — this match's weapon
 * and outfit, idling, facing the middle (the right one mirrored), standing on a soft shadow.
 */
function Fighter({ row, side }: { row: ResultRow; side: 'l' | 'r' }) {
  const phone = usePhone();
  const scale = phone ? 4.5 : 7;
  const mirrored = side === 'r';
  return (
    // §12: the loser's wizard is half see-through
    <span class={cn('relative flex justify-center', row.result === 'loss' && 'opacity-50')} data-fighter={row.pid}>
      <i class="absolute h-3.5 w-[55%] -translate-x-1/2 translate-y-1/2 rounded-[50%] bg-[radial-gradient(ellipse,rgb(10_4_20/0.55)_0%,transparent_70%)] phone:h-2" style={feetStyle(scale, mirrored)} aria-hidden="true" />
      <span class={cn('relative', mirrored && '-scale-x-100')}>
        <WizardFigure weapon={row.weapon} outfit={outfitOf(row.cosmetics)} scale={scale} />
      </span>
    </span>
  );
}

/**
 * §11/§27: 超越自我 needs this many earlier public duels that pass the honours' bar (a WPM and at least HONOR_MIN_MS long; the
 * profile has no submit counts), so a first few matches — which always set records — earn nothing.
 */
const PRIOR_MIN = 5;

function hasPrior(p: Profile, matchId: string): boolean {
  return p.recent.filter((m) => m.matchId !== matchId && typeof m.wpm === 'number' && m.durationMs >= HONOR_MIN_MS).length >= PRIOR_MIN;
}

/** A small keycap on a button's corner. */
const Keycap = ({ k }: { k: string }) => (
  <kbd class="pointer-events-none absolute -right-2 -bottom-2 phone:hidden rounded border border-rim bg-arcane-deep px-1.5 py-px font-sans text-[11px] leading-tight font-bold tracking-normal text-[#ffd166] shadow-[0_2px_0_#000]">{k}</kbd>
);

/**
 * `/results`: the end-of-match screen (spec results-radar: the title over a slowly turning magic circle, the two name
 * cards with the kill score between them, then a paper card with the XP and the skill radar). Leaving it clears the
 * finished match; without one (reload) → /.
 */
export function ResultsPage() {
  const { client, sfx, prefs, account } = useServices();
  const mailOn = useStore(account?.state ?? NO_ACCOUNT).enabled;
  // docs/SPEC-mail-ops.md §1.5: the opponent can be reported (public and private matches; not the tutorial, not by a spectator)
  const matchId = useMemo(() => (client.tutorialResult || client.state.spectating ? null : (client.state.lastRecord?.id ?? null)), []);
  const [reporting, setReporting] = useState(false);
  const [mailing, setMailing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [reported, setReported] = useState(false);
  const { phase } = useStore(client.session);
  const [, navigate] = useLocation();
  const r = useMemo(() => resultsView(client.state), []);
  // §20: what 回報這場對局 can lead to — 檢舉 the opponent (the flag's too) and 寫信 to the GM (accounts on)
  const canReport = !!matchId && !!r.opp && platform.externalLogin;
  const canMail = !!matchId && mailOn && platform.externalLogin;
  const canChoose = canReport || canMail;
  // v2.19: a private room — no XP or coins; "again" goes back to the room (v2.24: /practice is gone, a practice match goes home).
  const lobby = useMemo(() => client.lobbyRoom.get(), []);
  // docs/SPEC-tutorial-split.md §1.8: after the tutorial (replayed from Settings) there is no "again" — only 回大廳.
  const tut = useMemo(() => client.tutorialResult, []);
  const againTo = lobby && !lobby.practice ? `/room/${lobby.code}` : '/';
  const t = useT();

  const again = () => {
    if (!lobby && !tut) prefs.autoQueue = true; // a public match: the lobby queues again at once
    navigate(againTo, { replace: true });
  };
  // docs/SPEC-room-seat.md §1.5: after a private room's match the only way on is back to the room (no 回大廳 to press by mistake).
  const roomOnly = !tut && !!lobby && !lobby.practice;
  const toLobby = () => {
    if (roomOnly) return again();
    if (lobby) client.leaveRoom();
    navigate('/', { replace: true });
  };

  useEffect(() => () => client.finish(), []);
  // docs/SPEC-results-secondary-actions.md §5: a public match with an award (an account) and a WPM → compare it with my latest duels
  const [profile, setProfile] = useState<Profile | null>(null);
  const prior = useMemo(() => !!profile && !!matchId && hasPrior(profile, matchId), [profile]);
  useEffect(() => {
    if (!matchId || lobby || tut || !r.award || r.mine?.wpm == null || client.series.get()) return;
    let live = true;
    void api.profile().then((res) => live && res.ok && setProfile(res.data));
    return () => {
      live = false;
    };
  }, []);
  // docs/SPEC-newcomer-path.md §1.3: once the XP bar has run, a level-up queues the reward page (one per match: `level` or `weapon`);
  // docs/SPEC-quest-reward.md §1.1: all three daily quests done in this match (`questAll` among its coin tags) queues `quests` after it
  const rewardTimer = useRef(0);
  const pushed = useRef(false);
  useEffect(() => () => clearTimeout(rewardTimer.current), []);
  const xpDone = () => {
    const a = r.award;
    if (pushed.current || !a || lobby) return;
    const earned = matchRewards(a.levelBefore, a.levelAfter, a.coins?.tags);
    if (!earned.length) return;
    pushed.current = true;
    rewardTimer.current = window.setTimeout(() => earned.forEach(pushReward), REWARD_AFTER_MS);
  };
  // v2.33.3 hotkeys: Enter = again, Esc = lobby — only after HOTKEY_DELAY_MS, and never a held key's repeats.
  useEffect(() => {
    const awake = performance.now() + HOTKEY_DELAY_MS;
    const onKey = (e: KeyboardEvent) => {
      // §13: a dialog over the page (寫信) has the keys
      if (e.repeat || performance.now() < awake || document.getElementById('mailDialog') || document.getElementById('reportChooser')) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        // docs/SPEC-tutorial-split.md §1.8: the tutorial's results have only 回大廳
        if (tut) toLobby();
        else again();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        toLobby();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (phase !== 'ended') return <Redirect to="/" replace />;
  // docs/SPEC-ranked-bo3.md §3: the last game of a ranked series shows the whole series (its score, each game, the series' award)
  const ser = client.series.get();
  const sf = ser && ser.view.phase === 'over' && ser.games.length ? ser : null;
  const o = r.outcome;
  // docs/SPEC-room-spectate.md §1.3: a spectator is told who won (the usual line speaks to the player)
  const winner = !client.state.spectating || o === 'draw' ? null : o === 'win' ? r.me : r.opp;
  // §15: the left column holds the 本場收穫 box and the WPM trend (both need an account's public match)
  const wide = !!r.award && !lobby && !sf;
  const againLabel = lobby && !lobby.practice ? t.match.backToRoom : t.match.again;
  const myWpm = r.mine?.wpm ?? null;
  const shareWpm = !sf && r.me && !tut && !client.state.spectating && myWpm !== null ? Math.round(myWpm) : null;
  return (
    <div
      id="results"
      style={{ backgroundImage: `linear-gradient(rgb(10 4 20 / 0.5), rgb(10 4 20 / 0.62)), url('${backgroundUrl('sky.jpg')}')` }}
      class="absolute inset-0 z-10 flex overflow-y-auto bg-[#0a0414] bg-cover bg-center p-4 phone:flex-col phone:items-stretch phone:justify-start phone:overflow-x-hidden phone:overflow-y-auto phone:overscroll-contain phone:p-0"
    >
      <div class="theme-paper relative m-auto flex w-[min(1080px,100%)] flex-col gap-3 px-2 font-game phone:m-0 text-fg phone:min-h-full phone:w-full phone:flex-none phone:gap-2.5 phone:px-3 phone:pt-[max(8px,env(safe-area-inset-top))]">
        {/* the title over a slowly turning magic circle (the lobby's rune ring and its glow), on the dark overlay */}
        <div class="relative flex flex-col items-center py-0 phone:py-1">
          <div
            class={cn(
              'pointer-events-none absolute top-1/2 left-1/2 size-[190px] -translate-x-1/2 phone:size-[160px] -translate-y-1/2 motion-safe:animate-[results-spin_40s_linear_infinite]',
              o === 'win' ? 'opacity-70' : o === 'loss' ? 'opacity-25 grayscale' : 'opacity-35 grayscale-[0.5]',
            )}
            aria-hidden="true"
          >
            <i class="absolute inset-0 bg-contain bg-center bg-no-repeat" style={{ backgroundImage: `url('${spriteUrl('lobby_runes_only.webp')}')` }} />
            {o === 'win' ? <i class="absolute inset-0 bg-contain bg-center bg-no-repeat" style={{ backgroundImage: `url('${spriteUrl('lobby_runes_glow.webp')}')` }} /> : null}
          </div>
          <h1
            id="resultTitle"
            class={cn(
              'relative m-0 font-title text-[54px] leading-none font-bold tracking-[2px] phone:text-center phone:text-[46px]',
              o === 'win' && 'text-[#ffd76a] text-shadow-[0_0_18px_rgb(255_200_80/0.75),0_0_42px_rgb(255_170_40/0.45),0_4px_0_#6b4410]',
              o === 'loss' && 'text-[#9a8fb0] text-shadow-[0_4px_0_#2a2238]',
              o === 'draw' && 'text-[#dfe4ee] text-shadow-[0_4px_0_#3a3f4c]',
            )}
          >
            {t.results.title[o]}
          </h1>
          <p id="resultSub" class={cn('relative m-0 mt-1 text-base phone:text-center', o === 'win' ? 'text-[#f3e3b5]' : 'text-[#b9aed0]')}>
            {winner ? t.results.winner(winner.nick) : t.results.sub[o]}
          </p>
        </div>
        {/* the score (kills) between the two name cards, HP left under each name */}
        {/* docs/SPEC-results-secondary-actions.md §8: each side a small name plate over its big wizard, my WPM / ACC between the
            wizards (a phone: under them, the whole width); §14: no score, no HP; §17: on the desktop the row rides up beside the
            title (the plates stay below the title's top, the WPM row starts under its last line) to give the panel room */}
        {r.me ? (
          <div id="duelCards" class="-mt-[60px] grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 phone:mt-0 phone:grid-cols-[minmax(0,1fr)_0_minmax(0,1fr)] phone:gap-x-1">
            <div class="col-start-1 row-start-1 w-full max-w-[300px] justify-self-end phone:max-w-none">
              <NameCard row={r.me} side="l" />
            </div>
            <div class="col-start-3 row-start-1 w-full max-w-[300px] justify-self-start phone:max-w-none">
              {r.opp ? <NameCard row={r.opp} side="r" reported={reported} onReport={canReport ? () => setReporting(true) : undefined} /> : null}
            </div>
            <div class="col-start-1 row-start-2 w-full max-w-[300px] justify-self-end phone:max-w-none">
              <Fighter row={r.me} side="l" />
            </div>
            {r.opp ? (
              <div class="col-start-3 row-start-2 w-full max-w-[300px] justify-self-start phone:max-w-none">
                <Fighter row={r.opp} side="r" />
              </div>
            ) : null}
            {/* docs/SPEC-newcomer-path.md §1.7: public and private matches; not the tutorial's made-up result */}
            {/* docs/SPEC-ranked-arena.md §4: a finished series shows no big WPM (each game's WPM is in the series table); its rank sits in the board (docs/SPEC-ranked-arena-feet.md §4) */}
            {sf || tut ? null : (
              <div class="col-start-2 row-start-2 self-center phone:col-span-3 phone:col-start-1 phone:row-start-3">
                <StatBlock
                  wpm={r.mine?.wpm ?? null}
                  acc={r.mine?.accuracy ?? null}
                  wpmRecord={r.records.has('wpm')}
                  accRecord={r.records.has('accuracy')}
                  honors={client.state.spectating ? [] : matchHonors(r.mine, r.oppRec, r.hp, r.durationMs, r.records, prior)}
                  feats={[
                    ...(r.records.has('winStreak') ? [t.match.longestStreak] : []),
                    ...(r.records.has('fastestWin') ? [t.match.fastestWin(mmss(r.durationMs))] : []),
                  ]}
                />
              </div>
            )}
          </div>
        ) : null}
        {/* max-h-none: Safari 17 sizes the grid row to the panel's `max-height: 100%` (the whole page's height) and centres the content in that, far below the panel. */}
        <div
          class={cn(
            'panel relative grid max-h-none items-center phone:mt-4 gap-x-12 gap-y-5 overflow-visible text-left phone:grid-cols-1 phone:gap-4 phone:p-[24px_20px_26px]! phone:[border-image-width:34px_40px_38px_45px]',
            wide ? 'grid-cols-[1fr_auto]' : 'grid-cols-1 justify-items-center',
          )}
        >
          {/* docs/SPEC-results-secondary-actions.md §1: share my WPM — a small button on the panel's top-right corner (same rule as the old one beside the number: a player's own WPM, not the series', not the tutorial's) */}
          {shareWpm !== null ? (
            <span class="absolute -top-1 right-8 z-[5] phone:-top-6 phone:right-5">
              <ShareButton id="wpmShare" code="share-wpm" sentence={t.share.wpm(shareWpm)} image={[t.share.image.wpm(shareWpm), t.share.image.wpmSub]} icon={SHARE_ICON} class="btn-plain gap-1.5 px-3 py-1 text-[15px] phone:min-h-11" />
            </span>
          ) : null}
          {/* left: XP, the HP curve (spec results-radar §6.2: drawn with or without an award) and coins (v2.16 results
              screen: LEVEL UP reuses the ultimate-ready sound; a private room: no XP, no reward) */}
          <div class={cn('flex min-w-0 flex-col gap-3', !wide && !lobby && !sf && 'hidden', sf && 'w-full')}>
            {lobby ? <p id="privateNote" class="m-0 text-center text-[13px] text-muted">{t.match.privateNote}</p> : null}
            {sf && r.award?.trophies && !lobby ? <RankHero award={r.award} /> : null}
            {/* docs/SPEC-results-secondary-actions.md §6: 本場收穫 — XP and 魔力碎片 big side by side, the level bar under them */}
            {r.award && !lobby ? (
              <RewardBlock
                award={r.award}
                games={sf?.games.length}
                side={r.award.trophies && !sf ? <TrophyResult award={r.award} /> : undefined}
                xp={<XpBar award={r.award} durationMs={r.durationMs} onLevelUp={() => sfx.play('levelUp')} onDone={xpDone} inHarvest />}
              />
            ) : null}
            {/* docs/SPEC-results-secondary-actions.md §15: my WPM over my latest duels in place of the HP curve */}
            {sf ? (
              <SeriesGames v={sf.view} games={sf.games} />
            ) : profile && matchId && r.mine?.wpm != null ? (
              <RecentWpm recent={profile.recent} matchId={matchId} wpm={r.mine.wpm} result={r.mine.result} />
            ) : null}
          </div>
          {/* right: the skill radar */}
          {sf ? null : (
            <SkillPanel
              axes={radarAxes(r.mine, r.oppRec, r.records, t.results.axis)}
              meName={client.state.spectating ? (r.me?.nick ?? '') : t.results.you}
              oppName={r.opp?.nick ?? null}
              verdict={!client.state.spectating && !!r.mine && !!r.oppRec}
            />
          )}
        </div>
        {/* docs/SPEC-gm-report-entry.md §1: write to the GM about this match (寫信 on /mail, the match id attached); a match
            with a record only (not the tutorial, not a spectator), where 寫信 exists (accounts, external login).
            docs/SPEC-results-secondary-actions.md §2: a quiet text link under the panel's right end, not a button over 再來一場 */}
        {/* v2.18.5: one more goes straight back into matchmaking (same name and weapon); the lobby is the second choice. */}
        <div class="mt-1 flex flex-wrap items-center justify-center gap-5 phone:sticky phone:bottom-0 phone:z-10 phone:-mx-3 phone:mt-auto phone:flex-nowrap phone:gap-3 phone:bg-[rgb(10_4_20/0.9)] phone:px-3 phone:pt-2.5 phone:pb-[max(10px,env(safe-area-inset-bottom))]">
          {/* docs/SPEC-tutorial-split.md §1.8: after the tutorial (replayed from Settings) the only button is 回大廳, the gold one */}
          {tut ? (
            <button id="toLobby" type="button" class="btn-paint btn-paint-start font-game phone:[--btn-h:56px] phone:min-w-0 phone:flex-1 phone:px-10 phone:text-[24px]" onClick={toLobby}>
              {t.common.toLobby}
              <Keycap k={t.results.keyAgain} />
            </button>
          ) : (
          <button id="again" class="btn-paint btn-paint-start font-game phone:[--btn-h:56px] phone:min-w-0 phone:flex-1 phone:px-10 phone:text-[24px]" onClick={again}>
            {againLabel}
            <Keycap k={t.results.keyAgain} />
          </button>
          )}
          {roomOnly || tut ? null : (
            <button
              id="toLobby"
              type="button"
              class="btn-paint btn-paint-room relative min-w-[150px] font-game phone:min-w-0 phone:flex-none phone:px-5"
              onClick={toLobby}
            >
              {t.common.toLobby}
              <Keycap k={t.results.keyLobby} />
            </button>
          )}
        </div>
      </div>
      {/* docs/SPEC-results-secondary-actions.md §20: 回報這場對局 in the screen's bottom-right corner (phone: under the buttons, at the
          scroll's end), small and quiet; it asks 檢舉 or 遊戲問題 (with one of the two only, straight to it). The flag stays by the name. */}
      {canChoose ? (
        <button
          id="reportMatch"
          type="button"
          class="tap-bare absolute right-5 bottom-3 z-[11] cursor-pointer border-0 bg-transparent p-0 font-game text-xs text-[#b9aed0]/80 underline underline-offset-2 hover:text-[#f3e3b5] focus-visible:text-[#f3e3b5] phone:static phone:flex-none phone:self-end phone:px-4 phone:pt-1 phone:pb-[max(8px,env(safe-area-inset-bottom))] phone:min-h-11"
          onClick={() => (canReport && canMail ? setChoosing(true) : canReport ? setReporting(true) : setMailing(true))}>
          {t.results.reportMatch}
        </button>
      ) : null}
      {choosing ? (
        <ReportChooser
          oppName={r.opp?.nick ?? null}
          reported={reported}
          onReport={canReport ? () => (setChoosing(false), setReporting(true)) : null}
          onMail={canMail ? () => (setChoosing(false), setMailing(true)) : null}
          onClose={() => setChoosing(false)}
        />
      ) : null}
      {mailing && matchId ? <MailDialog matchId={matchId} onClose={() => setMailing(false)} /> : null}
      {reporting && r.opp && matchId ? <ReportDialog name={r.opp.nick} matchId={matchId} pid={r.opp.pid} onClose={() => setReporting(false)} onReported={() => setReported(true)} /> : null}
    </div>
  );
}

/** docs/SPEC-ranked-bo3.md §3: my WPM over a series' games (the ones with a WPM). */
function avgWpm(games: readonly { record: MatchRecord; me: string }[]): number | null {
  const ws = games.map((g) => g.record.players.find((p) => p.pid === g.me)?.wpm).filter((w): w is number => typeof w === 'number');
  return ws.length ? Math.round((ws.reduce((a, b) => a + b, 0) / ws.length) * 10) / 10 : null;
}

/** docs/SPEC-ranked-bo3.md §3: the series game by game — both weapons, who won, my WPM and accuracy. */
function SeriesGames({ v, games }: { v: SeriesView; games: readonly { record: MatchRecord; me: string }[] }) {
  const t = useT();
  return (
    <table id="seriesGames" class="w-full border-collapse text-[14px] tabular-nums">
      <thead>
        <tr class="text-[12px] text-muted">
          <th class="w-[1%] py-1 pr-6 text-left font-normal whitespace-nowrap">{t.series.line}</th>
          <th class="w-[1%] py-1 pr-6 font-normal" />
          <th class="py-1 text-left font-normal" />
          <th class="py-1 pl-6 text-right font-normal">WPM</th>
          <th class="py-1 pl-6 text-right font-normal whitespace-nowrap">{t.series.acc}</th>
        </tr>
      </thead>
      <tbody>
        {games.map((g, i) => {
          const me = g.record.players.find((p) => p.pid === g.me);
          const opp = g.record.players.find((p) => p.pid !== g.me);
          const res = me?.result ?? 'loss';
          return (
            <tr key={i} class="border-t border-edge">
              <td class="py-1.5 pr-6 font-bold whitespace-nowrap">{t.series.gameN(i + 1)}</td>
              <td class="py-1.5 pr-6">
                <span class="flex items-center gap-1.5">
                  {me ? <WeaponIcon weapon={me.weapon} size={24} /> : null}
                  <small class="text-muted">{t.series.vs}</small>
                  {opp ? <WeaponIcon weapon={opp.weapon} size={24} /> : null}
                </span>
              </td>
              <td class={cn('py-1.5 text-left font-bold', res === 'win' ? 'text-[#2b8a3e]' : res === 'loss' ? 'text-[#c92a2a]' : 'text-muted')}>{t.series.result[res]}</td>
              <td class="w-[1%] py-1.5 pl-6 text-right">{me?.wpm ?? '—'}</td>
              <td class="w-[1%] py-1.5 pl-6 text-right">{me?.accuracy == null ? '—' : `${Math.round(me.accuracy * 100)}%`}</td>
            </tr>
          );
        })}
      </tbody>
      {games.length > 1 ? (
        <tfoot>
          <tr class="border-t border-edge text-muted">
            <td class="py-1.5 pr-6 whitespace-nowrap" colSpan={3}>
              {t.series.average}
            </td>
            <td class="py-1.5 pl-6 text-right font-bold text-fg">{avgWpm(games) ?? '—'}</td>
            <td class="py-1.5 pl-6 text-right">{avgAcc(games)}</td>
          </tr>
        </tfoot>
      ) : null}
    </table>
  );
}

/** My accuracy over a series' games (the ones with one), as a percentage. */
function avgAcc(games: readonly { record: MatchRecord; me: string }[]): string {
  const as = games.map((g) => g.record.players.find((p) => p.pid === g.me)?.accuracy).filter((a): a is number => typeof a === 'number');
  return as.length ? `${Math.round((100 * as.reduce((a, b) => a + b, 0)) / as.length)}%` : '—';
}

