/**
 * A part of a source asked for by the source and the part (search/clause.ts), and a source's section before its
 * overview for a question (search/query.ts, partsFirst). Pure.
 */
import { describe, expect, it } from 'vitest';
import { clauseIn } from '../src/search/clause.ts';

process.env.DATABASE_URL ??= 'postgres://127.0.0.1:1/kiwi_test_none';
const { partsFirst } = await import('../src/search/query.ts');

describe('a clause asked for by number', () => {
  it('reads the number however it is spaced, and keeps the rest of the query', () => {
    expect(clauseIn('국방 기록관리 훈령 제23조')).toEqual({ clause: '제23조', rest: '국방 기록관리 훈령' });
    expect(clauseIn('국방기록관리훈령 제 23 조 내용')).toEqual({ clause: '제23조', rest: '국방기록관리훈령 내용' });
    expect(clauseIn('계약업무처리훈령 제52조의2')).toEqual({ clause: '제52조의2', rest: '계약업무처리훈령' });
    expect(clauseIn('보존기간 책정 기준')).toBeUndefined();
  });
});

describe('a section before its overview, for a question', () => {
  type C = { id: string; exact: boolean; relevance?: number; score: number };
  const pages: Record<string, { kind: string; document_id: string | null }> = {
    overview: { kind: 'doc', document_id: 'doc_a' },
    roster: { kind: 'section', document_id: 'doc_a' },
    elsewhere: { kind: 'section', document_id: 'doc_b' },
  };
  const order = (list: C[]) => {
    partsFirst(list, (c) => pages[c.id]);
    return [...list].sort((a, b) => b.score - a.score).map((c) => c.id);
  };

  it('puts the section judged about as relevant just above the overview', () => {
    expect(
      order([
        { id: 'overview', exact: false, relevance: 0.96, score: 0.97 },
        { id: 'elsewhere', exact: false, relevance: 0.95, score: 0.96 },
        { id: 'roster', exact: false, relevance: 0.94, score: 0.95 },
      ]),
    ).toEqual(['roster', 'overview', 'elsewhere']);
  });

  it('leaves the overview first when its section is judged far less relevant, or the overview was asked for by name', () => {
    expect(
      order([
        { id: 'overview', exact: false, relevance: 0.96, score: 0.97 },
        { id: 'roster', exact: false, relevance: 0.6, score: 0.7 },
      ]),
    ).toEqual(['overview', 'roster']);
    expect(
      order([
        { id: 'overview', exact: true, relevance: 0.96, score: 2.4 },
        { id: 'roster', exact: false, relevance: 0.95, score: 0.95 },
      ]),
    ).toEqual(['overview', 'roster']);
  });
});
