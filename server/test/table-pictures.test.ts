/**
 * Pictures put back in the tables a page copied (compile/table-pictures.ts): written without them, as no model
 * is shown a picture's token, a page's table gets its passage's pictures where they stood when it is read.
 */
import { describe, expect, it } from 'vitest';
import { placeCellPictures } from '../src/compile/table-pictures.ts';

const P1 = '{{그림:1111111111111111}}';
const P2 = '{{그림:2222222222222222}}';
const P3 = '{{그림:3333333333333333}}';

/** A roster as a PDF table reads: a post, its holder's photograph, name and school; a post held with another runs on. */
const roster = {
  id: 'seg_roster',
  text: [
    '6.1. 대장',
    '| 직책 | 사진 | 이름 | 출신 |',
    `| 합동참모의장 | ${P1} | 공군 대장 진영승 | 공사 39기 |`,
    '| 겸 통합방위본부장[10] | | 공군 대장 진영승 | 공사 39기 |',
    `| 육군참모총장 | ${P2} | 육군 대장 권대원 | 학군 30기[11] |`,
    `| 해군참모총장 | ${P3} | 해군 대장 김경률 | 해사 47기 |`,
  ].join('\n'),
};
const cite = '[@seg_roster]';

describe('a table a page copied from a passage with pictures', () => {
  it('gets back the column the writer left out, where the passage had it, with each row’s picture', () => {
    const body = [
      '## 현역 대장',
      '',
      '| 직책 | 이름 | 출신 |',
      '|---|---|---|',
      `| 합동참모의장 겸 통합방위본부장 | 공군 대장 진영승 | 공사 39기 ${cite} |`,
      `| 육군참모총장 | 육군 대장 권대원 | 학군 30기 ${cite} |`,
      `| 해군참모총장 | 해군 대장 김경률 | 해사 47기 ${cite} |`,
      '',
      `서열은 대통령령으로 고정되었다${cite}.`,
    ].join('\n');
    expect(placeCellPictures(body, [roster])).toBe(
      [
        '## 현역 대장',
        '',
        '| 직책 | 사진 | 이름 | 출신 |',
        '| --- | --- | --- | --- |',
        `| 합동참모의장 겸 통합방위본부장 | ${P1} | 공군 대장 진영승 | 공사 39기 ${cite} |`,
        `| 육군참모총장 | ${P2} | 육군 대장 권대원 | 학군 30기 ${cite} |`,
        `| 해군참모총장 | ${P3} | 해군 대장 김경률 | 해사 47기 ${cite} |`,
        '',
        `서열은 대통령령으로 고정되었다${cite}.`,
      ].join('\n'),
    );
  });

  it('fills a column the page kept empty, in its own language, and changes nothing the second time', () => {
    const body = [
      '| Post | Photo | Name |',
      '|---|---|---|',
      `| 육군참모총장 | | 육군 대장 권대원 ${cite} |`,
      `| 해군참모총장 | | 해군 대장 김경률 ${cite} |`,
    ].join('\n');
    const once = placeCellPictures(body, [roster]);
    expect(once.split('\n').slice(2)).toEqual([
      `| 육군참모총장 | ${P2} | 육군 대장 권대원 ${cite} |`,
      `| 해군참모총장 | ${P3} | 해군 대장 김경률 ${cite} |`,
    ]);
    expect(placeCellPictures(once, [roster])).toBe(once);
  });

  it('gives no picture to a row two passage rows say equally well, to a table citing elsewhere, or by a shared rank', () => {
    const twins = {
      id: 'seg_twins',
      text: ['| 직책 | 사진 | 이름 |', `| 참모장 | ${P1} | 갑 |`, `| 참모장 | ${P2} | 갑 |`].join('\n'),
    };
    const same = ['| 직책 | 이름 |', '|---|---|', '| 참모장 | 갑 [@seg_twins] |'].join('\n');
    expect(placeCellPictures(same, [twins])).toBe(same);
    const elsewhere = [
      '| 직책 | 이름 | 출신 |',
      '|---|---|---|',
      '| 육군참모총장 | 육군 대장 권대원 | 학군 30기 [@seg_other] |',
    ].join('\n');
    expect(placeCellPictures(elsewhere, [roster])).toBe(elsewhere);
    // Only the rank and the school are shared: another row, not this one.
    const other = ['| 직책 | 이름 | 출신 |', '|---|---|---|', `| 군수사령관 | 대장 | 해사 47기 ${cite} |`].join('\n');
    expect(placeCellPictures(other, [roster])).toBe(other);
  });

  it('gives a row a post held with another runs on in nothing of the photograph of the row above it', () => {
    // As a page once copied only the rows that run on: the holder and school are the row above's too.
    const body = [
      '| 직책 | 사진 | 이름 | 출신 |',
      '|---|---|---|---|',
      `| 겸 통합방위본부장 | | 공군 대장 진영승 | 공사 39기 ${cite} |`,
    ].join('\n');
    expect(placeCellPictures(body, [roster])).toBe(body);
  });

  it('puts a picture beside words in its cell with those words, and leaves rows the page wrote as sentences', () => {
    const flags = {
      id: 'seg_flags',
      text: ['| 나라 | 수도 |', `| ${P1} 대한민국 | 서울 |`, `| ${P2} 일본 | 도쿄 |`].join('\n'),
    };
    const body = [
      '| 나라 | 수도 |',
      '|---|---|',
      '| 대한민국 | 서울 [@seg_flags] |',
      '',
      '일본의 수도는 도쿄이다[@seg_flags].',
    ].join('\n');
    expect(placeCellPictures(body, [flags])).toBe(
      [
        '| 나라 | 수도 |',
        '| --- | --- |',
        `| ${P1} 대한민국 | 서울 [@seg_flags] |`,
        '',
        '일본의 수도는 도쿄이다[@seg_flags].',
      ].join('\n'),
    );
  });
});
