/**
 * The evaluation's check that every number in a line is in what the line cites
 * (eval/suite/writing.ts): dates and titles a line takes from its sources' records are checked
 * against the record, and only when they match it exactly; every other number must be in the passage.
 */
import { describe, expect, it } from 'vitest';
import type { Fact } from '../src/eval/suite/expect.ts';
import type { Statement } from '../src/eval/suite/lines.ts';
import { numbersIn, sourceNumbers, supported } from '../src/eval/suite/lines.ts';
import type { World } from '../src/eval/suite/world.ts';
import { citedTitles, statesFact, withoutRecord } from '../src/eval/suite/writing.ts';

const version = (id: string, issued: string | null, effective: string | null) =>
  ({
    id,
    document_id: 'doc_r',
    collection_id: 'col',
    filename: 'f',
    format: 'pdf',
    status: 'linked',
    error: null,
    meta: null,
    issued_date: issued,
    effective_date: effective,
    version_seq: 1,
    page_count: 1,
    extraction: null,
    created_at: new Date(),
  }) as const;

const world = {
  documents: new Map([
    [
      'doc_r',
      { id: 'doc_r', title: 'RoveDock RD-200 Manual', collection_id: 'col', current_version_id: 'v2', doc_type: null },
    ],
  ]),
  versionsOf: new Map([['doc_r', [version('v1', '2026-04-14', null), version('v2', '2026-08-20', '2026-09-01')]]]),
  segments: new Map([['seg_a', { id: 'seg_a', document_id: 'doc_r' }]]),
} as unknown as World;

const left = (text: string) => numbersIn(withoutRecord(world, text, ['seg_a'])).map((q) => q.raw);

describe('numbers a line takes from its sources’ records', () => {
  it('sets aside the dates of a cited source’s versions, written any common way', () => {
    expect(left('나인폴드리서치(2026년 4월 14일)는 매수 의견을 냈다.')).toEqual([]);
    expect(left('목표주가는 41,500원이다 (Ninefold Research, 2026. 8. 20.).')).toEqual(['41,500']);
    expect(left('35분(2026-09-01 개정 전에는 50분)')).toEqual(['35', '50']);
    expect(left('Ninefold Research said so on 20 August 2026 and on April 14, 2026.')).toEqual([]);
    // To the precision written: a year, or a year and month, of a recorded date.
    expect(left('2026년 8월 보고서에서 하향했다.')).toEqual([]);
  });

  it('lets the year of a source’s date complete a date, and asks the passage for the rest of it', () => {
    // The passage says "7월 1일부터"; the year is the source's.
    expect(left('2026년 7월 1일부터 설치한다.')).toEqual([]);
    expect(left('나인폴드리서치(2026년 4월 15일)는 매수 의견을 냈다.')).toEqual(['15']);
  });

  it('still asks the passage for a year not in the record, and for every other number', () => {
    expect(left('2025년에 시작했다.')).toEqual(['2025']);
    expect(left('2025년 7월 15일부터 설치한다.')).toEqual(['2025', '15']);
    expect(left('3,906건이 견인되었다.')).toEqual(['3,906']);
  });

  it('sets aside a cited source named by its title, and nothing of another title', () => {
    expect(left('RoveDock RD-200 Manual에 따르면 설치할 수 없다.')).toEqual([]);
    expect(left('RoveDock RD-300 Manual에 따르면 설치할 수 없다.')).toEqual(['300']);
  });

  it('finds a number in the title of a cited source as well as in its passages', () => {
    const titled = {
      ...world,
      documents: new Map([
        [
          'doc_r',
          {
            id: 'doc_r',
            title: 'Quillon Mobility: initiating coverage with Buy, target price KRW 48,000',
            collection_id: 'col',
            current_version_id: 'v2',
            doc_type: null,
            issuer: null,
          },
        ],
      ]),
    } as unknown as World;
    const src = sourceNumbers(['매수 의견을 냈다.', ...citedTitles(titled, ['seg_a'])]);
    expect(numbersIn('목표 주가 48,000원을 제시했다.').every((q) => supported(q, src))).toBe(true);
    expect(numbersIn('목표 주가 52,000원을 제시했다.').every((q) => supported(q, src))).toBe(false);
    // A source the line does not cite lends it nothing.
    expect(citedTitles(titled, ['seg_none'])).toEqual([]);
  });
});

describe('a line that states a fact', () => {
  const reply: Fact = {
    id: 'dongbu-handling-new',
    file: 'dongbu.txt',
    value: '(?<![\\d,.])24\\s*(시간|hours?)',
    about: '(신고|처리|알려|report|repl)',
    scope: { terms: '(동부구|Dongbu)', files: ['dongbu.txt'], shared: true },
  };
  const line = (plain: string, heading = ''): Statement => ({
    line: 1,
    text: plain,
    plain,
    cites: [],
    heading,
    header: '',
    exempt: false,
    human: false,
  });

  it('is about what the fact is about, where the value alone is common', () => {
    expect(statesFact(world, reply, line('동부구는 신고를 받은 때부터 24시간 이내에 처리 결과를 알려야 한다.'))).toBe(
      true,
    );
    // The same hours of something else, under a heading that names the scope.
    expect(statesFact(world, reply, line('운영 센터는 24시간 이용 가능하다.', '동부구 설치 현황'))).toBe(false);
    // What it is about may be said in the heading above.
    expect(statesFact(world, reply, line('구청장은 24시간 이내에 알린다.', '동부구 신고의 처리'))).toBe(true);
  });
});
