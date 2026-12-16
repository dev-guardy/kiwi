// Take screenshots of the running app with a local headless Chrome, for visual checks.
// Usage: node scripts/shots.mjs <outDir> <path>[@WxH][!dark][+script] ...   (login: SHOT_LOGIN / SHOT_PASSWORD;
// SHOT_SCALE=2 for screenshots at twice the pixels)
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [outDir, ...targets] = process.argv.slice(2);
const base = process.env.SHOT_BASE ?? 'http://127.0.0.1:3001';
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9333 + Math.floor(Math.random() * 500);
await mkdir(outDir, { recursive: true });
const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${join(outDir, '.profile')}`,
    '--hide-scrollbars',
    '--no-first-run',
    'about:blank',
  ],
  { stdio: 'ignore' },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let info;
for (let i = 0; i < 50 && !info; i++) {
  await sleep(200);
  info = await fetch(`http://127.0.0.1:${port}/json/list`)
    .then((r) => r.json())
    .catch(() => undefined);
}
const ws = new WebSocket(info.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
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
const evaluate = (expression) => send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
await send('Page.enable');
await send('Page.navigate', { url: base });
await sleep(800);
// SHOT_LOGIN=- looks at the site as a guest.
if (process.env.SHOT_LOGIN !== '-')
  await evaluate(
    `fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({login:${JSON.stringify(process.env.SHOT_LOGIN ?? 'admin')},password:${JSON.stringify(process.env.SHOT_PASSWORD ?? 'kiwi-admin')}})}).then(r=>r.status)`,
  );
let n = 0;
for (const t of targets) {
  const m = /^(.*?)(?:@(\d+)x(\d+))?(!dark)?(?:\+(.*))?$/.exec(t);
  const [, path, w = '1440', h = '900', dark, script] = m;
  await send('Emulation.setDeviceMetricsOverride', {
    width: Number(w),
    height: Number(h),
    deviceScaleFactor: Number(process.env.SHOT_SCALE ?? 1),
    mobile: Number(w) < 600,
  });
  await evaluate(`localStorage.setItem('kiwi.theme', ${JSON.stringify(dark ? 'dark' : 'light')})`);
  await send('Page.navigate', { url: base + path });
  await sleep(Number(process.env.SHOT_WAIT ?? 2500));
  if (script) {
    await evaluate(script);
    await sleep(900);
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const file = join(outDir, `${String(++n).padStart(2, '0')}.png`);
  await writeFile(file, Buffer.from(shot.data, 'base64'));
  console.log(file, path);
}
ws.close();
chrome.kill();
