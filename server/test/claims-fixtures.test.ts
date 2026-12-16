/**
 * The checks of compile/claims.ts on the made-up documents of test/fixtures/claims: two units'
 * duty rules with the same subject and different scopes, one of them revised; two brokers' notes
 * on different companies, one with a table read as rows of bare numbers and a contact block.
 * Each document is cut into paragraphs as passages; a paragraph with a row of bare numbers is
 * flagged the way parse/quality.ts flags a table read flat. Deterministic: no model, no database.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Attribution, gateClaims, type LineSupport, withoutContactEmbeds } from '../src/compile/claims.ts';
import { lineKey } from '../src/compile/human.ts';
import { fits } from '../src/compile/mention-gate.ts';
import { type CitedPassage, computedProblems, missingFigures, untrustedFigures } from '../src/compile/numbers.ts';
import { numbersWithoutTable } from '../src/parse/quality.ts';

const DIR = resolve(import.meta.dirname, 'fixtures/claims');
const expected = JSON.parse(readFileSync(join(DIR, 'expect.json'), 'utf8')) as {
  scope: { garam: string; nuri: string; nuri_revised: string; values: Record<string, string> };
  forecasts: Array<{ file: string; issuer: string; date: string; forecast: string }>;
  flattened_table: { file: string; figure_only_in_rows: string; figure_also_in_prose: string };
  contact: { file: string; text: string };
};

type Passage = CitedPassage & { label: string };
const passages = new Map<string, Passage>();
for (const file of readdirSync(DIR).filter((f) => f.endsWith('.md'))) {
  readFileSync(join(DIR, file), 'utf8')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith('# '))
    .forEach((text, i) => {
      passages.set(`seg_${file.replace(/\W/g, '_')}_${i}`, {
        id: `seg_${file.replace(/\W/g, '_')}_${i}`,
        document_id: file,
        label: text.split('\n')[0]!,
        text,
        untrusted: text.split('\n').some(numbersWithoutTable),
      });
    });
}
/** The passage of a file that holds some words. */
const find = (file: string, words: string): Passage =>
  [...passages.values()].find((p) => p.document_id === file && p.text.includes(words))!;
const cite = (line: string, ...ps: Passage[]) => `${line}${ps.map((p) => `[@${p.id}]`).join('')}`;

describe('two units’ rules on the same subject', () => {
  const { garam, nuri, nuri_revised, values } = expected.scope;

  it('keep each unit’s figure with its own rule: a figure cited to the other unit’s passage is not in it', () => {
    const own = find(garam, values.garam!);
    const other = find(nuri, values.nuri!);
    expect(missingFigures(`당직근무자는 근무 시작 ${values.garam} 전에 신고한다.`, [own])).toEqual([]);
    expect(missingFigures(`당직근무자는 근무 시작 ${values.garam} 전에 신고한다.`, [other])).toEqual(['30']);
  });

  it('keep the revised value with the revised edition, and the old one with the old', () => {
    const before = find(nuri, values.nuri!);
    const after = find(nuri_revised, values.nuri_revised!);
    expect(missingFigures(`신고는 근무 시작 ${values.nuri_revised} 전에 한다.`, [after])).toEqual([]);
    expect(missingFigures(`신고는 근무 시작 ${values.nuri_revised} 전에 한다.`, [before])).toEqual(['90']);
  });

  it('are told apart by what their profiles say they apply to', () => {
    expect(fits(new Set(['가람부대']), new Set(['누리부대']), false)).toBe(false);
    // An edition and its revision: related, whatever their profiles say.
    expect(fits(new Set(['누리부대']), new Set(['누리부대']), true)).toBe(true);
  });
});

describe('two brokers’ notes on different companies', () => {
  const [ninefold, seorin] = expected.forecasts as [(typeof expected.forecasts)[0], (typeof expected.forecasts)[0]];
  const attributions = new Map<string, Attribution>(
    expected.forecasts.map((f) => [f.file, { names: [f.issuer], date: f.date }]),
  );
  const forecastPassage = find(ninefold.file, ninefold.forecast);

  it('have a forecast stated as fact given its broker and date', () => {
    const line = cite(`- 한빛센서의 2026년 영업이익은 ${ninefold.forecast}으로 흑자 전환한다.`, forecastPassage);
    const claimed = new Map<string, LineSupport>([
      [lineKey(line), { key: lineKey(line), kind: 'forecast', verdict: 'ok', quotes: [] }],
    ]);
    const g = gateClaims({
      body: line,
      summary: '',
      title: '한빛센서',
      passages,
      attributions,
      about: new Map(),
      claimed,
      keep: () => false,
    });
    expect(g.body).toContain('(나인폴드증권, 2026. 3. 27.)');
  });

  it('may be compared, a difference of two figures, but not averaged into a figure neither stated', () => {
    const own = find(seorin.file, seorin.forecast);
    expect(computedProblems('4월 전망보다 185억 원{{계산:1,824-1,639}} 높다.', [own])).toEqual([]);
    expect(
      computedProblems('두 회사 영업이익의 평균은 1,207억 원{{계산:(1,824+590)/2}}이다.', [own, forecastPassage]).map(
        (p) => p.why,
      ),
    ).toEqual(['blend']);
  });

  it('do not lend a figure that stands only in a row of bare numbers, but do lend one a sentence states', () => {
    const { file, figure_only_in_rows, figure_also_in_prose } = expected.flattened_table;
    const table = find(file, figure_only_in_rows);
    expect(table.untrusted).toBe(true);
    expect(untrustedFigures(`2026년 매출액은 ${figure_only_in_rows}억 원이다.`, [table])).toEqual([
      figure_only_in_rows.replace(/,/g, ''),
    ]);
    expect(untrustedFigures(`2026년 영업이익은 ${figure_also_in_prose}억 원이다.`, [table, forecastPassage])).toEqual(
      [],
    );
  });

  it('keep the analyst’s contact details off the page, as a line and as a passage shown whole', () => {
    const block = find(expected.contact.file, expected.contact.text);
    const g = gateClaims({
      body: cite(`- 문의: 담당 연구원 ${expected.contact.text}`, block),
      summary: '',
      title: '한빛센서',
      passages,
      attributions,
      about: new Map(),
      claimed: new Map(),
      keep: () => false,
    });
    expect(g.body).not.toContain(expected.contact.text);
    expect(withoutContactEmbeds(`요약이다.\n\n{{원문:${block.id}}}`, (id) => passages.get(id)?.text).body).toBe(
      '요약이다.',
    );
  });
});
