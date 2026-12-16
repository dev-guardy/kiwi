/**
 * An editorial decision's reason, as an administrator reads it (api/decision-text.ts): the
 * numbers the model was shown are said as names, and one sentence says why.
 */
import { describe, expect, it } from 'vitest';
import { plainReason } from '../src/api/decision-text.ts';

const documents = [
  'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000',
  'Quillon Mobility: forecast cut, downgrade to Hold, target price KRW 41,500',
  '가람 모빌리티 소식 제1호',
];
const pages = ['공유 전동킥보드', 'Quillon Mobility Co., Ltd.', '견인 유예시간'];
const names = { document: (n: number) => documents[n - 1] ?? null, page: (n: number) => pages[n - 1] ?? null };

describe('plainReason', () => {
  it('drops brackets of numbers, the sentence about passages left out, and the conclusion from the brief', () => {
    const r = plainReason(
      '독자는 증권사 전망이 어떻게 바뀌었는지 궁금해할 수 있다. 두 독립된 증권사 리포트(D1, D2)가 같은 항목에 대해 서로 다른 시점의 전망을 제시하고 있어 change_history 글로 묶기에 적합하다. 기존 개념 글(P2)은 변화 과정을 정리하지 않았으므로 새 글이 필요하다. S4와 S6~S8은 전망 변화와 관련이 없으므로 제외한다.',
      names,
    );
    expect(r.full).not.toMatch(/\b[DSP]\d/);
    expect(r.full).toContain('두 독립된 증권사 리포트가 같은 항목');
    expect(r.full).toContain('변화 이력 글로');
    expect(r.full).not.toContain('제외한다');
    expect(r.brief).toBe('기존 개념 글은 변화 과정을 정리하지 않았으므로 새 글이 필요하다.');
  });

  it('names a page or a source in quotation marks and chooses the particle after it again', () => {
    const r = plainReason(
      'P1(엉뚱한 이름)은 견인 실적을 언급하지만, S6(3월 견인 실적의 오류), S7(2분기 견인 실적)는 P1에 없다. 따라서 P1을 보강한다.',
      names,
    );
    // The page goes by the name this viewer knows it by, never by what the model wrote in the bracket.
    expect(r.full).not.toContain('엉뚱한 이름');
    expect(r.brief).toBe(
      '‘공유 전동킥보드’는 견인 실적을 언급하지만, 3월 견인 실적의 오류, 2분기 견인 실적은 ‘공유 전동킥보드’에 없다.',
    );
    expect(r.full).toContain('따라서 ‘공유 전동킥보드’를 보강한다.');
    expect(plainReason('D3과 D1은 같은 회사를 다룬다.', names).full).toBe(
      '‘가람 모빌리티 소식 제1호’와 ‘Quillon Mobility: initiating coverage…’은 같은 회사를 다룬다.',
    );
  });

  it('says what is left of passage numbers as passages, and the format’s words in words', () => {
    expect(plainReason('이 후보는 섞여 있다. 그러나 [S2]와 S4–S6은 다른 주제다. hold한다.', names).full).toBe(
      '이 후보는 섞여 있다. 그러나 근거 구간은 다른 주제다. 보류한다.',
    );
    const en = plainReason(
      'Two reports (D1, D2) give targets for one quarter. P2 only mentions them, so a comparison page is wanted. Therefore a new_page is made.',
      names,
    );
    expect(en.full).toBe(
      'Two reports give targets for one quarter. ‘Quillon Mobility Co., Ltd.’ only mentions them, so a comparison page is wanted. Therefore a new page is made.',
    );
    expect(en.brief).toBe('‘Quillon Mobility Co., Ltd.’ only mentions them, so a comparison page is wanted.');
  });

  it('keeps a sentence that ends in an abbreviation whole, leaves a number it does not know as it is, and has nothing for nothing', () => {
    expect(plainReason('P2 is Quillon Mobility Co. Ltd. and covers it. D9 is unknown.', names).full).toBe(
      '‘Quillon Mobility Co., Ltd.’ is Quillon Mobility Co. Ltd. and covers it. D9 is unknown.',
    );
    expect(plainReason('  ', names)).toEqual({ full: '', brief: '' });
    // A reason about passages alone says nothing on screen.
    expect(plainReason('S1과 S2는 제외한다.', names)).toEqual({ full: '', brief: '' });
  });
});
