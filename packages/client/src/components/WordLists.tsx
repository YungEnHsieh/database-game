import { cn } from 'cn';
import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import { WORD_LIST_CODE_LEN, WORD_LIST_NAME_MAX, WORD_LISTS_MAX, parseWordList, type SavedWordList, type WordListsBody } from '@typewizard/shared';
import { NO_ACCOUNT } from '../account/model.js';
import { SignInHint } from '../account/SignInHint.js';
import { api, type ApiResult } from '../auth.js';
import { useT, type Dict } from '../i18n/index.js';
import { useServices } from '../services.js';
import { useStore } from '../ui/store.js';
import { Frame } from './Frame.js';

/**
 * docs/SPEC-word-lists.md §1.5: the host's saved word lists around the room's custom word list — a drop-down of the
 * account's lists with save / save as, small icon buttons for the picked one (rename, delete, share code), and a share
 * code to import below the text box. Picking a list only fills the text box: the room still gets a plain custom list.
 */

/** docs/SPEC-mobile-playable.md §1.7: on a phone every control is a thumb's height, the fields' text 16 px (iOS zooms the page
 *  into a smaller field). */
const FIELD = 'h-8 rounded-xs border-2 border-edge bg-field px-1.5 text-sm text-fg outline-none focus:border-gold disabled:opacity-60 phone:h-11 phone:text-base';
const SMALL_BTN = 'btn-plain flex-none px-3 py-0';
const ICON_BTN =
  'tap-frame flex size-8 flex-none items-center justify-center rounded-xs border-2 border-edge bg-panel-solid p-0 text-muted shadow-plain enabled:hover:text-fg phone:size-11';

const Icon = ({ d }: { d: string }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const PENCIL = 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4';
const TRASH = 'M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5';
const SHARE = 'M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.6 10.6l6.8-3.6M8.6 13.4l6.8 3.6';
const COPY = 'M9 9h11v11H9zM5 15H4V4h11v1';

const joined = (words: string[]) => words.join(' ');

function errorText(t: Dict, r: ApiResult<unknown> & { ok: false }): string {
  const e = t.wordLists.error;
  if (r.error === 'word_lists_full') return e.word_lists_full(WORD_LISTS_MAX);
  if (r.error === 'not_found' || r.error === 'rate_limited' || r.error === 'invalid' || r.error === 'guest') return e[r.error];
  return e.failed;
}

/** The host's list tools around `children` (the text box); anyone else, or a server without accounts, gets the text box alone. */
export function SavedWordLists({ host, text, onFill, children }: { host: boolean; text: string; onFill: (text: string) => void; children: ComponentChildren }) {
  const { account } = useServices();
  const { enabled, me } = useStore(account?.state ?? NO_ACCOUNT);
  const t = useT();
  if (!host || !enabled) return <>{children}</>;
  if (me?.user.kind !== 'full') {
    return (
      <div class="flex flex-col gap-1.5 self-stretch">
        {children}
        {/* docs/SPEC-embed-crazygames.md §1.4: SignInHint without buttons (as before); the text box above stays */}
        <SignInHint text={t.wordLists.guestHint} textId="wordListsGuest" textClass="m-0 text-[13px] text-muted" buttons={false} />
      </div>
    );
  }
  return (
    <Tools text={text} onFill={onFill}>
      {children}
    </Tools>
  );
}

type Dialog = { kind: 'new' | 'rename'; name: string } | { kind: 'delete' } | null;

function Tools({ text, onFill, children }: { text: string; onFill: (text: string) => void; children: ComponentChildren }) {
  const t = useT();
  const [lists, setLists] = useState<SavedWordList[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ at: 'top' | 'import'; text: string } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [code, setCode] = useState('');
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const words = parseWordList(text, 'duel').words;
  const cur = lists.find((l) => l.id === sel) ?? null;
  const dirty = !!cur && joined(cur.words) !== joined(words);

  useEffect(() => {
    let live = true;
    void api.wordLists().then((r) => {
      if (!live || !r.ok) return;
      setLists(r.data.lists);
      // The text box already holds one of them (back in the room): show it picked.
      const same = r.data.lists.find((l) => joined(l.words) === joined(parseWordList(text, 'duel').words));
      if (same) setSel(same.id);
    });
    return () => {
      live = false;
      if (flashTimer.current) clearTimeout(flashTimer.current);
    };
  }, []);

  const say = (s: string) => {
    setFlash(s);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), 2000);
  };

  /** One request; its answer replaces the lists (null: failed, the error shown at `at`). */
  const run = async (at: 'top' | 'import', req: Promise<ApiResult<WordListsBody>>): Promise<SavedWordList[] | null> => {
    setBusy(true);
    setErr(null);
    const r = await req;
    setBusy(false);
    if (!r.ok) {
      setErr({ at, text: errorText(t, r) });
      return null;
    }
    setLists(r.data.lists);
    return r.data.lists;
  };
  /** The list a create / import just added (the highest id), picked. */
  const pickNewest = (ls: SavedWordList[] | null): SavedWordList | null => {
    const added = ls?.reduce<SavedWordList | null>((a, l) => (!a || l.id > a.id ? l : a), null) ?? null;
    if (added) setSel(added.id);
    return added;
  };

  const pick = (v: string) => {
    setErr(null);
    const l = lists.find((x) => String(x.id) === v);
    setSel(l ? l.id : null);
    if (l) onFill(joined(l.words));
  };

  const askName = (kind: 'new' | 'rename') => {
    if (kind === 'new' && !words.length) return setErr({ at: 'top', text: t.wordLists.nothingToSave });
    setDialog({ kind, name: cur?.name ?? '' });
  };

  const save = async () => {
    if (!cur) return askName('new');
    if (!words.length) return setErr({ at: 'top', text: t.wordLists.nothingToSave });
    if (await run('top', api.editWordList(cur.id, { text: joined(words) }))) say(t.wordLists.saved);
  };

  const submitName = async (name: string) => {
    if (!dialog || dialog.kind === 'delete') return;
    const ok = dialog.kind === 'new' ? pickNewest(await run('top', api.addWordList(name, joined(words)))) : cur && (await run('top', api.editWordList(cur.id, { name })));
    setDialog(null);
    if (ok && dialog.kind === 'new') say(t.wordLists.saved);
  };

  const remove = async () => {
    setDialog(null);
    if (cur && (await run('top', api.deleteWordList(cur.id)))) setSel(null);
  };

  const importCode = async () => {
    const added = pickNewest(await run('import', api.importWordList(code)));
    if (added) {
      setCode('');
      onFill(joined(added.words));
    }
  };

  const copy = async () => {
    if (!cur?.shareCode) return;
    try {
      await navigator.clipboard.writeText(cur.shareCode);
      say(t.wordLists.copied);
    } catch {
      /* no clipboard permission: the code is on screen */
    }
  };

  const errLine = (at: 'top' | 'import') =>
    err?.at === at ? (
      <p class="m-0 text-[13px] text-enemy" role="alert">
        {err.text}
      </p>
    ) : null;
  const codeOk = code.trim().length === WORD_LIST_CODE_LEN;

  return (
    <div id="wordLists" class="flex flex-col gap-2 self-stretch">
      <div class="flex items-center gap-2">
        <select id="wordListPick" class={cn(FIELD, 'min-w-0 flex-1')} aria-label={t.wordLists.mine} value={cur ? String(cur.id) : ''} disabled={busy || !lists.length} onChange={(e) => pick(e.currentTarget.value)}>
          <option value="">{lists.length ? t.wordLists.pick : t.wordLists.noneYet}</option>
          {lists.map((l) => (
            <option key={l.id} value={String(l.id)}>
              {t.wordLists.option(l.name, l.words.length)}
            </option>
          ))}
        </select>
        <button id="wordListSave" type="button" class={SMALL_BTN} disabled={busy || (!!cur && !dirty)} onClick={() => void save()}>
          {t.wordLists.save}
        </button>
        {cur ? (
          <button id="wordListSaveAs" type="button" class={SMALL_BTN} disabled={busy} onClick={() => askName('new')}>
            {t.wordLists.saveAs}
          </button>
        ) : null}
      </div>
      {cur ? (
        <div class="flex min-h-8 items-center gap-1.5 phone:flex-wrap phone:gap-y-2">
          <button id="wordListRename" type="button" class={ICON_BTN} title={t.wordLists.rename} aria-label={t.wordLists.rename} disabled={busy} onClick={() => askName('rename')}>
            <Icon d={PENCIL} />
          </button>
          <button id="wordListDelete" type="button" class={cn(ICON_BTN, 'enabled:hover:border-enemy enabled:hover:text-enemy')} title={t.wordLists.delete} aria-label={t.wordLists.delete} disabled={busy} onClick={() => setDialog({ kind: 'delete' })}>
            <Icon d={TRASH} />
          </button>
          <button
            id="wordListShare"
            type="button"
            class={cn(ICON_BTN, cur.shareCode && 'border-gold text-gold')}
            title={cur.shareCode ? t.wordLists.stopShare : t.wordLists.share}
            aria-label={t.wordLists.share}
            aria-pressed={!!cur.shareCode}
            disabled={busy}
            onClick={() => void run('top', api.shareWordList(cur.id, !cur.shareCode))}
          >
            <Icon d={SHARE} />
          </button>
          {cur.shareCode ? (
            <span class="ml-1.5 flex min-w-0 items-center gap-1.5 phone:ml-0.5" title={t.wordLists.shareHint}>
              <span class="text-[13px] text-muted">{t.wordLists.shareCode}</span>
              <b id="wordListCode" class="rounded-xs border-2 border-dashed border-edge bg-field px-2 py-px font-game text-[15px] tracking-[0.18em] text-gold select-all">
                {cur.shareCode}
              </b>
              <button id="wordListCopy" type="button" class={cn(ICON_BTN, 'size-7 phone:size-11')} title={t.wordLists.copy} aria-label={t.wordLists.copy} onClick={() => void copy()}>
                <Icon d={COPY} />
              </button>
            </span>
          ) : null}
          {flash ? <span class="ml-auto text-[13px] text-self">{flash}</span> : null}
        </div>
      ) : flash ? (
        <span class="text-[13px] text-self">{flash}</span>
      ) : null}
      {errLine('top')}
      {children}
      <form
        class="mt-1 flex items-center gap-2 border-0 border-t-2 border-dashed border-rule pt-2.5 phone:flex-wrap"
        onSubmit={(e) => {
          e.preventDefault();
          if (codeOk && !busy) void importCode();
        }}
      >
        <label for="wordListImport" class="flex-none text-[13px] font-semibold tracking-[1px] text-muted phone:basis-full">
          {t.wordLists.importLabel}
        </label>
        <input
          id="wordListImport"
          class={cn(FIELD, 'w-[8.5em] px-2 font-game tracking-[0.12em] uppercase placeholder:tracking-normal placeholder:normal-case phone:min-w-0 phone:flex-1')}
          maxLength={WORD_LIST_CODE_LEN + 4}
          autoComplete="off"
          spellcheck={false}
          aria-label={t.wordLists.importLabel}
          value={code}
          onInput={(e) => setCode(e.currentTarget.value)}
        />
        <button id="wordListImportBtn" type="submit" class={SMALL_BTN} disabled={busy || !codeOk}>
          {t.wordLists.import}
        </button>
      </form>
      {errLine('import')}
      {dialog ? (
        dialog.kind === 'delete' ? (
          <WordListDialog id="wordListDeleteDialog" title={t.wordLists.deleteTitle} confirm={t.wordLists.delete} danger onCancel={() => setDialog(null)} onConfirm={() => void remove()}>
            <p class="m-0 py-3 text-center text-[16px] leading-relaxed">{t.wordLists.deleteBody(cur?.name ?? '')}</p>
          </WordListDialog>
        ) : (
          <NameDialog title={dialog.kind === 'new' ? t.wordLists.newTitle : t.wordLists.renameTitle} initial={dialog.name} onCancel={() => setDialog(null)} onSubmit={(n) => void submitName(n)} />
        )
      ) : null}
    </div>
  );
}

/**
 * The dialog-size Frame over the whole room page (rendered next to the page's own Frame, not inside its panel): Esc or a
 * click outside cancels (and never reaches the page's Esc = leave).
 */
function WordListDialog({
  id,
  title,
  confirm,
  danger = false,
  disabled = false,
  onCancel,
  onConfirm,
  children,
}: {
  id: string;
  title: string;
  confirm: string;
  danger?: boolean;
  disabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  children: ComponentChildren;
}) {
  const t = useT();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return createPortal(
    <Frame
      id={id}
      paper
      onBackdrop={onCancel}
      pageClass="z-30 bg-[rgb(3_9_18/0.55)]"
      head={<h2 class="frame-title text-[28px]">{title}</h2>}
      foot={
        <div class="flex items-center justify-center gap-4">
          <button type="button" class="btn-paint btn-paint-room min-w-[120px]" onClick={onCancel}>
            {t.common.cancel}
          </button>
          <button type="button" class={cn('btn-paint btn-paint-room min-w-[120px]', danger && 'text-[#9b2335]')} disabled={disabled} onClick={onConfirm}>
            {confirm}
          </button>
        </div>
      }
    >
      {children}
    </Frame>,
    document.getElementById('room')?.parentElement ?? document.body,
  );
}

function NameDialog({ title, initial, onCancel, onSubmit }: { title: string; initial: string; onCancel: () => void; onSubmit: (name: string) => void }) {
  const t = useT();
  const [name, setName] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const ok = name.trim().length > 0;
  return (
    <WordListDialog id="wordListNameDialog" title={title} confirm={t.wordLists.save} disabled={!ok} onCancel={onCancel} onConfirm={() => ok && onSubmit(name.trim())}>
      <form
        class="flex items-center gap-3 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onSubmit(name.trim());
        }}
      >
        <label for="wordListName" class="flex-none text-[15px] font-semibold text-muted">
          {t.wordLists.nameLabel}
        </label>
        <input
          id="wordListName"
          ref={input}
          class="min-w-0 flex-1 rounded-xs border-2 border-edge bg-field px-2.5 py-1.5 text-[16px] text-fg outline-none focus:border-gold phone:min-h-11"
          maxLength={WORD_LIST_NAME_MAX}
          autoComplete="off"
          placeholder={t.wordLists.namePlaceholder}
          value={name}
          onInput={(e) => setName(e.currentTarget.value)}
        />
      </form>
    </WordListDialog>
  );
}
