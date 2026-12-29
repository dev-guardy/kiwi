/** The terms a passage says the meaning of (segment/defined.ts), and the query that asks for one (search/meaning.ts). */
import { describe, expect, it } from 'vitest';
import { termsAsked } from '../src/search/meaning.ts';
import { definitionOf, definitionsIn, termKeys } from '../src/segment/defined.ts';

const terms = (text: string, heading = '제2조(정의)') => definitionsIn(heading, text).map((d) => d.term);

describe('a definition', () => {
  it.each([
    ['1. “열람자”란 자료를 보는 사람을 말한다.', '열람자'],
    ['1의2. "가명 처리"란「도서관 규칙」에 따라 이름을 지우는 것을 말한다.', '가명 처리'],
    ['제23조(정의) “비상근무”라 함은 휴관일에 나와 일하는 것을 말한다.', '비상근무'],
    ['2. "근무시간"은 관장이 일과표로 정한 시간을 말한다.', '근무시간'],
    ['성능 기반 대출이라 함은 정해진 조건에 따라 빌려주는 것을 말한다.', '성능 기반 대출'],
    ['④ 무형자산이란 물리적 실체는 없으나 쓸 수 있는 자산을 말한다.', '무형자산'],
    ['긴급(immediately)이란 용어는 바로 해야 할 때에만 쓴다.', '긴급(immediately)'],
    ['(a) “Reader” means any person who uses the library.', 'Reader'],
    ['Closed stack means a room that readers may not enter.', 'Closed stack'],
    ['1. 각급기관 : 본관과 분관, 그 부속 시설', '각급기관'],
    ['- MAC(Mean Aerodynamic Chord): 날개의 특성을 나타내는 선을 말하며', 'MAC(Mean Aerodynamic Chord)'],
  ])('is read off %s', (line, term) => {
    expect(terms(line)).toEqual([term]);
  });

  it('is read of both terms that one sentence defines', () => {
    expect(terms('5. "시스템" 또는 "체계"란 자료를 다루는 장비를 말한다.').sort()).toEqual(['시스템', '체계']);
  });

  it.each([
    ['투과율 계기 또는 전방산란 측정기에 근거한 값을 적는다.'],
    ['이 훈령은 서고를 지키는 일에 필요한 사항을 말한다.'],
    ['하늘이 가려질 때는 구름 대신 수직 시정을 의미한다.'],
    ['관리자는 “열쇠”를 가지고 다닌다.'],
    ['접수: 1층 안내대에서 받는다.'],
  ])('is not seen in %s', (line) => {
    expect(terms(line, '제7조(운영)')).toEqual([]);
  });

  it('is a row of a table of terms', () => {
    const table = '| 약어 | 원어 | 비고 |\n| DH | Decision Height | 결심 높이 |\n| 담당 | | |';
    expect(definitionsIn('용어표', table)).toEqual([
      { term: 'DH', text: '| 약어 | 원어 | 비고 |\n| DH | Decision Height | 결심 높이 |' },
    ]);
    expect(definitionsIn('담당표', '| 부서 | 내용 |\n| 가람과 | 대출 |')).toEqual([]);
  });

  it('is told with what is set under its item, and without the next', () => {
    const text = [
      '제2조(정의) 이 규칙에서 쓰는 말의 뜻은 다음과 같다.',
      '1. “자료”란 다음 각 목의 것을 말한다.',
      '가. 책과 잡지',
      '나. 음반',
      '2. “열람자”란 자료를 보는 사람을 말한다.',
    ].join('\n');
    expect(definitionOf('제2조(정의)', text, new Set(['자료']))).toEqual({
      key: '자료',
      text: '1. “자료”란 다음 각 목의 것을 말한다.\n가. 책과 잡지\n나. 음반',
    });
    expect(definitionOf('제2조(정의)', text, new Set(['열람', '열람자']))?.text).toBe(
      '2. “열람자”란 자료를 보는 사람을 말한다.',
    );
    expect(definitionOf('제2조(정의)', text, new Set(['음반']))).toBeUndefined();
  });

  it('is looked for by the term with and without its note', () => {
    expect(termKeys('결심고도(DH)')).toEqual(['결심고도dh', '결심고도', 'dh']);
    expect(termKeys('병(兵)')).toContain('병兵');
  });
});

describe('a query for the meaning of a term', () => {
  it.each([
    ['상관', '상관', '상관'],
    ['상관이 뭐야?', '상관', '상관'],
    ['상관 뜻', '상관 뜻', '상관'],
    ['상관의 의미', '상관 의미', '상관'],
    ['“결심고도”란 무엇인가', '결심고도', '결심고도'],
    ['기록관의 장이 뭐야?', '기록관 장', '기록관의장'],
    ['처리과 정의', '처리 정의', '처리과'],
    ['what is decision height', 'what decision height', 'decisionheight'],
    ['definition of decision height', 'definition decision height', 'decisionheight'],
  ])('%s', (text, key, term) => {
    expect(termsAsked(text, key)).toContain(term);
  });
});
