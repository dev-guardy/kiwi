/**
 * Text drawn into pictures: a page as a scanner would deliver it, and a slide that is only
 * an image. Both carry text that no parser can take out of the file; only a vision model can
 * read it, which is what these files are in the corpus to exercise.
 *
 * Drawn with @napi-rs/canvas (a dependency of the server) in Pretendard (a dependency of the
 * web app), so the result does not depend on the fonts of the machine it is built on.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const fromServer = createRequire(join(root, 'server/package.json'));
const fromWeb = createRequire(join(root, 'web/package.json'));

type Canvas = typeof import('@napi-rs/canvas');
const canvas = fromServer('@napi-rs/canvas') as Canvas;
const fonts = join(dirname(fromWeb.resolve('pretendard/package.json')), 'dist/public/static');
canvas.GlobalFonts.registerFromPath(join(fonts, 'Pretendard-Regular.otf'), 'DemoSans');
canvas.GlobalFonts.registerFromPath(join(fonts, 'Pretendard-Bold.otf'), 'DemoSansBold');

type Context = ReturnType<ReturnType<Canvas['createCanvas']>['getContext']>;

/** Break a line into pieces that fit `width`, at spaces where there are any. */
function wrap(g: Context, text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/(\s+)/)) {
    if (g.measureText(line + word).width <= width) {
      line += word;
      continue;
    }
    if (line.trim()) out.push(line.trim());
    line = word.trimStart();
    // A word longer than the line is cut where it must be.
    while (g.measureText(line).width > width) {
      let cut = line.length - 1;
      while (cut > 1 && g.measureText(line.slice(0, cut)).width > width) cut--;
      out.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line.trim()) out.push(line.trim());
  return out;
}

/** A small deterministic generator, so the speckle of a "scan" is the same on every build. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * One A4 page at 150 dots per inch, as a JPEG, the way an office scanner returns a signed
 * notice: off-white paper, slightly skewed, a little dust. The first line is the heading.
 */
export function scannedPage(lines: string[]): Uint8Array {
  const W = 1240;
  const H = 1754;
  const c = canvas.createCanvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = '#f6f4ee';
  g.fillRect(0, 0, W, H);
  g.save();
  g.translate(W / 2, H / 2);
  g.rotate((0.35 * Math.PI) / 180);
  g.translate(-W / 2, -H / 2);
  g.fillStyle = '#1d1d1d';
  g.textBaseline = 'top';
  let y = 150;
  const left = 120;
  const width = W - 2 * left;
  for (const [i, raw] of lines.entries()) {
    if (!raw.trim()) {
      y += 26;
      continue;
    }
    const heading = i < 3 && raw.trim().length > 0 && !/^\d/.test(raw);
    g.font = heading ? '38px DemoSansBold' : '29px DemoSans';
    const lineHeight = heading ? 58 : 46;
    for (const piece of wrap(g, raw.trim(), width)) {
      // Headings and the signature are centred, as on a printed notice.
      const centred = heading || /청장$|^\d{4}년 \d{1,2}월 \d{1,2}일$/.test(raw.trim());
      const x = centred ? (W - g.measureText(piece).width) / 2 : left;
      g.fillText(piece, x, y);
      y += lineHeight;
    }
  }
  g.restore();
  const next = random(20260615);
  g.fillStyle = 'rgba(60, 60, 60, 0.35)';
  for (let i = 0; i < 1400; i++)
    g.fillRect(Math.floor(next() * W), Math.floor(next() * H), 1 + Math.floor(next() * 2), 1 + Math.floor(next() * 2));
  return new Uint8Array(c.toBuffer('image/jpeg', 86));
}

/** A 16:9 slide picture with its text drawn in: the first line large, the others as a list. */
export function slidePicture(lines: string[]): Uint8Array {
  const W = 1600;
  const H = 900;
  const c = canvas.createCanvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = '#12355b';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#f2b134';
  g.fillRect(110, 250, 220, 8);
  g.fillStyle = '#ffffff';
  g.textBaseline = 'top';
  g.font = '84px DemoSansBold';
  g.fillText(lines[0] ?? '', 110, 130);
  let y = 320;
  for (const line of lines.slice(1)) {
    g.font = '52px DemoSans';
    g.fillText(line, 110, y);
    y += 96;
  }
  return new Uint8Array(c.toBuffer('image/png'));
}
