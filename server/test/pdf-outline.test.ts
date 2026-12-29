/**
 * The headings of a PDF by how they are printed (parse/pdf-outline.ts): the lines of a page with their size and face,
 * written out here.
 */
import { describe, expect, it } from 'vitest';
import { type PrintedLine, printedOutline } from '../src/parse/pdf-outline.ts';

const TEXT = '등대는 해가 지기 한 시간 전에 불을 켜고 해가 뜬 뒤에 끄며 그 시각을 장부에 적는다.';
/** Lines one under another, a new page where one is full; `text`, how large, and in what face. */
function doc(...said: Array<[text: string, size?: number, font?: string, more?: Partial<PrintedLine>]>): PrintedLine[] {
  let page = 1;
  let rel = 0.08;
  return said.map(([text, size = 10, font = 'GowunBatang', more = {}]) => {
    if (rel > 0.92) [page, rel] = [page + 1, 0.08];
    const line = { text, page, size, font, share: 1, rel, right: 60 + text.length * size * 0.8, ...more };
    rel += (size * 1.6) / 842;
    return line;
  });
}
const text = (n: number): Array<[string]> => Array.from({ length: n }, () => [TEXT]);
const headed = (lines: PrintedLine[]) =>
  printedOutline(lines).headings.map((h) => [
    h.level,
    lines
      .slice(h.from, h.to + 1)
      .map((l) => l.text)
      .join(' '),
  ]);

describe('headings by their print', () => {
  it('are larger than the text under them, a level to a size', () => {
    const lines = doc(
      ['등대 안내', 30],
      ...text(3),
      ['불을 켜기 전에', 18],
      ...text(2),
      ['유리 닦기', 13],
      ...text(3),
      ['기름 채우기', 13],
      ...text(3),
      ['안개가 낀 날', 18],
      ...text(3),
    );
    expect(headed(lines)).toEqual([
      [1, '불을 켜기 전에'],
      [2, '유리 닦기'],
      [2, '기름 채우기'],
      [1, '안개가 낀 날'],
    ]);
    // What stands over all of it is its title, and heads no part.
    expect(printedOutline(lines).title?.map((i) => lines[i]!.text)).toEqual(['등대 안내']);
  });

  it('are as large as the text and heavier, by what the face is called or by its number in the family', () => {
    for (const bold of ['GowunBatang-Bold', 'GowunBatang,Bold'])
      expect(
        headed(doc(...text(4), ['당번', 10, bold], ...text(3), ['장부', 10, bold], ...text(3))).map((h) => h[1]),
      ).toEqual(['당번', '장부']);
    const family = (n: number) => `HarbourGothic${n}`;
    const lines = doc(
      ...text(4).map(([t]): [string, number, string] => [t, 10, family(320)]),
      ['당번', 10, family(760)],
      ...text(3).map(([t]): [string, number, string] => [t, 10, family(320)]),
      ['장부', 10, family(760)],
      ...text(3).map(([t]): [string, number, string] => [t, 10, family(320)]),
    );
    expect(headed(lines).map((h) => h[1])).toEqual(['당번', '장부']);
  });

  it('take two lines, and stop where a number begins another', () => {
    const lines = doc(
      ...text(3),
      ['1. 안개가 짙어 지나는 배가', 14],
      ['등대를 보지 못할 때', 14],
      ...text(3),
      ['2. 바람이 셀 때', 14],
      ...text(3),
    );
    expect(headed(lines).map((h) => h[1])).toEqual([
      '1. 안개가 짙어 지나는 배가 등대를 보지 못할 때',
      '2. 바람이 셀 때',
    ]);
  });

  it('are none of what is printed large and says something else', () => {
    const none = (...said: Parameters<typeof doc>) => expect(headed(doc(...text(4), ...said, ...text(4)))).toEqual([]);
    // A sentence set large, a caption, a paragraph all in bold, figures in a row, a line that opens a sentence in bold.
    none(['등대는 밤을 지키는 사람의 것이다.', 16]);
    none(['그림 3 등대의 단면', 14]);
    none(...text(4).map(([t]): [string, number, string] => [t, 10, 'GowunBatang-Bold']));
    none(['12 34 56 등', 14]);
    none(['Lamp keepers. If you are one', 13], ['Night watch. If you keep it', 13]);
  });

  it('are not the entries of the contents, nor the running head printed over every page', () => {
    const lines = doc(
      ['차례', 18],
      ['불 켜기 ···· 3', 13],
      ['장부 적기 ···· 5', 13],
      ...text(3),
      ['불 켜기', 13],
      ...text(3),
      ['등대 안내서', 13, 'GowunBatang', { echo: true }],
      ['장부 적기', 13],
      ...text(3),
    );
    expect(headed(lines).map((h) => h[1])).toEqual(['불 켜기', '장부 적기']);
  });

  it('go on counting past a heading without a number', () => {
    const lines = doc(
      ['등대의 역사', 18],
      ...text(4),
      ['1. 처음 켠 불', 13],
      ...text(4),
      ['참고 문헌', 18],
      ...text(4),
      ['2. 새 등대', 13],
      ...text(4),
      ['항구의 역사', 18],
      ...text(4),
    );
    expect(headed(lines)).toEqual([
      [1, '등대의 역사'],
      [2, '1. 처음 켠 불'],
      [2, '참고 문헌'],
      [2, '2. 새 등대'],
      [1, '항구의 역사'],
    ]);
  });
});
