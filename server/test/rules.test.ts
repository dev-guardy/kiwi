/**
 * A file that holds several rules, each with articles of its own (segment/rules.ts): every rule cut at its articles
 * under its own name, and nothing taken for a rule that is an addendum's article or a contract form's. No database.
 */
import { describe, expect, it } from 'vitest';
import type { ParsedFile } from '../src/parse/types.ts';
import { ruleKey, ruleOf, rulesIn, withoutRule } from '../src/segment/rules.ts';
import { segmentFile } from '../src/segment/segmenter.ts';

const read = (lines: string[]) =>
  segmentFile({ format: 'txt', lines: lines.map((text) => ({ text })), warnings: [] } as unknown as ParsedFile)
    .segments;
const rule = (name: string, days: number, more: string[] = []) => [
  name,
  '제정 2020. 3. 2. 개정 2024. 5. 1.',
  '제1장 총칙',
  `제1조(목적) 이 규정은 별빛도서관의 ${name}에 필요한 사항을 정함을 목적으로 한다.`,
  '제2조(준용) 이 규정에서 정하지 아니한 사항은 도서관 운영 원칙에 따른다.',
  '제2장 운영',
  `제3조(기간) 기간은 ${days}일로 한다. 다만 제4조에 해당하는 경우에는 그러하지 아니하다.`,
  '제4조(연장) 관장은 기간을 한 번 늘릴 수 있다.',
  ...more,
  '부칙',
  '제1조(시행일) 이 규정은 2024년 5월 1일부터 시행한다.',
  '제2조(경과조치) 종전의 규정에 따라 한 처분은 이 규정에 따른 것으로 본다.',
];

describe('a file of several rules', () => {
  const book = [
    ...rule('자료 대출 규정', 14),
    '[별표 1] 연체료',
    '하루 100원',
    ...rule('시설 이용 규정', 30),
    ...rule('회원 관리 규정(내부용)', 365),
  ];

  it('is cut at the articles of each, under its name', () => {
    const segments = read(book);
    expect(segments.filter((s) => s.kind === 'article').map((s) => [s.key, s.path[0]])).toEqual(
      ['자료 대출 규정', '시설 이용 규정', '회원 관리 규정'].flatMap((name, k) =>
        [1, 2, 3, 4].map((n) => [ruleKey(`제${n}조`, k + 1), name]),
      ),
    );
    const third = segments.find((s) => s.key === '제3조 [2]')!;
    expect(third.label).toBe('시설 이용 규정 제3조(기간)');
    expect(third.path).toEqual(['시설 이용 규정', '제2장 운영']);
    expect(third.text).toContain('30일');
    // The appendix of the first rule ends where the second begins.
    expect(segments.find((s) => s.key === '별표 1')!.text).toBe('[별표 1] 연체료\n하루 100원');
    expect(segments.filter((s) => s.kind === 'addendum').map((s) => s.key)).toEqual([
      '부칙 1',
      '부칙 1 [2]',
      '부칙 1 [3]',
    ]);
  });

  it('goes by its own title and not by that of its first rule', () => {
    const header = (above: string[]) =>
      segmentFile({
        format: 'txt',
        lines: [...above, '자료 대출 규정', '별빛도서관훈령 제12호(2020. 3. 2.) 제정', ...book.slice(2)].map(
          (text) => ({ text }),
        ),
        warnings: [],
      } as unknown as ParsedFile).header;
    expect(header(['별빛도서관 규정 모음'])).toEqual({ title: '별빛도서관 규정 모음' });
    expect(header([])).toEqual({});
  });

  it('keeps an article two of them have word for word in each', () => {
    const same = read(book).filter((s) => s.text.startsWith('제2조(준용)'));
    expect(same).toHaveLength(3);
    expect(new Set(same.map((s) => s.norm_hash)).size).toBe(3);
  });

  it('is known where the rules have no name of a kind, by their first article', () => {
    const segments = read([...rule('자료 대출 규정', 14), ...rule('함께 쓰는 책상', 30)]);
    expect(segments.filter((s) => s.key === '제3조 [2]').map((s) => [s.label, s.path])).toEqual([
      ['제3조(기간)', ['제2장 운영']],
    ]);
  });

  it('is an act printed with its decree as well', () => {
    const segments = read([
      '열람실법',
      '[시행 2025. 3. 13.] [법률 제12호, 2024. 9. 13., 제정]',
      '제1조(목적) 이 법은 열람실의 자리를 고르게 쓰게 함을 목적으로 한다.',
      '제2조(배정) 자리는 온 차례대로 배정한다.',
      '제3조(정지) 두 번 어긴 사람은 이용을 정지할 수 있다.',
      '열람실법 시행령',
      '[시행 2025. 3. 13.] [대통령령 제34호, 2025. 1. 2., 제정]',
      '제1조(목적) 이 영은 열람실법에서 위임된 사항을 정함을 목적으로 한다.',
      '제2조(배정 시간) 배정 시간은 네 시간으로 한다.',
    ]);
    expect(segments.find((s) => s.key === '제2조 [2]')!.label).toBe('열람실법 시행령 제2조(배정 시간)');
  });
});

describe('a file of one rule', () => {
  const one = (more: string[]) => rulesIn([...rule('자료 대출 규정', 14), ...more].map((text) => ({ text })));

  it('is no more for the articles of its addenda', () => {
    expect(one([])).toEqual([]);
    expect(
      one([
        '부칙 <2025. 1. 1.>',
        '제1조(시행일) 이 규정은 공포한 날부터 시행한다.',
        '제2조(적용례) 새로 빌린 책부터 적용한다.',
      ]),
    ).toEqual([]);
  });

  it('is no more for a contract that stands in an appendix', () => {
    expect(
      one([
        '[별지 제1호서식] 자료 기증 계약서',
        '자료 기증 계약서',
        '제1조(목적) 이 계약은 기증 자료의 인도에 관한 사항을 정한다.',
        '제2조(인도) 기증자는 자료를 도서관에 넘긴다.',
        '제3조(보관) 도서관은 자료를 보관한다.',
      ]),
    ).toEqual([]);
  });

  it('is no more for the first article of another it quotes', () => {
    expect(
      one([
        '참고',
        '제1조(목적) 이 법은 열람실의 자리를 고르게 쓰게 함을 목적으로 한다.',
        '제9조(과태료) 과태료는 십만원으로 한다.',
      ]),
    ).toEqual([]);
  });
});

describe('the key of a passage of one rule among several', () => {
  it('says which, and is told from the part of a passage cut in several', () => {
    expect([ruleKey('제3조', 1), ruleKey('제3조', 2), ruleKey('별표 1 (2)#3', 2)]).toEqual([
      '제3조',
      '제3조 [2]',
      '별표 1 (2) [2]#3',
    ]);
    expect(['제3조', '제3조#2', '제3조 [2]', '별표 1 [12]#3'].map(ruleOf)).toEqual([1, 1, 2, 12]);
    expect(['제3조#2', '제3조 [2]', '별표 1 [12]#3'].map(withoutRule)).toEqual(['제3조#2', '제3조', '별표 1#3']);
  });
});
