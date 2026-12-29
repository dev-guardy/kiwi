/**
 * A table set as a picture, read with every row it prints (llm/vision.ts), and what is put in place of an older reading
 * of a picture (segment/segmenter.ts). The tables are made up, and drawn with blocks for letters.
 */
import { createCanvas } from '@napi-rs/canvas';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({
  figure: { kind: 'table', description: '', text: '' },
  /** What copying the picture out as a page gives: the whole of it first, then each half. */
  pages: [] as string[],
  asked: [] as string[],
}));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { purpose: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push(o.purpose);
    return schema.parse(model.figure);
  }),
  chat: vi.fn(async (o: { purpose: string }) => {
    model.asked.push(o.purpose);
    return { text: model.pages.shift() ?? '' };
  }),
}));

import { legible, linesIn, printedLines, sharpen, wantedScale } from '../src/llm/legible.ts';
import { pipedRows, readFigure, rowsRead, withoutCells } from '../src/llm/vision.ts';
import { figureTextReread } from '../src/segment/segmenter.ts';

/** A ruled table of `rows` rows, each with one line of blocks in both its columns. */
function drawn(rows: number, row = 24): { mime: string; data: Uint8Array } {
  const [w, h] = [480, rows * row + 1];
  const c = createCanvas(w, h);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#000';
  for (let r = 0; r <= rows; r++) g.fillRect(0, r * row, w, 1);
  for (const x of [0, 240, w - 1]) g.fillRect(x, 0, 1, h);
  for (let r = 0; r < rows; r++)
    for (const from of [12, 260]) for (let i = 0; i < 9; i++) g.fillRect(from + i * 14, r * row + 7, 9, 10);
  return { mime: 'image/png', data: new Uint8Array(c.toBuffer('image/png')) };
}

const SIZES = [
  '| 게시판 | 크기 |',
  '| 정문 | 3.0m |',
  '| 본관 | 2.9m |',
  '| 별관 | 2.7m |',
  '| 창고 | 2.1m |',
  '| 주차장 | 1.8m |',
];
const table = (rows: readonly string[]) => [rows[0], '|---|---|', ...rows.slice(1)].join('\n');
/** The same with two rows run into one, every size below them beside the wrong place. */
const RUN_TOGETHER = [SIZES[0]!, '| 정문 본관 | 3.0m |', '| 별관 | 2.9m |', '| 창고 | 2.7m |', '| 주차장 | 2.1m |'];

beforeEach(() => {
  model.pages = [];
  model.asked = [];
});

describe('the lines a picture of a table prints', () => {
  it('are counted without the rules between its rows and beside its columns', async () => {
    expect(await linesIn(drawn(6))).toBe(6);
    expect(await linesIn(drawn(11))).toBe(11);
  });

  it('are those of the strip that has the most, and none where nothing can be told', async () => {
    const line = (n: number) => Array.from({ length: 200 }, (_, y) => (y % 20 < 10 && y < n * 20 ? 9 : 0));
    expect(printedLines([line(4), line(7), line(2)])).toBe(7);
    expect(printedLines([new Array<number>(200).fill(50)])).toBe(0);
    expect(await linesIn({ mime: 'image/png', data: new Uint8Array([1, 2, 3]) })).toBe(0);
  });
});

describe('a table read from a picture', () => {
  it('is copied out once more when it has fewer rows than are printed', async () => {
    model.figure = { kind: 'table', description: '게시판의 크기를 적은 표이다.', text: table(RUN_TOGETHER) };
    model.pages = [table(SIZES)];
    const read = await readFigure(drawn(6), {});
    expect(rowsRead(read.text)).toEqual(SIZES);
    expect(model.asked).toEqual(['vision.figure', 'vision.page']);
  });

  it('is copied in halves when the copy of the whole runs the same rows together', async () => {
    model.figure = { kind: 'table', description: '', text: `표 3\n${table(RUN_TOGETHER)}\n비고: 가로 기준` };
    model.pages = [table(RUN_TOGETHER), SIZES.slice(0, 3).join('\n'), SIZES.slice(3).join('\n')];
    const read = await readFigure(drawn(6), {});
    expect(rowsRead(read.text)).toEqual(SIZES);
    // Its title above and the note below it are of the first copy.
    expect(read.text.startsWith('표 3\n|')).toBe(true);
    expect(read.text.endsWith('\n비고: 가로 기준')).toBe(true);
  });

  it('stays as it was read when it has all its rows, or when no copy has more', async () => {
    model.figure = { kind: 'table', description: '', text: table(SIZES) };
    expect((await readFigure(drawn(6), {})).text).toBe(table(SIZES));
    expect(model.asked).toEqual(['vision.figure']);
    // Two lines to a cell: fewer rows than lines, and no copy finds another.
    model.figure = { kind: 'table', description: '', text: table(SIZES.slice(0, 3)) };
    model.pages = [table(SIZES.slice(0, 3)), SIZES.slice(0, 2).join('\n'), SIZES[2]!];
    expect((await readFigure(drawn(6), {})).text).toBe(table(SIZES.slice(0, 3)));
    // A copy with rows nobody printed is not believed either.
    model.pages = [table([...SIZES, ...SIZES]), '', ''];
    expect((await readFigure(drawn(6), {})).text).toBe(table(SIZES.slice(0, 3)));
  });

  it('has its rows closed where the model left the bars off, and leaves other lines alone', () => {
    expect(pipedRows('요금\n구분 | 어른 | 학생\n평일 | 900 | 500\n주말 | 1,200 | 700\n현금만')).toBe(
      '요금\n| 구분 | 어른 | 학생 |\n| --- | --- | --- |\n| 평일 | 900 | 500 |\n| 주말 | 1,200 | 700 |\n현금만',
    );
    expect(pipedRows('처음 | 이전 | 다음')).toBe('처음 | 이전 | 다음');
    expect(pipedRows(table(SIZES))).toBe(table(SIZES));
  });

  it('is described without its cells said over, which a description gets wrong', () => {
    const about = '게시판이 있는 곳과 그 크기를 적은 표이다.';
    expect(withoutCells(`${about} 본관은 3.0m, 별관은 2.9m 이하로 적혀 있다.`, SIZES)).toBe(about);
    // A total that no cell holds is news, and one sentence is always left.
    expect(withoutCells(`${about} 여섯 곳을 더하면 12.5m이고 가장 큰 것은 3.0m이다.`, SIZES)).toContain('12.5m');
    expect(withoutCells('정문은 3.0m, 본관은 2.9m이다.', SIZES)).toBe('정문은 3.0m, 본관은 2.9m이다.');
  });
});

describe('a small picture drawn for reading', () => {
  it('is drawn larger where it was kept without loss than where it was compressed', async () => {
    expect(wantedScale(480, 200, 10, true)).toBe(4);
    expect(wantedScale(480, 200, 10)).toBe(2.8);
    expect(wantedScale(480, 200, 60, true)).toBe(1);
    const { loadImage } = await import('@napi-rs/canvas');
    const [whole] = await legible(drawn(8), { bands: false });
    expect((await loadImage(Buffer.from(whole!.data))).width).toBeGreaterThan(480 * 3.5);
    expect(await legible(drawn(8), { bands: false, halves: true })).toHaveLength(2);
  });

  it('has its edges made steeper, and its even ground left as it is', () => {
    const [w, h] = [12, 5];
    const px = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) px.set([...new Array<number>(3).fill(i % w < 6 ? 100 : 160), 255], i * 4);
    sharpen(px, w, h, 1, 0.9);
    const row = Array.from({ length: w }, (_, x) => px[(2 * w + x) * 4]!);
    expect(row.slice(0, 5)).toEqual([100, 100, 100, 100, 100]);
    expect(row[5]).toBeLessThan(100);
    expect(row[6]).toBeGreaterThan(160);
    expect(row.slice(7)).toEqual([160, 160, 160, 160, 160]);
    expect(px[3]).toBe(255);
  });
});

describe('a passage of a picture read again', () => {
  const was = { description: '게시판 크기 표이다.', text: RUN_TOGETHER.join('\n') };
  const now = { kind: 'table', description: '게시판의 크기를 적은 표이다.', text: SIZES.join('\n') };
  const passage = (r: { description: string; text: string }) =>
    `[그림] 표 3. 게시판\n문서에 적힌 말\n${r.description}\n그림 속 글자:\n${r.text}`;

  it('keeps its caption and the words of its document, and takes the new reading', () => {
    expect(figureTextReread(passage(was), was, now)).toBe(passage(now));
    expect(figureTextReread('[그림] 표 3. 게시판', {}, now)).toBe(
      `[그림] 표 3. 게시판\n${now.description}\n그림 속 글자:\n${now.text}`,
    );
  });

  it('is left alone where the older reading does not stand in it', () => {
    expect(figureTextReread('[그림] 표 3\n다른 설명이다.', was, now)).toBeNull();
    expect(figureTextReread('그림이 아닌 글이다.', was, now)).toBeNull();
  });
});
