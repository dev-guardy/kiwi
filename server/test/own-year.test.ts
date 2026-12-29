/** The year a line gives for what a case says, where its source binds many (compile/own-year.ts). */
import { describe, expect, it } from 'vitest';
import { lineKey } from '../src/compile/human.ts';
import { type PassageYears, withOwnYears } from '../src/compile/own-year.ts';

const passage = (x: Partial<PassageYears>): PassageYears => ({ source: ['2020'], said: new Set(), title: '', ...x });
const PASSAGES: Record<string, PassageYears> = {
  crane: passage({ own: '2018', said: new Set(['2018', '2009']), title: '항만 질의응답집 제7집' }),
  gate: passage({ own: '2019', title: '항만 질의응답집 제7집' }),
  older: passage({ own: '2014', source: ['2016'], title: '항만 질의응답집 제6집' }),
  rule: passage({ title: '부두 운영 규정' }),
  letter: passage({ own: '2018', title: 'Replies to Enquiries, vol. 7' }),
};
const put = (text: string, theirs?: Set<string>) => withOwnYears(text, (id) => PASSAGES[id], theirs);

describe('the year of a case in a book of many', () => {
  it('stands where the line had that of the book', () => {
    expect(put('2020년 답변에 따르면 크레인은 밤에 세워 둘 수 있다[@crane].')).toBe(
      '2018년 답변에 따르면 크레인은 밤에 세워 둘 수 있다[@crane].',
    );
    expect(put('According to a reply of 2020, the crane may stand overnight [@letter].')).toBe(
      'According to a reply of 2018, the crane may stand overnight [@letter].',
    );
    // Each of two in one line by its own book, and a line that leads to a list by what the list cites.
    expect(put('2020년 답변은 허용하고 2016년 답변은 금한다[@crane][@older].')).toBe(
      '2018년 답변은 허용하고 2014년 답변은 금한다[@crane][@older].',
    );
    expect(put('2020년 답변은 이렇게 보았다.\n\n- 밤에는 세워 둔다[@crane].')).toBe(
      '2018년 답변은 이렇게 보았다.\n\n- 밤에는 세워 둔다[@crane].',
    );
  });

  it('is left where the book is meant, or a full date, or a year the passages have themselves', () => {
    for (const line of [
      '항만청의 2020년 질의응답집에 따르면 세워 둘 수 있다[@crane].',
      '2020년 4월 29일 나온 답변이다[@crane].',
      'Printed on 29 April 2020, it allows this [@letter].',
      '2009년 지침에 따른 답변이다[@crane].',
      '2020년 답변은 둘이다[@crane][@gate].',
      '2020년 개정으로 바뀌었다[@crane][@rule].',
      '자세히: [[2020년 답변]][@crane]',
      '2020년 답변이 있다.\n\n## 다음 절\n\n밤에는 세워 둔다[@crane].',
      '2020년 문서이다[@unknown].',
    ])
      expect(put(line)).toBe(line);
  });

  it('is left in a line a person wrote', () => {
    const line = '2020년 답변에 따르면 세워 둘 수 있다[@crane].';
    expect(put(line, new Set([lineKey(line)]))).toBe(line);
  });
});
