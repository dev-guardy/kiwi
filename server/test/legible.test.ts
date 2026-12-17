/**
 * A picture drawn at a size its letters can be read at (llm/legible.ts): how much larger or smaller, and where a
 * tall one is cut into bands.
 */
import { describe, expect, it } from 'vitest';
import { bandsOf, READ_MAX_PIXELS, READ_SIDE, readInBands, readingScale } from '../src/llm/legible.ts';

describe('a picture sized for reading', () => {
  it('draws a small screenshot larger, until its shorter side is legible', () => {
    const s = readingScale(702, 757);
    expect(Math.round(702 * s)).toBe(READ_SIDE);
    expect(s).toBeGreaterThan(1.9);
  });

  it('leaves a large enough page as it is, and draws a huge photograph smaller to fit the window', () => {
    expect(readingScale(1654, 2339)).toBe(1);
    const s = readingScale(4000, 3000);
    expect(s).toBeLessThan(1);
    expect(4000 * 3000 * s * s).toBeLessThanOrEqual(READ_MAX_PIXELS + 1);
  });

  it('enlarges a tiny picture three times at the most', () => {
    expect(readingScale(100, 120)).toBe(3);
  });

  it('reads a long screenshot in bands, each cut on a blank row and drawn at full size', () => {
    const width = 702;
    const height = 5000;
    expect(readInBands(width, height)).toBe(true);
    // Lines of text 30 rows high with 10 blank rows between them.
    const ink = Array.from({ length: height }, (_, y) => (y % 40 < 30 ? 200 : 0));
    const { cuts, scale } = bandsOf(width, height, ink);
    expect(cuts.length).toBeGreaterThan(1);
    for (const c of cuts) expect(ink[c]).toBe(0);
    expect(Math.round(width * scale)).toBe(READ_SIDE);
    const edges = [0, ...cuts, height];
    for (let i = 1; i < edges.length; i++)
      expect(width * (edges[i]! - edges[i - 1]!) * scale * scale).toBeLessThanOrEqual(READ_MAX_PIXELS + 1);
  });

  it('reads a page of ordinary proportions whole', () => {
    expect(readInBands(702, 757)).toBe(false);
    expect(bandsOf(1654, 2339, []).cuts).toEqual([]);
  });
});
