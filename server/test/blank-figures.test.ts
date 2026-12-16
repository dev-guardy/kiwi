import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { blankPixels, FigureSink, isBlank } from '../src/parse/figures.ts';

/** A white picture of w × h with what `draw` puts on it. */
const picture = (
  w: number,
  h: number,
  draw: (g: ReturnType<ReturnType<typeof createCanvas>['getContext']>) => void = () => {},
) => {
  const c = createCanvas(w, h);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  draw(g);
  return c;
};

describe('a picture that shows nothing', () => {
  it('is told from its pixels: all but a sliver of them one lightness', () => {
    const white = new Uint8Array(100 * 100 * 4).fill(255);
    expect(blankPixels(white)).toBe(true);
    // Ten dark pixels in ten thousand (a page number) are not something to look at; three hundred are.
    const dotted = white.slice();
    for (let k = 0; k < 10; k++) dotted.set([0, 0, 0, 255], k * 4);
    expect(blankPixels(dotted)).toBe(true);
    const drawn = white.slice();
    for (let k = 0; k < 300; k++) drawn.set([0, 0, 0, 255], k * 4);
    expect(blankPixels(drawn)).toBe(false);
    // One colour all over is blank whatever the colour; a gradient is not.
    expect(blankPixels(new Uint8Array(400).map((_, i) => (i % 4 === 3 ? 255 : 40)))).toBe(true);
    // Black on dark blue differs by little light and is drawn all the same.
    const blue = new Uint8Array(100 * 100 * 4);
    for (let k = 0; k < 10_000; k++) blue.set(k < 3000 ? [0, 0, 0, 255] : [0, 0, 204, 255], k * 4);
    expect(blankPixels(blue)).toBe(false);
    const ramp = new Uint8Array(256 * 4);
    for (let y = 0; y < 256; y++) ramp.set([y, y, y, 255], y * 4);
    expect(blankPixels(ramp)).toBe(false);
  });

  it('is told as a page shows it: drawn on white, reduced without losing a thin line', async () => {
    expect(await isBlank(picture(800, 600), 800, 600)).toBe(true);
    // A page number in a corner of an empty page.
    expect(
      await isBlank(
        picture(1200, 1600, (g) => {
          g.fillStyle = '#000';
          g.font = '20px sans-serif';
          g.fillText('23', 1150, 1580);
        }),
        1200,
        1600,
      ),
    ).toBe(true);
    // A chart: axes, a line and its labels.
    const chart = picture(800, 600, (g) => {
      g.strokeStyle = '#333';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(60, 20);
      g.lineTo(60, 560);
      g.lineTo(780, 560);
      g.moveTo(60, 500);
      g.lineTo(300, 300);
      g.lineTo(500, 350);
      g.lineTo(760, 80);
      g.stroke();
      g.fillStyle = '#000';
      g.font = '16px sans-serif';
      g.fillText('2019  2020  2021  2022', 120, 590);
    });
    expect(await isBlank(chart, 800, 600)).toBe(false);
    // One hairline across a picture larger than is looked at whole still counts once it is reduced.
    const hairlines = picture(4000, 3000, (g) => {
      g.strokeStyle = '#000';
      g.lineWidth = 1;
      for (let y = 100; y < 3000; y += 100) {
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(4000, y);
        g.stroke();
      }
    });
    expect(await isBlank(hairlines, 4000, 3000)).toBe(false);
    // Nothing but transparency is white on a page.
    expect(await isBlank(createCanvas(300, 200), 300, 200)).toBe(true);
  });

  it('is not kept as a figure, and is counted', async () => {
    const sink = new FigureSink();
    expect(await sink.add(new Uint8Array(picture(400, 300).toBuffer('image/png')))).toBeUndefined();
    expect(sink.skipped.blank).toBe(1);
    const kept = await sink.add(
      new Uint8Array(
        picture(400, 300, (g) => {
          g.fillStyle = '#246';
          g.fillRect(40, 40, 200, 120);
        }).toBuffer('image/png'),
      ),
    );
    expect(kept?.figure).toBeDefined();
    // A page given whole is read whatever it shows.
    expect(await sink.add(new Uint8Array(picture(400, 300).toBuffer('image/png')), { scan: true })).toBeDefined();
  });
});
