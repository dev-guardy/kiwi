/**
 * Charts as pictures of a PDF page (parse/pdf-figures.ts): each cut out at its own size, under the name that stands
 * over or under it, with the figures of its axes. Pages drawn here by hand in page units; every name is made up.
 */
import { describe, expect, it } from 'vitest';
import { type Box, collectPainted, FIGURE_CAPTION, figureRegions, type Painted } from '../src/parse/pdf-figures.ts';

const PAGE = { width: 600, height: 800 };
const run = (str: string, x: number, y: number, h = 9) => ({
  str,
  x,
  y,
  h,
  w: [...str].reduce((w, ch) => w + (/[가-힣]/.test(ch) ? h : h * 0.5), 0),
});
const none: Painted = { images: [], paths: [] };
/** A plotted line, its frame's ticks and its bars, inside a box. */
const plotted = (b: Box): Painted['paths'] => [
  { ...b, y1: b.y1 + 10, y2: b.y2 - 5, shaped: true },
  { x1: b.x1, x2: b.x2, y1: b.y1, y2: b.y1, shaped: false },
  { x1: b.x1, x2: b.x1, y1: b.y1, y2: b.y2, shaped: false },
  { x1: b.x1 + 10, x2: b.x1 + 20, y1: b.y1, y2: b.y1 + 30, shaped: false },
];
/** Many short curves and strokes: a drawing told by its shape alone, with no name on the page. */
const drawing = (b: Box): Painted['paths'] =>
  Array.from({ length: 10 }, (_, i) => {
    const x = b.x1 + ((b.x2 - b.x1) * i) / 10;
    return { x1: x, x2: x + (b.x2 - b.x1) / 10, y1: b.y1, y2: b.y2, shaped: true };
  });

describe('what is painted, as far as it shows', () => {
  const OPS = {
    save: 1,
    restore: 2,
    clip: 3,
    eoClip: 4,
    transform: 5,
    constructPath: 6,
    stroke: 7,
    endPath: 8,
    paintImageXObject: 9,
    paintFormXObjectBegin: 10,
    paintFormXObjectEnd: 11,
  };
  const rect = (x: number, y: number, w: number, h: number) => [0, x, y, 1, x + w, y, 1, x + w, y + h, 1, x, y + h, 4];
  const page = (list: Array<[number, unknown]>) => ({
    fnArray: list.map(([fn]) => fn),
    argsArray: list.map(([, args]) => args),
  });

  it('a line drawn over all its years is taken inside the frame it is cut to, and what follows is free of the cut', () => {
    const painted = collectPainted(
      page([
        [OPS.save, null],
        [OPS.clip, null],
        [OPS.constructPath, [OPS.endPath, [rect(100, 100, 200, 100)]]],
        [OPS.constructPath, [OPS.stroke, [[0, -400, 120, 1, 900, 180]]]],
        [OPS.restore, null],
        [OPS.constructPath, [OPS.stroke, [[0, 320, 100, 1, 560, 180]]]],
      ]),
      OPS,
    );
    expect(painted.paths.map(({ x1, x2 }) => [x1, x2])).toEqual([
      [100, 300],
      [320, 560],
    ]);
  });

  it('a daily line of many short steps is a drawn line; ruled ones are not', () => {
    const [daily, ruled] = [
      [0, 100, 200, ...Array.from({ length: 30 }, (_, i) => [1, 100 + i * 0.8, 200 + i * 0.6]).flat()],
      rect(100, 300, 80, 40),
    ].map((path) => collectPainted(page([[OPS.constructPath, [OPS.stroke, [path]]]]), OPS).paths[0]!.shaped);
    expect([daily, ruled]).toEqual([true, false]);
  });
});

describe('charts set in a row under their names', () => {
  it('are a picture each, by the name over it, with its axis and without the note of its source', () => {
    const paths = [
      ...plotted({ x1: 70, y1: 560, x2: 280, y2: 670 }),
      ...plotted({ x1: 340, y1: 560, x2: 550, y2: 670 }),
    ];
    const text = [
      run('그림 3. 가람항 물동량', 50, 690),
      run('그림 4. 나루항 물동량', 320, 690),
      ...['90', '60', '30', '0'].map((t, i) => run(t, 55, 660 - i * 30)),
      ...['80', '60', '40', '20'].map((t, i) => run(t, 325, 660 - i * 30)),
      run('자료: 가람항만연구소', 50, 540),
      run('자료: 가람항만연구소', 320, 540),
    ];
    const found = figureRegions({ images: [], paths }, PAGE, 900, [], text);
    expect(found.map((f) => f.name?.text)).toEqual(['그림 3. 가람항 물동량', '그림 4. 나루항 물동량']);
    // The figures of the axis stand inside the picture, the note under it outside.
    for (const [f, axis] of [
      [found[0]!, 55],
      [found[1]!, 325],
    ] as const) {
      expect(f.x1).toBeLessThanOrEqual(axis);
      expect(f.y1).toBeGreaterThan(540);
    }
    expect(found[0]!.x2).toBeLessThan(320);
  });

  it('keep a name of two lines whole', () => {
    const text = [
      run('Figure 8. Berths used by day at the', 50, 690),
      run('north quay', 50, 678),
      ...['90', '60', '30', '0'].map((t, i) => run(t, 55, 650 - i * 25)),
    ];
    const [found] = figureRegions(
      { images: [], paths: plotted({ x1: 70, y1: 560, x2: 280, y2: 660 }) },
      PAGE,
      900,
      [],
      text,
    );
    expect(found?.name?.text).toBe('Figure 8. Berths used by day at the north quay');
  });
});

describe('a drawing with no name', () => {
  it('takes in the figures of its axes and the unit over them, not the words beyond', () => {
    const text = [
      run('(천 톤)', 78, 672),
      ...['40', '30', '20', '10'].map((t, i) => run(t, 86, 650 - i * 30)),
      ...['2024', '2025', '2026'].map((t, i) => run(t, 110 + i * 60, 540)),
      run('다음 절에서 자세히 다룬다', 110, 500),
    ];
    const [found] = figureRegions(
      { images: [], paths: drawing({ x1: 100, y1: 555, x2: 280, y2: 665 }) },
      PAGE,
      900,
      [],
      text,
    );
    expect(found).toMatchObject({ kind: 'drawing' });
    expect(found!.x1).toBeLessThanOrEqual(86);
    expect(found!.y2).toBeGreaterThan(672);
    expect(found!.y1).toBeLessThanOrEqual(540);
    expect(found!.y1).toBeGreaterThan(509);
  });

  it('is not a box drawn round paragraphs, nor the strip of colour behind their lines', () => {
    const lines = [
      '항만 안에서는 미리 정해 둔 길로만 다니도록 하고 그 밖의 길은 막는다',
      '작업이 끝나면 그날 안에 담당자에게 결과를 알리고 장부에 적어 둔다',
      '장비를 빌린 사람은 그날 안에 제자리로 돌려놓고 열쇠를 다시 맡긴다',
      '이상을 발견한 사람은 하던 일을 멈추고 바로 상황실에 먼저 알린다',
    ];
    const text = lines.map((l, i) => run(l, 110, 640 - i * 16));
    const box = { x1: 100, y1: 570, x2: 420, y2: 665 };
    const paths = [
      { ...box, shaped: true },
      ...lines.map((_, i) => ({ x1: 105, x2: 415, y1: 636 - i * 16, y2: 650 - i * 16, shaped: false })),
      ...Array.from({ length: 4 }, () => ({ ...box, shaped: true })),
    ];
    expect(figureRegions({ images: [], paths }, PAGE, 900, [], text)).toEqual([]);
  });
});

describe('names beside each other over or under pictures', () => {
  const images = [
    { x1: 60, y1: 500, x2: 270, y2: 620 },
    { x1: 330, y1: 500, x2: 540, y2: 620 },
  ];

  it('go each to its own picture', () => {
    const text = [run('[사진 1] 북쪽 창고', 100, 485), run('[사진 2] 남쪽 창고', 370, 485)];
    const found = figureRegions({ ...none, images }, PAGE, 900, [], text);
    expect(found.map((f) => f.name?.text)).toEqual(['[사진 1] 북쪽 창고', '[사진 2] 남쪽 창고']);
  });

  it('one name in the middle under two pictures is the name of both', () => {
    const text = [run('[사진 5] 정비 전과 정비 후', 245, 485)];
    const found = figureRegions({ ...none, images }, PAGE, 900, [], text);
    expect(found.map((f) => f.name?.text)).toEqual(['[사진 5] 정비 전과 정비 후', '[사진 5] 정비 전과 정비 후']);
  });
});

describe('the name of a figure', () => {
  it.each(
    ['그림 3. 처리 절차', '<그림 2>', '[사진 1] 창고', 'Figure 4', 'Chart 12: Berths', '도표 7. 물동량'].map((t) => [
      t,
    ]),
  )('%s names one', (t) => expect(FIGURE_CAPTION.test(`${t} `)).toBe(true));
  it.each(['[그림 3]을 참조하여', '그림 3 참조', '[그림 3]은 처리 절차를', '그림자 배역'].map((t) => [t]))(
    '%s points to one, or is none',
    (t) => expect(FIGURE_CAPTION.test(t)).toBe(false),
  );
});

describe('a page of a great many strokes', () => {
  const text = [run('그림 1. 시간대별 방문', 60, 700)];
  /** Tiles side by side, all of one size: a map of heat. */
  const tiles = (n: number): Painted['paths'] =>
    Array.from({ length: n * n }, (_, i) => {
      const [x, y, w] = [70 + (i % n) * (400 / n), 300 + Math.floor(i / n) * (380 / n), 400 / n];
      return { x1: x, x2: x + w, y1: y, y2: y + 380 / n, shaped: false };
    });
  /** Marks scattered over the page, eight to a place, each place apart from the next. */
  const marks = (places: number): Painted['paths'] =>
    Array.from({ length: places * 8 }, (_, i) => {
      const at = i % places;
      const [x, y] = [(at % 38) * 15 + 5, Math.floor(at / 38) * 20 + 5];
      return { x1: x, x2: x + 2, y1: y, y2: y + 2, shaped: true };
    });

  it('is read in time', () => {
    const began = performance.now();
    figureRegions({ images: [], paths: tiles(360) }, PAGE, 500, [], text);
    figureRegions({ images: [], paths: marks(1400) }, PAGE, 500, [], text);
    expect(performance.now() - began).toBeLessThan(3000);
  });
});
