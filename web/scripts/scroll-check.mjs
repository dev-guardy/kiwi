// Check that the search page holds still: nothing moves the page under the reader once it is drawn.
//
//   node scripts/scroll-check.mjs [--base http://127.0.0.1:3001] [--query 당직] [--query HBM] [--size 1440x900] [--size 390x844] [--out file.json]
//
// For every query and window size, in a local headless Chrome driven over the DevTools protocol:
//   1. open /search?q=…, wait for the results, scroll to 1200px (or as far as the page goes);
//   2. wait 5 s while everything that arrives late arrives (the answer, completions, revalidated
//      reads, fonts, pictures) and check the page is where it was left;
//   3. type into every search box on the page and check the page did not move;
//   4. open a result, go back, and check the query, the address and the place on the page came back;
//   5. sum the layout shifts after the first drawing (PerformanceObserver 'layout-shift', the
//      shifts a reader did not cause): the cumulative layout shift must stay at about 0.
// Anything that scrolls the window, scrolls an element into view or focuses without
// { preventScroll: true } is recorded with the stack that did it, to find a cause quickly.
// Exits non-zero when a check fails. Works against the dev server or a build; signed out.
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const all = (name) => args.flatMap((a, i) => (args[i - 1] === `--${name}` ? [a] : []));
const one = (name, fallback) => all(name)[0] ?? fallback;
const BASE = one('base', process.env.SHOT_BASE ?? 'http://127.0.0.1:3001');
const QUERIES = all('query').length ? all('query') : ['당직', 'HBM'];
const SIZES = (all('size').length ? all('size') : ['1440x900', '390x844']).map((s) => s.split('x').map(Number));
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** A shift this small is a rounding, not a movement anyone sees. */
const CLS_LIMIT = 0.01;
const SETTLE_MS = 5000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = await mkdtemp(join(tmpdir(), 'kiwi-scroll-'));
const port = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--hide-scrollbars',
    '--no-first-run',
    'about:blank',
  ],
  { stdio: 'ignore' },
);
let targets;
for (let i = 0; i < 50 && !targets; i++) {
  await sleep(200);
  targets = await fetch(`http://127.0.0.1:${port}/json/list`)
    .then((r) => r.json())
    .catch(() => undefined);
}
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let seq = 0;
const pending = new Map();
const errors = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown')
    errors.push(
      String(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300),
    );
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m.result ?? m.error);
    pending.delete(m.id);
  }
});
const send = (method, params = {}) =>
  new Promise((r) => {
    const id = ++seq;
    pending.set(id, r);
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) =>
  (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;

// Installed before any script of the page runs: what moves the page, and the shifts it makes.
const WATCH = `(() => {
  window.__moves = [];
  window.__shifts = [];
  const note = (what) => window.__moves.push({ what, at: Math.round(performance.now()), y: Math.round(scrollY), stack: (new Error().stack || '').split('\\n').slice(2, 6).map((l) => l.trim()).join(' | ') });
  const scrollTo = window.scrollTo.bind(window);
  window.scrollTo = (...a) => (note('scrollTo ' + JSON.stringify(a)), scrollTo(...a));
  const scrollBy = window.scrollBy.bind(window);
  window.scrollBy = (...a) => (note('scrollBy ' + JSON.stringify(a)), scrollBy(...a));
  const into = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (...a) { note('scrollIntoView ' + (this.id || this.className)); return into.apply(this, a); };
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (o) { if (!(o && o.preventScroll)) note('focus ' + this.tagName + '.' + this.className); return focus.call(this, o); };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.hadRecentInput) continue;
      window.__shifts.push({ value: e.value, at: Math.round(e.startTime), y: Math.round(scrollY), sources: (e.sources || []).map((s) => {
        const n = s.node; return n && n.nodeType === 1 ? n.tagName.toLowerCase() + (n.className && typeof n.className === 'string' ? '.' + n.className.trim().split(/\\s+/).join('.') : '') : String(n && n.nodeName);
      }) });
    }
  }).observe({ type: 'layout-shift', buffered: true });
})();`;
await send('Page.enable');
await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });

const results = [];
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  return { name, ok, ...(detail === undefined ? {} : { detail }) };
};

for (const [width, height] of SIZES) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  for (const query of QUERIES) {
    const path = `/search?q=${encodeURIComponent(query)}`;
    const checks = [];
    await send('Page.navigate', { url: BASE + path });
    // The results are drawn.
    for (
      let i = 0;
      i < 60 &&
      !(await evaluate(`document.querySelectorAll('.result').length > 0 || !!document.querySelector('.empty-state')`));
      i++
    )
      await sleep(250);
    const tall = await evaluate('document.documentElement.scrollHeight - innerHeight');
    const target = Math.max(0, Math.min(1200, tall));
    await evaluate(`scrollTo(0, ${target}), window.__moves.length = 0, true`);
    const shiftsBefore = await evaluate('window.__shifts.reduce((n, s) => n + s.value, 0)');
    await sleep(SETTLE_MS);
    const y1 = await evaluate('scrollY');
    checks.push(
      check('holds still for 5 s', Math.abs(y1 - target) < 2, {
        scrolled_to: target,
        after_5s: y1,
        moves: await evaluate('window.__moves'),
      }),
    );

    // Typing into every visible search box: the page must not move.
    const boxes = await evaluate(
      `[...document.querySelectorAll('input[type=search], input[role=combobox]')].filter((i) => i.offsetParent !== null).length`,
    );
    for (let b = 0; b < boxes; b++) {
      const before = await evaluate('scrollY');
      await evaluate(
        `(() => { const i = [...document.querySelectorAll('input[type=search], input[role=combobox]')].filter((i) => i.offsetParent !== null)[${b}]; i.focus({ preventScroll: true }); return true; })()`,
      );
      await send('Input.insertText', { text: '근무' });
      await sleep(1200);
      const after = await evaluate('scrollY');
      checks.push(
        check(`typing in search box ${b + 1} of ${boxes}`, Math.abs(after - before) < 2, {
          before,
          after,
          moves: await evaluate('window.__moves.splice(0)'),
        }),
      );
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await evaluate(
        `(() => { const i = document.activeElement; if (i && i.tagName === 'INPUT') { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, i.value.replace(/근무$/, '')); i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); } return true; })()`,
      );
      await sleep(300);
    }

    // Open a result and come back: the same query, the same place.
    const cls = await evaluate('window.__shifts.reduce((n, s) => n + s.value, 0)');
    const shifts = await evaluate('window.__shifts');
    const placed = await evaluate('scrollY');
    const opened = await evaluate(
      `(() => { const a = [...document.querySelectorAll('.result h3 a')].find((a) => { const r = a.getBoundingClientRect(); return r.top > 60 && r.bottom < innerHeight; }) || document.querySelector('.result h3 a'); if (!a) return null; a.click(); return a.getAttribute('href'); })()`,
    );
    if (opened) {
      await sleep(2000);
      await evaluate('history.back(), true');
      await sleep(2500);
      const back = await evaluate(
        `({ y: scrollY, search: location.search, box: (document.querySelector('.header-search input') || {}).value ?? null })`,
      );
      checks.push(
        check(
          'back restores query and place',
          back.search === `?q=${encodeURIComponent(query)}` &&
            Math.abs(back.y - placed) < 4 &&
            (back.box === null || back.box === query),
          { opened, left_at: placed, ...back },
        ),
      );
    }
    checks.push(
      check(`layout shift after first drawing ≤ ${CLS_LIMIT}`, cls - 0 <= CLS_LIMIT, {
        cls: Number(cls.toFixed(4)),
        before_scroll: Number(shiftsBefore.toFixed(4)),
        shifts: shifts.slice(0, 12),
      }),
    );
    results.push({ size: `${width}x${height}`, query, checks });
    for (const c of checks)
      console.log(
        `${c.ok ? 'ok  ' : 'FAIL'} ${width}x${height} ${query}: ${c.name}${c.ok ? '' : `  ${JSON.stringify(c.detail).slice(0, 900)}`}`,
      );
  }
}
if (errors.length) console.log('page errors:', errors.slice(0, 5));
const out = one('out');
if (out) await writeFile(out, `${JSON.stringify({ base: BASE, results, errors }, null, 2)}\n`);
ws.close();
chrome.kill();
await rm(profile, { recursive: true, force: true }).catch(() => {});
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exitCode = failed ? 1 : 0;
