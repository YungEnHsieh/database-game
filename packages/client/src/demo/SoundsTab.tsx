import { cn } from 'cn';
import { useEffect, useState } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import type { WeaponId } from '@typewizard/shared';
import { SFX_NAMES, type Sfx, type SfxName } from '../audio/sfx.js';
import { MUSIC_TRACKS, type MusicTrack } from '../audio/music.js';
import { audioExt } from '../audio/samples.js';
import { GROUP_NAMES, GROUP_WEAPON, SOUND_GROUPS, TARGET_HIGH_DB, TARGET_LOW_DB, groupOf, roleOf, type SoundGroup } from './soundGroups.js';
import { Btn, tuneDef, tuneGet, tuneRestore, tuneSet, tuneStored, tuneStoredPut } from './Tuner.js';

/**
 * /demo's Sounds tab, a mixer (docs/SPEC-demo-sound-mixer.md): the sounds in groups, a fader per group (only
 * here: Sfx.audition), a dB fader and an in-game level bar per sound, candidate files and whole sets from
 * `assets/sfx-cand/manifest.json`, and Save to source when the server allows it (DEMO_SAVE=1).
 */

type Cand = { label: string; file: string };
/** v2.26 §6.2 + §1.4: candidates per sound name, and `sets` per group. */
export type Manifest = Record<string, unknown> & { sets?: Partial<Record<string, { label: string; files: Record<string, string> }[]>> };
const candsOf = (m: Manifest | null, n: SfxName): Cand[] => (Array.isArray(m?.[n]) ? (m[n] as Cand[]) : []);
/** A candidate's URL in the format this browser plays (the manifest names the .ogg). */
const candUrl = (file: string) => `/assets/sfx-cand/${file.replace(/\.ogg$/, audioExt() === 'm4a' ? '.m4a' : '.ogg')}`;
/** Back to the manifest's .ogg name (what Save to source copies). */
const candFile = (url: string) => url.split('/').pop()!.replace(/\.m4a$/, '.ogg');

const SEL = 'border border-edge bg-sunk px-1 text-fg';
const ROW = 'flex flex-wrap items-center gap-1.5';
/** The mixer's own look (the approved mock-up): monospace, a navy panel, gold for the group names and whatever was changed. */
const MIXER =
  'flex flex-col border-2 border-edge bg-[#0f2038] font-mono [--edge:#2a4266] [--muted:#8299b8] [--self:#ffd166] [--sunk:#081120] [&_button]:bg-sunk [&_button]:font-mono [&_select]:font-mono [&_input]:font-mono';
const dbOf = (lin: number) => (lin > 0 ? 20 * Math.log10(lin) : -Infinity);
const linOf = (db: number) => 10 ** (db / 20);
const fmtDb = (db: number) => (db === -Infinity ? '-∞' : `${db > 0 ? '+' : ''}${db.toFixed(1)}`);
/** The level bar's scale (dB). */
const BAR_MIN = -50;

// ---------------------------------------------------------------- the mixer state (module: it lives across tabs)

const GROUP_KEY = 'tw.demo.groupGain';
let groupDb: Partial<Record<SoundGroup, number>> = (() => {
  try {
    return JSON.parse(localStorage.getItem(GROUP_KEY) ?? '{}') as Partial<Record<SoundGroup, number>>;
  } catch {
    return {};
  }
})();
let asOpponent = false;
/** Audition as: who acts in a scene (▶ shot, ▶ ult, ⟳). */
export const auditionWho = (): 'me' | 'bot' => (asOpponent ? 'bot' : 'me');
let changedOnly = false;

/** db 0 = the group's entry goes; no group = all go. */
function setGroupDb(g: SoundGroup | null, db = 0): void {
  if (!g) groupDb = {};
  else if (db === 0) delete groupDb[g];
  else groupDb[g] = db;
  try {
    if (Object.keys(groupDb).length) localStorage.setItem(GROUP_KEY, JSON.stringify(groupDb));
    else localStorage.removeItem(GROUP_KEY);
  } catch {
    /* live only */
  }
}

/** Sfx.audition while /demo is open: the group fader. */
export function mixerAudition(n: SfxName): number {
  const g = groupOf(n);
  return linOf(groupDb[g] ?? 0);
}

// ---------------------------------------------------------------- levels

/** Loudest 50 ms RMS of a decoded sample, dBFS (5 ms hop); computed once per buffer. */
const levels = new WeakMap<AudioBuffer, number>();
function levelOf(buf: AudioBuffer): number {
  let l = levels.get(buf);
  if (l !== undefined) return l;
  const x = buf.getChannelData(0);
  const w = Math.max(1, Math.round(buf.sampleRate * 0.05));
  const hop = Math.max(1, Math.round(buf.sampleRate * 0.005));
  const cs = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) cs[i + 1] = cs[i]! + x[i]! * x[i]!;
  let best = 0;
  for (let i = 0; i === 0 || i + w <= x.length; i += hop) best = Math.max(best, (cs[Math.min(i + w, x.length)]! - cs[i]!) / w);
  l = dbOf(Math.sqrt(best));
  levels.set(buf, l);
  return l;
}

// ---------------------------------------------------------------- what is changed / saved

const gainPath = (n: SfxName) => `SAMPLE_GAIN.${n}`;
const oppPath = (n: SfxName) => `OTHERS_GAIN.${n}`;
const musicPath = (m: MusicTrack) => `MUSIC_GAIN.${m}`;
const gain = (n: SfxName) => tuneGet(gainPath(n)) as number;

function rowChanged(sfx: Sfx, n: SfxName): boolean {
  return gain(n) !== tuneDef(gainPath(n)) || tuneGet(oppPath(n)) !== tuneDef(oppPath(n)) || sfx.getVariant(n) !== null;
}

/** §1.6: what Save to source writes (and Copy diff gives) — SAMPLE_GAIN with the group faders multiplied in. */
function payload(sfx: Sfx) {
  const gains: Record<string, number> = {};
  const others: Record<string, number> = {};
  const picks: Record<string, string> = {};
  for (const n of SFX_NAMES) {
    const v = gain(n) * linOf(groupDb[groupOf(n)] ?? 0);
    if (v !== tuneDef(gainPath(n))) gains[n] = v;
    const o = tuneGet(oppPath(n));
    if (typeof o === 'number' && o !== tuneDef(oppPath(n))) others[n] = o;
    const url = sfx.getVariant(n);
    if (url) picks[n] = candFile(url);
  }
  const music: Record<string, number> = {};
  for (const m of MUSIC_TRACKS) if (tuneGet(musicPath(m)) !== tuneDef(musicPath(m))) music[m] = tuneGet(musicPath(m)) as number;
  return { gains, others, picks, music };
}

const VARIANTS_KEY = 'tw.sfx.variants';
export const SAVED_PREFIXES = ['SAMPLE_GAIN.', 'OTHERS_GAIN.', 'MUSIC_GAIN.'];

// ---------------------------------------------------------------- the tab

interface Props {
  sfx: Sfx;
  manifest: Manifest | null;
  /** The scene that makes a sound (none: no ⟳ button). */
  inScene: (n: SfxName) => (() => void) | undefined;
  /** Whoever "Audition as" says takes this staff and shoots / casts its ultimate. */
  shot: (w: WeaponId, ult?: boolean) => void;
  onChange: () => void;
}

export function SoundsTab({ sfx, manifest, inScene, shot, onChange }: Props) {
  const [canSave, setCanSave] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [, go] = useLocation();
  useEffect(() => {
    fetch('/api/dev/sfx-save').then(
      (r) => setCanSave(r.ok),
      () => setCanSave(false),
    );
  }, []);

  const pick = (n: SfxName, url: string | null) =>
    void sfx.resume().then(async () => {
      await sfx.setVariant(n, url);
      onChange();
      sfx.preview(n, !asOpponent);
    });
  const pickSet = (g: SoundGroup, i: string) =>
    void sfx.resume().then(async () => {
      if (i === '') for (const n of SOUND_GROUPS[g]) await sfx.setVariant(n, null);
      else for (const [n, f] of Object.entries(manifest?.sets?.[g]?.[Number(i)]?.files ?? {})) await sfx.setVariant(n as SfxName, candUrl(f));
      onChange();
    });
  const resetRow = (n: SfxName) => {
    tuneSet(gainPath(n), tuneDef(gainPath(n))!);
    if (tuneDef(oppPath(n)) !== undefined) tuneSet(oppPath(n), tuneDef(oppPath(n))!);
    if (sfx.getVariant(n)) void sfx.setVariant(n, null);
    onChange();
  };

  const save = async () => {
    const body = payload(sfx);
    // Stored values go first: a dev server that reloads the page the moment sfx.ts changes must not find them and apply them twice.
    const tune = tuneStored(SAVED_PREFIXES, true);
    const keep = { group: localStorage.getItem(GROUP_KEY), variants: localStorage.getItem(VARIANTS_KEY) };
    localStorage.removeItem(GROUP_KEY);
    localStorage.removeItem(VARIANTS_KEY);
    const r = await fetch('/api/dev/sfx-save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const res = (await r?.json().catch(() => null)) as { written?: string[]; picked?: string[]; error?: string } | null;
    if (!r?.ok) {
      tuneStoredPut(tune);
      if (keep.group) localStorage.setItem(GROUP_KEY, keep.group);
      if (keep.variants) localStorage.setItem(VARIANTS_KEY, keep.variants);
      setSaved(`Save failed: ${res?.error ?? r?.status ?? 'no server'}`);
      return;
    }
    setGroupDb(null); // in memory too: a fader moved now must not write the old ones back
    const files = (res?.written ?? []).map((f) => f.replace(/^.*\/packages\//, 'packages/'));
    setSaved(
      [
        files.length ? `Wrote ${files.join(', ')}.` : 'Nothing to write.',
        res?.picked?.length ? `New files for ${res.picked.join(', ')}: add a CREDITS-audio.md line if not ElevenLabs.` : '',
        'Reload /demo to load the saved source.',
      ]
        .filter(Boolean)
        .join(' '),
    );
  };

  const resetAll = () => {
    tuneRestore(true);
    sfx.musicRegain();
    setGroupDb(null);
    sfx.resetVariants();
    onChange();
  };

  const nChanged = (() => {
    const p = payload(sfx);
    return Object.keys(p.gains).length + Object.keys(p.others).length + Object.keys(p.picks).length + Object.keys(p.music).length;
  })();

  return (
    <div id="demoMixer" class={MIXER}>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b-2 border-edge p-2">
      <div class={ROW}>
        <b class="text-fg">MASTER</b>
        <input type="range" class="w-20 accent-self" min={0} max={1} step={0.05} value={sfx.currentVolume} onInput={(e) => (sfx.setVolume(Number(e.currentTarget.value)), onChange())} />
        <span class="text-muted">Music</span>
        <Btn
          on={sfx.isMusicOn}
          onClick={() => {
            void sfx.resume();
            sfx.setMusicOn(!sfx.isMusicOn);
            onChange();
          }}
        >
          {sfx.isMusicOn ? 'on' : 'off'}
        </Btn>
        <select
          class={SEL}
          value={sfx.currentMusic ?? ''}
          onChange={(e) => {
            void sfx.resume();
            sfx.playTrack(e.currentTarget.value as MusicTrack);
            onChange();
          }}
        >
          {MUSIC_TRACKS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
      <div class={ROW}>
        <span class="text-muted">Audition as</span>
        <Btn on={!asOpponent} onClick={() => ((asOpponent = false), onChange())}>
          me
        </Btn>
        <Btn id="demoAsOpp" on={asOpponent} onClick={() => ((asOpponent = true), onChange())}>
          opponent
        </Btn>
        <Btn on={changedOnly} onClick={() => ((changedOnly = !changedOnly), onChange())}>
          Changed only
        </Btn>
      </div>
      <div class={ROW}>
        <span class="text-muted">{nChanged} changed</span>
        {canSave && (
          <Btn id="demoSave" onClick={() => void save()}>
            Save to source
          </Btn>
        )}
        <Btn
          onClick={() => {
            const text = JSON.stringify(payload(sfx), null, 2);
            // No clipboard (not a secure context): a box to copy it from.
            if (navigator.clipboard) void navigator.clipboard.writeText(text).catch(() => window.prompt('Copy diff', text));
            else window.prompt('Copy diff', text);
          }}
        >
          Copy diff
        </Btn>
        <Btn onClick={resetAll}>Reset all</Btn>
        <Btn title="to the lobby with these picks and volumes still on (until the page is reloaded): the interface sounds where they really play" onClick={() => go('/')}>
          Hear in the game →
        </Btn>
      </div>
      </div>
      {saved && (
        <div id="demoSaved" class="m-2 flex flex-col gap-1 border-2 border-edge p-1 text-fg">
          <span>{saved}</span>
          <div class={ROW}>
            <Btn onClick={() => location.reload()}>Reload</Btn>
            <Btn onClick={() => setSaved(null)}>Close</Btn>
          </div>
        </div>
      )}
      <span class="border-b-2 border-edge px-2 py-1.5 text-[11px] text-muted">
        Bar = in-game level (loudest 50 ms × sound × group), {BAR_MIN}…0 dB; orange outside {TARGET_LOW_DB}…{TARGET_HIGH_DB}.
      </span>

      {GROUP_NAMES.map((g) => {
        const w = GROUP_WEAPON[g];
        const gDb = groupDb[g] ?? 0;
        const sets = manifest?.sets?.[g] ?? [];
        const names = SOUND_GROUPS[g] as readonly SfxName[];
        const setValue = (() => {
          if (names.every((n) => !sfx.getVariant(n))) return '';
          const i = sets.findIndex((s) => names.every((n) => sfx.getVariant(n) === (s.files[n] ? candUrl(s.files[n]) : null)));
          return i >= 0 ? String(i) : 'mixed';
        })();
        const rows = names.filter((n) => !changedOnly || rowChanged(sfx, n));
        return (
          <details key={g} id={`demoGroup-${g}`} class="group border-b-2 border-edge last:border-b-0">
            <summary class="flex cursor-pointer flex-wrap items-center gap-1.5 bg-sunk px-2 py-[7px]">
              <b class="w-[9.5rem] font-semibold text-self">
                <span class="inline-block text-muted group-open:rotate-90">▸</span> {g}
              </b>
              <input
                type="range"
                class="w-20 accent-self"
                aria-label={`${g} group volume`}
                min={-24}
                max={12}
                step={0.5}
                value={gDb}
                onInput={(e) => (setGroupDb(g, Number(e.currentTarget.value)), onChange())}
              />
              <span class={cn('w-11 text-right', gDb !== 0 ? 'text-self' : 'text-muted')}>{fmtDb(gDb)}</span>
              {w && (
                <>
                  <Btn title="a shot with this staff (by me or the opponent: Audition as)" onClick={() => shot(w)}>
                    ▶ shot
                  </Btn>
                  <Btn title="this staff's ultimate (by me or the opponent: Audition as)" onClick={() => shot(w, true)}>
                    ▶ ult
                  </Btn>
                </>
              )}
              {sets.length > 0 && (
                <select class={SEL} aria-label={`${g} set`} value={setValue} onChange={(e) => pickSet(g, e.currentTarget.value)}>
                  <option value="">Shipped</option>
                  {sets.map((s, i) => (
                    <option key={s.label} value={String(i)}>
                      {s.label}
                    </option>
                  ))}
                  {setValue === 'mixed' && (
                    <option value="mixed" disabled>
                      (mixed)
                    </option>
                  )}
                </select>
              )}
            </summary>
            {rows.map((n) => (
              <SoundRow key={n} sfx={sfx} n={n} groupDb={gDb} manifest={manifest} scene={inScene(n)} pick={pick} reset={resetRow} onChange={onChange} />
            ))}
          </details>
        );
      })}

      {/* §1.9: the music tracks' volumes (MUSIC_GAIN; a battle track's is the one after GO) */}
      <details id="demoGroup-Music" class="group border-b-2 border-edge last:border-b-0">
        <summary class="flex cursor-pointer flex-wrap items-center gap-1.5 bg-sunk px-2 py-[7px]">
          <b class="w-[9.5rem] font-semibold text-self">
            <span class="inline-block text-muted group-open:rotate-90">▸</span> Music
          </b>
        </summary>
        {MUSIC_TRACKS.map((m) => {
          const v = tuneGet(musicPath(m)) as number;
          // Candidates for a track: the manifest's `music.<track>` list (docs/SPEC-lobby-music.md §2.6).
          const mc = Array.isArray(manifest?.[`music.${m}`]) ? (manifest[`music.${m}`] as Cand[]) : [];
          // Moving a track's fader plays that track: the match's own is one of battle-a/b/c in turn, and a fader that changes a silent one looks broken.
          const set = (x: number) => {
            tuneSet(musicPath(m), x);
            if (sfx.currentMusic !== m) sfx.playTrack(m);
            sfx.musicRegain();
            onChange();
          };
          return (
            <div key={m} id={`demoMusic-${m}`} class="flex flex-wrap items-center gap-1.5 border-t border-edge px-2 py-[5px]">
              <span class="w-[9.5rem] text-fg">{m}</span>
              <span class="w-2 text-self">{v !== tuneDef(musicPath(m)) && '●'}</span>
              <span class="flex w-14 gap-1.5">
                <Btn
                  on={sfx.isMusicOn && sfx.currentMusic === m}
                  title="play this track"
                  onClick={() => {
                    void sfx.resume();
                    sfx.setMusicOn(true);
                    sfx.playTrack(m);
                    onChange();
                  }}
                >
                  ▶
                </Btn>
              </span>
              <span class="w-24">
                {mc.length > 0 && (
                  <select
                    class={cn(SEL, 'max-w-24')}
                    aria-label={`${m} candidate`}
                    value={sfx.getMusicVariant(m) ?? ''}
                    onChange={(e) => {
                      void sfx.resume();
                      sfx.setMusicVariant(m, e.currentTarget.value || null);
                      sfx.setMusicOn(true);
                      sfx.playTrack(m);
                      onChange();
                    }}
                  >
                    <option value="">Shipped</option>
                    {mc.map((c) => (
                      <option key={c.file} value={candUrl(c.file)}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                )}
              </span>
              <input type="range" class="w-24 accent-self" aria-label={`${m} volume`} min={-40} max={6} step={0.5} value={dbOf(v)} onInput={(e) => set(linOf(Number(e.currentTarget.value)))} />
              <span class={cn('w-11 text-right', v !== tuneDef(musicPath(m)) ? 'text-self' : 'text-muted')}>{fmtDb(dbOf(v))}</span>
              <Btn title="back to the source value" onClick={() => set(tuneDef(musicPath(m)) as number)}>
                ↺
              </Btn>
            </div>
          );
        })}
      </details>
    </div>
  );
}

function SoundRow(p: {
  sfx: Sfx;
  n: SfxName;
  groupDb: number;
  manifest: Manifest | null;
  scene: (() => void) | undefined;
  pick: (n: SfxName, url: string | null) => void;
  reset: (n: SfxName) => void;
  onChange: () => void;
}) {
  const { sfx, n } = p;
  const db = dbOf(gain(n));
  const opp = tuneGet(oppPath(n));
  // The candidates: the manifest's for this name, and every set's file for it.
  const cands = new Map<string, string>();
  for (const c of candsOf(p.manifest, n)) cands.set(candUrl(c.file), c.label);
  for (const s of p.manifest?.sets?.[groupOf(n)] ?? []) if (s.files[n] && !cands.has(candUrl(s.files[n]))) cands.set(candUrl(s.files[n]), `set ${s.label}`);
  const variant = sfx.getVariant(n);
  if (variant && !cands.has(variant)) cands.set(variant, candFile(variant));
  const buf = sfx.sampleOf(n);
  const level = buf ? levelOf(buf) + db + p.groupDb : null;
  const out = level !== null && (level < TARGET_LOW_DB || level > TARGET_HIGH_DB);
  const changed = rowChanged(sfx, n);
  return (
    <div id={`demoSound-${n}`} class="flex flex-wrap items-center gap-1.5 border-t border-edge px-2 py-[5px]">
        <span class="flex w-[9.5rem] flex-col text-fg">
          {n}
          <span class="text-[11px] text-muted">{roleOf(n)}</span>
        </span>
        <span class="w-2 text-self">{changed && '●'}</span>
        <span class="flex w-14 gap-1.5">
        <Btn title="play it" onClick={() => void sfx.resume().then(() => sfx.preview(n, !asOpponent))}>
          ▶
        </Btn>
        {p.scene && (
          <Btn title="play it in the scene" onClick={p.scene}>
            ⟳
          </Btn>
        )}
        </span>
        <span class="w-24">
        {cands.size > 0 && (
          <select class={cn(SEL, 'max-w-24')} value={variant ?? ''} onChange={(e) => p.pick(n, e.currentTarget.value || null)}>
            <option value="">Shipped</option>
            {[...cands].map(([url, label]) => (
              <option key={url} value={url}>
                {label}
              </option>
            ))}
          </select>
        )}
        </span>
        <input
          type="range"
          class="w-24 accent-self"
          aria-label={`${n} volume`}
          min={-40}
          max={6}
          step={0.5}
          value={db}
          onInput={(e) => (tuneSet(gainPath(n), linOf(Number(e.currentTarget.value))), p.onChange())}
        />
        <span class={cn('w-11 text-right', gain(n) !== tuneDef(gainPath(n)) ? 'text-self' : 'text-muted')} title={`SAMPLE_GAIN ${gain(n)}`}>
          {fmtDb(db)}
        </span>
        <span class="w-[5.5rem]">
        {typeof opp === 'number' && (
          <label class="flex items-center gap-0.5 text-muted" title="OTHERS_GAIN: an opponent's is this much quieter">
            opp ×
            <input
              type="number"
              class={cn('w-12 border border-edge bg-sunk px-1', opp !== tuneDef(oppPath(n)) ? 'text-self' : 'text-fg')}
              min={0}
              max={1}
              step={0.05}
              value={opp}
              onInput={(e) => e.currentTarget.value !== '' && (tuneSet(oppPath(n), Number(e.currentTarget.value)), p.onChange())}
            />
          </label>
        )}
        </span>
        {level !== null && (
          <>
            <span class="relative h-3 min-w-16 flex-1 border border-edge bg-sunk">
              <i
                class={cn('absolute inset-y-0 left-0', out ? 'bg-[#ff8a5c]' : 'bg-[#4f8fd6]')}
                style={{ width: `${Math.max(0, Math.min(100, ((level - BAR_MIN) / -BAR_MIN) * 100))}%` }}
              />
              <i
                class="absolute -inset-y-0.5 border-x border-dashed border-[#58c98b] opacity-70"
                style={{ left: `${((TARGET_LOW_DB - BAR_MIN) / -BAR_MIN) * 100}%`, width: `${((TARGET_HIGH_DB - TARGET_LOW_DB) / -BAR_MIN) * 100}%` }}
              />
            </span>
            <span class={cn('w-11 text-right', out ? 'text-[#ff8a5c]' : 'text-muted')}>{level.toFixed(1)}</span>
          </>
        )}
        {level === null && <span class="flex-1" />}
        <span class="w-7">
          {changed && (
            <Btn title="back to the source" onClick={() => p.reset(n)}>
              ↺
            </Btn>
          )}
        </span>
    </div>
  );
}
