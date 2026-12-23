import { describe, expect, it } from 'vitest';
import { annexKeys, onlyNamed, speaksOfAnnex } from '../src/segment/annex.ts';

describe('the appendices of a regulation', () => {
  it('tells a sentence that amends an appendix from the title of one', () => {
    for (const line of [
      '[별표 1]의 견인료란을 다음과 같이 한다.',
      '[별표]중 차고란을 다음과 같이 한다.',
      '별표 6을 삭제한다.',
      '별표 1 제3호사목 중 “주차장”을 “차고지”로 한다.',
      '별지 제1호서식부터 별지 제4호서식까지를 각각 삭제한다.',
      '별표 2와 같다.',
    ])
      expect(speaksOfAnnex(line), line).toBe(true);
    for (const line of [
      '[별표 1] 의료기관의 시설 기준(제3조 관련)',
      '별표 1',
      '별표 2 중요시설의 범위',
      '[별지 제3호서식] 견인 확인서',
      '【별지 제5호 서식】 (제5조제2항 관련)',
      '[별표 6] 삭제 <2016. 6. 28.>',
    ])
      expect(speaksOfAnnex(line), line).toBe(false);
  });

  it('tells an appendix its file only names from one with its text, and from a deleted one', () => {
    expect(onlyNamed('[별표 5] 견인 대상 차량의 범위(제44조제5항 관련)')).toBe(true);
    expect(onlyNamed('[별표 5] 견인 대상 차량의 범위(제44조제5항 관련)\n1. 화물차\n2. 승합차')).toBe(false);
    expect(onlyNamed('[별표 6] 삭제 <2016. 6. 28.>')).toBe(false);
    expect(onlyNamed('별표 6을 삭제한다.')).toBe(false);
    expect(onlyNamed('별표 / 서식')).toBe(false);
    expect(onlyNamed('제5조(견인료) 견인료는 별표 1과 같다.')).toBe(false);
  });

  it('gives the appendix in force the number an old amendment had taken', () => {
    const passages = [
      { ordinal: 1, key: '제1조', text: '제1조(목적) 이 영은 견인에 관한 사항을 정한다.' },
      { ordinal: 2, key: '별표 1', text: '[별표 1]의 견인료란을 다음과 같이 한다.' },
      { ordinal: 3, key: '별표 1 (2)', text: '별표 1 제3호 중 “대”를 “차”로 한다.' },
      { ordinal: 4, key: '별표 1 (3)#1', text: '[별표 1] 견인료(제3조 관련)\n| 차종 | 요금 |' },
      { ordinal: 5, key: '별표 1 (3)#2', text: '별표 1 (계속)\n| 화물 | 4만 원 |' },
      { ordinal: 6, key: '별표 2', text: '[별표 2] 보관료(제4조 관련)' },
    ];
    expect([...annexKeys(passages)]).toEqual([
      [2, '부칙 별표 1'],
      [3, '부칙 별표 1 (2)'],
      [4, '별표 1#1'],
      [5, '별표 1#2'],
    ]);
    const once = passages.map((p) => ({ ...p, key: annexKeys(passages).get(p.ordinal) ?? p.key }));
    expect(annexKeys(once).size).toBe(0);
  });
});
