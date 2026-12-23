import { describe, expect, it } from 'vitest';
import { chooseLinked, type LinkedRow } from '../src/compile/write/linked.ts';

const row = (id: string, o: Partial<LinkedRow> = {}): LinkedRow => ({
  id,
  at: 'own1',
  way: 'from',
  said: '열람실법 제2조',
  document_id: 'doc_decree',
  kind: 'article',
  label: id,
  path: [],
  text: '',
  tokens: 100,
  material: true,
  ordinal: Number(id.replace(/\D/g, '')),
  authority: 50,
  ...o,
});

describe('the passages of other sources a page is written with', () => {
  it('are those its own name before those that name them, and a rule before an account of one', () => {
    const chosen = chooseLinked([
      row('a1', { kind: 'paragraph', document_id: 'doc_answers' }),
      row('a2', { kind: 'paragraph', document_id: 'doc_answers' }),
      row('b1', { document_id: 'doc_decree', tokens: 900 }),
      row('c1', { document_id: 'doc_act', way: 'to', tokens: 850 }),
    ]);
    // 1,800 tokens hold the act's article and the decree's; the accounts find no room left.
    expect(chosen.map((r) => r.id)).toEqual(['c1', 'b1']);
  });

  it('are few, of no one source alone, none a whole chapter, and in the order of their sources', () => {
    const many = Array.from({ length: 6 }, (_, i) => row(`d${i + 1}`));
    expect(chooseLinked(many)).toHaveLength(3);
    expect(chooseLinked([row('e1', { tokens: 4000 })])).toEqual([]);
    expect(chooseLinked([row('d9'), row('d2'), row('d2', { at: 'own2' })]).map((r) => r.id)).toEqual(['d2', 'd9']);
  });
});
