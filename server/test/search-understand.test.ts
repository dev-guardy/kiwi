/**
 * A source's section before the source's overview (search/query.ts, partsFirst), and the key words of a query as the
 * analyzer's parts of speech give them (search/understand.ts, keyOf). Pure. Every name here is made up.
 */
import { describe, expect, it } from 'vitest';
import { keyOf, type Morpheme } from '../src/search/understand.ts';

process.env.DATABASE_URL ??= 'postgres://127.0.0.1:1/kiwi_test_none';
const { partsFirst } = await import('../src/search/query.ts');

/** Morphemes as the analyzer would give them for a query: [text, part of speech] in order, placed where they stand. */
function read(query: string, parts: Array<[string, string]>): Morpheme[] {
  let at = 0;
  return parts.map(([token, pos]) => {
    const start = query.indexOf(token, at);
    at = start + token.length;
    return { token, pos, start, end: start + token.length };
  });
}

describe('the key words of a query', () => {
  it('keeps what nouns and numbers say, each word cut to them', () => {
    const q = '기획조정실장이 누구인가요?';
    expect(
      keyOf(
        q,
        read(q, [
          ['기획', 'NNG'],
          ['조정', 'NNG'],
          ['실장', 'NNG'],
          ['이', 'JKS'],
          ['누구', 'NP'],
          ['인가요', 'VCP'],
        ]),
      ),
    ).toBe('기획조정실장');
  });

  it('cuts a question typed onto a word, a prefix and a counter kept with their number', () => {
    const q = '제7보병사단장누구야';
    expect(
      keyOf(
        q,
        read(q, [
          ['제', 'XPN'],
          ['7', 'SN'],
          ['보병', 'NNG'],
          ['사단장', 'NNG'],
          ['누구', 'NP'],
          ['야', 'VCP'],
        ]),
      ),
    ).toBe('제7보병사단장');
    const c = '가람시 기록관리 규정 제12조';
    expect(
      keyOf(
        c,
        read(c, [
          ['가람', 'NNG'],
          ['시', 'NNG'],
          ['기록', 'NNG'],
          ['관리', 'NNG'],
          ['규정', 'NNG'],
          ['제', 'XPN'],
          ['12', 'SN'],
          ['조', 'NNB'],
        ]),
      ),
    ).toBe('가람시 기록관리 규정 제12조');
  });

  it('leaves out adverbs, pronouns, determiners, verbs and roots of adjectives', () => {
    const q = '현재 가람시 행정국장 알려줘';
    expect(
      keyOf(
        q,
        read(q, [
          ['현재', 'MAG'],
          ['가람', 'NNG'],
          ['시', 'NNG'],
          ['행정', 'NNG'],
          ['국장', 'NNG'],
          ['알리', 'VV'],
        ]),
      ),
    ).toBe('가람시 행정국장');
    const r = '혹시 당직 편성 좀 궁금해';
    expect(
      keyOf(
        r,
        read(r, [
          ['혹시', 'MAG'],
          ['당직', 'NNG'],
          ['편성', 'NNG'],
          ['좀', 'MAG'],
          ['궁금', 'XR'],
        ]),
      ),
    ).toBe('당직 편성');
    // A bound noun with no number is how a question is put, not what it asks about.
    const s = '수당 받을 수 있어';
    expect(
      keyOf(
        s,
        read(s, [
          ['수당', 'NNG'],
          ['받', 'VV'],
          ['수', 'NNB'],
          ['있', 'VV'],
        ]),
      ),
    ).toBe('수당');
  });

  it('says nothing for a query that only asks', () => {
    const q = '누구야';
    expect(
      keyOf(
        q,
        read(q, [
          ['누구', 'NP'],
          ['야', 'VCP'],
        ]),
      ),
    ).toBe('');
  });
});

describe("a source's section before its overview", () => {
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
