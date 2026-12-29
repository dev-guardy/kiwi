import { describe, expect, it } from 'vitest';
import { asPhrase, CLAUSES_MOST, CLAUSES_SHARE, lexicalFit, termsOf } from '../src/search/clauses.ts';
import { pagesQuery, passagesQuery } from '../src/search/queries.ts';

const PAGE_FIELDS = [
  'title^6',
  'aliases^5',
  'questions^2.5',
  'headings^2',
  'lead^2',
  'body',
  'issuers',
  'title.bigram^1.2',
  'aliases.bigram',
  'body.bigram^0.2',
  'title.code^4',
  'aliases.code^3',
  'body.code^1.5',
];
const EVERY = ['title^3', 'aliases^3', 'headings', 'lead', 'body', 'issuers'];
const most = Math.floor(CLAUSES_MOST * CLAUSES_SHARE);

/** The clauses a fitted query comes to, by the same count the fit makes. */
function clauses(fit: { q: string; fields: string[]; every: string[] }): number {
  const t = termsOf(fit.q);
  const of = (f: string) =>
    f.split('^')[0]!.endsWith('.bigram') ? t.pair : f.split('^')[0]!.endsWith('.code') ? t.code : t.word;
  return [...fit.fields, ...fit.every].reduce((n, f) => n + of(f), 0);
}

describe('the terms a query comes to', () => {
  it('counts a word of a script written with spaces as one term and its letters as pairs', () => {
    expect(termsOf('trial of Sam Bankman-Fried')).toEqual({ word: 5, pair: 4 + 1 + 2 + 6 + 4, code: 8 });
  });

  it('counts the letters of a script written without spaces', () => {
    const t = termsOf('휴가 일수는 며칠인가요');
    expect(t.word).toBe(Math.ceil(2 * 0.6) + Math.ceil(3 * 0.6) + Math.ceil(5 * 0.6));
    expect(t.pair).toBe(1 + 2 + 4);
  });

  it('is nothing for a query without letters or digits', () => {
    expect(termsOf(' — ?! ')).toMatchObject({ word: 0, pair: 0 });
  });
});

describe('a lexical query within the clauses OpenSearch takes', () => {
  it('asks a short query as it always was', () => {
    const fit = lexicalFit('special leave RD-9', PAGE_FIELDS, EVERY);
    expect(fit).toEqual({ q: 'special leave RD-9', fields: PAGE_FIELDS, every: EVERY });
  });

  it('gives up the fields read by pairs of letters first', () => {
    // Forty words: past the limit with the pairs of every letter, within it by its words.
    const q = Array.from({ length: 40 }, (_, i) => `portrayal${i}`).join(' ');
    const fit = lexicalFit(q, PAGE_FIELDS, EVERY);
    expect(fit.q).toBe(q);
    expect(fit.fields).toEqual(PAGE_FIELDS.filter((f) => !f.includes('.bigram')));
    expect(fit.every).toEqual(EVERY);
    expect(clauses(fit)).toBeLessThanOrEqual(most);
  });

  it('then gives up the clause that wants every word present', () => {
    const q = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
    const fit = lexicalFit(q, PAGE_FIELDS, EVERY);
    expect(fit.q).toBe(q);
    expect(fit.fields.some((f) => f.includes('.bigram'))).toBe(false);
    expect(fit.every).toEqual([]);
    expect(clauses(fit)).toBeLessThanOrEqual(most);
  });

  it('then drops the shortest words, keeping the order of the rest', () => {
    const long = Array.from({ length: 50 }, (_, i) => `investigation${10 + i}`);
    const q = long.flatMap((w) => [w, 'of', 'the', 'in']).join(' ');
    const fit = lexicalFit(q, PAGE_FIELDS, EVERY);
    expect(clauses(fit)).toBeLessThanOrEqual(most);
    const kept = fit.q.split(' ');
    expect(kept.length).toBeLessThan(200);
    // Every long word stays while a short one could still go, in the order it was asked.
    expect(kept.filter((w) => w.startsWith('investigation'))).toEqual(long);
  });

  it('cuts a text without spaces that is past the limit by itself', () => {
    const q = '가'.repeat(4000);
    const fit = lexicalFit(q, PAGE_FIELDS, EVERY);
    expect(clauses(fit)).toBeLessThanOrEqual(most);
    expect(fit.q.length).toBeGreaterThan(0);
    expect(q.startsWith(fit.q)).toBe(true);
  });

  it('keeps a question of a benchmark of long questions whole, by its words', () => {
    const q =
      "Did TechCrunch's portrayal of Scott Hurff's perspective on product design remain consistent between the article published on December 1, 2023, which discussed his experience as a product maker and designer, and the article published on December 21, 2023, which emphasized the importance of decision-making in product design?";
    const fit = lexicalFit(q, PAGE_FIELDS, EVERY);
    expect(fit.q).toBe(q);
    expect(clauses(fit)).toBeLessThanOrEqual(most);
  });
});

describe('a phrase is asked for only of a title-length text', () => {
  const question =
    '당직근무자는 근무 중 발생한 상황을 당직근무일지에 기록하고 다음 근무자에게 인계하며 비상시에는 상황실장에게 즉시 보고하여야 하고 시설 출입자 통제와 시설물 점검, 화재 예방 순찰, 서고 및 전산실 이상 유무 확인, 전화 수신과 전파, 상급기관 지시사항 전달, 야간 순찰 결과 보고';
  const phrases = (body: Record<string, unknown>) => JSON.stringify(body).split('"match_phrase"').length - 1;

  it('keeps a title or a name as a phrase', () => {
    expect(asPhrase('가람시 당직 및 비상근무 규정 제23조')).toBe(true);
    expect(asPhrase('Harbour Watch Rules Article 3 reports of vessels arriving without notice')).toBe(true);
    expect(phrases(passagesQuery('가람시 당직 및 비상근무 규정', []))).toBeGreaterThan(0);
  });

  it('asks a question of a long paragraph by its words alone', () => {
    // As a phrase of a page's body with slop, such a question passed OpenSearch's limit of clauses by itself.
    expect(asPhrase(question)).toBe(false);
    expect(phrases(pagesQuery(question, []))).toBe(0);
    expect(phrases(passagesQuery(question, []))).toBe(0);
  });
});

describe('a search that has the words of a question alone', () => {
  const least = (body: Record<string, unknown>) =>
    [...JSON.stringify(body).matchAll(/"minimum_should_match":"([^"]+)"/g)].map((m) => m[1]);

  it('asks for a smaller share of the words the longer the question is', () => {
    // Nothing by meaning beside it: seven in ten of forty words are in no passage, and the search would find nothing.
    for (const body of [pagesQuery('등대', [], '등대', true), passagesQuery('등대', [], 10, '등대', { alone: true })])
      expect(least(body)).toContain('2<70% 5<50% 10<25%');
  });

  it('asks for as many as it did where meaning is searched too', () => {
    for (const body of [pagesQuery('등대', []), passagesQuery('등대', [])]) {
      expect(least(body)).toContain('2<70%');
      expect(least(body).some((m) => m?.includes('10<'))).toBe(false);
    }
  });
});
