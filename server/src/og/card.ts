/**
 * The picture a link to a page shows where it is shared (Open Graph and Twitter cards, 1200×630): what the page is,
 * its title and the logo, on the site's own canvas and surface, so that a link pasted into a chat or a post looks like
 * the site it leads to. Drawn on the canvas the server already draws pages with (@napi-rs/canvas), in the brand's face:
 * Pretendard SemiBold, cut to Latin and the 2,350 common Hangul syllables (OFL-1.1, the licence beside this file); a
 * glyph it lacks is drawn from the system's fonts. Pure apart from the font, registered once.
 */
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts, Path2D, type SKRSContext2D } from '@napi-rs/canvas';
import { CARD } from './size.ts';

/** The site's colours, as the light theme sets them (web/src/styles.css). */
const INK = '#06080b';
const TEXT_2 = '#5c6676';
const TEXT_3 = '#66717f';
const CANVAS = '#f5f7fa';
const SURFACE = '#fefeff';
const LINE = '#e4e9f1';
const LOGO_LINE = '#ff420f';

/** The logo's drawing (web/src/components/brand.tsx), in its own units. */
const BIRD =
  'M156 641C109 620 78 570 78 510C78 367 237 277 364 368Q379 378 396 378C463 378 515 432 499 501Q494 520 500 537Q515 586 538 615Q537 653 542 695L513 626A9 9 0 1 0 508 628L536 694Q509 661 482 641Q471 601 435 559C424 545 410 555 382 537C335 511 344 593 274 632Q267 636 273 649L279 664Q280 668 289 668Q328 673 343 695H248Q256 677 255 671L247 650Q245 644 239 646Q218 651 192 650Q184 649 180 666Q178 671 185 672Q215 680 224 695H138L154 669Q166 644 156 641Z M410 492a30 30 0 1 0 60 0a30 30 0 1 0 -60 0Z';
const WORD =
  'M610 657Q601 657 601 648V428Q601 419 610 419H662Q671 419 671 428V544L720 490Q725 484 733 484H795Q806 484 798 494L733 562L803 647Q811 657 799 657H734Q727 657 722 650L671 582V648Q671 657 662 657Z M908 484H961Q969 484 970 492L989 587L1014 492Q1016 484 1024 484H1066Q1074 484 1076 492L1101 587L1120 492Q1121 484 1129 484H1180Q1190 484 1187 495L1144 649Q1142 657 1134 657H1078Q1070 657 1068 649L1044 563L1020 649Q1018 657 1010 657H954Q946 657 944 649L901 495Q898 484 908 484Z';
const LOGO = { x: 72, y: 325, w: 1207, h: 385 };

const FACE = 'KiWi Sans';
let registered = false;
function face(): string {
  if (!registered) {
    registered = true;
    GlobalFonts.registerFromPath(fileURLToPath(new URL('./Pretendard-SemiBold.subset.ttf', import.meta.url)), FACE);
  }
  return `"${FACE}", "NanumBarunGothic", "NanumGothic", "Apple SD Gothic Neo", sans-serif`;
}

/** The logo, `height` pixels high, its top left at (x, y). */
function drawLogo(ctx: SKRSContext2D, x: number, y: number, height: number): void {
  const k = height / LOGO.h;
  ctx.save();
  ctx.translate(x - LOGO.x * k, y - LOGO.y * k);
  ctx.scale(k, k);
  ctx.fillStyle = LOGO_LINE;
  ctx.beginPath();
  ctx.roundRect(533, 686, 185, 18, 9);
  ctx.fill();
  ctx.fillStyle = INK;
  ctx.fill(new Path2D(BIRD), 'evenodd');
  ctx.beginPath();
  ctx.arc(448, 507, 13.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fill(new Path2D(WORD));
  for (const cx of [850, 1238]) {
    ctx.beginPath();
    ctx.arc(cx, 437, 35, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(cx - 34, 484, 68, 173, 9);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Text broken into lines no wider than `width`: at spaces where it can, inside a word only where the word alone is
 * wider than a line (a long Korean compound, an address). At most `lines` lines, the last ending in "…" when cut.
 */
export function linesOf(text: string, width: number, lines: number, measure: (s: string) => number): string[] {
  const out: string[] = [];
  let line = '';
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const tried = line ? `${line} ${word}` : word;
    if (measure(tried) <= width) {
      line = tried;
      continue;
    }
    if (line) out.push(line);
    line = '';
    // A word wider than a line goes as far as it fits, the rest on the next.
    let rest = word;
    while (measure(rest) > width) {
      let n = rest.length - 1;
      while (n > 1 && measure(rest.slice(0, n)) > width) n--;
      out.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    line = rest;
  }
  if (line) out.push(line);
  if (out.length <= lines) return out;
  const kept = out.slice(0, lines);
  let last = kept[lines - 1]!;
  while (last && measure(`${last}…`) > width) last = last.slice(0, -1).trimEnd();
  kept[lines - 1] = `${last}…`;
  return kept;
}

function surface(ctx: SKRSContext2D): void {
  ctx.fillStyle = CANVAS;
  ctx.fillRect(0, 0, CARD.width, CARD.height);
  ctx.beginPath();
  ctx.roundRect(48, 48, CARD.width - 96, CARD.height - 96, 32);
  ctx.fillStyle = SURFACE;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = LINE;
  ctx.stroke();
}

export interface PageCard {
  /** What the page is, small above its title: "위키 · 규정 · 국방부", "커뮤니티 · 회계 · 질문". */
  kicker: string;
  title: string;
  /** Said at the foot, on the right: the site's line about itself. */
  tagline: string;
}

/** A page's card: its kind above, its title large (three lines at most), the logo and the site's line at the foot. */
export async function pageCard(card: PageCard): Promise<Buffer> {
  const font = face();
  const canvas = createCanvas(CARD.width, CARD.height);
  const ctx = canvas.getContext('2d');
  surface(ctx);
  const left = 120;
  const width = CARD.width - left * 2;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = TEXT_3;
  ctx.font = `600 30px ${font}`;
  const [kicker] = linesOf(card.kicker, width, 1, (s) => ctx.measureText(s).width);
  if (kicker) ctx.fillText(kicker, left, 164);
  // The title as large as fits in three lines: 64px, smaller only for a title that would be cut at that size.
  let size = 64;
  let lines: string[] = [];
  for (; size >= 48; size -= 4) {
    ctx.font = `600 ${size}px ${font}`;
    lines = linesOf(card.title, width, 3, (s) => ctx.measureText(s).width);
    if (!lines[lines.length - 1]?.endsWith('…')) break;
  }
  if (size < 48) size = 48;
  ctx.font = `600 ${size}px ${font}`;
  ctx.fillStyle = INK;
  const lead = Math.round(size * 1.28);
  lines.forEach((line, i) => {
    ctx.fillText(line, left, 164 + 36 + lead * (i + 1) - Math.round(size * 0.28));
  });
  drawLogo(ctx, left, 476, 52);
  ctx.fillStyle = TEXT_2;
  ctx.font = `600 26px ${font}`;
  ctx.textAlign = 'right';
  const [tagline] = linesOf(card.tagline, 600, 1, (s) => ctx.measureText(s).width);
  if (tagline) ctx.fillText(tagline, CARD.width - left, 520);
  return canvas.encode('png');
}

/** The site's own card, for a page with none of its own: the logo large, the site's line under it. */
export async function siteCard(tagline: string): Promise<Buffer> {
  const font = face();
  const canvas = createCanvas(CARD.width, CARD.height);
  const ctx = canvas.getContext('2d');
  surface(ctx);
  const height = 132;
  const logoWidth = (LOGO.w * height) / LOGO.h;
  drawLogo(ctx, (CARD.width - logoWidth) / 2, 196, height);
  ctx.fillStyle = TEXT_2;
  ctx.font = `600 36px ${font}`;
  ctx.textAlign = 'center';
  const [line] = linesOf(tagline, 920, 1, (s) => ctx.measureText(s).width);
  if (line) ctx.fillText(line, CARD.width / 2, 440);
  return canvas.encode('png');
}
