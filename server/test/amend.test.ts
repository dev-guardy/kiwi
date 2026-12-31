import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  markAmendments,
  type SourceChange,
  similarity,
  withoutQuoteSection,
  wording,
} from '../src/compile/amend.ts';
import { isTombstone, markIds, setMark, stripMarks, units } from '../src/compile/markup.ts';

const base = {
  why: 'revision' as const,
  document_id: 'doc_1',
  version_id: 'ver_2',
  date: '2026-02-04',
  rule_no: '제3135호',
};
const modified: SourceChange = {
  ...base,
  kind: 'modified',
  from: { id: 'old6', label: '제6조(보고절차)', text: '' },
  to: { id: 'new6', label: '제6조(보고절차)', text: '' },
};
const removed: SourceChange = { ...base, kind: 'removed', from: { id: 'old9', label: '제9조(이관)', text: '' } };
const added: SourceChange = { ...base, kind: 'added', to: { id: 'new7', label: '제7조(점검)', text: '' } };
const changes = [modified, removed, added];

const prior = [
  '## 절차',
  '',
  '각 구청장은 매년 9월 31일까지 보고한다.[@old6]',
  '- 보고는 문서로 한다.[@old6]',
  '- 예산은 별도로 관리한다.[@keep1]',
  '',
  '## 이관',
  '',
  '보존기간이 끝나기 전에 기록관으로 이관한다.[@old9]',
];
const resolve = (t: string) => t.replace(/\[S7\]/g, '[@new7]').replace(/\[S6\]/g, '[@new6]');

describe('applyEdits', () => {
  const edits = [
    { action: 'replace', line: 3, text: '각 구청장은 매년 9월 30일까지 보고한다. [S6]' },
    { action: 'keep', line: 4 },
    { action: 'replace', line: 5, text: '예산은 없다. [S6]' },
    { action: 'delete', line: 9 },
    { action: 'insert', after: 5, text: '- 분기마다 점검한다. [S7]' },
  ];
  const r = applyEdits(prior, edits, changes, resolve, new Set());

  it('rewrites a line that cites an amended clause and remembers what it said', () => {
    expect(r.lines[2]).toBe('각 구청장은 매년 9월 30일까지 보고한다. [@new6]');
    expect(r.hints.get(wording(r.lines[2]!))).toBe(prior[2]);
  });
  it('keeps the words of an unaffected line and points it at the amended clause', () => {
    expect(r.lines[3]).toBe('- 보고는 문서로 한다.[@new6]');
  });
  it('refuses to edit a line whose sources did not change', () => {
    expect(r.lines[4]).toBe(prior[4]);
    expect(r.stats.ignored).toBe(1);
  });
  it('inserts new lines where the editor placed them', () => {
    expect(r.lines[5]).toBe('- 분기마다 점검한다. [@new7]');
  });
  it('strikes a line whose only source was repealed, keeping what it said', () => {
    const tomb = r.lines.find(isTombstone)!;
    expect(tomb).toBeTruthy();
    const a = r.amendments.find((x) => x.id === markIds(tomb)[0])!;
    expect(a).toMatchObject({ kind: 'removed', label: '제9조(이관)', date: '2026-02-04', before: prior[8] });
  });
  it('strikes a line when the editor says nothing about it and its source is gone', () => {
    const silent = applyEdits(prior, [], changes, resolve, new Set());
    expect(silent.lines.filter(isTombstone)).toHaveLength(1);
    expect(silent.lines[2]).toBe('각 구청장은 매년 9월 31일까지 보고한다.[@new6]');
  });
  it('drops an earlier tombstone once its document is amended again', () => {
    const again = applyEdits(['- {{삭제:am_old}}', ...prior], [], changes, resolve, new Set(['am_old']));
    expect(again.lines.some((l) => l.includes('am_old'))).toBe(false);
  });
});

describe('markAmendments', () => {
  it('marks reworded and new lines, and leaves lines that read as before', () => {
    const r = applyEdits(
      prior,
      [
        { action: 'replace', line: 3, text: '각 구청장은 매년 9월 30일까지 보고한다. [S6]' },
        { action: 'insert', after: 5, text: '- 분기마다 점검한다. [S7]' },
      ],
      changes,
      resolve,
      new Set(),
    );
    const m = markAmendments(prior, r.lines, changes, r.hints);
    expect(m.lines[2]).toMatch(/보고한다\.\{\{개정:am_[a-z0-9]+\}\}\[@new6\]$/);
    expect(m.lines[3]).toBe('- 보고는 문서로 한다.[@new6]');
    expect(m.lines[5]).toMatch(/\{\{신설:am_/);
    expect(m.amendments.map((a) => a.kind).sort()).toEqual(['added', 'modified']);
    expect(m.amendments.find((a) => a.kind === 'modified')!.before).toBe(prior[2]);
  });
  it('leaves unmarked what is new to the page but not to the document', () => {
    const reread = changes.map((c) => (c.kind === 'added' ? { ...c, why: 'new_source' as const, quiet: true } : c));
    const r = applyEdits(
      prior,
      [{ action: 'insert', after: 5, text: '- 분기마다 점검한다. [S7]' }],
      reread,
      resolve,
      new Set(),
    );
    const m = markAmendments(prior, r.lines, reread, r.hints);
    expect(m.lines.join('\n')).toContain('분기마다 점검한다.');
    expect(m.lines.join('\n')).not.toMatch(/\{\{신설:/);
    expect(m.amendments.filter((a) => a.kind === 'added')).toHaveLength(0);
  });
  it('finds the earlier wording of a line the verifier corrected', () => {
    const now = [
      '## 절차',
      '',
      '각 구청장은 매년 9월 30일까지 가람시장에게 보고한다.[@new6]',
      '- 보고는 문서로 한다.[@new6]',
    ];
    const m = markAmendments(prior, now, changes, new Map());
    expect(m.amendments).toHaveLength(1);
    expect(m.amendments[0]!.before).toBe(prior[2]);
  });
});

describe('marks', () => {
  it('are invisible to the checks and removable', () => {
    const line = setMark('보고 기한은 9월 30일이다.[@seg_a]', '{{개정:am_1}}');
    expect(line).toBe('보고 기한은 9월 30일이다.{{개정:am_1}}[@seg_a]');
    expect(units(`${line}\n- {{삭제:am_2}}`)).toEqual([
      { line: 0, text: '보고 기한은 9월 30일이다.[@seg_a]', cites: ['seg_a'] },
    ]);
    expect(stripMarks(`${line}\n- {{삭제:am_2}}\n끝`)).toBe('보고 기한은 9월 30일이다.[@seg_a]\n끝');
    expect(setMark('| 교통국 | 8,500 [@seg_a] |', '{{신설:am_2}}')).toBe('| 교통국 | 8,500 {{신설:am_2}}[@seg_a] |');
  });
  it('similarity and quote sections', () => {
    expect(similarity('abcd', 'abcd')).toBe(1);
    expect(similarity('abcd', 'wxyz')).toBe(0);
    expect(withoutQuoteSection('본문\n\n## 원문 그대로 보기\n\n{{원문:seg}}')).toBe('본문');
  });
});

describe('lines whose clause no longer says them', () => {
  const was =
    '제5조(열람 제한) ① 청람프로젝트 기록물은 인사팀 소속 직원만 열람할 수 있다.\n② 인사팀 소속이 아닌 사람이 열람하려는 경우에는 인사팀장의 서면 승인을 받아야 한다.\n③ 기록물관리책임자는 반기마다 열람 대장을 점검하고 그 결과를 인사팀장에게 보고하여야 한다.';
  const now = was.split('\n').slice(0, 2).join('\n');
  it('tells a line about a removed paragraph from a line about a remaining one', async () => {
    const { lostSupport, support } = await import('../src/compile/amend.ts');
    expect(
      lostSupport(
        '- [[기록물관리책임자]]는 반기마다 열람 대장을 점검하고 그 결과를 인사팀장에게 보고하여야 한다.[@seg_a]',
        was,
        now,
      ),
    ).toBe(true);
    expect(
      lostSupport(
        '| 열람 대장 점검 | 반기마다 점검 후 인사팀장에게 보고 | 기록물관리책임자 | 반기별 | [@seg_a] |',
        was,
        now,
      ),
    ).toBe(true);
    expect(
      lostSupport(
        '- 인사팀 소속이 아닌 사람이 열람하려는 경우에는 인사팀장의 서면 승인을 받아야 한다.[@seg_a]',
        was,
        now,
      ),
    ).toBe(false);
    expect(lostSupport('| 열람 권한 | 인사팀 소속 직원만 가능 | - | - | [@seg_a] |', was, now)).toBe(false);
    // A changed number alone is not this check's: see 'a value the amendment took out' below.
    expect(
      lostSupport(
        '보존기간은 **15년**으로 한다.[@seg_a]',
        '③ 청람프로젝트 기록물의 보존기간은 15년으로 한다.',
        '③ 청람프로젝트 기록물의 보존기간은 20년으로 한다.',
      ),
    ).toBe(false);
    expect(support('기록물관리책임자', '기록물 관리 책임자를 둔다')).toBe(1);
  });
  it('strikes such a line even when the editor says nothing', async () => {
    const { applyEdits } = await import('../src/compile/amend.ts');
    const change = {
      kind: 'modified' as const,
      why: 'revision' as const,
      document_id: 'doc',
      version_id: 'v3',
      date: '2026-12-07',
      rule_no: '제11호',
      from: { id: 'seg_a', label: '제5조', text: was },
      to: { id: 'seg_b', label: '제5조', text: now },
    };
    const prior = [
      '### 열람',
      '- 인사팀 소속 직원만 열람할 수 있다.[@seg_a]',
      '- 기록물관리책임자는 반기마다 열람 대장을 점검하고 그 결과를 인사팀장에게 보고하여야 한다.[@seg_a]',
    ];
    const r = applyEdits(prior, [], [change], (t) => t, new Set());
    expect(r.lines[1]).toBe('- 인사팀 소속 직원만 열람할 수 있다.[@seg_b]');
    expect(r.lines[2]).toMatch(/^- \{\{삭제:am_[a-z0-9]+\}\}$/);
    expect(r.stats.unsupported).toBe(1);
    expect(r.amendments[0]?.before).toContain('반기마다');
  });
});

describe('figures in articles', () => {
  it('shows a cited figure after the block that cites it, once', async () => {
    const { embedFigures } = await import('../src/compile/amend.ts');
    const lines = [
      '## 계산',
      '- 순원가는 총원가에서 수익을 뺀다.[@seg_fig]',
      '- 총원가는 투입 원가의 합이다.[@seg_fig]',
      '',
      '다음 문단.[@seg_a]',
    ];
    const out = embedFigures(lines, new Set(['seg_fig']));
    expect(out).toEqual([
      '## 계산',
      '- 순원가는 총원가에서 수익을 뺀다.[@seg_fig]',
      '- 총원가는 투입 원가의 합이다.[@seg_fig]',
      '',
      '{{원문:seg_fig}}',
      '',
      '다음 문단.[@seg_a]',
    ]);
    expect(embedFigures(out, new Set(['seg_fig']))).toEqual(out);
  });
  it('drops a shown source when it is repealed and follows it when it is amended', async () => {
    const { applyEdits } = await import('../src/compile/amend.ts');
    const base = { why: 'revision' as const, document_id: 'd', version_id: 'v2', date: null, rule_no: null };
    const gone = applyEdits(
      ['{{원문:seg_old}}'],
      [],
      [{ ...base, kind: 'removed', from: { id: 'seg_old', label: '그림', text: '[그림] a' } }],
      (t) => t,
      new Set(),
    );
    expect(gone.lines).toEqual([]);
    const moved = applyEdits(
      ['{{원문:seg_old}}'],
      [],
      [
        {
          ...base,
          kind: 'modified',
          from: { id: 'seg_old', label: '그림', text: '[그림] a' },
          to: { id: 'seg_new', label: '그림', text: '[그림] b' },
        },
      ],
      (t) => t,
      new Set(),
    );
    expect(moved.lines).toEqual(['{{원문:seg_new}}']);
  });
});

describe('applyEdits and tables', () => {
  const table = [
    '## 구분',
    '',
    '| 구분 | 내용 |',
    '|------|------|',
    '| 순원가 | 계산식에 따른 금액[@keep1] |',
    '| 결과 | 계산식에 따른 금액[@keep1] |',
    '',
    '## 다음',
    '',
    '본문이다.[@keep1]',
  ];
  const plain = (t: string) => t.replace(/\[S7\]/g, '[@new7]');

  it('joins a row to the table it is put in, closing it if the editor did not', () => {
    const r = applyEdits(
      table,
      [{ action: 'insert', after: 5, text: '| 총원가 | 투입한 원가의 합계[S7]' }],
      [added],
      plain,
      new Set(),
    );
    expect(r.lines.slice(2, 7)).toEqual([
      '| 구분 | 내용 |',
      '|------|------|',
      '| 순원가 | 계산식에 따른 금액[@keep1] |',
      '| 총원가 | 투입한 원가의 합계[@new7] |',
      '| 결과 | 계산식에 따른 금액[@keep1] |',
    ]);
  });

  it('does not let a paragraph cut a table in two', () => {
    const r = applyEdits(
      table,
      [{ action: 'insert', after: 5, text: '총원가는 투입한 원가의 합계다.[S7]' }],
      [added],
      plain,
      new Set(),
    );
    const at = r.lines.indexOf('총원가는 투입한 원가의 합계다.[@new7]');
    expect(r.lines.slice(2, 6)).toEqual(table.slice(2, 6));
    expect(at).toBe(7);
    expect(r.lines[at - 1]).toBe('');
    expect(r.lines[at + 1]).toBe('');
  });

  it('puts a row after the rule when the editor aimed at the header', () => {
    const r = applyEdits(
      table,
      [{ action: 'insert', after: 3, text: '| 총원가 | 합계[S7] |' }],
      [added],
      plain,
      new Set(),
    );
    expect(r.lines.slice(2, 5)).toEqual(['| 구분 | 내용 |', '|------|------|', '| 총원가 | 합계[@new7] |']);
  });

  it('turns rows with no table to join into a list', () => {
    const r = applyEdits(
      table,
      [{ action: 'insert', after: 10, text: '| 총원가 | 합계[S7] |\n| 수익 | 수행과정의 수익[S7]' }],
      [added],
      plain,
      new Set(),
    );
    expect(r.lines.slice(-2)).toEqual(['- 총원가: 합계[@new7]', '- 수익: 수행과정의 수익[@new7]']);
    const wide = applyEdits(
      table,
      [{ action: 'insert', after: 6, text: '| 총원가 | 합계 | 비고[S7] |' }],
      [added],
      plain,
      new Set(),
    );
    expect(wide.lines).toContain('- 총원가: 합계, 비고[@new7]');
    expect(wide.lines.slice(2, 6)).toEqual(table.slice(2, 6));
  });
});

describe('mendTables', () => {
  it('keeps a table whose header a check took out, and drops the pieces of rows that say nothing', async () => {
    const { mendTables } = await import('../src/compile/amend.ts');
    const broken = [
      '## 작성자별 전망',
      '',
      '|---|---|---|',
      '| 2022 | 연구원 | 전망이다.[@a] |',
      ' | — | [@b] |',
      '| 2023 | 대학 | 전망이다.[@c] |',
      '  | — | [@d] |',
    ];
    const mended = [
      '## 작성자별 전망',
      '',
      '|  |  |  |',
      '|---|---|---|',
      '| 2022 | 연구원 | 전망이다.[@a] |',
      '| 2023 | 대학 | 전망이다.[@c] |',
    ];
    expect(mendTables(broken)).toEqual(mended);
    // Mended once is mended: a second pass changes nothing.
    expect(mendTables(mended)).toEqual(mended);
  });

  it('leaves a sound table alone and repairs a broken one', async () => {
    const { mendTables } = await import('../src/compile/amend.ts');
    const sound = ['| 가 | 나 |', '|---|---|', '| 1 | 2[@a] |'];
    expect(mendTables(sound)).toEqual(sound);
    expect(mendTables(['| 가 | 나 |', '|---|---|', '| 1 | 2[@a]', '| 3 |', '| 끊긴'])).toEqual([
      '| 가 | 나 |',
      '|---|---|',
      '| 1 | 2[@a] |',
      '| 3 |  |',
    ]);
    expect(mendTables(['글이다.', '| | 정책과장, 기획총괄[@a]', '', '- 다음'])).toEqual([
      '글이다.',
      '- 정책과장, 기획총괄[@a]',
      '',
      '- 다음',
    ]);
    // The rule under the header was left out: it is still a table, not a list of "분야: 운영사 수, 비율".
    expect(
      mendTables(['| 분야 | 운영사 수 | 비율 |', '| 킥보드 | 18 | 72.0[@a] |', '| 자전거 | 7 | 28.0[@a] |']),
    ).toEqual([
      '| 분야 | 운영사 수 | 비율 |',
      '|---|---|---|',
      '| 킥보드 | 18 | 72.0[@a] |',
      '| 자전거 | 7 | 28.0[@a] |',
    ]);
    // Rows that all state something have no header among them.
    expect(mendTables(['| 평일 | 22:00[@a] |', '| 휴일 | 10:00[@a] |'])).toEqual([
      '- 평일: 22:00[@a]',
      '- 휴일: 10:00[@a]',
    ]);
    // A header whose rows were all taken out.
    expect(mendTables(['다음과 같다.[@a]', '', '| 구분 | 횟수 | 시간 |', '', '- 평일은 22:00이다.[@a]'])).toEqual([
      '다음과 같다.[@a]',
      '',
      '',
      '- 평일은 22:00이다.[@a]',
    ]);
  });

  it('takes in citations written behind a row, so that its table stays one', async () => {
    const { mendTables } = await import('../src/compile/amend.ts');
    expect(
      mendTables([
        '| Action | Key |',
        '| Raise the flag | `Ctrl + ;` |[@a]',
        '| Lower the flag | `Ctrl + L` | [@a] [@b]',
        '',
        'A line.[@a]',
      ]),
    ).toEqual([
      '| Action | Key |',
      '|---|---|',
      '| Raise the flag | `Ctrl + ;` [@a] |',
      '| Lower the flag | `Ctrl + L` [@a][@b] |',
      '',
      'A line.[@a]',
    ]);
  });
});

describe('embedFigures', () => {
  it('shows cited figures after the block that cites them, in the order given', async () => {
    const { embedFigures } = await import('../src/compile/amend.ts');
    const body = ['| 가 | 나 |', '|---|---|', '| 1 | 식[@f1] |', '| 2 | 식[@f2] |', '', '다음 문단.[@x]'];
    expect(embedFigures(body, new Set(['f1', 'f2', 'f3']))).toEqual([
      '| 가 | 나 |',
      '|---|---|',
      '| 1 | 식[@f1] |',
      '| 2 | 식[@f2] |',
      '',
      '{{원문:f1}}',
      '',
      '{{원문:f2}}',
      '',
      '다음 문단.[@x]',
    ]);
    expect(embedFigures(['글.[@f1]', '', '{{원문:f1}}'], new Set(['f1']))).toEqual(['글.[@f1]', '', '{{원문:f1}}']);
  });
});

describe('carryMarks', () => {
  const before = [
    '## 절차',
    '',
    '각 구청장은 매년 9월 30일까지 보고한다.{{개정:am_1}}[@new6]',
    '- 보고는 문서로 한다.[@new6]',
    '- {{삭제:am_2}}',
    '',
    '## 점검',
    '',
    '분기마다 점검한다.{{신설:am_3}}[@new7]',
  ];
  it('moves each mark to the new line that cites the same clause and says the same thing', async () => {
    const { carryMarks } = await import('../src/compile/amend.ts');
    const fresh = [
      '## 절차',
      '',
      '- 보고서는 문서로 제출한다.[@new6]',
      '- 구청장은 해마다 9월 30일까지 보고하여야 한다.[@new6]',
      '',
      '## 점검',
      '',
      '점검은 분기마다 한다.[@new7]',
      '',
      '## 원문 그대로 보기',
      '',
      '{{원문:new7}}',
    ];
    const out = carryMarks(before, fresh);
    expect(out[3]).toContain('{{개정:am_1}}');
    expect(out[2]).not.toContain('{{개정');
    expect(out.find((l) => l.includes('분기마다'))).toContain('{{신설:am_3}}');
    // The struck line returns to the end of its section, as a list item among list items.
    expect(out.slice(2, 5)).toEqual([fresh[2], out[3], '- {{삭제:am_2}}']);
    expect(out[5]).toBe('');
    expect(out[6]).toBe('## 점검');
  });
  it('drops what it cannot place and what its edition no longer warrants', async () => {
    const { carryMarks } = await import('../src/compile/amend.ts');
    const out = carryMarks(before, ['## 다른 절', '', '전혀 다른 내용이다.[@other]'], (id) => id !== 'am_2');
    expect(out.join('\n')).not.toMatch(/\{\{/);
  });
});

describe('withoutMarks', () => {
  it('takes the trail out and leaves no hollow line behind', async () => {
    const { withoutMarks } = await import('../src/compile/amend.ts');
    const lines = [
      '## 열람',
      '- 인사팀만 열람한다.{{개정:am_a}}[@s1]',
      '- {{삭제:am_b}}',
      '- {{신설:am_c}}[@s1]',
      '',
      '끝.[@s2]',
    ];
    expect(withoutMarks(lines)).toEqual(['## 열람', '- 인사팀만 열람한다.[@s1]', '', '끝.[@s2]']);
  });
});

describe('a value the amendment took out', () => {
  const city =
    '제5조(견인 유예시간) ① 신고가 접수되면 시장은 운영사에 이를 알리고, 알린 때부터 50분이 지나도 기기가 옮겨지지 아니하면 견인할 수 있다.';
  const cityNow = city.replace('50분', '35분');
  const district =
    '제4조(견인 유예시간) 동부구 관할 구역의 주차 금지구역에 세워진 기기의 견인 유예시간은 120분으로 한다.';
  const change: SourceChange = {
    ...base,
    kind: 'modified',
    date: '2026-09-01',
    from: { id: 'city_old', label: '제5조', text: city },
    to: { id: 'city_new', label: '제5조', text: cityNow },
  };
  const textOf = (id: string) => (id === 'district' ? district : undefined);

  it('is a figure the clause stated and states no longer', async () => {
    const { figuresTakenOut } = await import('../src/compile/amend.ts');
    expect(figuresTakenOut('가람시 규정은 50분으로 정한다.', city, cityNow)).toEqual(['50']);
    expect(figuresTakenOut('가람시 규정은 35분으로 정한다.', city, cityNow)).toEqual([]);
    // Stated by another passage the line cites: not taken out.
    expect(figuresTakenOut('둘 다 50분이다.', city, `${cityNow}\n유예시간은 50분이다.`)).toEqual([]);
  });

  it('takes out a line still stating it, though most of its words still hold, and shows the clause as it now reads', () => {
    const prior = [
      '## 유예시간',
      '',
      '- 가람시 규정은 50분으로 정하고 있으나[@city_old], 동부구 세칙은 120분으로 달리 정하고 있다[@district].',
      '- 일부 장소에서는 즉시 견인할 수 있다[@city_old].',
    ];
    const r = applyEdits(
      prior,
      [],
      [change],
      (t) => t,
      new Set(),
      () => false,
      textOf,
    );
    // Not struck through: no line of the page shows a value that no longer holds.
    expect(r.lines.join('\n')).not.toMatch(/삭제|50분/);
    expect(r.amendments).toEqual([]);
    expect(r.lines.filter((l) => l.trim())).toEqual([
      '## 유예시간',
      '{{원문:city_new}}',
      '- 일부 장소에서는 즉시 견인할 수 있다[@city_new].',
    ]);
    expect(r.stats).toMatchObject({ unsupported: 1, outdated: 1, shown: 1, kept: 1 });
  });

  it('keeps a line the editor gave with the earlier value beside the value now in force', () => {
    const prior = ['- 가람시 규정은 50분으로 정한다[@city_old].'];
    const edits = [
      {
        action: 'replace',
        line: 1,
        text: '- 가람시 규정은 35분[@city_new](2026-09-01 개정 전에는 50분[@city_old])으로 정한다.',
      },
    ];
    const r = applyEdits(
      prior,
      edits,
      [change],
      (t) => t,
      new Set(),
      () => false,
      textOf,
    );
    expect(r.lines).toEqual([edits[0]!.text]);
    expect(r.stats).toMatchObject({ replaced: 1, unsupported: 0 });
  });

  it('takes the earlier value out of a line whose value changed again, when the editor left it', () => {
    // 50 → 35 on 2026-09-01, then 35 → 30: the line cites the 2026-09-01 clause and, for its earlier value, the one before.
    const again: SourceChange = {
      ...change,
      date: '2027-03-01',
      from: { id: 'city_new', label: '제5조', text: cityNow },
      to: { id: 'city_2027', label: '제5조', text: city.replace('50분', '30분') },
    };
    const prior = ['- 가람시 규정은 35분[@city_new](2026-09-01 개정 전에는 50분[@city_old])으로 정한다.'];
    const r = applyEdits(
      prior,
      [],
      [again],
      (t) => t,
      new Set(),
      () => false,
      (id) => (id === 'city_old' ? city : undefined),
    );
    expect(r.lines.filter((l) => l.trim())).toEqual(['{{원문:city_2027}}']);
    expect(r.stats).toMatchObject({ outdated: 1 });
  });

  it('shows the clause after a table whose row stated it, not inside it, and only once', () => {
    const prior = [
      '| 구역 | 유예시간 |',
      '| --- | --- |',
      '| 신고를 알린 때부터 견인 | 50분 [@city_old] |',
      '| 동부구 | 120분 [@district] |',
      '',
      '신고를 알린 때부터 50분이 지나면 견인한다.[@city_old]',
    ];
    const r = applyEdits(
      prior,
      [],
      [change],
      (t) => t,
      new Set(),
      () => false,
      textOf,
    );
    expect(r.lines.filter((l) => l.trim())).toEqual([
      '| 구역 | 유예시간 |',
      '| --- | --- |',
      '| 동부구 | 120분 [@district] |',
      '{{원문:city_new}}',
    ]);
    expect(r.stats).toMatchObject({ outdated: 2, shown: 1 });
  });

  it('is left to the verifier when a passage the line also cites cannot be read', () => {
    const prior = ['가람시 규정은 50분으로 정하고 있으나[@city_old], 다른 곳은 달리 정한다[@elsewhere].'];
    const r = applyEdits(
      prior,
      [],
      [change],
      (t) => t,
      new Set(),
      () => false,
      textOf,
    );
    expect(r.lines).toEqual(['가람시 규정은 50분으로 정하고 있으나[@city_new], 다른 곳은 달리 정한다[@elsewhere].']);
  });

  it('leaves a person’s line its words, pointed at the clause as it is now', () => {
    const prior = ['가람시 규정은 50분으로 정한다.[@city_old]'];
    const r = applyEdits(
      prior,
      [],
      [change],
      (t) => t,
      new Set(),
      () => true,
      textOf,
    );
    expect(r.lines).toEqual(['가람시 규정은 50분으로 정한다.[@city_new]']);
  });

  it('takes the sentence out of a lead whose citation would otherwise move to a clause that says otherwise', async () => {
    const { keptLead } = await import('../src/compile/amend.ts');
    const lead =
      '견인 유예시간은 견인을 미루는 시간이다[@intro]. 가람시 규정은 50분으로 정하고 있으나[@city_old], 동부구 세칙은 120분으로 달리 정하고 있다[@district]. 일부 장소에서는 즉시 견인할 수 있다[@city_old].';
    const of = (id: string) => (id === 'intro' ? '견인 유예시간은 견인을 미루는 시간을 말한다.' : textOf(id));
    expect(keptLead(lead, [change], of)).toBe(
      '견인 유예시간은 견인을 미루는 시간이다[@intro]. 일부 장소에서는 즉시 견인할 수 있다[@city_new].',
    );
    // A clause amended elsewhere than the figure the sentence states: kept, cited as it is now.
    const elsewhere: SourceChange = {
      ...change,
      to: { ...change.to!, text: `${city}\n② 즉시 견인할 수 있는 장소를 둔다.` },
    };
    expect(keptLead(lead, [elsewhere], of)).toBe(lead.replaceAll('city_old', 'city_new'));
  });
});
