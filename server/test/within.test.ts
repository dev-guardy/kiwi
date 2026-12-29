/** The parts of an article (segment/within.ts): what is asked for by paragraph, item and clause, and what an article lacks. Every rule here is made up. */
import { describe, expect, it } from 'vitest';
import { isDeleted, partAt, partName, partOf } from '../src/segment/within.ts';

const LOAN = [
  '제12조(대출 기한) ① 대출 기한은 두 주로 한다. 다만, 다음 각 호의 경우에는 그러하지 아니하다.',
  '1. 잡지',
  '2. 다음 각 목의 자료',
  '가. 지도',
  '나. 악보',
  '2의2. 신문',
  '② 제1항에도 불구하고 관장은 기한을 늘릴 수 있다. <개정 2021. 3. 2.>',
  '③ 연체한 사람은 대출하지 아니한다.',
].join('\n');

describe('a part named after a place', () => {
  it('is read as it is typed and as it is printed', () => {
    expect(partAt(' 2항')?.part).toEqual({ paragraph: 2 });
    expect(partAt('제1항제2호의2 나목에 따른')?.part).toEqual({ paragraph: 1, item: '2의2', clause: '나' });
    expect(partAt('③을 본다')?.part).toEqual({ paragraph: 3 });
    expect(partAt(' 3호')?.part).toEqual({ item: '3' });
    expect(partName({ paragraph: 1, item: '2의2', clause: '나' })).toBe('제1항제2호의2나목');
  });

  it('is not a word that begins so', () => {
    expect(partAt(' 3항목을 본다')).toBeUndefined();
    expect(partAt(' 5호봉')).toBeUndefined();
    expect(partAt(' 내용')).toBeUndefined();
  });
});

describe('what a part of an article says', () => {
  const says = (p: string) => partOf(LOAN, partAt(p)!.part);

  it('is its paragraph, its item and its clause, each to where the next begins', () => {
    expect(says('2항')).toEqual({
      text: '② 제1항에도 불구하고 관장은 기한을 늘릴 수 있다. <개정 2021. 3. 2.>',
    });
    expect(says('1항 2호')).toEqual({ text: '2. 다음 각 목의 자료\n가. 지도\n나. 악보' });
    expect(says('1항 2호의2')).toEqual({ text: '2의2. 신문' });
    expect(says('1항 2호 나목')).toEqual({ text: '나. 악보' });
  });

  it('is told apart from a part the article does not have', () => {
    expect(says('4항')).toEqual({ lacks: '제4항', of: 3 });
    expect(says('1항 9호')).toEqual({ lacks: '제9호', of: 3 });
    expect(partOf('제3조(휴관일) 매주 월요일은 쉰다.', { paragraph: 2 })).toEqual({ lacks: '제2항', of: 0 });
  });

  it('is the whole of an article with one paragraph, for its first', () => {
    expect(partOf('제3조(휴관일) 매주 월요일은 쉰다.', { paragraph: 1 })).toEqual({
      text: '제3조(휴관일) 매주 월요일은 쉰다.',
    });
  });

  it('is what comes before the second, where the mark of the first was left out', () => {
    const text = '제5조(대출) 한 사람이 다섯 권을 빌린다.\n1. 어린이는 열 권\n② 이 주 안에 돌려준다.';
    expect(partOf(text, { paragraph: 1 })).toEqual({
      text: '제5조(대출) 한 사람이 다섯 권을 빌린다.\n1. 어린이는 열 권',
    });
    expect(partOf(text, { paragraph: 2 })).toEqual({ text: '② 이 주 안에 돌려준다.' });
    expect(partOf(text, { paragraph: 3 })).toEqual({ lacks: '제3항', of: 2 });
  });

  it('is not claimed to be missing where the text shows no such marks', () => {
    expect(partOf('제3조(휴관일) 매주 월요일은 쉰다.', { item: '2' })).toBeUndefined();
    expect(partOf('제3조(휴관일) 다음과 같다.\n1. 월요일 2. 공휴일\n3. 개관기념일', { item: '2' })).toBeUndefined();
    expect(partOf('제3조(휴관일) ① 월요일은 쉰다 ② 관장이 달리 정할 수 있다.', { paragraph: 2 })).toBeUndefined();
  });

  it('is an article of an addendum, up to the next', () => {
    const addendum =
      '부칙 <제31호, 2021. 3. 2.>\n제1조(시행일) 이 규정은 공포한 날부터 시행한다.\n제2조(경과조치) 종전의 대출은 종전에 따른다.';
    expect(partOf(addendum, { article: '제2조' })).toEqual({ text: '제2조(경과조치) 종전의 대출은 종전에 따른다.' });
    expect(partOf(addendum, { article: '제5조' })).toEqual({ lacks: '제5조' });
  });
});

describe('a deleted article', () => {
  it('is one whose text says so and nothing else', () => {
    expect(isDeleted('제27조 삭제 <2011. 5. 24.>')).toBe(true);
    expect(isDeleted('제27조(휴관) 삭제')).toBe(true);
    expect(isDeleted('제27조 <삭제>')).toBe(true);
    expect(isDeleted('제27조(기록의 삭제) 기록은 다섯 해 뒤 지운다.')).toBe(false);
    expect(isDeleted('제27조(파기) 삭제한 기록은 되살리지 아니한다.')).toBe(false);
  });
});
