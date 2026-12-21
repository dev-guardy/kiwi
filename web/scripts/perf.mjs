// Measure how the built app loads: bytes, requests and paint timings per page, on a fast and a
// slow device, with an empty and a filled browser cache. Method and reading: CONTRIBUTING.md, "Performance".
//
//   pnpm --filter @kiwi/web build
//   node scripts/perf.mjs [--dist dist] [--out perf.json] [--runs 3] [--jar cookies.txt] [--only home,article]
//                         [--article /a/12] [--thread /community/…] [--post /blog/…] [--query 당직] [--office-frames]
//
// It serves the build the way the production web server does (compressed, hashed files cached for
// good, pages asked of the API) on a port of its own, and drives a local headless Chrome over the
// DevTools protocol. The API must be running (KIWI_API, default http://127.0.0.1:4100).
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? fallback : (args[i + 1] ?? true);
};
const DIST = resolve(flag('dist', 'dist'));
const API = process.env.KIWI_API ?? 'http://127.0.0.1:4100';
const RUNS = Number(flag('runs', 3));
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const QUERY = flag('query', '당직');

/** The slow device: a mid-range phone on a poor line (the profile Lighthouse uses for its mobile score). */
const SLOW = { cpu: 4, latency: 150, down: (1.6 * 1024 * 1024) / 8, up: (750 * 1024) / 8 };

/* ───────────────────────── the server under test ───────────────────────── */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.png': 'image/png',
};
const COMPRESSIBLE = /^(text\/|application\/(json|javascript|xml)|image\/svg)/;
const zipped = new Map();
const shellHtml = await readFile(join(DIST, 'index.html'), 'utf8');
/** What the build put in the shell's head and body to start the app. */
const builtTags = [
  ...shellHtml.matchAll(/<(?:script\b[^>]*src="\/assets\/[^>]*><\/script>|link\b[^>]*href="\/assets\/[^>]*>)/g),
]
  .map((m) => m[0])
  .join('\n    ');

/**
 * A page the API wrote. In development the API fills in the dev server's shell, whose scripts
 * this server does not have: they are swapped for the build's, which leaves exactly the page a
 * production deployment would send.
 */
function withBuiltScripts(html) {
  if (!html.includes('/src/main.tsx')) return html;
  // As the API does with a built shell (server/src/api/seo.ts): only the words of the page's own language.
  const locale = /<html[^>]*\bdata-locale="(\w+)"/.exec(html)?.[1];
  const tags = builtTags.replace(/\s*<link rel="modulepreload"[^>]*\bdata-words="(\w+)"[^>]*>/g, (link, words) =>
    !locale || words === locale ? link : '',
  );
  return html
    .replace(/<script type="module">import \{ injectIntoGlobalHook \}[\s\S]*?<\/script>\s*/, '')
    .replace(/<script type="module" src="\/@vite\/client"><\/script>\s*/, '')
    .replace(/<script type="module" src="\/src\/main\.tsx[^"]*"><\/script>/, '')
    .replace('</head>', `  ${tags}\n  </head>`);
}

function reply(req, res, status, headers, body) {
  const type = String(headers['content-type'] ?? '');
  if (
    body.length > 1024 &&
    COMPRESSIBLE.test(type) &&
    /\bgzip\b/.test(req.headers['accept-encoding'] ?? '') &&
    !headers['content-encoding']
  ) {
    body = gzipSync(body, { level: 5 });
    headers = { ...headers, 'content-encoding': 'gzip', vary: 'Accept-Encoding' };
  }
  res.writeHead(status, { ...headers, 'content-length': body.length });
  res.end(body);
}

async function proxy(req, res, page) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const headers = { ...req.headers, 'x-forwarded-host': req.headers.host };
  delete headers['accept-encoding'];
  delete headers.connection;
  const answer = await fetch(API + req.url, {
    method: req.method,
    headers,
    body: chunks.length ? Buffer.concat(chunks) : undefined,
    redirect: 'manual',
    signal: page ? AbortSignal.timeout(8000) : undefined,
  });
  if (page && !answer.headers.get('x-kiwi-page')) return false;
  const out = {};
  for (const [k, v] of answer.headers)
    if (!['content-length', 'content-encoding', 'transfer-encoding', 'connection'].includes(k)) out[k] = v;
  if ((answer.headers.get('content-type') ?? '').includes('text/event-stream')) {
    res.writeHead(answer.status, out);
    for await (const c of answer.body) res.write(c);
    res.end();
    return true;
  }
  let body = Buffer.from(await answer.arrayBuffer());
  if (page) body = Buffer.from(withBuiltScripts(body.toString('utf8')));
  reply(req, res, answer.status, out, body);
  return true;
}

const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path.startsWith('/api/')) return void (await proxy(req, res, false));
    const file = join(DIST, normalize(path));
    if (path !== '/' && file.startsWith(DIST) && extname(file)) {
      const data = await readFile(file).catch(() => undefined);
      if (!data) return reply(req, res, 404, { 'content-type': 'text/plain' }, Buffer.from('not found'));
      const type = TYPES[extname(file)] ?? 'application/octet-stream';
      const hashed = path.startsWith('/assets/');
      if (hashed && COMPRESSIBLE.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
        if (!zipped.has(file)) zipped.set(file, gzipSync(data, { level: 5 }));
        const body = zipped.get(file);
        res.writeHead(200, {
          'content-type': type,
          'content-encoding': 'gzip',
          'cache-control': 'public, max-age=31536000, immutable',
          'content-length': body.length,
        });
        return void res.end(body);
      }
      // As docker/web/default.conf.template: hashed files for ever, the head script for a day, anything else revalidated.
      const kept = hashed
        ? 'public, max-age=31536000, immutable'
        : path === '/boot.js'
          ? 'public, max-age=86400, stale-while-revalidate=604800'
          : 'no-cache';
      return reply(req, res, 200, { 'content-type': type, 'cache-control': kept }, data);
    }
    // A page: the API's, else the bare app.
    if (await proxy(req, res, true).catch(() => false)) return;
    reply(req, res, 200, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache' }, Buffer.from(shellHtml));
  } catch (e) {
    // What went wrong is for the console running this server, not for the page.
    console.error(e);
    if (!res.headersSent) res.writeHead(502);
    res.end('Bad gateway');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

/* ───────────────────────── the browser ───────────────────────── */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = await mkdtemp(join(tmpdir(), 'kiwi-perf-'));
const debugPort = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    '--hide-scrollbars',
    '--no-first-run',
    '--disable-extensions',
    'about:blank',
  ],
  {
    stdio: 'ignore',
  },
);
let targets;
for (let i = 0; i < 60 && !targets; i++) {
  await sleep(200);
  targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
    .then((r) => r.json())
    .catch(() => undefined);
}
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let seq = 0;
const pending = new Map();
let onEvent = () => {};
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m.result ?? m.error);
    pending.delete(m.id);
  } else if (m.method) onEvent(m);
});
const send = (method, params = {}) =>
  new Promise((r) => {
    const id = ++seq;
    pending.set(id, r);
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) =>
  (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;

await send('Page.enable');
await send('Network.enable');
await send('Performance.enable');
// Observers that start before the page does, so nothing is missed.
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const m = (window.__perf = { lcp: 0, cls: 0, long: [], shifts: [] });
    const watch = (type, each) => { try { new PerformanceObserver((l) => l.getEntries().forEach(each)).observe({ type, buffered: true }); } catch {} };
    // What the largest paint was, to know what a page's LCP waits for: the element's tag and classes, a little of its text, its size.
    watch('largest-contentful-paint', (e) => {
      m.lcp = e.startTime;
      const el = e.element;
      m.lcpOf = el ? el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 40) + '" ' + e.size + 'px²' + (el.closest('#ssr') ? ' (server)' : '') : 'gone';
    });
    // Each shift with what moved: the element, and its box before and after.
    const box = (r) => Math.round(r.x) + ',' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height);
    const what = (s) => {
      const n = s.node;
      if (!n || n.nodeType !== 1) return (n ? '#text' : 'gone') + ' ' + box(s.previousRect) + ' > ' + box(s.currentRect);
      const cls = typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
      return n.tagName.toLowerCase() + cls + (n.closest('#ssr') ? ' (server)' : '') + ' ' + box(s.previousRect) + ' > ' + box(s.currentRect);
    };
    watch('layout-shift', (e) => { if (!e.hadRecentInput) { m.cls += e.value; m.shifts.push([Math.round(e.startTime), +e.value.toFixed(4), (e.sources || []).slice(0, 3).map(what)]); } });
    watch('longtask', (e) => m.long.push([e.startTime, e.duration]));
    // When the app took over from the page the server wrote (handover.ts takes the class away).
    new MutationObserver(() => { if (!m.over && m.first && !document.documentElement.classList.contains('ssr-first')) m.over = performance.now(); if (document.documentElement.classList.contains('ssr-first')) m.first = true; }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'], subtree: false });
    if (document.documentElement.classList.contains('ssr-first')) m.first = true;
  })()`,
});
if (flag('jar')) {
  const line = (await readFile(flag('jar'), 'utf8')).split('\n').find((l) => l.includes('kiwi_session'));
  if (line)
    await send('Network.setCookie', {
      name: 'kiwi_session',
      value: line.trim().split('\t').pop(),
      domain: '127.0.0.1',
      path: '/',
      httpOnly: true,
    });
}
await send('Page.navigate', { url: `${base}/favicon.svg` });
await sleep(300);
await evaluate(`localStorage.setItem('kiwi.theme', 'light')`);

const KIND = (type, url) =>
  type === 'Script'
    ? 'js'
    : type === 'Stylesheet'
      ? 'css'
      : type === 'Font'
        ? 'font'
        : type === 'Document'
          ? 'doc'
          : /\/api\//.test(url)
            ? 'api'
            : type === 'Image'
              ? 'img'
              : 'other';

/** Load one address and wait until the network has been quiet for a second (streams excepted). */
async function load(path, { slow, cold, viewport }) {
  await send('Page.navigate', { url: 'about:blank' });
  await send('Emulation.setDeviceMetricsOverride', {
    width: viewport[0],
    height: viewport[1],
    deviceScaleFactor: 1,
    mobile: viewport[0] < 600,
  });
  if (cold) await send('Network.clearBrowserCache');
  await send('Emulation.setCPUThrottlingRate', { rate: slow ? SLOW.cpu : 1 });
  await send(
    'Network.emulateNetworkConditions',
    slow
      ? { offline: false, latency: SLOW.latency, downloadThroughput: SLOW.down, uploadThroughput: SLOW.up }
      : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  );

  const requests = new Map();
  let lastActivity = Date.now();
  let loaded = false;
  onEvent = (m) => {
    const p = m.params;
    if (m.method === 'Network.requestWillBeSent') {
      requests.set(p.requestId, {
        url: p.request.url,
        type: p.type,
        bytes: 0,
        done: false,
        stream: false,
        cached: false,
      });
      lastActivity = Date.now();
    } else if (m.method === 'Network.responseReceived') {
      const r = requests.get(p.requestId);
      if (r) {
        r.type = p.type;
        r.stream = p.type === 'EventSource' || (p.response.mimeType ?? '').includes('event-stream');
        r.cached = !!p.response.fromDiskCache;
      }
    } else if (m.method === 'Network.requestServedFromCache') {
      const r = requests.get(p.requestId);
      if (r) r.cached = true;
    } else if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') {
      const r = requests.get(p.requestId);
      if (r) {
        r.done = true;
        r.bytes = r.cached ? 0 : (p.encodedDataLength ?? 0);
      }
      lastActivity = Date.now();
    } else if (m.method === 'Page.loadEventFired') loaded = true;
  };
  const work = async () =>
    Object.fromEntries(
      (await send('Performance.getMetrics')).metrics
        .filter((x) => /^(Script|Layout|RecalcStyle|Task)Duration$/.test(x.name))
        .map((x) => [x.name, x.value]),
    );
  const workBefore = await work();
  const started = Date.now();
  await send('Page.navigate', { url: base + path });
  const limit = slow ? 90_000 : 45_000;
  for (;;) {
    await sleep(100);
    const open = [...requests.values()].filter((r) => !r.done && !r.stream).length;
    if (loaded && open === 0 && Date.now() - lastActivity > 1000) break;
    if (Date.now() - started > limit) break;
  }
  onEvent = () => {};
  const page = await evaluate(`(() => {
    const m = window.__perf, paint = performance.getEntriesByType('paint'), nav = performance.getEntriesByType('navigation')[0];
    const fcp = paint.find((p) => p.name === 'first-contentful-paint')?.startTime ?? 0;
    const tbt = m.long.filter(([s]) => s >= fcp).reduce((a, [, d]) => a + Math.max(0, d - 50), 0);
    const api = performance.getEntriesByType('resource').filter((r) => r.name.includes('/api/') && r.initiatorType !== 'eventsource' && !/\\/api\\/(seen|click)/.test(r.name));
    return { fcp, lcp: m.lcp, lcpOf: m.lcpOf ?? '', cls: m.cls, shifts: m.shifts, tbt, long: m.long.length, over: Math.round(m.over ?? 0), tasks: m.long.map(([s, d]) => [Math.round(s), Math.round(d)]), ttfb: nav?.responseStart ?? 0, dcl: nav?.domContentLoadedEventEnd ?? 0,
      data: api.reduce((a, r) => Math.max(a, r.responseEnd), 0), handover: !document.documentElement.classList.contains('ssr-first'),
      reads: performance.getEntriesByType('resource').filter((r) => /\\/(api|assets)\\//.test(r.name)).map((r) => [r.name.replace(location.origin, '').replace(/-[\\w-]{8}\\./, '.'), Math.round(r.startTime), Math.round(r.responseEnd)]) };
  })()`);
  // Main-thread time the page cost, by what it went on (milliseconds, at the profile's CPU rate).
  const workAfter = await work();
  page.script = Math.round((workAfter.ScriptDuration - workBefore.ScriptDuration) * 1000);
  page.layout = Math.round((workAfter.LayoutDuration - workBefore.LayoutDuration) * 1000);
  page.style = Math.round((workAfter.RecalcStyleDuration - workBefore.RecalcStyleDuration) * 1000);
  const sum = { requests: 0, bytes: 0, js: 0, css: 0, font: 0, api: 0, doc: 0, img: 0, other: 0 };
  for (const r of requests.values()) {
    if (r.url.startsWith('data:') || r.stream) continue;
    sum.requests++;
    sum.bytes += r.bytes;
    sum[KIND(r.type, r.url)] += r.bytes;
  }
  return { ...sum, ...page };
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const round = (o) =>
  Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? (k === 'cls' ? +v.toFixed(3) : Math.round(v)) : v]),
  );

/** Frame cost of the office's room: how often it draws and what each frame costs the main thread. */
async function officeFrames() {
  await send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  const out = {};
  for (const [name, w, h] of [
    ['laptop', 1440, 900],
    ['wide', 2560, 1300],
  ]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: `${base}/office` });
    await sleep(6000);
    const before = Object.fromEntries((await send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    const frames = await evaluate(
      `new Promise((done) => { const ts = []; const tick = (t) => { ts.push(t); ts.length < 300 && performance.now() - ts[0] < 5000 ? requestAnimationFrame(tick) : done(ts); }; requestAnimationFrame(tick); })`,
    );
    const after = Object.fromEntries((await send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    const gaps = frames
      .slice(1)
      .map((t, i) => t - frames[i])
      .sort((a, b) => a - b);
    const n = gaps.length;
    out[name] = {
      frames: n,
      frame_ms_median: +gaps[Math.floor(n / 2)].toFixed(1),
      frame_ms_p95: +gaps[Math.floor(n * 0.95)].toFixed(1),
      script_ms_per_frame: +(((after.ScriptDuration - before.ScriptDuration) * 1000) / n).toFixed(2),
      task_ms_per_frame: +(((after.TaskDuration - before.TaskDuration) * 1000) / n).toFixed(2),
      layout_ms_per_frame: +(
        ((after.LayoutDuration + after.RecalcStyleDuration - before.LayoutDuration - before.RecalcStyleDuration) *
          1000) /
        n
      ).toFixed(2),
    };
  }
  return out;
}

/* ───────────────────────── the run ───────────────────────── */

const ROUTES = [
  ['home', '/'],
  ['search', `/search?q=${encodeURIComponent(QUERY)}`],
  ['wiki', '/wiki'],
  ['article', flag('article', '/a/1')],
  ['community', '/community'],
  ...(flag('thread') ? [['thread', encodeURI(flag('thread'))]] : []),
  ['blog', '/blog'],
  ...(flag('post') ? [['post', encodeURI(flag('post'))]] : []),
  ['documents', '/docs'],
  ['recent', '/recent'],
  ['office', '/office'],
  ['admin', '/admin'],
];
const only = flag('only');
const routes = only ? ROUTES.filter(([name]) => String(only).split(',').includes(name)) : ROUTES;
const PROFILES = [
  ['fast', { slow: false, viewport: [1440, 900] }],
  ['slow', { slow: true, viewport: [390, 844] }],
];

const result = { at: new Date().toISOString(), dist: DIST, runs: RUNS, slow: SLOW, pages: {} };
try {
  if (flag('office-frames')) result.office_frames = await officeFrames();
  else {
    for (const [name, path] of routes) {
      result.pages[name] = { path };
      for (const [profileName, profileOpts] of PROFILES) {
        const runs = profileOpts.slow ? Math.max(1, RUNS - 1) : RUNS;
        const cold = [];
        const warm = [];
        for (let i = 0; i < runs; i++) {
          cold.push(await load(path, { ...profileOpts, cold: true }));
          warm.push(await load(path, { ...profileOpts, cold: false }));
        }
        const pick = (list) =>
          round(
            Object.fromEntries(
              Object.keys(list[0])
                .filter((k) => typeof list[0][k] === 'number')
                .map((k) => [k, median(list.map((r) => r[k]))]),
            ),
          );
        // The first cold run's requests, each with when it began and ended: where a waterfall or a read asked twice shows.
        result.pages[name][profileName] = {
          cold: {
            ...pick(cold),
            lcpOf: cold[0].lcpOf,
            shifts: cold[0].shifts.slice(0, 6),
            handover: cold[0].handover,
            reads: cold[0].reads,
            tasks: cold[0].tasks,
          },
          warm: pick(warm),
        };
        const c = result.pages[name][profileName].cold;
        const w = result.pages[name][profileName].warm;
        console.log(
          `${name.padEnd(10)} ${profileName}  cold: ${c.requests} req ${(c.bytes / 1024).toFixed(0)} kB (js ${(c.js / 1024).toFixed(0)} css ${(c.css / 1024).toFixed(0)} font ${(c.font / 1024).toFixed(0)} api ${(c.api / 1024).toFixed(0)}) fcp ${c.fcp} lcp ${c.lcp} data ${c.data} tbt ${c.tbt} cls ${c.cls} [${c.lcpOf}]  |  warm: ${w.requests} req ${(w.bytes / 1024).toFixed(0)} kB fcp ${w.fcp} lcp ${w.lcp} data ${w.data} tbt ${w.tbt} cls ${w.cls}`,
        );
        // What moved, for a page whose layout shifted.
        for (const [at, value, moved] of c.shifts)
          console.log(`${''.padEnd(17)}shift ${value} at ${at}ms: ${(moved ?? []).join(' | ')}`);
      }
    }
  }
} finally {
  ws.close();
  chrome.kill();
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
if (flag('office-frames')) console.log(JSON.stringify(result.office_frames, null, 2));
if (flag('out')) await writeFile(flag('out'), JSON.stringify(result, null, 2));
// A stream the office page left open would keep the server, and so this script, from ending.
process.exit(0);
