import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { MUSIC_GAIN } from '../audio/music.js';
import { OTHERS_GAIN, SAMPLE_GAIN, SFX_NAMES } from '../audio/sfx.js';
import { ARCANE_FX } from '../scene/arcaneFx.js';
import { FIRE_FX } from '../scene/fireFx.js';
import { FROST_FX } from '../scene/frostFx.js';
import { THUNDER_FX } from '../scene/thunderFx.js';
import { TRAIL_FX } from '../scene/trailFx.js';
import { VINE_FX } from '../scene/vineFx.js';

/**
 * /demo's tuner (docs/SPEC-demo-workbench.md §1.5): every number in these tables can be changed
 * live — the objects themselves are written (`as const` is types only). Changed leaves are kept in localStorage as
 * `{ "THUNDER_FX.ult.phases.lock": 500, … }`, put back when /demo opens, and the source values come back when it closes.
 */
export const TABLES = { ARCANE_FX, FIRE_FX, FROST_FX, THUNDER_FX, VINE_FX, TRAIL_FX, SAMPLE_GAIN, OTHERS_GAIN, MUSIC_GAIN } as Record<string, object>;
const KEY = 'tw.demo.tune';
/**
 * Leaves copied once when the scene is built (a pool's size, an island's patches, the foe vines' recolour): changing them
 * shows only after a reload of /demo (or, for the island ones, leaving and coming back).
 */
const RELOAD = ['THUNDER_FX.pool', 'THUNDER_FX.dustPool', 'VINE_FX.drain.steps', 'VINE_FX.foe.', 'FIRE_FX.burn.patches.', 'FIRE_FX.burn.stagger', 'FROST_FX.freeze.width', 'FROST_FX.freeze.crystals.'];
const needsReload = (p: string) => RELOAD.some((r) => (r.endsWith('.') ? p.startsWith(r) : p === r));

type Value = number | string;
type Leaf = { holder: Record<string, Value>; key: string; def: Value };
/** Every number / string leaf by its path, with its source value. */
const LEAVES = new Map<string, Leaf>();
function walk(o: object, path: string): void {
  for (const [k, v] of Object.entries(o)) {
    const p = `${path}.${k}`;
    if (typeof v === 'number' || typeof v === 'string') LEAVES.set(p, { holder: o as Record<string, Value>, key: k, def: v });
    else if (v && typeof v === 'object') walk(v, p);
  }
}
for (const [name, obj] of Object.entries(TABLES)) walk(obj, name);
// docs/SPEC-demo-sound-mixer.md §1.3: every sound has a volume, missing ones at the value they play at (0.4).
for (const n of SFX_NAMES)
  if (!LEAVES.has(`SAMPLE_GAIN.${n}`)) LEAVES.set(`SAMPLE_GAIN.${n}`, { holder: SAMPLE_GAIN as Record<string, Value>, key: n, def: (SAMPLE_GAIN[n] = 0.4) });

export const tuneGet = (path: string): Value | undefined => {
  const l = LEAVES.get(path);
  return l && l.holder[l.key];
};
/** The source value. */
export const tuneDef = (path: string): Value | undefined => LEAVES.get(path)?.def;

/** The changed leaves (what is stored, and what Copy diff gives). */
export function tuneDiff(): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const [p, l] of LEAVES) if (l.holder[l.key] !== l.def) out[p] = l.holder[l.key]!;
  return out;
}

export function tuneSet(path: string, v: Value): void {
  const l = LEAVES.get(path);
  if (!l || typeof v !== typeof l.def || (typeof v === 'number' && !Number.isFinite(v))) return;
  l.holder[l.key] = v;
  try {
    const d = tuneDiff();
    if (Object.keys(d).length) localStorage.setItem(KEY, JSON.stringify(d));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: live only */
  }
}

/** Put the stored changes back (entering /demo). */
export function tuneApply(): void {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    for (const [p, v] of Object.entries(o)) {
      const l = LEAVES.get(p);
      if (l && typeof v === typeof l.def && (typeof v !== 'number' || Number.isFinite(v))) l.holder[l.key] = v as Value;
    }
  } catch {
    /* nothing stored */
  }
}

/** The stored changes whose path starts with one of `prefixes` (the stored JSON), and dropping them from storage. */
export function tuneStored(prefixes: string[], drop = false): Record<string, unknown> {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    const hit = Object.fromEntries(Object.entries(o).filter(([p]) => prefixes.some((x) => p.startsWith(x))));
    if (drop) {
      for (const p of Object.keys(hit)) delete o[p];
      if (Object.keys(o).length) localStorage.setItem(KEY, JSON.stringify(o));
      else localStorage.removeItem(KEY);
    }
    return hit;
  } catch {
    return {};
  }
}

/** Put entries taken by tuneStored(…, true) back into storage (a failed save). */
export function tuneStoredPut(entries: Record<string, unknown>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as object), ...entries }));
  } catch {
    /* ignore */
  }
}

/** The source values again; `forget` also drops what is stored (Reset all). */
/** The source values again; `keep`: path prefixes left as they are (the mixer's tables, when /demo closes). */
export function tuneRestore(forget = false, keep: readonly string[] = []): void {
  for (const [p, l] of LEAVES) if (!keep.some((k) => p.startsWith(k))) l.holder[l.key] = l.def;
  if (forget)
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
}

// A direct load of /demo: the stored values go in before the Pixi scene is built (this module loads with the app).
if ((import.meta.env.DEV || import.meta.env.VITE_DEMO === '1') && typeof location !== 'undefined' && location.pathname === '/demo') tuneApply();

const BTN = 'cursor-pointer border-2 border-edge bg-[#0f2038] px-[7px] py-[3px] font-game text-[12px] text-fg hover:border-edge-hi';
/** A panel button that never takes the focus: Space / Enter always type into the game. */
export function Btn({ on, id, title, onClick, children }: { on?: boolean; id?: string; title?: string; onClick: () => void; children: ComponentChildren }) {
  return (
    <button type="button" id={id} title={title} class={cn(BTN, on && 'border-self text-self')} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {children}
    </button>
  );
}

const hex = (n: number) => `#${(n >>> 0).toString(16).padStart(6, '0').slice(-6)}`;

/** One number: a colour picker (a `color` / `tint` integer), else a slider and a box; ↺ puts the source value back. */
export function TuneLeaf({ path, label, onChange }: { path: string; label?: string; onChange: () => void }) {
  const l = LEAVES.get(path);
  if (!l || typeof l.def !== 'number') return null;
  const def = l.def;
  const v = l.holder[l.key] as number;
  const set = (x: number) => {
    tuneSet(path, x);
    onChange();
  };
  const isColor = /color|tint/i.test(path) && Number.isInteger(def) && def > 1;
  const a = Math.abs(def);
  const [min, max] = def < 0 ? [-2 * a, 2 * a] : [0, Math.max(1, 2 * a)];
  const step = Number.isInteger(def) ? 1 : 0.01;
  return (
    <div class="flex items-center gap-1">
      <span class={cn('w-24 flex-none truncate', v !== def ? 'text-self' : 'text-muted')} title={path}>
        {label ?? l.key}
        {needsReload(path) && ' (reload)'}
      </span>
      {isColor ? (
        <input type="color" class="h-5 w-10 cursor-pointer" value={hex(v)} onInput={(e) => set(parseInt(e.currentTarget.value.slice(1), 16))} />
      ) : (
        <>
          <input type="range" class="w-20 min-w-0 flex-1 accent-self" min={min} max={max} step={step} value={v} onInput={(e) => set(Number(e.currentTarget.value))} />
          <input type="number" class="w-16 border border-edge bg-sunk px-1 text-fg" step={step} value={v} onInput={(e) => e.currentTarget.value !== '' && set(Number(e.currentTarget.value))} />
        </>
      )}
      {v !== def && (
        <Btn title={`back to ${def}`} onClick={() => set(def)}>
          ↺
        </Btn>
      )}
    </div>
  );
}

/** An object's numbers, its nested objects folded (`<details>`). */
function Node({ obj, path, onChange }: { obj: object; path: string; onChange: () => void }) {
  return (
    <div class="flex flex-col gap-0.5 pl-2">
      {Object.entries(obj).map(([k, v]) => {
        const p = `${path}.${k}`;
        if (typeof v === 'number') return <TuneLeaf key={p} path={p} onChange={onChange} />;
        if (!v || typeof v !== 'object' || ![...LEAVES.keys()].some((x) => x.startsWith(`${p}.`) && typeof LEAVES.get(x)!.def === 'number')) return null;
        return (
          <details key={p}>
            <summary class={cn('cursor-pointer', Object.keys(tuneDiff()).some((x) => x.startsWith(`${p}.`)) ? 'text-self' : 'text-muted')}>{k}</summary>
            <Node obj={v} path={p} onChange={onChange} />
          </details>
        );
      })}
    </div>
  );
}

/** Whole tables, each open at its first level. */
export function Tuner({ names, onChange }: { names: string[]; onChange: () => void }) {
  return (
    <>
      {names.map((name) => (
        <details key={name} open>
          <summary class="cursor-pointer font-bold text-fg">{name}</summary>
          <Node obj={TABLES[name]!} path={name} onChange={onChange} />
        </details>
      ))}
    </>
  );
}

/** Copy diff (the changed leaves as JSON, to paste back into the source) and Reset all. */
export function TuneBar({ onChange }: { onChange: () => void }) {
  const n = Object.keys(tuneDiff()).length;
  return (
    <div class="flex flex-wrap items-center gap-1.5">
      <span class="text-muted">{n} changed</span>
      <Btn
        onClick={() => {
          const text = JSON.stringify(tuneDiff(), null, 2);
          // No clipboard (not a secure context): a box to copy it from.
          if (navigator.clipboard) void navigator.clipboard.writeText(text).catch(() => window.prompt('Copy diff', text));
          else window.prompt('Copy diff', text);
        }}
      >
        Copy diff
      </Btn>
      <Btn
        onClick={() => {
          tuneRestore(true);
          onChange();
        }}
      >
        Reset all
      </Btn>
    </div>
  );
}
