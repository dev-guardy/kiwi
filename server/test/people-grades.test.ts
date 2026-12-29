import { describe, expect, it } from 'vitest';
import { agreed } from '../src/people/grades.ts';
import { strongest } from '../src/people/strength.ts';

const GRADES = ['사장', '전무', '상무', '부장', '과장', '사원'];
const answer = (classes: Record<string, string[]>, order = GRADES) => ({
  ladders: [],
  order,
  classes: Object.entries(classes).map(([words, grades]) => ({ words: words.split(','), grades })),
});
const classOf = (l: ReturnType<typeof agreed>, word: string) => l.classes.find((c) => c.words.includes(word))?.grades;

describe('the order of grades', () => {
  it('is what the lists show of who comes before whom', () => {
    const won = new Map([
      [
        '부장',
        new Map([
          ['과장', 5],
          ['사원', 3],
        ]),
      ],
      [
        '과장',
        new Map([
          ['사원', 6],
          ['부장', 1],
        ]),
      ],
    ]);
    expect(strongest(['사원', '과장', '부장'], won)).toEqual(['부장', '과장', '사원']);
  });

  it('is the average of the answers, and a grade one leaves out stays where it was', () => {
    const order = ['사장', '전무', '부장', '상무', '과장', '사원'];
    const { order: got } = agreed(GRADES, [
      answer({}),
      answer({}),
      answer({}, order),
      answer(
        {},
        GRADES.filter((g) => g !== '상무'),
      ),
    ]);
    expect(got).toEqual(GRADES);
  });
});

describe('what several grades are called together', () => {
  const top = ['사장', '전무', '상무'];
  it('is what two answers say', () => {
    const l = agreed(GRADES, [
      answer({ '임원,경영진': top }),
      answer({ 임원: top }),
      answer({ 간부: ['부장', '과장'] }),
    ]);
    expect(classOf(l, '임원')).toEqual(top);
    // Said once, but of the grades another answer has under another word.
    expect(classOf(l, '경영진')).toEqual(top);
    expect(classOf(l, '간부')).toBeUndefined();
  });

  it('is not what a slip lumps together, where as many answers have it apart', () => {
    const lumped = answer({ '임원,간부': [...top, '부장', '과장'] });
    const apart = answer({ 임원: top, 간부: ['부장', '과장'] });
    const l = agreed(GRADES, [lumped, apart, lumped, apart]);
    expect(classOf(l, '임원')).toEqual(top);
    expect(classOf(l, '간부')).toEqual(['부장', '과장']);
  });

  it('is no word for everybody, and none that is about one grade', () => {
    const l = agreed(GRADES, [
      answer({ 직원: GRADES, '부장급 이상': [...top, '부장'] }),
      answer({ 직원: GRADES, '부장급 이상': [...top, '부장'] }),
    ]);
    expect(l.classes).toEqual([]);
  });
});
