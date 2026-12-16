// Check how the search page behaves under the keyboard and the network, in a local headless Chrome
// driven over the DevTools protocol (signed out, Korean interface):
//
//   node scripts/search-behaviour.mjs [--base http://127.0.0.1:3001] [--size 1440x900] [--size 390x844]
//
//   1. focusing the box under a finished search opens no list and asks for no completions, and the
//      page has no block of related searches;
//   2. while an input method composes (Hangul), Enter and the arrows neither search, nor navigate,
//      nor move the page; once the composition ends, Enter searches once;
//   3. down from the box goes to the first result, down and up step through the results, Enter opens one;
//   4. a slow answer to an earlier search, arriving after a later one, does not replace it.
//   5. a drag over the clear button is cancelled, then a click clears the query and restores focus.
// Exits non-zero when a check fails. That the page holds still is scroll-check.mjs's to check.
// The words searched (당직, 병가, 메모리, HBM) are the development corpus's; with another corpus, change them.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const all = (name) => args.flatMap((a, i) => (args[i - 1] === `--${name}` ? [a] : []));
const BASE = all('base')[0] ?? process.env.SHOT_BASE ?? 'http://127.0.0.1:3001';
const SIZES = (all('size').length ? all('size') : ['1440x900', '390x844']).map((s) => s.split('x').map(Number));
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const errors = [];

async function run([W, H]) {
  const profile = await mkdtemp(join(tmpdir(), 'kiwi-behaviour-'));
  const port = 9500 + Math.floor(Math.random() * 200);
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--hide-scrollbars',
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
  const requests = [];
  const held = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Network.requestWillBeSent') requests.push({ url: m.params.request.url, at: Date.now() });
    if (m.method === 'Fetch.requestPaused') held.push(m.params);
    if (m.method === 'Runtime.exceptionThrown')
      errors.push(
        String(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 200),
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
  const key = (type, key, code, vk, extra = {}) =>
    send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...extra });
  const press = async (k, code, vk) => {
    await key('rawKeyDown', k, code, vk);
    await key('keyUp', k, code, vk);
  };
  const check = (name, ok, detail) => {
    results.push({ name, ok, detail });
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${W}x${H} ${name}${detail ? `  (${JSON.stringify(detail)})` : ''}`);
  };
  const searches = (since) =>
    requests
      .filter((r) => r.at >= since && /\/api\/search\?/.test(r.url))
      .map((r) => decodeURIComponent(new URL(r.url).searchParams.get('q') ?? ''));
  const suggests = (since) => requests.filter((r) => r.at >= since && /\/api\/suggest\?/.test(r.url)).length;
  const state = () =>
    evaluate(
      `({ y: Math.round(scrollY), url: location.pathname + location.search, value: document.querySelector('.searchbox input')?.value, focus: document.activeElement?.tagName + (document.activeElement?.dataset?.result !== undefined ? '[data-result]' : ''), focusText: document.activeElement?.textContent?.trim().slice(0, 40), list: !!document.querySelector('.searchbox.open .suggest'), first: document.querySelector('a[data-result]')?.textContent?.trim().slice(0, 40) })`,
    );

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: W <= 400 });
  await send('Page.navigate', { url: `${BASE}/search` });
  await sleep(500);
  await evaluate(`localStorage.removeItem('kiwi.scope'); true`);

  // 1. Focusing the box under a finished search opens nothing and asks for nothing.
  await send('Page.navigate', { url: `${BASE}/search?q=${encodeURIComponent('당직')}` });
  await sleep(3000);
  let t0 = Date.now();
  await evaluate(`document.querySelector('.searchbox input').focus(); true`);
  await sleep(800);
  let s = await state();
  check('focusing the box under a finished search opens no list', !s.list && suggests(t0) === 0, {
    list: s.list,
    suggestRequests: suggests(t0),
  });
  const related = await evaluate(`/관련 검색|연관 검색|related search|people also/i.test(document.body.innerText)`);
  check('no related-search block on the page', !related);

  // 2. IME composition: no search, no navigation, no selection move, no scroll while composing.
  await evaluate(
    `(() => { const i = document.querySelector('.searchbox input'); i.focus(); i.select(); return true; })()`,
  );
  await press('Backspace', 'Backspace', 8);
  await sleep(300);
  await evaluate(
    `(() => { window.__comp = []; const i = document.querySelector('.searchbox input'); i.addEventListener('compositionstart', () => window.__comp.push('start')); i.addEventListener('keydown', (e) => window.__comp.push(e.key + ':' + e.isComposing)); return true; })()`,
  );
  const before = await state();
  t0 = Date.now();
  for (const text of ['ㅂ', '병', '병ㄱ', '병가']) {
    await send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    await sleep(150);
  }
  // Enter and arrows pressed while the composition is open belong to the input method.
  await key('rawKeyDown', 'Enter', 'Enter', 229);
  await key('keyUp', 'Enter', 'Enter', 229);
  await key('rawKeyDown', 'ArrowDown', 'ArrowDown', 229);
  await key('keyUp', 'ArrowDown', 'ArrowDown', 229);
  await sleep(700);
  s = await state();
  const comp = await evaluate('window.__comp');
  check(
    'composing: Enter and arrows neither search nor move',
    comp.includes('start') &&
      s.value === '병가' &&
      searches(t0).length === 0 &&
      s.url === before.url &&
      s.y === before.y &&
      s.focus === 'INPUT',
    { events: comp, value: s.value, searches: searches(t0), url: s.url, y: [before.y, s.y] },
  );
  await send('Input.insertText', { text: '병가' });
  await sleep(400);
  t0 = Date.now();
  await press('Enter', 'Enter', 13);
  await sleep(2500);
  s = await state();
  check(
    'after the composition ends, Enter searches once',
    s.url.includes(encodeURIComponent('병가')) && searches(t0).filter((q) => q === '병가').length === 1,
    { url: s.url, searches: searches(t0) },
  );

  // 3. Keyboard: down from the box to the results, up and down through them, Enter opens one.
  await send('Page.navigate', { url: `${BASE}/search?q=${encodeURIComponent('당직')}` });
  await sleep(3000);
  await evaluate(
    `(() => { const i = document.querySelector('.searchbox input'); i.focus({ preventScroll: true }); return true; })()`,
  );
  await press('ArrowDown', 'ArrowDown', 40);
  await sleep(200);
  const a1 = await state();
  await press('ArrowDown', 'ArrowDown', 40);
  await sleep(200);
  const a2 = await state();
  await press('ArrowUp', 'ArrowUp', 38);
  await sleep(200);
  const a3 = await state();
  check(
    'down from the box goes to the first result, then the next, and up comes back',
    a1.focus === 'A[data-result]' &&
      a2.focus === 'A[data-result]' &&
      a1.focusText !== a2.focusText &&
      a3.focusText === a1.focusText,
    { first: a1.focusText, second: a2.focusText, back: a3.focusText },
  );
  await press('Enter', 'Enter', 13);
  await sleep(2000);
  s = await state();
  check('Enter on a result opens it', s.url.startsWith('/a/'), { url: s.url });
  await send('Page.navigate', { url: `${BASE}/search?q=${encodeURIComponent('당직')}` });
  await sleep(2500);

  // 4. A slow earlier answer never replaces a later one: hold the first query's response.
  await send('Fetch.enable', {
    patterns: [{ urlPattern: `*api/search?q=${encodeURIComponent('메모리')}*`, requestStage: 'Request' }],
  });
  held.length = 0;
  await send('Page.navigate', { url: `${BASE}/search?q=${encodeURIComponent('메모리')}` });
  await sleep(800);
  await evaluate(
    `(() => { const i = document.querySelector('.searchbox input'); i.focus({ preventScroll: true }); i.select(); return true; })()`,
  );
  await send('Input.insertText', { text: 'HBM' });
  await press('Enter', 'Enter', 13);
  await sleep(2500);
  const later = await state();
  for (const p of held) await send('Fetch.continueRequest', { requestId: p.requestId });
  await sleep(2500);
  const after = await state();
  await send('Fetch.disable');
  check(
    'a slow earlier response arriving last does not replace the later results',
    held.length > 0 && after.url.includes('HBM') && after.value === 'HBM' && after.first === later.first,
    { held: held.length, url: after.url, firstBefore: later.first, firstAfter: after.first },
  );

  // Both releases land within the clear button. Only the stationary press should activate it.
  const clear = await evaluate(
    `(() => {
      const rect = document.querySelector('.searchbox .clear')?.getBoundingClientRect();
      return rect && { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`,
  );
  if (clear) {
    const mouse = (type, dx = 0) =>
      send('Input.dispatchMouseEvent', {
        type,
        x: clear.x + dx,
        y: clear.y,
        button: 'left',
        buttons: type === 'mouseReleased' ? 0 : 1,
        clickCount: 1,
      });
    await mouse('mousePressed');
    await mouse('mouseMoved', 9);
    await mouse('mouseReleased', 9);
    await sleep(80);
    const dragged = await state();
    check('dragging within Clear does not trigger a click', dragged.value === 'HBM');
    await mouse('mousePressed');
    await mouse('mouseReleased');
    await sleep(80);
    const cleared = await state();
    check('clicking Clear empties the field and restores focus', cleared.value === '' && cleared.focus === 'INPUT');
  } else check('the search field has a clear button', false);

  ws.close();
  chrome.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}

for (const size of SIZES) await run(size);
// Errors the page threw are listed; a view transition cut short by a hidden headless window is not the page's fault.
console.log(
  JSON.stringify({
    passed: results.filter((r) => r.ok).length,
    of: results.length,
    errors: errors.filter((e) => !/Transition was aborted/.test(e)),
  }),
);
process.exit(results.every((r) => r.ok) ? 0 : 1);
