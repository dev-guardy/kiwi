import { describe, expect, it } from 'vitest';
import { pageHolding } from '../src/ingest/passage-pages.ts';

describe('the page a passage of a laid-out file stands on', () => {
  const pages = [
    '목차제1조목적······1제2조정의······2',
    '제1조(목적)이훈령은개인정보의처리를정한다.',
    '제2조(정의)이훈령에서쓰는용어의뜻은다음과같다.',
  ];

  it('is found by its first words, spacing aside, after the page the passage before started on', () => {
    expect(pageHolding(pages, '제1조(목적) 이 훈령은 개인정보의 처리를 정한다.', 0)).toBe(1);
    // The table of contents names 제2조 first; read from the page before, the passage is where it stands.
    expect(pageHolding(pages, '제2조(정의) 이 훈령에서 쓰는 용어의 뜻은 다음과 같다.', 1)).toBe(2);
  });

  it('ends where its last words stand, and is nowhere when its words are on no page', () => {
    expect(pageHolding(pages, '제2조(정의) 이 훈령에서 쓰는 용어의 뜻은 다음과 같다.', 2, true)).toBe(2);
    expect(pageHolding(pages, '어디에도 없는 문장이다 정말로 없다', 0)).toBe(-1);
  });

  it('puts a passage found nowhere between its neighbours, from where the one before ends', async () => {
    const { between } = await import('../src/ingest/passage-pages.ts');
    expect(between([{ start: 3, end: 5 }, undefined, undefined, { start: 9, end: 9 }, undefined])).toEqual([
      { start: 3, end: 5 },
      { start: 5, end: 9 },
      { start: 5, end: 9 },
      { start: 9, end: 9 },
      { start: 9, end: 9 },
    ]);
    expect(between([undefined, { start: 2, end: 2 }])).toEqual([
      { start: 2, end: 2 },
      { start: 2, end: 2 },
    ]);
    expect(between([undefined, undefined])).toEqual([undefined, undefined]);
  });
});
