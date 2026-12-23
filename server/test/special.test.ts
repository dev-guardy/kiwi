/**
 * What a passage does not say by itself: the special rule that changes it (segment/special.ts) and the picture it
 * breaks off at (search/beside.ts, brokenOff). Every rule here is made up. No model and no database.
 */
import { describe, expect, it } from 'vitest';
import { brokenOff, holeIn } from '../src/search/beside.ts';
import { generalRule, headingOf, specialIn } from '../src/segment/special.ts';

describe('a special rule', () => {
  it('is told by how its heading ends, and says what it is special in', () => {
    expect(headingOf('제31조의2(사서의 대출 한도에 관한 특례)')).toBe('사서의 대출 한도에 관한 특례');
    expect(specialIn('제31조의2(사서의 대출한도에 관한 특례)')).toEqual(['사서', '대출한도']);
    expect(specialIn('제8조(연체료의 적용 제외)')).toEqual(
      ['연체료'].filter((w) => w.length >= 4).length ? ['연체료'] : undefined,
    );
    expect(specialIn('제9조(열람실·자료실 이용시간의 예외)')).toEqual(['열람실', '자료실', '이용시간']);
  });

  it('is none that only speaks of one, or says nothing of what it is special in', () => {
    expect(specialIn('제12조(특례규정의 준용)')).toBeUndefined();
    expect(specialIn('제13조(특례 적용 기간)')).toBeUndefined();
    expect(specialIn('제14조(적용 특례)')).toBeUndefined();
    expect(specialIn('제15조(대출 한도)')).toBeUndefined();
    expect(specialIn('부칙 3')).toBeUndefined();
  });

  const article = (n: number, head: string, text: string) => ({
    key: `제${n}조`,
    label: `제${n}조(${head})`,
    text: `제${n}조(${head}) ${text}`,
  });

  it('changes the one article that holds its words, or the one headed by them', () => {
    const words = specialIn('제31조의2(사서의 대출한도에 관한 특례)')!;
    const limits = article(5, '이용 한도', '대출한도는 다음과 같다.\n사서: 20권\n회원: 5권');
    expect(generalRule(words, [article(4, '대출', '회원은 빌릴 수 있다.'), limits])).toBe('제5조');
    // Two articles hold the words, and neither is headed by them: nothing is surely meant.
    expect(generalRule(words, [limits, article(6, '연장', '사서는 대출한도를 넘겨 연장한다.')])).toBeUndefined();
    expect(generalRule(words, [limits, article(6, '사서의 대출한도', '사서의 대출한도는 따로 정한다.')])).toBe('제6조');
    expect(generalRule(words, [])).toBeUndefined();
  });

  it('is not itself what another is special to, and an article cut in parts is one', () => {
    const words = specialIn('제31조의2(사서의 대출한도에 관한 특례)')!;
    expect(
      generalRule(words, [article(31, '사서의 대출한도에 관한 특례', '사서의 대출한도는 30권으로 한다.')]),
    ).toBeUndefined();
    const part = (n: number) => ({
      key: `제5조#${n}`,
      label: `제5조(한도) (${n}/2)`,
      text: '사서의 대출한도는 20권이다.',
    });
    expect(generalRule(words, [part(1), part(2)])).toBe('제5조');
  });
});

describe('an article that breaks off', () => {
  it('is one that promises a table and goes on with something else, at the line that promises', () => {
    const line = '제7조(대출 기간) ① 회원별 대출 기간은 다음과 같다. 다만, 휴관일은 빼고 센다.';
    expect(brokenOff(`${line}\n② 관장은 기간을 늘릴 수 있다.`)).toBe(line.length);
    expect(brokenOff('제9조(보고 순서) 보고 순서는 다음과 같다.')).toBe(
      '제9조(보고 순서) 보고 순서는 다음과 같다.'.length,
    );
    expect(brokenOff('The loan periods are as follows:\nThe librarian may extend them.')).toBe(33 - 1);
  });

  it('is none that gives what it promises, or promises nothing', () => {
    expect(brokenOff('대출 기간은 다음 각 호와 같다.\n1. 회원: 14일\n2. 사서: 30일')).toBeUndefined();
    expect(brokenOff('대출 기간은 다음과 같다.\n| 회원 | 14일 |')).toBeUndefined();
    expect(brokenOff('대출 기간은 다음과 같다.\n가. 회원 14일')).toBeUndefined();
    expect(brokenOff('대출 기간은 14일로 한다.')).toBeUndefined();
  });

  it('has a hole there, when no picture of the table is held and no later part of the article has it', () => {
    const text = '제7조(대출 기간) 대출 기간은 다음과 같다.';
    expect(holeIn('제7조(대출 기간)', text, false)).toBe(text.length);
    expect(holeIn('제7조(대출 기간)', text, true)).toBeUndefined();
    expect(holeIn('제7조(대출 기간) (1/2)', text, false)).toBeUndefined();
    expect(holeIn('제7조(대출 기간) (2/2)', text, false)).toBe(text.length);
    expect(holeIn('제7조(대출 기간) (1/2)', `${text}\n② 관장은 기간을 늘린다.`, false)).toBe(text.length);
    // Prose promises things loosely.
    expect(holeIn('2. 조사 결과', '조사 결과는 다음과 같다.', false)).toBeUndefined();
  });
});
