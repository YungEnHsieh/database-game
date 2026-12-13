/**
 * docs/SPEC-ref-tracking.md §3.5: the visit tracker — reading the ref code, cleaning the address bar, once per tab,
 * nothing under automation. DOM-free (a fake VisitEnv).
 * docs/SPEC-visit-funnel.md §3.4: land → ready → enter → start with `ms` from a fake clock, `b` from a fake visibility.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VisitPayload } from '@typewizard/shared';
import { readRef, referrerHost, stripTracking, VisitTracker, type VisitEnv } from '../src/visit.js';

const ORIGIN = 'https://typewizard.games';

const make = (path: string, o: Partial<VisitEnv> & { store?: { v: string | null } } = {}) => {
  const sent: VisitPayload[] = [];
  const urls: string[] = [];
  const store = o.store ?? { v: null };
  let href = ORIGIN + path;
  // docs/SPEC-visit-funnel.md §1.1: a fake clock and visibility (`page.setHidden` fires the listener like visibilitychange).
  const page = { now: 1234, hidden: false, listeners: [] as (() => void)[] };
  const setHidden = (h: boolean) => {
    page.hidden = h;
    for (const fn of page.listeners) fn();
  };
  const env: VisitEnv = {
    href: () => href,
    referrer: '',
    webdriver: false,
    touch: false,
    version: '2.46.0',
    storage: { get: () => store.v, set: (v) => void (store.v = v) },
    clientId: () => ({ id: '0123456789abcdef', isNew: true }),
    replaceUrl: (u) => {
      urls.push(u);
      href = ORIGIN + u;
    },
    send: (p) => void sent.push(p),
    now: () => page.now,
    hidden: () => page.hidden,
    onVisibility: (fn) => void page.listeners.push(fn),
    ...o,
  };
  return { sent, urls, store, page, setHidden, t: new VisitTracker(env), href: () => href };
};

test('visit: the ref code', () => {
  assert.equal(readRef('?ref=Reddit'), 'reddit');
  assert.equal(readRef('?ref=a%20b'), undefined);
  assert.equal(readRef('?ref=a+b'), undefined);
  assert.equal(readRef('?utm_source=x'), 'x');
  assert.equal(readRef('?ref=itch&utm_source=x'), 'itch');
  assert.equal(readRef('?ref=' + 'a'.repeat(33)), undefined);
  assert.equal(readRef('?ref=-a'), undefined);
  assert.equal(readRef(''), undefined);
});

test('visit: ref and utm_* leave the address bar, the rest stays', () => {
  assert.equal(stripTracking(`${ORIGIN}/?ref=probe`), '/');
  assert.equal(stripTracking(`${ORIGIN}/room/ABCDE?lang=en&ref=itch&utm_medium=post&utm_source=x#top`), '/room/ABCDE?lang=en#top');
  assert.equal(stripTracking(`${ORIGIN}/?lang=en`), null);
  const m = make('/?lang=en&ref=Reddit&utm_campaign=c');
  m.t.land();
  assert.deepEqual(m.urls, ['/?lang=en']);
  assert.ok(!/ref=|utm_/.test(m.href()));
  assert.equal(m.sent[0]!.r, 'reddit');
});

test('visit: land then start, each once per tab', () => {
  const store = { v: null as string | null };
  const a = make('/room/ABCDE?ref=itch', { store, referrer: 'https://www.Reddit.com/r/typing/comments/x?q=1' });
  a.t.land();
  a.t.start();
  a.t.start();
  assert.deepEqual(a.sent, [
    { e: 'land', c: '0123456789abcdef', n: 1, r: 'itch', h: 'reddit.com', p: '/room/:code', t: 0, v: '2.46.0', ms: 1234 },
    { e: 'start', c: '0123456789abcdef', n: 1, p: '/room/:code', t: 0, v: '2.46.0', ms: 1234 },
  ]);
  // Reload / OAuth return in the same tab: the same sessionStorage → nothing again.
  const b = make('/?ref=other', { store });
  b.t.land();
  b.t.start();
  assert.equal(b.sent.length, 0);
  assert.deepEqual(b.urls, ['/'], 'the address bar is still cleaned');
});

test('visit: no localStorage id, no sessionStorage, touch', () => {
  const m = make('/', {
    clientId: () => ({ id: undefined, isNew: false }),
    storage: {
      get: () => {
        throw new Error('blocked');
      },
      set: () => {
        throw new Error('blocked');
      },
    },
    touch: true,
  });
  m.t.land();
  m.t.land();
  assert.deepEqual(m.sent, [{ e: 'land', n: 0, p: '/', t: 1, v: '2.46.0', ms: 1234 }]);
});

test('visit: land → ready → enter → start, each once per tab, ms from the clock (docs/SPEC-visit-funnel.md §3.4)', () => {
  const store = { v: null as string | null };
  const a = make('/?ref=itch', { store });
  a.page.now = 120.4;
  a.t.land();
  a.page.now = 2345.6;
  a.t.ready();
  a.page.now = 4000;
  a.t.enter();
  a.t.enter();
  a.page.now = 9876.2;
  a.t.start();
  a.t.ready();
  const base = { c: '0123456789abcdef', n: 1, p: '/', t: 0, v: '2.46.0' };
  assert.deepEqual(a.sent, [
    { e: 'land', ...base, r: 'itch', ms: 120 },
    { e: 'ready', ...base, ms: 2346, b: 0 },
    { e: 'enter', ...base, ms: 4000 },
    { e: 'start', ...base, ms: 9876 },
  ]);
  assert.deepEqual(store.v!.split(',').filter(Boolean), ['land', 'ready', 'enter', 'start']);
  // The same tab starting again (reload): none of the four is sent.
  const b = make('/', { store });
  b.t.land();
  b.t.ready();
  b.t.enter();
  b.t.start();
  assert.equal(b.sent.length, 0);
});

test('visit: ready carries b — hidden after land and back → 1, always in front → 0 (docs/SPEC-visit-funnel.md §3.4)', () => {
  const away = make('/');
  away.t.land();
  away.setHidden(true);
  away.setHidden(false);
  away.t.ready();
  away.t.enter();
  assert.equal(away.sent[1]!.b, 1);
  assert.equal('b' in away.sent[2]!, false, 'only ready carries b');
  const front = make('/');
  front.t.land();
  front.t.ready();
  assert.equal(front.sent[1]!.b, 0);
  // Hidden already at land (a tab opened in the background).
  const bg = make('/');
  bg.page.hidden = true;
  bg.t.land();
  bg.page.hidden = false;
  bg.t.ready();
  assert.equal(bg.sent[1]!.b, 1);
  assert.equal('b' in bg.sent[0]!, false, 'land carries no b');
});

test('visit: ms only when an integer in 0–3,600,000 (docs/SPEC-visit-funnel.md §1.1)', () => {
  for (const [now, want] of [[NaN, undefined], [Infinity, undefined], [-1, undefined], [3_600_000.4, 3_600_000], [3_600_001, undefined], [0, 0]] as const) {
    const m = make('/');
    m.page.now = now;
    m.t.land();
    assert.equal(m.sent.length, 1, String(now));
    assert.equal(m.sent[0]!.ms, want, String(now));
    assert.equal('ms' in m.sent[0]!, want !== undefined, String(now));
  }
  // A clock that throws: still sent, without ms.
  const t = make('/', {
    now: () => {
      throw new Error('no clock');
    },
  });
  t.t.land();
  assert.deepEqual(t.sent, [{ e: 'land', c: '0123456789abcdef', n: 1, p: '/', t: 0, v: '2.46.0' }]);
});

test('visit: nothing under automation or on /demo', () => {
  const w = make('/?ref=probe', { webdriver: true });
  w.t.land();
  w.t.ready();
  w.t.enter();
  w.t.start();
  assert.equal(w.sent.length, 0);
  const d = make('/demo/sfx?ref=probe');
  d.t.land();
  d.t.ready();
  d.t.enter();
  d.t.start();
  assert.equal(d.sent.length, 0);
});

test('visit: the referrer host', () => {
  assert.equal(referrerHost('', ORIGIN), undefined);
  assert.equal(referrerHost('not a url', ORIGIN), undefined);
  assert.equal(referrerHost(`${ORIGIN}/room/X`, ORIGIN), undefined);
  assert.equal(referrerHost('https://news.ycombinator.com/item?id=1', ORIGIN), 'news.ycombinator.com');
  assert.equal(referrerHost('https://WWW.Google.com/', ORIGIN), 'google.com');
  assert.equal(referrerHost(`https://${'a'.repeat(70)}.com/`, ORIGIN), 'a'.repeat(60));
});
