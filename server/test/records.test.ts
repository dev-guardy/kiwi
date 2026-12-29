/**
 * The cases sources report (records/), in the parts that need neither a model nor a database: what a reading is held
 * to, how one case told in several sources is counted once, how a register's rows are taken, and what a reader is shown
 * of them.
 */
import { describe, expect, it } from 'vitest';
import { namedIn, narrowed, peopleOf, periodsOf } from '../src/api/cases.ts';
import { type Case, CaseReply, checkCases, daySaid, nameSaid } from '../src/records/check.ts';
import { inRanges, joined, raised, rowsAsCases, windowsOf } from '../src/records/read.ts';
import { casesTold, type Telling } from '../src/records/same.ts';
import { boxesKept, handlerOf, type KnownCase, kindsHeld, kindsOf, withRoles } from '../src/records/store.ts';
import { wholeTables } from '../src/tables/whole.ts';
import { csvOf } from '../src/util/csv.ts';
import { headRows, rowsOverHead } from '../src/util/table.ts';

const reply = (x: Record<string, unknown>) => CaseReply.parse(x);
const checked = (x: Record<string, unknown>, ...texts: string[]): Case | undefined =>
  checkCases(
    [reply({ passages: texts.map((_, i) => i + 1), ...x })],
    texts.map((text, ordinal) => ({ ordinal, text })),
  )[0];

describe('a day a source is said to give', () => {
  it('holds in whatever way it is written', () => {
    for (const text of [
      '2025. 3. 3.',
      '’25.3.3.',
      '3 March 2025',
      'March 3rd, 2025',
      '2025년 3월 3일',
      '20250303',
      '03/03/2025',
    ])
      expect(daySaid('2025-03-03', text), text).toBe('2025-03-03');
  });
  it('is cut back to as much of it as the source says', () => {
    expect(daySaid('2025-03-03', 'In March 2025 somebody asked.')).toBe('2025-03');
    expect(daySaid('2025-03-03', 'It was in 2025.')).toBe('2025');
    expect(daySaid('2025-03-03', 'No year is told.')).toBeNull();
    expect(daySaid('2025-02-30', '2025. 2. 30.')).toBe('2025-02');
  });
});

describe('what a model reads of a case', () => {
  const text =
    'From: Robin Vale, Harbour Office\nDate: 4 May 2025\nThe crane stopped twice. Answer: the belt was replaced for 320 euros.';
  const told = { kind: 'question', title: 'Crane stopping', who: 'Robin Vale', on: '2025-05-04', state: 'done' };

  it('keeps the people, days and figures the source has, and no others', () => {
    expect(checked({ ...told, outcome: 'The belt was replaced for 320 euros.' }, text)).toMatchObject({
      raised_by: 'Robin Vale',
      raised_on: '2025-05-04',
      outcome: 'The belt was replaced for 320 euros.',
      state: 'done',
    });
    expect(checked({ ...told, who: 'Sam Reed' }, text)?.raised_by).toBeNull();
    expect(checked({ ...told, outcome: 'Fixed. It cost 480 euros.' }, text)?.outcome).toBe('Fixed.');
    expect(nameSaid('Robin Vale', 'vale, robin')).toBe(true);
  });
  it('takes the one day of a paper for that of the question, and not for the answer’s as well', () => {
    expect(checked({ ...told, outcome_on: '2025-05-04' }, text)?.outcome_on).toBeNull();
    expect(checked({ ...told, outcome_on: '2025-05-04' }, `${text}\nAnswered 4 May 2025.`)?.outcome_on).toBe(
      '2025-05-04',
    );
    expect(checked({ ...told, outcome_on: '2025-05-01' }, `${text}\nSee also 1 May 2025.`)?.outcome_on).toBeNull();
  });
  it('leaves a case open where the outcome told is only a beginning', () => {
    expect(checked({ ...told, state: 'open', outcome: 'The belt was replaced.' }, text)?.state).toBe('open');
    expect(checked({ ...told, state: null, outcome: 'The belt was replaced.' }, text)?.state).toBe('done');
    expect(checked({ ...told, state: null }, text)?.state).toBeNull();
  });
  it('keeps what came with it by what it is, whatever the source calls it, and drops a place that was not shown', () => {
    const got = checked(
      {
        ...told,
        materials: [
          { name: 'The belt', as: 'picture', at: 2 },
          { name: 'Costs', as: 'table', at: 9 },
          { name: 'Letter', as: 'scroll', at: null },
        ],
      },
      text,
      'A photograph of the belt.',
    );
    expect(got?.materials).toEqual([
      { name: 'The belt', as: 'picture', at: 1 },
      { name: 'Costs', as: 'table', at: null },
      { name: 'Letter', as: 'file', at: null },
    ]);
  });
});

describe('a case cut by the edge of a reading', () => {
  const part = (x: Partial<Case>): Case => ({
    kind: 'question',
    title: 'Crane',
    raised_by: null,
    role: null,
    raised_on: null,
    asked: null,
    outcome: null,
    outcome_on: null,
    handled_by: null,
    state: null,
    fields: [],
    materials: [],
    passages: [],
    listed: false,
    ...x,
  });
  it('is one again, and two that differ stay two', () => {
    const first = part({ raised_by: 'Robin Vale', raised_on: '2025-05-04', asked: 'Why?', passages: [3] });
    const rest = part({ title: 'Belt', outcome: 'Replaced.', state: 'done', passages: [4] });
    const run = (c: Case, upTo: number) => ({ cases: [c], upTo });
    expect(joined([run(first, 3), run(rest, 4)])).toEqual([
      { ...first, outcome: 'Replaced.', state: 'done', passages: [3, 4] },
    ]);
    const other = part({ raised_by: 'Sam Reed', raised_on: '2025-05-04', asked: 'When?', passages: [4] });
    expect(joined([run(first, 3), run(other, 4)])).toHaveLength(2);
    // Seen to its end, with more after it: what comes next by the same person on the same day is another.
    const next = part({ ...first, title: 'Winch', passages: [6] });
    expect(joined([run(first, 5), run(next, 9)])).toHaveLength(2);
  });
  it('is not told again by a run that opens on its last passage', () => {
    const whole = part({
      title: 'Whether the winch may be hired out',
      raised_by: 'Robin Vale',
      raised_on: '2025-05-04',
      outcome: 'It may not.',
      passages: [3, 4, 5],
    });
    const end = part({ ...whole, title: 'Hiring out the winch', passages: [5] });
    const run = (c: Case, upTo: number) => ({ cases: [c], upTo });
    expect(joined([run(whole, 7), run(end, 9)])).toEqual([whole]);
    // The same person asked something else that day, and it is told in the same passage.
    const other = part({ ...end, title: 'Paint for the pier' });
    expect(joined([run(whole, 7), run(other, 9)])).toHaveLength(2);
    // Where nobody and no day is named, only one told in nearly the same words is.
    const unnamed = { raised_by: null, raised_on: null };
    expect(joined([run({ ...whole, ...unnamed }, 7), run({ ...other, ...unnamed }, 9)])).toHaveLength(2);
  });
  it('is counted where most of its source say who asked, and questions nobody asked are not', () => {
    const asked = part({ asked: 'Why?', outcome: 'It was worn.' });
    const named = part({ ...asked, raised_by: 'Robin Vale' });
    expect(raised([named, asked, named])).toHaveLength(3);
    expect(raised([named, part({ asked: 'Why?' }), named])).toHaveLength(2);
    expect(raised([asked, asked, asked])).toEqual([]);
    expect(raised([asked])).toEqual([]);
  });
});

describe('the runs a long source is read in', () => {
  const p = (label: string, tokens: number, ...path: string[]) => ({ label, tokens, path });
  const told = (passages: Array<ReturnType<typeof p>>, most: number) =>
    windowsOf(passages, most).map((w) => [w.before, w.own, w.after].map((x) => x.map((y) => y.label).join('')));
  it('are cut between passages, and show some of what stands on either side', () => {
    expect(told([p('a', 300), p('b', 300), p('c', 900), p('d', 100)], 600)).toEqual([
      ['', 'ab', 'cd'],
      ['ab', 'c', 'd'],
      ['', 'd', ''],
    ]);
  });
  it('hold what lies between the ranges they were told of, and just after them', () => {
    const passages = Array.from({ length: 12 }, (_, ordinal) => ({ ordinal, tokens: 900 }));
    const at = (...ranges: Array<[number, number]>) => inRanges(passages, ranges).map((x) => x.ordinal);
    expect(at([1, 1], [4, 5])).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(at([0, 0], [10, 10])).toEqual([0, 1, 2, 10, 11]);
  });
  it('are cut where a case begins rather than in the middle of one', () => {
    const cases = [p('1', 200), p('i', 200, '1'), p('2', 100), p('i', 200, '2'), p('ii', 200, '2'), p('3', 200)];
    expect(told(cases, 600).map(([, own]) => own)).toEqual(['1i', '2iii', '3']);
    // One passage longer than fits, cut in several under one heading, has no better place.
    expect(told([p('x', 300), p('x', 300), p('x', 300)], 600).map(([, own]) => own)).toEqual(['xx', 'x']);
  });
});

describe('one case told in several sources', () => {
  let n = 0;
  const telling = (document_id: string, title: string, x: Partial<Telling> = {}): Telling => ({
    id: `rec_${String(n++).padStart(3, '0')}`,
    document_id,
    title,
    asked: null,
    raised_norm: 'robinvale',
    raised_on: '2025-05-04',
    among: 1,
    listed: false,
    ...x,
  });
  it('is counted once, by its paper, a compilation and a register', () => {
    const cases = casesTold([
      telling('register', 'Crane stops', { listed: true, among: 40 }),
      telling('paper', 'Crane stopping twice a day'),
      telling('yearbook', 'On the crane stopping', { among: 7 }),
      telling('register', 'Lamp on the quay', { listed: true, among: 40 }),
    ]);
    expect(cases.map((c) => c.map((t) => t.document_id))).toEqual([['paper', 'yearbook', 'register'], ['register']]);
  });
  it('is not taken for another of the same day, nor for another person’s', () => {
    expect(casesTold([telling('a', 'Crane stops'), telling('a', 'Crane stops')])).toHaveLength(2);
    expect(
      casesTold([telling('a', 'Crane stops'), telling('b', 'Crane stops', { raised_norm: 'samreed' })]),
    ).toHaveLength(2);
    expect(
      casesTold([telling('a', 'Crane stops'), telling('b', 'Crane stops', { raised_on: '2025-06-01' })]),
    ).toHaveLength(2);
    expect(casesTold([telling('a', 'Crane stops'), telling('b', 'Parking for bicycles')])).toHaveLength(2);
  });
  it('is found under a name with a post left on it', () => {
    expect(
      casesTold([telling('a', 'Crane stops'), telling('b', 'Crane stops', { raised_norm: 'robinvaleclerk' })]),
    ).toHaveLength(1);
  });
});

describe('what a source says once of all its cases', () => {
  it('is a box of each, from the top of it or from its title', () => {
    const walk = { title: 'Loose rail', who: 'Rowan Hale', on: '2025-10-01', passages: [2] };
    const shown = [
      { ordinal: 0, text: 'Yard: North Quay. Walked by Rowan Hale on 2025-10-01.' },
      { ordinal: 1, text: 'Loose rail' },
    ];
    const boxes = (value: string) =>
      checkCases([reply({ ...walk, fields: [{ name: 'Yard', value }] })], shown, 'Safety walk: Kiln Lane')[0]!.fields;
    expect(boxes('North Quay')).toEqual([{ name: 'Yard', value: 'North Quay' }]);
    expect(boxes('Kiln Lane')).toEqual([{ name: 'Yard', value: 'Kiln Lane' }]);
    expect(boxes('South Quay')).toEqual([]);
  });
  it('is told once for all of them, and gives way to what a case says itself', () => {
    const shown = [{ ordinal: 0, text: 'Loose rail, seen by Rowan Hale on 2025-10-01 at the slipway' }];
    const loose = { title: 'Loose rail', who: 'Rowan Hale', on: '2025-10-01', passages: [1] };
    const [a, b] = checkCases(
      [reply(loose), reply({ ...loose, fields: [{ name: 'Yard', value: 'slipway' }] })],
      shown,
      'Safety walk: Kiln Lane',
      [
        { name: 'Yard', value: 'Kiln Lane' },
        { name: 'Report', value: 'Safety walk: Kiln Lane' },
        { name: 'Office', value: 'Harbour Office' },
        { name: 'Walked by', value: 'Rowan Hale' },
      ],
    );
    expect(a!.fields).toEqual([{ name: 'Yard', value: 'Kiln Lane' }]);
    expect(b!.fields).toEqual([{ name: 'Yard', value: 'slipway' }]);
  });
});

describe('a register', () => {
  const lines = [
    '| Harbour Office |  |  |  |  | as of 26 Dec |',
    '| No | Received | Name | Matter | Status | Closed |',
    ...Array.from(
      { length: 9 },
      (_, i) =>
        `| ${i + 1} | 2025-05-0${i + 1} | Robin Vale | Crane ${i + 1} | ${i === 8 ? 'waiting' : 'closed'} | ${i === 8 ? '' : `2025-06-0${i + 1}`} |`,
    ),
  ];
  it('has the names of its columns under the row that says whose it is', () => {
    expect(rowsOverHead(lines)).toBe(1);
    expect(headRows(lines)).toBe(2);
    expect(rowsOverHead(['| No | Name | Matter | Status |', '| 1 | Robin | Crane | closed |'])).toBe(0);
    expect(rowsOverHead(['| Total |  |  |  | 12 |', '| 3 | 4 | 5 | 6 | 7 |'])).toBe(0);
  });
  it('gives a case for every row, by the columns it is told', () => {
    const [t] = wholeTables([{ segment_id: 's', label: 'p. 1', page: 1, text: lines.join('\n') }], () => 0);
    const is = {
      cases: true,
      kind: 'request',
      who: 'Name',
      on: 'Received',
      title: 'Matter',
      outcome_on: 'Closed',
      state: 'Status',
      open: ['waiting'],
      fields: [],
    } as never;
    const cases = rowsAsCases(t!, is, [{ ordinal: 6, text: lines.join('\n') }]);
    expect(cases).toHaveLength(9);
    expect(cases[0]).toMatchObject({
      kind: 'request',
      title: 'Crane 1',
      raised_by: 'Robin Vale',
      raised_on: '2025-05-01',
      outcome_on: '2025-06-01',
      state: 'done',
      listed: true,
      passages: [6],
    });
    expect(cases[8]).toMatchObject({ state: 'open', outcome_on: null });
  });
  it('keeps the number a case goes by, and none that only counts the rows', () => {
    const text = ['| No | Slip | Received | Name | Matter |']
      .concat(Array.from({ length: 9 }, (_, i) => `| ${i + 1} | HB-${40 + i} | 2025-05-0${i + 1} | Rowan | Crane |`))
      .join('\n');
    const [t] = wholeTables([{ segment_id: 's', label: 'p. 1', page: 1, text }], () => 0);
    const is = { cases: true, kind: 'request', who: 'Name', on: 'Received', title: 'Matter', open: [] };
    const fieldsWith = (ref: string) => rowsAsCases(t!, { ...is, ref, fields: ['Slip'] } as never, [])[2]!.fields;
    expect(fieldsWith('Slip')).toEqual([{ name: 'Slip', value: 'HB-42' }]);
    expect(fieldsWith('No')).toEqual([{ name: 'Slip', value: 'HB-42' }]);
  });
  it('keeps what its column says of how far a case has come, where that is more than open or closed', () => {
    const boxesOf = (states: string[]) => {
      const text = ['| Received | Name | Matter | Status |']
        .concat(states.map((s, i) => `| 2025-05-0${i + 1} | Rowan | Crane ${i} | ${s} |`))
        .join('\n');
      const [t] = wholeTables([{ segment_id: 's', label: 'p. 1', page: 1, text }], () => 0);
      const is = { cases: true, kind: 'request', who: 'Name', on: 'Received', title: 'Matter', state: 'Status' };
      return rowsAsCases(t!, { ...is, open: ['put off', 'taken up'], fields: [] } as never, []).map((c) => [
        c.state,
        c.fields,
      ]);
    };
    expect(boxesOf(['put off', 'taken up', 'closed', 'closed'])[0]).toEqual([
      'open',
      [{ name: 'Status', value: 'put off' }],
    ]);
    expect(boxesOf(['taken up', 'closed', 'closed', 'closed'])[0]).toEqual(['open', []]);
  });
});

describe('who dealt with a case told of twice', () => {
  const told = new Map([
    ['Works', 6],
    ['Finance', 2],
    ['Harbour Library', 1],
  ]);
  const by = (handled_by: string | null, x = {}) => ({ handled_by, listed: false, among: 1, ...x });

  it('is whom most cases are told of, not the letterhead of its own paper', () => {
    expect(handlerOf([by('Harbour Library'), by('Finance', { listed: true, among: 40 })], told)).toBe('Finance');
  });
  it('is never the office that put a compilation together, where anything else says who', () => {
    expect(handlerOf([by('Works', { among: 12 }), by('Finance', { listed: true, among: 40 })], told)).toBe('Finance');
    expect(handlerOf([by('Works', { among: 12 }), by(null)], told)).toBe('Works');
  });
  it('is the first of names as frequent as each other, and nobody where none is named', () => {
    expect(handlerOf([by('Quay desk'), by('Crane desk')], new Map())).toBe('Quay desk');
    expect(handlerOf([by(null), by('')], told)).toBeNull();
  });
});

describe('the cases a reader is shown', () => {
  let n = 0;
  const known = (x: Partial<KnownCase>): KnownCase => ({
    id: `c${n++}`,
    kind: 'question',
    also: [],
    title: 'Crane stops',
    raised_by: 'Robin Vale',
    raised_norm: 'robinvale',
    role: null,
    raised_on: '2025-05-04',
    asked: null,
    outcome: null,
    outcome_on: null,
    handled_by: 'Works',
    state: 'done',
    theme: 'Crane',
    area: null,
    fields: [],
    materials: [],
    sources: [],
    ...x,
  });
  const all = [
    known({ raised_on: '2025-07-01', state: 'open' }),
    known({ raised_on: '2025-05-04' }),
    known({
      raised_on: '2025-05-01',
      raised_by: 'Sam Reed',
      raised_norm: 'samreed',
      theme: 'Quay lamps',
      title: 'A lamp is out',
    }),
  ];

  it('are narrowed by every part of what is asked, and a facet by all the others', () => {
    expect(narrowed(all, { who: 'robinvale', state: 'open' })).toHaveLength(1);
    expect(narrowed(all, { who: 'samreed', theme: 'Crane' })).toHaveLength(0);
    expect(narrowed(all, { who: 'samreed', theme: 'Crane' }, 'who')).toHaveLength(2);
    expect(narrowed(all, { q: 'lamp reed' })).toHaveLength(1);
    expect(narrowed(all, { on: '2025-05' })).toHaveLength(2);
  });
  it('are found by any word their sources have for them, the usual one said first', () => {
    const usual = new Map(['request', 'question', 'remark'].map((k, n) => [k, n]));
    expect(kindsOf(['question', 'request', 'question', ''], usual)).toEqual(['request', 'question']);
    const both = [known({ kind: 'request', also: ['question'] }), known({ kind: 'request' })];
    expect(narrowed(both, { kind: 'request' })).toHaveLength(2);
    expect(narrowed(both, { kind: 'question' })).toHaveLength(1);
  });
  it('are told by their sorts to whoever is asked of them without a word that says which', () => {
    const from = (title: string) => [{ record_id: 'r', document_id: title, title, passages: [] }];
    const some = [
      known({ kind: 'request', raised_on: '2025-03-01', state: 'open', sources: from('Register') }),
      known({ kind: 'request', raised_on: '2024', sources: [...from('Register'), ...from('Minutes')] }),
      known({ kind: 'complaint', raised_on: null, sources: from('Letters') }),
    ];
    expect(kindsHeld(some)).toEqual([
      { kind: 'request', count: 2, open: 1, from: '2024', to: '2025-03-01', sources: ['Register', 'Minutes'] },
      { kind: 'complaint', count: 1, open: 0, from: null, to: null, sources: ['Letters'] },
    ]);
    expect(kindsHeld([])).toEqual([]);
  });
  it('are counted by month, the empty ones too, and by year over a long time', () => {
    expect(periodsOf(all)).toEqual([
      { period: '2025-05', count: 2 },
      { period: '2025-06', count: 0 },
      { period: '2025-07', count: 1 },
    ]);
    expect(periodsOf([...all, known({ raised_on: '2009' })]).at(0)).toEqual({ period: '2009', count: 1 });
    expect(periodsOf([known({ raised_on: null })])).toEqual([]);
  });
  it('are told of a person or a matter a search names, and of no part of a word', () => {
    expect(peopleOf(all).map((p) => [p.name, p.count])).toEqual([
      ['Robin Vale', 2],
      ['Sam Reed', 1],
    ]);
    expect(namedIn(all, 'what did robin vale ask')).toMatchObject({
      by: 'who',
      key: 'robinvale',
      total: 2,
      open: 1,
      last: '2025-07-01',
    });
    expect(namedIn(all, 'cranes')).toBeNull();
    expect(namedIn(all, 'crane')).toMatchObject({ by: 'theme', total: 2 });
    expect(namedIn(all, 'Sam Reed')).toBeNull();
    expect(namedIn(all, 'Crane stops', true)).toBeNull();
  });
  it('are told by their areas where a person never asked the same thing twice', () => {
    const [a, b, c] = ['Crane', 'Winch', 'Berth fees'].map((theme, i) =>
      known({ theme, area: i < 2 ? 'Machines' : 'Charges' }),
    ) as [KnownCase, KnownCase, KnownCase];
    expect(namedIn([a, b, c], 'robin vale')?.most).toEqual([
      { key: 'Machines', by: 'area', name: 'Machines', count: 2 },
      { key: 'Charges', by: 'area', name: 'Charges', count: 1 },
    ]);
    expect(namedIn([a, { ...b, theme: 'Crane' }, c], 'robin vale')?.most[0]).toMatchObject({ by: 'theme', count: 2 });
    expect(narrowed([a, b, c], { area: 'Machines' })).toHaveLength(2);
  });
});

describe('a table for a spreadsheet', () => {
  it('keeps commas, quotes and lines in their cell, and runs nothing', () => {
    expect(
      csvOf([
        ['a,b', 'say "x"', 3, null],
        ['=SUM(A1)', '-1+2', 'two\nlines', ''],
      ]),
    ).toBe('\ufeff"a,b","say ""x""",3,\r\n\'=SUM(A1),\'-1+2,"two\nlines",\r\n');
  });
});

describe('the boxes of a case told of twice', () => {
  it('are kept but for one that names a desk the case is not given to', () => {
    const boxes = [
      { name: 'In charge', value: 'Harbour Library, Works' },
      { name: 'Site', value: 'Quay' },
    ];
    const told = { fields: boxes, handled_by: 'Harbour Library Works' };
    expect(boxesKept(told, 'Finance')).toEqual([boxes[1]]);
    expect(boxesKept(told, 'Harbour Library Works')).toEqual(boxes);
    expect(boxesKept({ ...told, handled_by: null }, 'Finance')).toEqual(boxes);
  });
});

describe('the office of whoever raised a case', () => {
  const by = (raised_norm: string | null, role: string | null) => ({ raised_norm, role });
  const rolesOf = (...cases: Array<ReturnType<typeof by>>) => withRoles(cases).map((c) => c.role);

  it('is the fullest that any of their cases writes', () => {
    expect(
      rolesOf(
        by('danareyes', 'member'),
        by('danareyes', 'Harbour Council, Works Committee member'),
        by('danareyes', 'Works Committee'),
        by('danareyes', null),
        by('ivoram', 'member'),
      ),
    ).toEqual([...Array(4).fill('Harbour Council, Works Committee member'), 'member']);
  });
  it('stays as each case has it for somebody who has held two, and for nobody named', () => {
    const two = [by('ivoram', 'Works Committee'), by('ivoram', 'Budget Committee'), by('ivoram', null)];
    expect(rolesOf(...two)).toEqual(['Works Committee', 'Budget Committee', null]);
    expect(rolesOf(by(null, 'member'), by(null, 'Works Committee member'))).toEqual([
      'member',
      'Works Committee member',
    ]);
  });
});
