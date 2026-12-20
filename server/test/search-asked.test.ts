/**
 * What a query asks about, apart from how it asks (search/asked.ts): the words that ask, request and talk are left
 * to the meaning search and the cross-encoder; the lexical search is given the rest, and the character pairs the
 * rest without its particles.
 */
import { describe, expect, it } from 'vitest';
import { bare, gramsOf, keyWords } from '../src/search/asked.ts';

describe('what a query asks about', () => {
  it('leaves out the words that ask, however they end', () => {
    expect(keyWords('이종현 누구야')).toBe('이종현');
    expect(keyWords('합참의장이 누구인가요?')).toBe('합참의장이');
    expect(keyWords('국방부 장관 누구예요')).toBe('국방부 장관');
    expect(keyWords('시간외근무수당은 얼마까지 받을 수 있어')).toBe('시간외근무수당은 받을 수');
    expect(keyWords('당직 근무는 언제부터')).toBe('당직 근무는');
  });

  it('cuts a question typed onto the word before it, digits inside or not', () => {
    expect(keyWords('합참의장누구야')).toBe('합참의장');
    expect(keyWords('제22보병사단장누구야')).toBe('제22보병사단장');
    // A word that only begins like one is not cut: 누구나 is a word, and a short word keeps what it has.
    expect(keyWords('누구나 신청')).toBe('신청');
    expect(keyWords('어디')).toBe('');
  });

  it('leaves out requests, talk and the now of a question', () => {
    expect(keyWords('현재 지상작전사령부 참모장 알려줘')).toBe('지상작전사령부 참모장');
    expect(keyWords('보존기간에 대해서 설명해 주세요')).toBe('보존기간에');
    expect(keyWords('who is the chairman of the joint chiefs')).toBe('chairman joint chiefs');
  });

  it('keeps every word of a query that does not ask', () => {
    expect(keyWords('국방 기록관리 훈령 제12조')).toBe('국방 기록관리 훈령 제12조');
    expect(keyWords('RD-200 보존기간')).toBe('RD-200 보존기간');
  });

  it('cuts a particle where a word is long enough to have one, and only there', () => {
    expect(bare('진영승은')).toBe('진영승');
    expect(bare('합참의장님')).toBe('합참의장');
    expect(bare('국방부의')).toBe('국방부');
    expect(bare('사단장께서')).toBe('사단장');
    // Two letters stay as they are: 회의, 정의, 국가 are words.
    expect(bare('회의')).toBe('회의');
    expect(bare('국가')).toBe('국가');
    expect(bare('RD-200')).toBe('RD-200');
  });

  it('reads the pairs of a question as its key words without their particles', () => {
    expect(gramsOf('진영승은 누구')).toBe('진영승');
    expect(gramsOf('합참의장이 누구야')).toBe('합참의장');
    // A query that only asks is read as it is, its ending aside.
    expect(gramsOf('누구야')).toBe('누구');
  });
});
