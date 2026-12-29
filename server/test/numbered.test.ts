/** Pages, slides, chapters and sections asked for by number (search/numbered.ts, search/places.ts). Every source here is made up. */
import { describe, expect, it } from 'vitest';
import { headingsOf, isDivision, isWithin, pagesBeside, pagesOf } from '../src/search/numbered.ts';
import { placesIn } from '../src/search/places.ts';

const said = (q: string) => placesIn(q).places.map((p) => [p.before, ...p.keys]);

describe('a page or a slide asked for by its number', () => {
  it('is read however it is typed', () => {
    for (const q of ['별빛 교재 88쪽', '별빛 교재 88 페이지', '별빛 교재 88p'])
      expect(said(q), q).toEqual([['별빛 교재', '88쪽']]);
    for (const q of ['별빛 교재 p.88', '별빛 교재 p. 88', '별빛 교재 p88', '별빛 교재 page 88'])
      expect(said(q), q).toEqual([['별빛 교재', 'p. 88']]);
    expect(said('별빛 교재 3~5쪽')).toEqual([['별빛 교재', '3–5쪽']]);
    expect(said('handbook pp. 12-14')).toEqual([['handbook', 'pp. 12–14']]);
    for (const q of ['업무보고 슬라이드 5', '업무보고 5번 슬라이드', '업무보고 5번째 슬라이드', '업무보고 장표 5'])
      expect(said(q), q).toEqual([['업무보고', '슬라이드 5']]);
    expect(said('업무보고 마지막 슬라이드')).toEqual([['업무보고', '마지막 슬라이드']]);
  });

  it('is told from an amount of them, from points and from lines', () => {
    for (const q of [
      '보고서 5쪽 이내로 요약',
      '총 120쪽 보고서',
      '10페이지 분량 발표',
      '처음 3쪽만',
      '슬라이드 10장으로 만들어줘',
      '지수 50p 상승',
      '1080p 영상',
    ])
      expect(said(q), q).toEqual([]);
  });

  it('goes by its number, by those of a range, and by the chapter it is numbered in', () => {
    expect(pagesOf('88쪽')).toEqual({ from: 88, to: 88 });
    expect(pagesOf('p. 88')).toEqual({ from: 88, to: 88 });
    expect(pagesOf('Slide 5')).toEqual({ from: 5, to: 5 });
    expect(pagesOf('3–5쪽')).toEqual({ from: 3, to: 5, label: '3-5' });
    expect(pagesOf('마지막 쪽')).toEqual({ from: Infinity, to: Infinity });
    expect(pagesBeside('88쪽')).toEqual({ before: '87쪽', after: '89쪽' });
    expect(pagesBeside('pp. 1–3')).toEqual({ after: 'p. 4' });
    expect(pagesBeside('마지막 슬라이드')).toEqual({});
    expect([pagesOf('제28조'), pagesOf('3.1'), pagesOf('별지 5')]).toEqual([undefined, undefined, undefined]);
  });
});

describe('a chapter or a section asked for by its number', () => {
  it('is read in Korean, in English, and by its number alone', () => {
    expect(said('별빛 교재 3.2절')).toEqual([['별빛 교재', '3.2']]);
    expect(said('별빛 교재 1.2.9 시간')).toEqual([['별빛 교재', '1.2.9']]);
    expect(said('별빛 교재 2편 1.2')).toEqual([['별빛 교재', '제2편 1.2']]);
    expect(said('별빛 교재 제1부 3장')).toEqual([['별빛 교재', '제1부 제3장']]);
    expect(said('Data Act Article 28')).toEqual([['Data Act', 'Article 28']]);
    expect(said('Part II Chapter 3 of the manual')).toEqual([['', 'Part II Chapter 3']]);
    expect(said('the act § 12a')).toEqual([['the act', 'Section 12a']]);
    expect(said('manual Appendix B')).toEqual([['manual', 'Appendix B']]);
  });

  it('is read in the other languages laws are written in', () => {
    for (const [q, place] of [
      ['灯台規程 第二十七条', 'Article 27'],
      ['灯台規程 第27条', 'Article 27'],
      ['灯台規程 第二十条の二', 'Article 20-2'],
      ['灯台規程の第27条第2項', 'Article 27'],
      ['码头办法第一百零三条', 'Article 103'],
      ['码头办法 第三章', 'Chapter 3'],
      ['reglamento artículo 53 bis', 'Article 53-bis'],
      ['Ordnung Kapitel 3', 'Chapter 3'],
      ['Hafenordnung § 37a', 'Section 37a'],
      ['réglement article 12', 'Article 12'],
    ] as const)
      expect(
        placesIn(q).places.map((p) => p.keys.at(-1)),
        q,
      ).toEqual([place]);
  });

  it('is told from a value, a date, a version and the number of a figure', () => {
    for (const q of [
      '금리 3.5% 인상',
      '1.5배 상승',
      '매출 2.5조원',
      '12.5 km',
      '2026.1.9 개정',
      'v2.1 업데이트',
      '3.2 버전',
      '그림 1.2',
      '표 3.1',
      '신청서 1부',
    ])
      expect(said(q), q).toEqual([]);
  });

  it('is found under the heading its source prints', () => {
    const is = (place: string, heading: string) => headingsOf(place).at(-1)!.is(heading);
    for (const [place, heading] of [
      ['제3장', '제 3 장 이용'],
      ['제3장', '3장 이용'],
      ['제3장', 'Chapter 3. Loans'],
      ['제3장', 'CHAPTER III Loans'],
      ['제2편', '2편. 항해'],
      ['제2편', 'Part II'],
      ['3.1', '3.1 개요(Introduction)'],
      ['3.1', '3.1. 개요'],
      ['Section 3.1', 'Section 3.1 Fees'],
      ['Section 5', '5. Results'],
      ['Article 28', 'Article 28 Processor'],
      ['Article 28', '제28조(처리)'],
      ['Appendix B', 'Appendix B: Forms'],
      ['Article 45A', '[F293 Article 45A Lamps on loan'],
      ['Article 27', '第二十七条（返却）'],
      ['Article 27', '第27條 借用'],
      ['Article 20-2', '第二十条の二（延長）'],
      ['Article 103', '第一百零三条 赔偿'],
      ['Chapter 3', '第三章 貸出'],
      ['Article 53-bis', 'Artículo 53 bis. Faroles perdidos'],
      ['Article 6', 'Artikel 6 Uitleen'],
      ['Chapter 3', 'KAPITEL III Ausleihe'],
    ] as const)
      expect(is(place, heading), `${place} · ${heading}`).toBe(true);
    for (const [place, heading] of [
      ['제3장', '제13장 이용'],
      ['제3장', '3장의 사진'],
      ['제3장', 'Chapter 30'],
      ['3.1', '3.10 결론'],
      ['3.1', '3.1.2 개요'],
      ['3.1', '13.1 개요'],
      ['Article 28', 'Article 281'],
      ['Appendix B', 'Appendix BA'],
      ['Article 293', 'F293 Article 45A Lamps on loan'],
      ['Article 20', '第二十条の二（延長）'],
      ['Article 53', 'Artículo 53 bis. Faroles perdidos'],
      ['Article 2', '第二十七条（返却）'],
    ] as const)
      expect(is(place, heading), `${place} · ${heading}`).toBe(false);
  });

  it('may be within a wider one, and not the other way about', () => {
    expect(isWithin('제2장', '제1절')).toBe(true);
    expect(isWithin('제2편', '1.2')).toBe(true);
    expect(isWithin('Part II', 'Chapter 3')).toBe(true);
    expect([isWithin('제1절', '제2장'), isWithin('제28조', '1.2'), isWithin('88쪽', '1.2')]).toEqual([
      false,
      false,
      false,
    ]);
    expect([isDivision('제2장 제1절'), isDivision('Section 4.1'), isDivision('제28조'), isDivision('88쪽')]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
