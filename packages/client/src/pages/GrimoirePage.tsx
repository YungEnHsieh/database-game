import { useEffect, useRef, useState } from 'preact/hooks';
import { Redirect } from 'wouter-preact';
import type { GrimoireBook } from '@typewizard/shared';
import { api } from '../auth.js';
import { BookSpread } from '../components/Grimoire.js';
import { bookKey, firstLetter, letterPage, newlyFull, type BookView } from '../dungeon/grimoire.js';
import { useT } from '../i18n/index.js';
import { cached, remember } from '../pageCache.js';
import { useServices } from '../services.js';

/**
 * docs/SPEC-pve-grimoire.md §4 書, docs/SPEC-pve-run-polish.md §4: the account's grimoire, a layer over the chapter map
 * (pages/ChapterPage.tsx ChapterMapPage renders it while the address is `/grimoire`; the map stays behind it, moving) —
 * a translucent dark layer, the book's spread (components/Grimoire.tsx BookSpread) in the middle, from
 * `GET /api/me/grimoire`, read each time it opens (the last one read shows meanwhile, pageCache). A letter key turns to
 * that letter, ← → turn its pages. `onClose` closes it: a click anywhere but on the book, the book's ✕ (Esc is the map's:
 * it calls the same). A 404 from the book goes back to the lobby. Phone: the book as wide as the column, scrolling under
 * a strip of the map left showing at the top (a tap there closes it).
 *
 * docs/SPEC-pve-open-entry-art.md §3: the layer darkens while the book grows into place (reduced motion: neither); the
 * words that became full since the book was last read this session (the cached book against the one just read — a run's
 * award only carries how many) are handed to the spread, whose seals flash once.
 */
export function GrimoireOverlay({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { account } = useServices();
  const uid = account?.me?.user.id;
  const [book, setBook] = useState<GrimoireBook | 'error' | 'none' | null>(() => cached<GrimoireBook>(uid, 'grimoire'));
  const [view, setView] = useState<BookView | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [fresh, setFresh] = useState<ReadonlySet<string>>();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!account) return;
    let live = true;
    void account.ready.then(async () => {
      if (!live || !account.me) return;
      const r = await api.grimoire();
      if (r.ok) {
        const filled = newlyFull(cached<GrimoireBook>(account.me?.user.id, 'grimoire'), r.data);
        if (live && filled.size) setFresh(filled);
        remember(account.me?.user.id, 'grimoire', r.data);
      }
      if (live) setBook(r.ok ? r.data : r.status === 404 ? 'none' : 'error');
    });
    return () => {
      live = false;
    };
  }, [attempt]);

  // the keyboard is the book's while it is open (the map behind is inert; the map gives its 魔導書 key the focus back)
  useEffect(() => root.current?.focus({ preventScroll: true }), []);

  const loaded = typeof book === 'object' && book !== null ? book : null;
  // the letter shown: the one picked while the book still has it, else the first with a word held (§4)
  const shown: BookView | null = loaded
    ? view && (loaded.totals[view.letter] ?? 0) > 0
      ? { letter: view.letter, page: letterPage(loaded, view).page }
      : { letter: firstLetter(loaded) ?? 'a', page: 0 }
    : null;
  const keys = useRef({ loaded, shown });
  keys.current = { loaded, shown };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { loaded: b, shown: v } = keys.current;
      if (!b || !v || document.querySelector('#rewardOverlay')) return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return;
      const next = bookKey(b, v, e.key, { ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey });
      if (!next) return;
      e.preventDefault();
      setView(next);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  if (book === 'none') return <Redirect to="/" replace />;
  return (
    <div
      ref={root}
      id="grimoire"
      role="dialog"
      aria-modal="true"
      aria-label={t.grimoire.name}
      tabIndex={-1}
      class="absolute inset-0 z-20 flex items-center motion-safe:animate-[fontsIn_250ms_ease-out] justify-center bg-[rgb(3_9_18/0.55)] py-4 font-game text-fg outline-none phone:items-start phone:pt-16 phone:pb-0"
      // a click on the dark layer (anywhere but the book, or the line that stands for it) closes; nothing inside does
      onClick={(e) => {
        if (!(e.target as Element).closest('#grimoireBook, #grimoireError')) onClose();
      }}
    >
      {book === null ? (
        <div class="min-h-[160px]" aria-busy="true" />
      ) : book === 'error' ? (
        <p id="grimoireError" class="m-0 flex items-center gap-3 text-[15px] text-muted text-shadow-[1px_1px_0_#02070f]">
          {t.common.loadFailed}
          <button
            id="grimoireRetry"
            type="button"
            class="btn-plain"
            onClick={() => {
              setBook(null);
              setAttempt((n) => n + 1);
            }}
          >
            {t.grimoire.retry}
          </button>
        </p>
      ) : (
        <div class="flex max-h-full min-h-0 w-full justify-center phone:overflow-y-auto phone:overscroll-contain">
          <BookSpread
            book={book}
            view={shown!}
            t={t}
            onPick={(letter) => setView({ letter, page: 0 })}
            onFlip={(step) => setView({ letter: shown!.letter, page: shown!.page + step })}
            onClose={onClose}
            fresh={fresh}
          />
        </div>
      )}
    </div>
  );
}
