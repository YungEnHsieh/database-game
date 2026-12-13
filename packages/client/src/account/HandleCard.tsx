import { cn } from 'cn';
import { useEffect, useRef, useState } from 'preact/hooks';
import { HANDLE_MAX, handleFromName, validateHandle } from '@typewizard/shared';
import { api } from '../auth.js';
import { useT, type Dict } from '../i18n/index.js';
import { useStore } from '../ui/store.js';
import type { Account } from './model.js';

/** A refusal reason worded (validateHandle / the server's reason; `fallback` for anything else). */
const reasonText = (t: Dict, reason: string | null | undefined, fallback: (t: Dict) => string): string =>
  reason && Object.hasOwn(t.handle.reason, reason) ? t.handle.reason[reason as keyof Dict['handle']['reason']] : fallback(t);


/** v2.33: the line under the field, worded at render time (it follows a language switch). */
type Check = { text: (t: Dict) => string; cls: '' | 'ok' | 'bad' };
const NONE = (): string => '';

/** Pick / change the handle (spec v2.15 §7.2). Open while the account store's `card` is set. */
export function HandleCard({ account }: { account: Account }) {
  const { card, me } = useStore(account.state);
  const [value, setValueState] = useState('');
  /** The field's current text, synchronously (the async check compares against it). */
  const valueRef = useRef('');
  const setValue = (v: string) => {
    valueRef.current = v;
    setValueState(v);
  };
  const t = useT();
  const [check, setCheck] = useState<Check>({ text: NONE, cls: '' });
  const [canSubmit, setCanSubmit] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  const u = me?.user;

  const runCheck = async (h: string, clearIfTaken: boolean): Promise<void> => {
    const bad = validateHandle(h);
    if (bad) {
      setCheck({ text: (t) => reasonText(t, bad, NONE), cls: 'bad' });
      return;
    }
    const n = ++seq.current;
    const r = await api.available(h);
    if (n !== seq.current || valueRef.current.trim() !== h) return;
    if (!r.ok) return setCheck({ text: (t) => t.handle.reason.network, cls: 'bad' });
    if (!r.data.ok) {
      if (clearIfTaken && r.data.reason === 'taken') {
        setValue('');
        setCheck({ text: NONE, cls: '' });
        return;
      }
      const reason = r.data.reason;
      return setCheck({ text: (t) => reasonText(t, reason, (t) => t.handle.unusable), cls: 'bad' });
    }
    const same = u?.handle === h;
    setCheck(same ? { text: (t) => t.handle.same, cls: '' } : { text: (t) => t.handle.ok, cls: 'ok' });
    setCanSubmit(!same);
  };

  // Opened: start from the current handle, or one derived from the linked accounts' names.
  useEffect(() => {
    if (!card || !u || !me) return;
    const initial = u.handle ?? me.identities.map((i) => handleFromName(i.displayName)).find((h) => h) ?? '';
    setValue(initial);
    setCheck({ text: NONE, cls: '' });
    setCanSubmit(false);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    // A taken default is cleared rather than offered.
    if (initial) void runCheck(initial, !u.handle);
  }, [card]);

  if (!card || !u) return null;

  const onInput = (v: string) => {
    setValue(v);
    if (timer.current) clearTimeout(timer.current);
    setCanSubmit(false);
    const h = v.trim();
    const bad = h ? validateHandle(h) : 'length';
    if (bad) {
      setCheck(h ? { text: (t) => reasonText(t, bad, NONE), cls: 'bad' } : { text: NONE, cls: '' });
      return;
    }
    setCheck({ text: (t) => t.handle.checking, cls: '' });
    timer.current = setTimeout(() => void runCheck(h, false), 300);
  };

  const submit = async () => {
    if (!canSubmit) return;
    setCanSubmit(false);
    const reason = await account.setHandle(value.trim());
    if (reason) setCheck({ text: (t) => reasonText(t, reason, (t) => t.handle.setFailed), cls: 'bad' });
  };

  return (
    <div id="handleCard" class="theme-paper absolute inset-0 z-[15] flex items-center justify-center bg-[rgb(3_9_18/0.55)] p-4">
      <div class="panel w-[min(400px,100%)]">
        {/* docs/SPEC-shop-wizard-redo.md §3: a named account may only change the case (the server says `closed` to anything else) */}
        <h2 id="handleTitle" class="mt-0 mb-1.5 text-center font-title text-[26px] font-bold">{u.handle ? t.account.rename : t.handle.pick}</h2>
        <p class="mt-0 mb-3.5 text-[13px] text-muted">{t.handle.rules}</p>
        <input
          id="handleInput"
          class="w-full rounded-xs border-2 border-edge bg-field px-3.5 py-[11px] text-center font-game text-[20px] font-medium text-fg outline-none focus:border-self"
          ref={input}
          maxLength={HANDLE_MAX}
          autoComplete="off"
          spellcheck={false}
          value={value}
          onInput={(e) => onInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit();
            if (e.key === 'Escape' && !card.required) account.closeCard();
            // Keep the keys away from the game's global typing input.
            e.stopPropagation();
          }}
        />
        <p id="handleCheck" class={cn('my-2 min-h-[18px] text-sm', check.cls === 'ok' ? 'text-self' : check.cls === 'bad' ? 'text-enemy' : 'text-muted')}>
          {check.text(t) || ' '}
        </p>
        <div class="flex gap-2.5">
          <button id="handleCancel" type="button" class="btn-paint btn-paint-room w-full" hidden={card.required} onClick={() => account.closeCard()}>
            {t.common.cancel}
          </button>
          <button id="handleOk" type="button" class="btn-gold2 w-full" disabled={!canSubmit} onClick={() => void submit()}>
            {t.common.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
