#!/usr/bin/env node
/**
 * docs/SPEC-star-flow-gpu.md §5: the match's stage must not repaint a canvas and upload it as a texture frame after frame (each
 * upload from a 2D canvas stalls the page's main thread: 2–9 ms on the owner's machine, 20–36 ms a repaint with the canvas work).
 * Drives headless Chromium over CDP like scripts/perf.mjs:
 *   1. open /demo wearing the heaviest looks (starweaver outfit, starry staff, starweaver shield and teleport);
 *   2. count every texImage2D / texSubImage2D by its source object;
 *   3. raise the bot's shield twice, teleport it, give it the thunder staff and cast its ultimate;
 *   4. fail (exit 1) if any one canvas was uploaded more than LIMIT times within one second.
 * A picture made once and kept (a gem frame, a label's text) is uploaded once; a canvas repainted every frame, or every 66 ms as the
 * starry sky was, is uploaded 15–60 times a second. Counts do not depend on the machine, so software WebGL will do. Not in CI.
 *
 * Usage: `npm run dev` (it sets SANDBOX=1, which /demo needs), then `npm run perf:uploads`.
 * Env: CHROMIUM (default /usr/bin/chromium), URL (default http://localhost:5173), PORT (CDP, default 9341), LIMIT (default 10).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROMIUM = process.env.CHROMIUM ?? '/usr/bin/chromium';
const BASE = process.env.URL ?? 'http://localhost:5173';
const PORT = Number(process.env.PORT ?? 9341);
const LIMIT = Number(process.env.LIMIT ?? 10);
const PAGE = '/demo?outfit=starweaver&skin=wskin_voidstar&shield=starweaver&tele=starweaver';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INSTALL = `(() => {
  const seen = new Map();
  window.__uploads = seen;
  for (const P of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!P) continue;
    for (const m of ['texImage2D', 'texSubImage2D']) {
      const o = P.prototype[m];
      if (!o) continue;
      P.prototype[m] = function () {
        const src = arguments[arguments.length - 1];
        if (src instanceof HTMLCanvasElement || (window.OffscreenCanvas && src instanceof OffscreenCanvas)) {
          let e = seen.get(src);
          if (!e) seen.set(src, (e = { size: src.width + 'x' + src.height, at: [] }));
          e.at.push(performance.now());
        }
        return o.apply(this, arguments);
      };
    }
  }
  return true;
})()`;
/** Per canvas: how many uploads, and the most within any one second. */
const READ = `(() => [...window.__uploads.values()].map((e) => {
  let burst = 0;
  for (let i = 0, j = 0; i < e.at.length; i++) { while (e.at[i] - e.at[j] > 1000) j++; burst = Math.max(burst, i - j + 1); }
  return { size: e.size, uploads: e.at.length, mostInOneSecond: burst };
}).sort((a, b) => b.mostInOneSecond - a.mostInOneSecond))()`;
/** Press the last button with this label (the bot's row comes after mine). */
const press = (label) => `(() => { const b = [...document.querySelectorAll('button')].filter((x) => x.textContent.trim() === ${JSON.stringify(label)}).pop(); if (b) b.click(); return !!b; })()`;

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'tw-uploads-'));
  const chrome = spawn(CHROMIUM, ['--headless=new', `--remote-debugging-port=${PORT}`, '--window-size=1400,900', '--no-sandbox', '--disable-gpu', '--enable-unsafe-swiftshader', '--no-first-run',
    '--no-default-browser-check', '--mute-audio', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore', env: { ...process.env, DISPLAY: '' } });
  const cleanup = () => { try { chrome.kill('SIGTERM'); } catch {} try { rmSync(profile, { recursive: true, force: true }); } catch {} };
  try {
    let wsUrl = '';
    for (let i = 0; i < 100 && !wsUrl; i++) { try { wsUrl = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? ''; } catch {} if (!wsUrl) await sleep(200); }
    if (!wsUrl) throw new Error('no CDP: is CHROMIUM right?');
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws failed')); });
    let seq = 0; const pending = new Map();
    ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); } };
    const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
    const evalJs = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result?.value; };
    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INSTALL });
    await send('Page.navigate', { url: BASE + PAGE });
    // the scene up and the first pictures in (the gem's frames fill over its first turns: each once)
    await sleep(10000);
    const steps = [['Shield', 3500], ['Shield', 3500], ['Teleport', 2500], ['thunder', 800], ['Full rage', 500], ['ULT', 5000]];
    for (const [label, wait] of steps) {
      if (!(await evalJs(press(label)))) throw new Error(`no "${label}" button on ${PAGE}: is the server running with SANDBOX=1 (npm run dev)?`);
      await sleep(wait);
    }
    const rows = await evalJs(READ);
    const bad = rows.filter((r) => r.mostInOneSecond > LIMIT);
    console.table(rows.slice(0, 12));
    if (!rows.length) throw new Error('no canvas was uploaded at all: the scene did not draw');
    if (bad.length) {
      console.error(`FAIL: ${bad.length} canvas(es) uploaded more than ${LIMIT} times within a second (repainted and uploaded frame after frame): ${bad.map((r) => `${r.size} ×${r.mostInOneSecond}/s`).join(', ')}`);
      process.exitCode = 1;
    } else console.log(`ok: ${rows.length} canvases uploaded, none more than ${LIMIT} times within a second (most: ${rows[0].mostInOneSecond})`);
  } finally { cleanup(); }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
