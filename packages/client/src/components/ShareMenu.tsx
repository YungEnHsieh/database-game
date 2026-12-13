import { cn } from 'cn';
import type { JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { useT } from '../i18n/index.js';
import { type ShareItem, type ShareSite, canCopyImage, copyImage, copyToClipboard, downloadBlob } from '../share.js';

/** docs/SPEC-share-menu.md §1.1: how long an item reads 已複製 / 已下載. */
const DONE_MS = 2000;
/** §1.2: the preview's size (the picture is 1200×630). */
const PREVIEW_W = 240;
const PREVIEW_H = 126;
/** Room kept between the menu and the window's edge (screen px). */
const EDGE = 8;

/** docs/SPEC-share-menu.md §1.1: the sites' marks, one colour (currentColor), inline — nothing is loaded from them. */
const SITE_ICON: Readonly<Record<ShareSite, JSX.Element>> = {
  x: (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path fill="currentColor" d="M18.9 1.2h3.7l-8 9.2 9.4 12.4h-7.4l-5.8-7.6-6.6 7.6H.5L9.1 13 0 1.2h7.6l5.2 6.9zm-1.3 19.4h2L6.5 3.2H4.3z" />
    </svg>
  ),
  reddit: (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M16.5 2a1.8 1.8 0 1 1-1.8 2l-2.2-.5-.8 3.8c2.1.1 4 .7 5.3 1.7a2.3 2.3 0 1 1 2.5 3.7v.4c0 3.4-3.6 6.1-8 6.1s-8-2.7-8-6.1v-.4A2.3 2.3 0 1 1 6 9c1.4-1 3.2-1.6 5.3-1.7l1-4.6.2-.2 2.8.6A1.8 1.8 0 0 1 16.5 2zM8.8 12a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zm6.4 0a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zM9 16.1a.5.5 0 0 0-.4.8c.9.8 2.1 1.2 3.4 1.2s2.5-.4 3.4-1.2a.5.5 0 1 0-.7-.7c-.7.6-1.7.9-2.7.9s-2-.3-2.7-.9a.5.5 0 0 0-.3-.1z"
      />
    </svg>
  ),
  bluesky: (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 10.8C10.9 8.7 8 4.7 5.2 2.8 2.6.9 1.6 1.3.9 1.6.1 1.9 0 3.1 0 3.8c0 .7.4 5.6.6 6.5.8 2.7 3.7 3.7 6.4 3.4-3.9.6-7.4 2-2.8 7.1 5 5.2 6.9-1.1 7.8-4.3.9 3.2 2 9.3 7.7 4.3 4.3-4.3 1.2-6.5-2.7-7.1 2.7.3 5.6-.6 6.4-3.4.2-.8.6-5.8.6-6.5 0-.7-.1-1.9-.9-2.2-.7-.3-1.7-.6-4.3 1.2C16 4.7 13.1 8.7 12 10.8z"
      />
    </svg>
  ),
};

/** The copy items' marks: a picture, a link, a code. */
const IMAGE_ICON = (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5" />
    <circle cx="5.5" cy="6" r="1.3" fill="currentColor" />
    <path d="M2.5 12.5 6.5 8.5l2.5 2.5 2-2 2.5 3.5z" fill="currentColor" />
  </svg>
);
const LINK_ICON = (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path d="M6.8 9.2a3 3 0 0 0 4.3 0l2.4-2.4a3 3 0 0 0-4.3-4.3l-1 1M9.2 6.8a3 3 0 0 0-4.3 0L2.5 9.2a3 3 0 0 0 4.3 4.3l1-1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
  </svg>
);
const CODE_ICON = (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path d="M6 2 4.8 14M11.2 2 10 14M2.5 5.5h12M1.5 10.5h12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
  </svg>
);

/** An item's key (its `data-share-item`): image, link, roomLink, roomCode, x, reddit, bluesky. */
const keyOf = (it: ShareItem): string => (it.kind === 'image' ? 'image' : it.kind === 'copy' ? it.what : it.site);

/** The preview's object URL per picture (made once; the pictures are kept anyway, shareImage.ts). */
const previewUrls = new WeakMap<Blob, string>();
function previewUrl(b: Blob): string {
  let u = previewUrls.get(b);
  if (!u) previewUrls.set(b, (u = URL.createObjectURL(b)));
  return u;
}

const ITEM =
  'flex w-full cursor-pointer items-center gap-2.5 rounded-xs border-0 bg-transparent px-2.5 py-2 text-left font-game text-[15px] leading-tight text-fg no-underline outline-none hover:bg-fg/10 focus-visible:bg-fg/12 focus-visible:ring-2 focus-visible:ring-gold phone:min-h-11';

/**
 * docs/SPEC-share-menu.md §1.1, §1.4: a button (`label`) that opens a small menu of `items` beside it: copy the picture (`image`
 * makes it; its preview on top while the menu is open), copy a text, or open a site's post page in a new tab. Esc, a click
 * outside or the button again close it; the arrow keys and Tab move between the items; focus goes back to the button. Opens
 * on the side with room (below, else above; moved in from the window's edges).
 */
export function ShareMenu({ id, label, icon, items, image, class: cls }: { id?: string; label: string; icon?: JSX.Element; items: readonly ShareItem[]; image?: () => Promise<Blob>; class?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ above: boolean; dx: number } | null>(null);
  const [done, setDone] = useState<{ key: string; what: 'copied' | 'downloaded' } | null>(null);
  const [manual, setManual] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  // §1.2: the clipboard took no picture once (refused): from then on the item downloads it
  const [imageDownload, setImageDownload] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  const close = (refocus: boolean) => {
    setOpen(false);
    setPlace(null);
    setManual(null);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!done) return;
    const h = setTimeout(() => setDone(null), DONE_MS);
    return () => clearTimeout(h);
  }, [done]);

  // §1.2: the preview — the picture is drawn when the menu first opens (its files load then, not before)
  useEffect(() => {
    if (!open || !image) return;
    let gone = false;
    image().then(
      (b) => !gone && setPreview(previewUrl(b)),
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [open]);

  // the side with room, measured before the first paint (screen px → the stage's px: the stage may be scaled, ui/fit.ts)
  useLayoutEffect(() => {
    if (!open || place) return;
    const w = wrap.current!.getBoundingClientRect();
    const m = menu.current!.getBoundingClientRect();
    const scale = w.width / (wrap.current!.offsetWidth || 1) || 1;
    const below = window.innerHeight - w.bottom - EDGE;
    const above = w.top - EDGE;
    const left = w.left + w.width / 2 - m.width / 2;
    const fitLeft = Math.min(Math.max(left, EDGE), window.innerWidth - EDGE - m.width);
    setPlace({ above: m.height + 6 > below && above > below, dx: (fitLeft - left) / scale });
  }, [open, place]);

  // focus the first item once it is placed
  useEffect(() => {
    if (open && place) menu.current?.querySelector<HTMLElement>('[data-share-item]')?.focus();
  }, [open, !!place]);

  // a click outside closes it (the button's own click toggles)
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && wrap.current?.contains(e.target)) return;
      close(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  useEffect(() => {
    if (manual === null) return;
    field.current?.focus();
    field.current?.select();
  }, [manual]);

  const onKey = (e: KeyboardEvent) => {
    // the page under it (results: Enter again / Esc lobby; the room: Esc) never sees the menu's keys
    e.stopPropagation();
    const all = [...menu.current!.querySelectorAll<HTMLElement>('[data-share-item], input')];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      all[(n + all.length) % all.length]?.focus();
    };
    if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) go(i + 1);
    else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(all.length - 1);
    else if (e.key === ' ' && e.target instanceof HTMLAnchorElement) {
      e.preventDefault();
      e.target.click();
    }
  };

  const copyText = async (key: string, text: string) => {
    if (await copyToClipboard(text)) {
      setManual(null);
      setDone({ key, what: 'copied' });
    } else setManual(text);
  };

  // §1.2: the picture's promise goes to the clipboard at once (Safari wants `write` during the click)
  const copyPicture = (file: string) => {
    if (!image) return;
    const png = image();
    const download = () =>
      png.then(
        (b) => {
          downloadBlob(b, file);
          setDone({ key: 'image', what: 'downloaded' });
        },
        () => {},
      );
    if (imageDownload || !canCopyImage()) {
      void download();
      return;
    }
    void copyImage(png).then((ok) => {
      if (ok) setDone({ key: 'image', what: 'copied' });
      else {
        setImageDownload(true);
        void download();
      }
    });
  };

  const labelOf = (it: ShareItem): string => {
    const key = keyOf(it);
    if (done?.key === key) return done.what === 'copied' ? t.share.copied : t.share.downloaded;
    switch (it.kind) {
      case 'image':
        return imageDownload || !canCopyImage() ? t.share.downloadImage : t.share.copyImage;
      case 'copy':
        return it.what === 'link' ? t.share.copyLink : it.what === 'roomLink' ? t.room.copyLink : t.room.copyCode;
      case 'site':
        return t.share.sites[it.site];
    }
  };

  return (
    <span ref={wrap} class="relative inline-flex">
      <button
        ref={button}
        id={id}
        type="button"
        class={cn('min-w-[110px]', cls)}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close(true) : setOpen(true))}
      >
        {icon}
        {label}
      </button>
      {open ? (
        <div
          ref={menu}
          role="menu"
          aria-label={t.share.menu}
          data-share-menu
          class={cn(
            'absolute left-1/2 z-30 flex w-max min-w-[200px] flex-col gap-0.5 rounded-xs border-2 border-edge bg-panel-solid p-2 text-left shadow-plain',
            place?.above ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
            !place && 'invisible',
          )}
          style={{ transform: `translateX(calc(-50% + ${place?.dx ?? 0}px))` }}
          onKeyDown={onKey}
        >
          {image ? (
            <div class="mb-1 overflow-hidden rounded-xs border border-edge bg-fg/8" style={{ width: `${PREVIEW_W}px`, height: `${PREVIEW_H}px` }}>
              {preview ? <img data-share-preview src={preview} alt={t.share.preview} width={PREVIEW_W} height={PREVIEW_H} class="block size-full" /> : null}
            </div>
          ) : null}
          {items.map((it) => {
            const key = keyOf(it);
            if (it.kind === 'site')
              return (
                <a key={key} role="menuitem" data-share-item={key} href={it.href} target="_blank" rel="noopener noreferrer" class={ITEM} onClick={() => setTimeout(() => close(true))}>
                  {SITE_ICON[it.site]}
                  {labelOf(it)}
                </a>
              );
            return (
              <button
                key={key}
                type="button"
                role="menuitem"
                data-share-item={key}
                class={cn(ITEM, done?.key === key && 'text-gold')}
                onClick={() => (it.kind === 'image' ? copyPicture(it.file) : void copyText(key, it.text))}
              >
                {it.kind === 'image' ? IMAGE_ICON : it.what === 'roomCode' ? CODE_ICON : LINK_ICON}
                {labelOf(it)}
              </button>
            );
          })}
          {manual !== null ? (
            <span data-share-manual class="mt-1 flex w-[240px] flex-col gap-1 text-xs text-muted">
              {t.share.manual}
              <input ref={field} readOnly value={manual} class="w-full rounded-xs border border-edge bg-field px-1.5 py-1 font-mono text-xs text-fg" onFocus={(e) => e.currentTarget.select()} />
            </span>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}
