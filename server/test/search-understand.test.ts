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
    const q = '제7관측센터장누구야';
    expect(
      keyOf(
        q,
        read(q, [
          ['제', 'XPN'],
          ['7', 'SN'],
          ['관측', 'NNG'],
          ['센터장', 'NNG'],
          ['누구', 'NP'],
          ['야', 'VCP'],
        ]),
      ),
    ).toBe('제7관측센터장');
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
          ['조', 'NNBC'],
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

  const key = (q: string, parts: Array<[string, string]>) => keyOf(q, read(q, parts));

  it('takes a word the sentence misreads for the noun it is by itself', () => {
    // After another noun, nori reads 파기 (disposal) as the verb "to dig" made a noun of.
    const parts: Array<[string, string]> = [
      ['장부', 'NNG'],
      ['파', 'VV'],
      ['기', 'ETN'],
    ];
    const q = '장부 파기';
    expect(keyOf(q, read(q, parts))).toBe('장부');
    const noun = (w: string, rest: Array<[string, string]> = []) => new Map([[w, read(w, [[w, 'NNG'], ...rest])]]);
    expect(keyOf(q, read(q, parts), noun('파기'))).toBe('장부 파기');
    // A verb by itself too stays how it is asked, and so do an adverb and a counter with a noun of the same letters.
    const asked = '장부 쓰기';
    const verb: Array<[string, string]> = [
      ['쓰', 'VV'],
      ['기', 'ETN'],
    ];
    expect(keyOf(asked, read(asked, [['장부', 'NNG'], ...verb]), new Map([['쓰기', read('쓰기', verb)]]))).toBe('장부');
    const now = '지금 장부';
    expect(
      keyOf(
        now,
        read(now, [
          ['지금', 'MAG'],
          ['장부', 'NNG'],
        ]),
        noun('지금'),
      ),
    ).toBe('장부');
  });

  it('keeps the counter with its number and the suffix with its noun, not the plural nor an adverb made of a noun', () => {
    // As nori tags them: a counter is NNBC, another part of speech than a bound noun.
    expect(
      key('30일을', [
        ['30', 'SN'],
        ['일', 'NNBC'],
        ['을', 'JKO'],
      ]),
    ).toBe('30일');
    // A year is written with its counter or without.
    expect(
      key('2031년에', [
        ['2031', 'SN'],
        ['년', 'NNBC'],
        ['에', 'JKB'],
      ]),
    ).toBe('2031');
    expect(
      key('영업이익률은', [
        ['영업', 'NNG'],
        ['이익', 'NNG'],
        ['률', 'XSN'],
        ['은', 'JX'],
      ]),
    ).toBe('영업이익률');
    expect(
      key('유상증자가', [
        ['유상', 'NNG'],
        ['증', 'NNG'],
        ['자', 'XSN'],
        ['가', 'JKS'],
      ]),
    ).toBe('유상증자');
    expect(
      key('직원들에게', [
        ['직원', 'NNG'],
        ['들', 'XSN'],
        ['에게', 'JKB'],
      ]),
    ).toBe('직원');
    expect(
      key('구체적으로', [
        ['구체', 'NNG'],
        ['적', 'XSN'],
        ['으로', 'JKB'],
      ]),
    ).toBe('구체');
  });

  it('keeps the front of a word whatever it is read as', () => {
    expect(
      key('순부채비율의', [
        ['순', 'MM'],
        ['부채', 'NNG'],
        ['비율', 'NNG'],
        ['의', 'JKG'],
      ]),
    ).toBe('순부채비율');
    expect(
      key('자기자본이익률', [
        ['자기', 'NP'],
        ['자본', 'NNG'],
        ['이익', 'NNG'],
        ['률', 'XSN'],
      ]),
    ).toBe('자기자본이익률');
    expect(
      key('상한시간은', [
        ['상한', 'VV'],
        ['시간', 'NNG'],
        ['은', 'JX'],
      ]),
    ).toBe('상한시간');
  });

  it('keeps a word that holds no noun as it is read, and is one', () => {
    // The analyzer gives an inflected word whole, then its parts at the same place.
    expect(
      keyOf('직장 내 괴롭힘은', [
        { token: '직장', pos: 'NNG', start: 0, end: 2 },
        { token: '내', pos: 'NNB', start: 3, end: 4 },
        { token: '괴롭힘', pos: 'VV', start: 5, end: 8 },
        { token: '괴롭히', pos: 'VV', start: 5, end: 8 },
        { token: 'ᄆ', pos: 'ETN', start: 5, end: 8 },
        { token: '은', pos: 'JX', start: 8, end: 9 },
      ]),
    ).toBe('직장 괴롭힘');
    // Read as an exclamation, and as a verb with a prefix after it.
    expect(
      key('포인트 머지 장점', [
        ['포인트', 'NNG'],
        ['머지', 'IC'],
        ['장점', 'NNG'],
      ]),
    ).toBe('포인트 머지 장점');
    expect(
      key('언비 발생', [
        ['언', 'VV'],
        ['비', 'XPN'],
        ['발생', 'NNG'],
      ]),
    ).toBe('언비 발생');
    // What is put as something to do, a helping verb and a one-letter cry still say nothing of the subject.
    expect(
      key('수당 받기', [
        ['수당', 'NNG'],
        ['받', 'VV'],
        ['기', 'ETN'],
      ]),
    ).toBe('수당');
    expect(
      key('뭐 수당', [
        ['뭐', 'IC'],
        ['수당', 'NNG'],
      ]),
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
