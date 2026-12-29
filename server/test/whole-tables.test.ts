/** The tables of a source put together again from its passages (tables/whole.ts), and queries run over them (tables/run.ts). */
import { describe, expect, it } from 'vitest';
import { words } from '../src/content/index.ts';
import { parseCsv, type SheetLimits } from '../src/parse/sheet.ts';
import { segmentFile } from '../src/segment/segmenter.ts';
import { describeColumn } from '../src/tables/reckon.ts';
import { openReckoner } from '../src/tables/run.ts';
import { type TablePassage, wholeTables } from '../src/tables/whole.ts';

const LIMITS: SheetLimits = { rows: 120, tail: 10, columns: 100, cells: 200_000, found: 1000 };
/** A sheet read and cut as an upload is. */
const sheetPassages = (rows: string[][], limits: SheetLimits): TablePassage[] =>
  segmentFile(parseCsv(new Uint8Array(Buffer.from(rows.map((r) => r.join(',')).join('\n'))), 'csv', limits))
    // What the sheet comes to (tables/tally.ts) is no part of its tables.
    .segments.filter((s) => s.kind !== 'tally')
    .map((s, i) => ({ segment_id: `seg_${i}`, label: s.label, page: s.page_start ?? null, text: s.text }));
const passages = (...texts: Array<string | [label: string, text: string, page?: number]>): TablePassage[] =>
  texts.map((x, i) => {
    const [label, text, page = null] = Array.isArray(x) ? x : ['본문', x];
    return { segment_id: `seg_${i}`, label, page, text };
  });
const read = (...cells: string[]) => {
  const [t] = wholeTables(
    passages(['항목 | 값', ...cells.map((c, i) => `${i} | ${c}`)].map((r) => `| ${r} |`).join('\n')),
  );
  return { ...t!.columns[1]!, values: t!.rows.map((r) => r[1]) };
};

describe('a long sheet, cut into passages', () => {
  const rows = Array.from({ length: 400 }, (_, i) => [
    `별빛-${String(i + 1).padStart(4, '0')}`,
    `${(i * 7) % 90}`,
    i % 3 ? '반납' : '연체',
  ]);

  it('has every row once again, whichever passage it stands in', () => {
    const cut = sheetPassages([['번호', '쪽수', '상태'], ...rows], LIMITS);
    expect(cut.length).toBeGreaterThan(5);
    const [table, ...others] = wholeTables(cut, words.parse.rowsLeftOut);
    expect(others).toEqual([]);
    expect(table!.columns.map((c) => [c.name, c.type])).toEqual([
      ['번호', 'text'],
      ['쪽수', 'number'],
      ['상태', 'text'],
    ]);
    expect(table!.rows.map((r) => r[0]).sort()).toEqual(rows.map((r) => r[0]));
    expect(table!.passages.size).toBe(cut.length);
    expect(table!.missing).toBe(0);
  });

  it('says how many rows were left out of the wiki', () => {
    const cut = sheetPassages([['번호', '쪽수', '상태'], ...rows], { ...LIMITS, found: 0 });
    const [table] = wholeTables(cut, words.parse.rowsLeftOut);
    expect(table!.rows.length + table!.missing).toBe(400);
    expect(table!.missing).toBeGreaterThan(0);
  });
});

describe('the tables of a document', () => {
  const HEAD = '| 접수번호 | 접수일 | 내용 |';
  const rows = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => `| ${from + i} | 2027-01-0${1 + (i % 9)} | 안내판 수리 ${from + i} |`).join(
      '\n',
    );
  const read = (...of: Array<[label: string, text: string]>) =>
    wholeTables(passages(...of)).map((t) => [t.title || t.sheet, t.rows.map((r) => r[0]).join()]);

  it('are one where it goes on over the pages, its head printed again on each', () => {
    const pages: Array<[string, string]> = [
      ['접수 대장 (1/3)', `접수 대장\n${HEAD}\n${rows(1, 3)}`],
      ['접수 대장 (2/3)', `접수 대장 (계속)\n${HEAD}\n${rows(4, 3)}`],
      ['접수 대장 (3/3)', `접수 대장 (계속)\n${HEAD}\n${rows(7, 2)}`],
    ];
    expect(read(...pages)).toEqual([['접수 대장', '1,2,3,4,5,6,7,8']]);
    expect(read(['1. 개요', '1. 개요\n접수와 처리를 적는다.'], ...pages)).toEqual([['접수 대장', '1,2,3,4,5,6,7,8']]);
  });

  it('are one where nothing stands over the rows of a new page', () => {
    expect(read(['본문 1', `${HEAD}\n${rows(1, 3)}`], ['본문 2', `${HEAD}\n${rows(4, 3)}`])).toEqual([
      ['', '1,2,3,4,5,6'],
    ]);
  });

  it('are as many as the headings they stand under, though their columns are the same', () => {
    const [first, second] = [`${HEAD}\n${rows(1, 2)}`, `${HEAD}\n${rows(1, 3)}`];
    expect(read(['가. 본사', `가. 본사\n${first}`], ['나. 공장', `나. 공장\n${second}`])).toEqual([
      ['가. 본사', '1,2'],
      ['나. 공장', '1,2,3'],
    ]);
    // Under the same line too: what is over a table on a form says nothing of whose it is.
    const lined = (heading: string, t: string): [string, string] => [heading, `${heading}\n[펼치기]\n${t}`];
    expect(read(lined('가. 본사', first), lined('나. 공장', second)).map((t) => t[1])).toEqual(['1,2', '1,2,3']);
  });
});

describe('what a table is', () => {
  it('names its columns by every row of its head, and sets its totals apart', () => {
    const [t] = wholeTables(
      passages(
        [
          '| 본부 | 사업 | 상반기 | 상반기 | 하반기 | 하반기 |',
          '| 본부 | 사업 | 계획 | 집행 | 계획 | 집행 |',
          '| 운영본부 | 도색 | 10 | 8 | 12 | 11 |',
          '| 운영본부 | 소계 | 10 | 8 | 12 | 11 |',
          '| 기술본부 | 배관 | 20 | 18 | 5 | 5 |',
          '| 총계 | | 30 | 26 | 17 | 16 |',
        ].join('\n'),
      ),
    );
    expect(t!.columns.map((c) => c.name)).toEqual([
      '본부',
      '사업',
      '상반기 계획',
      '상반기 집행',
      '하반기 계획',
      '하반기 집행',
    ]);
    expect(t!.rows).toEqual([
      ['운영본부', '도색', 10, 8, 12, 11],
      ['기술본부', '배관', 20, 18, 5, 5],
    ]);
    expect(t!.totals).toHaveLength(2);
  });

  it('is one table over the sheets that are kept alike, whose rows say their sheet', () => {
    const month = (m: number) =>
      [`${m}월`, `${m}월\n2025년 ${m}월 이용 현황\n| 일자 | 인원 |\n| 2025-0${m}-03 | ${m}0 |`, m] as [
        string,
        string,
        number,
      ];
    const tables = wholeTables(passages(month(1), month(2), month(3)));
    expect(tables).toHaveLength(1);
    expect(tables[0]).toMatchObject({ sheet: '', title: '' });
    expect(tables[0]!.columns.map((c) => c.name)).toEqual(['시트', '일자', '인원']);
    expect(tables[0]!.rows).toEqual([
      ['1월', '2025-01-03', 10],
      ['2월', '2025-02-03', 20],
      ['3월', '2025-03-03', 30],
    ]);
  });

  it('keeps two tables of one sheet apart, by the line over each', () => {
    const tables = wholeTables(
      passages(['현황', '현황\n본관\n| 층 | 면적 |\n| 1층 | 300 |\n별관\n| 층 | 면적 |\n| 1층 | 200 |', 1]),
    );
    expect(tables.map((t) => [t.title, t.rows.length])).toEqual([
      ['본관', 1],
      ['별관', 1],
    ]);
  });

  it('gives two columns of one name a name each, and the row under them its place among the rows', () => {
    const [t] = wholeTables(passages('| 이름 | 점수 | 점수 |\n| 가람 | 80 | 90 |\n| 나루 | 75 | 60 |'));
    expect(t!.columns.map((c) => c.name)).toEqual(['이름', '점수', '점수 2']);
    expect(t!.rows).toEqual([
      ['가람', 80, 90],
      ['나루', 75, 60],
    ]);
    // Years and quarters under a group name its columns.
    const [years] = wholeTables(passages('| 지점 | 매출 | 매출 |\n| 지점 | 2024 | 2025 |\n| 가람 | 1,200 | 1,300 |'));
    expect(years!.columns.map((c) => c.name)).toEqual(['지점', '매출 2024', '매출 2025']);
  });
});

describe('what a column holds', () => {
  it('numbers as they are written: thousands, units, a loss', () => {
    expect(read('1,200원', '300원', '')).toMatchObject({ type: 'number', unit: '원', values: [1200, 300, null] });
    expect(read('△1,200', '(35)', '40')).toMatchObject({ type: 'number', values: [-1200, -35, 40] });
    expect(read('▲3.5%', '▼1.2%')).toMatchObject({ type: 'number', unit: '%', values: [3.5, -1.2] });
    expect(read('12', '-', '해당 없음', '0')).toMatchObject({ type: 'number', values: [12, null, null, 0] });
  });

  it('a few remarks among numbers are told, and are no numbers', () => {
    const cells = Array.from({ length: 20 }, (_, i) => String(i));
    expect(read(...cells, '추후 통보')).toMatchObject({ type: 'number', odd: ['추후 통보'] });
    expect(read('추후 통보', '3', '4')).toMatchObject({ type: 'text' });
  });

  it('amounts as long as a code is are amounts: they are not all of one length', () => {
    // A budget in won, and the output of a country in its own money.
    expect(read('656600000000000', '4405865920', '18310000000', '1093726000000')).toMatchObject({ type: 'number' });
    // Bar codes and account numbers are.
    expect(read('8801234567893', '8809876543210', '8800000000017')).toMatchObject({ type: 'text' });
  });

  it('codes and amounts in different units stay words', () => {
    expect(read('00123', '00124')).toMatchObject({ type: 'text', values: ['00123', '00124'] });
    expect(read('3kg', '4상자')).toMatchObject({ type: 'text' });
  });

  it('dates, however they are written, as one can be set before another', () => {
    expect(read('2025. 3. 5.', '2025년 11월 2일(일)', '2025/01/09 14:05')).toMatchObject({
      type: 'date',
      values: ['2025-03-05', '2025-11-02', '2025-01-09 14:05'],
    });
    expect(read('2025-13-01', '2025-03-41')).toMatchObject({ type: 'text' });
  });
});

describe('a column as a model is told of it', () => {
  it('lists the values a condition may name, and says which are one spelled two ways', () => {
    const line = describeColumn({ name: '상태', type: 'text' }, ['진행 중', '완료', '진행중', null], '');
    expect(line).toContain("'진행 중', '완료', '진행중'");
    expect(line).toContain("'진행 중' = '진행중'");
    expect(line).toContain('빈 칸 1개');
  });
  it('of a column of names tells those the question says', () => {
    const names = Array.from({ length: 80 }, (_, i) => `가람 ${i + 1}호`);
    const line = describeColumn({ name: '호실', type: 'text' }, names, '가람 57호는 몇 층이야?');
    expect(line).toContain("'가람 57호'");
    expect(line).not.toContain("'가람 60호'");
  });
});

describe('a query over the tables', () => {
  const table = wholeTables(
    passages(
      '| 지점 | 매출 (원) | 일자 |\n| 가람 | 1,000 | 2025-01-02 |\n| 나루 | 2,500 | 2025-02-03 |\n| 가람 | | 2025-02-04 |',
    ),
  )[0]!;
  const run = async (...queries: string[]) => {
    const r = openReckoner([{ name: 't1', table }]);
    try {
      return await Promise.all(queries.map((q) => r.run(q).catch((e: Error) => e.message)));
    } finally {
      r.close();
    }
  };

  it('is run over every row', async () => {
    expect(
      await run(
        'select "지점", sum("매출 (원)") as "합계" from t1 group by 1 order by 2 desc;',
        `with m as (select substr("일자", 1, 7) as d from t1) select d, count(*) as n from m group by d`,
      ),
    ).toEqual([
      {
        columns: ['지점', '합계'],
        rows: [
          ['나루', 2500],
          ['가람', 1000],
        ],
        total: 2,
      },
      {
        columns: ['d', 'n'],
        rows: [
          ['2025-01', 1],
          ['2025-02', 2],
        ],
        total: 2,
      },
    ]);
  });

  it('fails where it names no such column, and where it is no query', async () => {
    const said = await run(
      'select "매출" from t1',
      'delete from t1',
      "attach database '/tmp/x.db' as x",
      'select 1; drop table t1',
      "select load_extension('x')",
    );
    expect(said.map((x) => typeof x)).toEqual(['string', 'string', 'string', 'object', 'string']);
    expect(said[0]).toMatch(/no such column/);
    // What stands after the first statement is not run.
    expect(await run('select 1; drop table t1', 'select count(*) as n from t1')).toMatchObject([{}, { rows: [[3]] }]);
  });

  it('is stopped when it does not end', async () => {
    const [said] = await run('with recursive n(i) as (select 1 union all select i + 1 from n) select max(i) from n');
    expect(said).toMatch(/longer than/);
  }, 20_000);
});
