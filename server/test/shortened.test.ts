/** Names made of a title's words (segment/shortened.ts), and an article's number as people type it (search/places.ts). Every rule here is made up, or an act of parliament. */
import { describe, expect, it } from 'vitest';
import { placesIn } from '../src/search/places.ts';
import { namesAct, SURE, shortenedBy, shortening } from '../src/segment/shortened.ts';

describe('a name shorter than the title of a rule', () => {
  it('is words of the title in their order, whole or cut, and its kind', () => {
    const sure = (short: string, title: string) => expect(shortening(short)(title), short).toBe(SURE);
    sure('열람계약법', '열람실을 이용하는 시민의 계약에 관한 법률');
    sure('열람계약법 시행령', '열람실을 이용하는 시민의 계약에 관한 법률 시행령');
    sure('기록공개법', '공공기관의 기록공개에 관한 법률');
    sure('공공기관기록공개법', '공공기관의 기록공개에 관한 법률');
    sure('청탁금지법', '부정청탁 및 금품등 수수의 금지에 관한 법률');
    sure('개인정보법', '개인정보 보호법');
    sure('시간외수당 훈령', '사서의 시간외근무수당 등에 관한 훈령');
  });

  it('is not of another kind, nor what carries the rule out, nor letters found here and there', () => {
    const none = (short: string, title: string) => expect(shortening(short)(title), `${short} · ${title}`).toBe(0);
    none('기록공개법', '공공기관의 기록공개에 관한 법률 시행령');
    none('기록공개법', '가람 기록공개운영 훈령');
    none('건축법', '건설기술 진흥 및 축적에 관한 규칙');
    none('형법', '군형법');
    none('기본법', '열람실의 이용에 관한 기본법');
    none('목적', '열람실의 이용에 관한 법률');
  });

  it('is less sure of one short word, of a "규정" whatever it is, and of single letters', () => {
    expect(shortening('당직규정')('가람시 당직 및 비상근무 예규')).toBe(2);
    expect(shortening('개보법')('개인정보 보호법')).toBe(1);
  });

  it('names a rule only where few are named alike', () => {
    const titles = ['가람시 소속 공무원 인사관리 훈령', '사서 인사관리 훈령', '열람실의 관리에 관한 법률'];
    const by = (name: string, most: number) => shortenedBy([name], titles, { title: String, least: 1, most });
    expect(by('인사관리훈령', 1)).toEqual([]);
    expect(by('인사관리훈령', 2)).toHaveLength(2);
    expect(by('사서인사관리훈령', 1)).toEqual(['사서 인사관리 훈령']);
    expect([namesAct('열람실관리법'), namesAct('열람실관리법시행령'), namesAct('인사관리훈령')]).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe('the number of an article as people type it', () => {
  const keys = (q: string) => placesIn(q).places.map((p) => p.keys);

  it('is read wherever 조 stands in it', () => {
    for (const q of [
      '열람실법 제28조의2',
      '열람실법 28의2조',
      '열람실법 제28의 2조',
      '열람실법 28-2조',
      '열람실법 28조-2',
    ])
      expect(keys(q), q).toEqual([['제28조의2']]);
    expect(placesIn('열람실법 28-2조 3항').places[0]).toMatchObject({ before: '열람실법', part: { paragraph: 3 } });
  });

  it('is the end of a range where the number after the dash is greater', () => {
    expect(keys('열람실법 27-29조')).toEqual([['제27조', '제28조', '제29조']]);
    expect(keys('열람실법 27~29조')).toEqual([['제27조', '제28조', '제29조']]);
    expect(keys('열람실법 27, 28-2조')).toEqual([['제27조', '제28조의2']]);
  });
});
