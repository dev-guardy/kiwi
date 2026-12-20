/**
 * A picture drawn at a size its letters can be read at (llm/legible.ts): how large its lines of text are, what margin is
 * cut away, how much larger or smaller it is drawn, and where a large one is cut into bands.
 */
import { describe, expect, it } from 'vitest';
import {
  bandsOf,
  contentBox,
  letterHeight,
  READ_LETTER,
  READ_MAX_PIXELS,
  READ_SIDE,
  readingScale,
} from '../src/llm/legible.ts';

/** Rows of a strip with lines of text `line` rows high and `gap` blank rows between them, after `top` blank rows. */
const lines = (height: number, line: number, gap: number, top = 0) =>
  Array.from({ length: height }, (_, y) => (y >= top && (y - top) % (line + gap) < line ? 40 : 0));

describe('the lines of text in a picture', () => {
  it('measures them by the runs of drawn rows between blank ones', () => {
    expect(letterHeight([lines(900, 13, 11)])).toBe(13);
  });

  it('measures each strip apart, so that columns side by side with lines out of step do not run together', () => {
    const left = lines(900, 13, 11);
    const right = lines(900, 13, 11, 7);
    const together = left.map((n, y) => n + right[y]!);
    // Measured together the lines run into each other: too few blank rows to trust, or lines too tall.
    expect(letterHeight([together])).not.toBe(13);
    expect(letterHeight([left, right])).toBe(13);
  });

  it('finds none in a photograph, whose rows are hardly ever blank', () => {
    const texture = Array.from({ length: 900 }, (_, y) => (y % 37 === 0 ? 0 : 300));
    expect(letterHeight([texture, texture])).toBeUndefined();
  });

  it('finds none in a picture with too few lines to trust', () => {
    expect(letterHeight([lines(120, 13, 11)])).toBeUndefined();
  });
});

describe('the margin of a picture', () => {
  it('is cut away around what is drawn, keeping a little of it', () => {
    const rows = Array.from({ length: 1000 }, (_, y) => (y >= 100 && y < 600 ? 50 : 0));
    const cols = Array.from({ length: 800 }, (_, x) => (x >= 200 && x < 500 ? 50 : 0));
    const box = contentBox(rows, cols, 1600, 1000);
    expect(box.x).toBeLessThan(400);
    expect(box.x).toBeGreaterThan(370);
    expect(box.x + box.w).toBeGreaterThan(1000);
    expect(box.x + box.w).toBeLessThan(1030);
    expect(box.y).toBeLessThan(100);
    expect(box.y + box.h).toBeGreaterThan(600);
  });

  it('is cut past a window frame and a scroll bar along the edges', () => {
    const rows = Array.from({ length: 900 }, () => 50);
    const cols = Array.from({ length: 800 }, (_, x) => (x <= 1 || x >= 797 || (x >= 170 && x < 630) ? 400 : 0));
    const box = contentBox(rows, cols, 2000, 900);
    expect(box.x).toBeGreaterThan(380);
    expect(box.x + box.w).toBeLessThan(1620);
  });

  it('keeps a last line of text standing apart at the foot of a page', () => {
    // The body ends at row 1100, and one line stands alone at 1170 to 1198, well above the foot of the page.
    const rows = Array.from({ length: 2000 }, (_, y) => ((y >= 130 && y < 1100) || (y >= 1170 && y < 1198) ? 60 : 0));
    const cols = Array.from({ length: 800 }, (_, x) => (x >= 70 && x < 730 ? 90 : 0));
    const box = contentBox(rows, cols, 1414, 2000);
    expect(box.y + box.h).toBeGreaterThanOrEqual(1198);
  });

  it('is left alone when it is narrow, or when nothing is drawn', () => {
    const full = Array.from({ length: 800 }, (_, i) => (i > 10 && i < 790 ? 9 : 0));
    expect(contentBox(full, full, 800, 800)).toEqual({ x: 0, y: 0, w: 800, h: 800 });
    const blank = new Array<number>(800).fill(0);
    expect(contentBox(blank, blank, 800, 800)).toEqual({ x: 0, y: 0, w: 800, h: 800 });
  });
});

describe('a picture sized for reading', () => {
  it('draws a picture so that its lines of text are legible', () => {
    expect(readingScale(702, 757, 13)).toBeCloseTo(READ_LETTER / 13, 5);
  });

  it('leaves a page whose letters are large enough as it is, and draws a huge one smaller to fit the window', () => {
    expect(readingScale(1164, 1168, 28)).toBe(1);
    const s = readingScale(4000, 3000, 40);
    expect(s).toBeLessThan(1);
    expect(4000 * 3000 * s * s).toBeLessThanOrEqual(READ_MAX_PIXELS + 1);
  });

  it('draws a picture with no lines to measure until its shorter side is legible, three times at the most', () => {
    expect(Math.round(702 * readingScale(702, 757))).toBe(READ_SIDE);
    expect(readingScale(1654, 2339)).toBe(1);
    expect(readingScale(100, 120)).toBe(3);
  });

  it('reads a wide screenshot of small letters in bands, each cut on a blank row and drawn at full size', () => {
    const width = 1153;
    const height = 947;
    const ink = lines(height, 12, 12);
    const whole = readingScale(width, height, 12);
    const { cuts, scale } = bandsOf(width, height, ink, 12);
    expect(whole * 12).toBeLessThan(READ_LETTER);
    expect(cuts.length).toBeGreaterThan(0);
    for (const c of cuts) expect(ink[c]).toBe(0);
    expect(scale * 12).toBeCloseTo(READ_LETTER, 0);
    const edges = [0, ...cuts, height];
    for (let i = 1; i < edges.length; i++)
      expect(width * (edges[i]! - edges[i - 1]!) * scale * scale).toBeLessThanOrEqual(READ_MAX_PIXELS + 1);
  });

  it('reads a long screenshot with no lines measured in bands', () => {
    const width = 702;
    const height = 5000;
    const ink = Array.from({ length: height }, (_, y) => (y % 40 < 30 ? 200 : 0));
    const { cuts, scale } = bandsOf(width, height, ink);
    expect(cuts.length).toBeGreaterThan(1);
    expect(Math.round(width * scale)).toBe(READ_SIDE);
  });

  it('draws a picture so wide that a band would hold only a few lines smaller instead of cutting it thin', () => {
    const width = 9000;
    const height = 700;
    const { cuts, scale } = bandsOf(width, height, lines(height, 10, 10), 10);
    expect(scale * 10).toBeLessThan(READ_LETTER);
    const edges = [0, ...cuts, height];
    for (let i = 1; i < edges.length; i++) {
      // Six lines and the space under them at the least.
      expect(edges[i]! - edges[i - 1]!).toBeGreaterThanOrEqual(6 * 20);
      expect(width * (edges[i]! - edges[i - 1]!) * scale * scale).toBeLessThanOrEqual(READ_MAX_PIXELS + 1);
    }
  });

  it('reads a page of ordinary proportions whole', () => {
    expect(bandsOf(1654, 2339, []).cuts).toEqual([]);
    expect(bandsOf(1164, 1168, lines(1168, 28, 20), 28).cuts).toEqual([]);
  });
});
