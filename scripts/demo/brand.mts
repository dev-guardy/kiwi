/**
 * The pictures of the agents for the README and the repository's social preview, drawn from the app's own pixel kiwis
 * (web/src/office/kiwi.ts) and the brand's face (Pretendard), so they look as the Office page does:
 *
 *   docs/brand/agents.png, docs/brand/agents.ko.png   each agent of a wiki: its kiwi, its name, how it works
 *   docs/brand/agents.gif                             the same kiwis at work, in a row (no words: one for both READMEs)
 *   docs/brand/social-preview.png                     1280×640, for the repository's settings (Social preview)
 *
 * A kiwi's look comes from its agent's id (web/src/office/cast.ts, lookFor), so the agents are read from a running
 * KiWi, the one the README's screenshots were taken from:
 *
 *   server/node_modules/.bin/tsx scripts/demo/brand.mts http://127.0.0.1:4100
 *
 * Their names and introductions are the example profiles' words in each language (server/src/i18n/*\/agents.ts),
 * found by the name the agent has there.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const fromServer = createRequire(join(root, 'server/package.json'));
const fromWeb = createRequire(join(root, 'web/package.json'));
type Canvas = typeof import('@napi-rs/canvas');
const canvas = fromServer('@napi-rs/canvas') as Canvas;
const fonts = join(dirname(fromWeb.resolve('pretendard/package.json')), 'dist/public/static');
canvas.GlobalFonts.registerFromPath(join(fonts, 'Pretendard-Regular.otf'), 'BrandSans');
canvas.GlobalFonts.registerFromPath(join(fonts, 'Pretendard-SemiBold.otf'), 'BrandSansSemi');
type Context = ReturnType<ReturnType<Canvas['createCanvas']>['getContext']>;

// The app draws a kiwi on a canvas of the page's own: here, one of the canvas package's.
(globalThis as { document?: unknown }).document = { createElement: () => canvas.createCanvas(48, 48) };
type Bird = { role: string; color: string; mark: number; action: string; dir: string };
const kiwi = (await import(pathToFileURL(join(root, 'web/src/office/kiwi.ts')).href)) as {
  drawBird: (bird: Bird, frame: number) => ReturnType<Canvas['createCanvas']>;
  PALETTE: readonly string[];
  ROLES: readonly string[];
};

/** The look of an agent, by its id: as the app gives it (web/src/office/cast.ts, lookFor). */
function lookFor(id: string): { color: string; mark: number; role: string } {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  return {
    color: kiwi.PALETTE[h % kiwi.PALETTE.length]!,
    mark: (h >>> 8) % 4,
    role: kiwi.ROLES[(h >>> 12) % kiwi.ROLES.length]!,
  };
}

/** The site's colours, as the light theme sets them (web/src/styles.css). */
const INK = '#06080b';
const TEXT_2 = '#5c6676';
const CANVAS = '#f5f7fa';
const SURFACE = '#fefeff';
const LINE = '#e4e9f1';

const base = process.argv[2] ?? 'http://127.0.0.1:4100';
const office = (await (await fetch(`${base}/api/agents`)).json()) as { editors: Array<{ id: string; name: string }> };
const words = {
  en: (await import(pathToFileURL(join(root, 'server/src/i18n/en/agents.ts')).href)).agents as Record<string, string>,
  ko: (await import(pathToFileURL(join(root, 'server/src/i18n/ko/agents.ts')).href)).agents as Record<string, string>,
};
/** The example profile an agent is, by the name it has in either language. */
const presetOf = (name: string) =>
  [...Object.entries(words.en), ...Object.entries(words.ko)]
    .find(([key, value]) => key.endsWith('.name') && key.startsWith('agents.preset.') && value === name)?.[0]
    .slice('agents.preset.'.length, -'.name'.length);
const agents = office.editors.flatMap((e) => {
  const preset = presetOf(e.name);
  return preset ? [{ id: e.id, preset, look: lookFor(e.id) }] : [];
});
if (!agents.length) throw new Error(`no agent of the example cast at ${base}`);
console.log(agents.map((a) => a.preset).join(', '));

/** The logo (web/src/components/brand.tsx, server/src/og/card.ts), `height` pixels high, its top left at (x, y). */
const BIRD =
  'M156 641C109 620 78 570 78 510C78 367 237 277 364 368Q379 378 396 378C463 378 515 432 499 501Q494 520 500 537Q515 586 538 615Q537 653 542 695L513 626A9 9 0 1 0 508 628L536 694Q509 661 482 641Q471 601 435 559C424 545 410 555 382 537C335 511 344 593 274 632Q267 636 273 649L279 664Q280 668 289 668Q328 673 343 695H248Q256 677 255 671L247 650Q245 644 239 646Q218 651 192 650Q184 649 180 666Q178 671 185 672Q215 680 224 695H138L154 669Q166 644 156 641Z M410 492a30 30 0 1 0 60 0a30 30 0 1 0 -60 0Z';
const WORD =
  'M610 657Q601 657 601 648V428Q601 419 610 419H662Q671 419 671 428V544L720 490Q725 484 733 484H795Q806 484 798 494L733 562L803 647Q811 657 799 657H734Q727 657 722 650L671 582V648Q671 657 662 657Z M908 484H961Q969 484 970 492L989 587L1014 492Q1016 484 1024 484H1066Q1074 484 1076 492L1101 587L1120 492Q1121 484 1129 484H1180Q1190 484 1187 495L1144 649Q1142 657 1134 657H1078Q1070 657 1068 649L1044 563L1020 649Q1018 657 1010 657H954Q946 657 944 649L901 495Q898 484 908 484Z';
function drawLogo(g: Context, x: number, y: number, height: number): void {
  const k = height / 385;
  g.save();
  g.translate(x - 72 * k, y - 325 * k);
  g.scale(k, k);
  g.fillStyle = '#ff420f';
  g.beginPath();
  g.roundRect(533, 686, 185, 18, 9);
  g.fill();
  g.fillStyle = INK;
  g.fill(new canvas.Path2D(BIRD), 'evenodd');
  g.beginPath();
  g.arc(448, 507, 13.5, 0, Math.PI * 2);
  g.fill();
  g.fill(new canvas.Path2D(WORD));
  for (const cx of [850, 1238]) {
    g.beginPath();
    g.arc(cx, 437, 35, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.roundRect(cx - 34, 484, 68, 173, 9);
    g.fill();
  }
  g.restore();
}

/** A kiwi, `scale` times its 48 pixels, its pixels kept square. */
function drawKiwi(g: Context, id: string, x: number, y: number, scale: number, action: string, frame: number): void {
  const look = lookFor(id);
  const bird = kiwi.drawBird({ ...look, action, dir: 'down' }, frame);
  g.imageSmoothingEnabled = false;
  g.drawImage(bird as never, x, y, 48 * scale, 48 * scale);
}

function lines(g: Context, text: string, width: number, max: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const tried = line ? `${line} ${word}` : word;
    if (g.measureText(tried).width <= width) line = tried;
    else {
      if (line) out.push(line);
      line = word;
    }
  }
  if (line) out.push(line);
  if (out.length > max) {
    const kept = out.slice(0, max);
    kept[max - 1] = `${kept[max - 1]!.replace(/[\s,.]*$/, '')}…`;
    return kept;
  }
  return out;
}

const out = join(root, 'docs/brand');

// Each agent: its kiwi on a tile of its colour, its name and how it works, three to a row.
for (const lang of ['en', 'ko'] as const) {
  const scale = 2;
  const cols = 3;
  const cardW = 520;
  const cardH = 176;
  const gap = 20;
  const pad = 28;
  const rows = Math.ceil(agents.length / cols);
  const w = pad * 2 + cols * cardW + (cols - 1) * gap;
  const h = pad * 2 + rows * cardH + (rows - 1) * gap;
  const c = canvas.createCanvas(w * scale, h * scale);
  const g = c.getContext('2d');
  g.scale(scale, scale);
  g.fillStyle = CANVAS;
  g.fillRect(0, 0, w, h);
  agents.forEach((a, i) => {
    const x = pad + (i % cols) * (cardW + gap);
    const y = pad + Math.floor(i / cols) * (cardH + gap);
    g.beginPath();
    g.roundRect(x, y, cardW, cardH, 16);
    g.fillStyle = SURFACE;
    g.fill();
    g.lineWidth = 1;
    g.strokeStyle = LINE;
    g.stroke();
    // The kiwi on a square of its own colour, softened.
    g.beginPath();
    g.roundRect(x + 20, y + 20, 136, 136, 14);
    g.fillStyle = `${a.look.color}26`;
    g.fill();
    drawKiwi(g, a.id, x + 20 + (136 - 48 * 2.5) / 2, y + 20 + (136 - 48 * 2.5) / 2 + 4, 2.5, 'idle', 0);
    const t = words[lang];
    g.fillStyle = INK;
    g.font = '600 24px BrandSansSemi';
    g.fillText(t[`agents.preset.${a.preset}.name`] ?? a.preset, x + 176, y + 58);
    g.fillStyle = TEXT_2;
    g.font = '400 18px BrandSans';
    lines(g, t[`agents.preset.${a.preset}.intro`] ?? '', cardW - 176 - 24, 3).forEach((line, k) => {
      g.fillText(line, x + 176, y + 92 + k * 27);
    });
  });
  const file = join(out, lang === 'en' ? 'agents.png' : 'agents.ko.png');
  writeFileSync(file, await c.encode('png'));
  console.log(file);
}

// The kiwis at work in a row, each at its own work, frame by frame: an animated picture with no words.
{
  const scale = 3;
  const step = 48 * scale + 12;
  const w = agents.length * step + 36;
  const h = 48 * scale + 36;
  const dir = join(tmpdir(), `kiwi-brand-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const frames = 8;
  for (let f = 0; f < frames; f++) {
    const c = canvas.createCanvas(w, h);
    const g = c.getContext('2d');
    g.fillStyle = CANVAS;
    g.fillRect(0, 0, w, h);
    agents.forEach((a, i) => {
      drawKiwi(g, a.id, 18 + i * step + 6, 18, scale, 'work', (f + i) % 4);
    });
    writeFileSync(join(dir, `f${f}.png`), await c.encode('png'));
  }
  const gif = join(out, 'agents.gif');
  execFileSync('magick', ['-delay', '20', '-loop', '0', join(dir, 'f*.png'), '-layers', 'Optimize', gif]);
  rmSync(dir, { recursive: true, force: true });
  console.log(gif);
}

// The repository's social preview: the logo, what KiWi is, and its agents along the foot.
{
  const w = 1280;
  const h = 640;
  const c = canvas.createCanvas(w, h);
  const g = c.getContext('2d');
  g.fillStyle = CANVAS;
  g.fillRect(0, 0, w, h);
  g.beginPath();
  g.roundRect(40, 40, w - 80, h - 80, 32);
  g.fillStyle = SURFACE;
  g.fill();
  g.lineWidth = 2;
  g.strokeStyle = LINE;
  g.stroke();
  drawLogo(g, 96, 104, 96);
  g.fillStyle = INK;
  g.font = '600 46px BrandSansSemi';
  g.fillText('The self-writing wiki for your documents', 96, 290);
  g.fillStyle = TEXT_2;
  g.font = '400 27px BrandSans';
  g.fillText('AI agents read your files, write cited pages, keep them current,', 96, 340);
  g.fillText('and answer people and LLMs from them. Open source.', 96, 380);
  const scale = 2;
  const step = (w - 192) / agents.length;
  agents.forEach((a, i) => {
    drawKiwi(g, a.id, 96 + i * step + (step - 48 * scale) / 2, 448, scale, 'idle', i % 4);
  });
  const file = join(out, 'social-preview.png');
  writeFileSync(file, await c.encode('png'));
  console.log(file);
}
