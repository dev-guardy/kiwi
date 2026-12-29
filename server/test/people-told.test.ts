import { describe, expect, it } from 'vitest';
import { prompts } from '../src/content/index.ts';
import { peopleAsked } from '../src/people/asked.ts';
import { daysTold, namesakes, saysMore, toldByName } from '../src/people/told.ts';
import { answered, treeOf } from '../src/people/view.ts';
import { heardOf, knownOf } from './helpers/people.ts';

const LOGISTICS = ['Larkfield', 'Logistics', 'Service Desk'];
const known = knownOf({
  book: {
    seats: [
      { person: 'Ravi Bell', units: LOGISTICS, post: 'Service Desk Lead', phones: ['555-0190'] },
      { person: 'Lena Reyes', units: LOGISTICS, post: 'Support Analyst', phones: ['555-0191'] },
      { person: null, units: LOGISTICS, post: 'Night line', phones: ['555-0199'] },
      { person: null, units: ['Larkfield', 'Group Services'], post: 'IT Service Desk', phones: ['555-0999'] },
      { person: null, units: ['Larkfield', 'Group Services'], post: 'Reception', phones: ['555-0100'] },
    ],
  },
});
const desks = (q: string) => answered(known, q, 20).desks.map((p) => [p.name, p.phones[0]!.number]);

describe('the numbers nobody is named for', () => {
  it('come with a unit called by the same words, wherever they are listed, and with those of the unit itself', () => {
    expect(desks('service desk')).toEqual([
      ['IT Service Desk', '555-0999'],
      ['Night line', '555-0199'],
    ]);
  });

  it('are those of the unit alone where nothing else is called so', () => {
    expect(desks('Group Services')).toEqual([
      ['IT Service Desk', '555-0999'],
      ['Reception', '555-0100'],
    ]);
    expect(desks('Logistics')).toEqual([]);
  });

  it('are found by themselves where no unit is called so', () => {
    const { people, units } = answered(known, 'reception', 20);
    expect([units, people.map((p) => p.name)]).toEqual([[], ['Reception']]);
  });
});

describe('a question told by the names in it', () => {
  const k = knownOf({
    phones: {
      seats: [
        { person: '김하늘', units: ['가온상사', '총무팀'], post: '팀장', phones: ['02-555-0101'] },
        { person: '박서준', units: ['가온상사', '영업팀'], post: '팀장', phones: ['02-555-0102'] },
      ],
    },
  });
  const told = async (q: string) => {
    k.directory.heard.set(
      q,
      new Map([...heardOf(q)].map(([w, h]) => [w, { ...h, stems: [w.replace(/(이?야|는)$/, '')] }])),
    );
    return (await toldByName(k, q))?.text ?? null;
  };

  it('asks for a number however the word for it ends', async () => {
    expect(await told('555-0101 번호야')).toContain('김하늘');
    expect(await told('박서준 전화번호는')).toContain('02-555-0102');
    // Of something else the lists cannot say anything.
    expect(await told('박서준 보고서는')).toBeNull();
  });
});

describe('people of one name', () => {
  const t = prompts.people.told.result;

  it('are told of as different people, each counted once however many places they have', () => {
    expect(
      namesakes([
        { who: 1, name: 'Robert Smith' },
        { who: 2, name: 'Robert Smith' },
        { who: 2, name: 'Robert Smith' },
        { who: 3, name: 'Mara Quill' },
      ]),
    ).toEqual([t.namesakes(t.times('Robert Smith', 2))]);
  });

  it('are not spoken of where one person has two places', () => {
    expect(
      namesakes([
        { who: 1, name: 'Mara Quill' },
        { who: 1, name: 'Mara Quill' },
      ]),
    ).toEqual([]);
  });
});

describe('the table of units', () => {
  it('has the unit above by where it lies, as a question is told of units: two of one name are not one', async () => {
    const book = {
      seats: [
        ['Ravi Bell', 'Retail'],
        ['Lena Reyes', 'Logistics'],
      ].map(([person, of]) => ({
        person: person!,
        units: ['Larkfield', of!, 'Finance', 'Payroll'],
        post: 'Lead',
      })),
    };
    const at = knownOf({ book });
    const question = 'what is under Finance';
    at.directory.heard.set(question, heardOf(question));
    const names = { people: 'p', units: 'u', duties: 'd', desks: 'n' };
    const { units } = (await peopleAsked(at, question, names))!.tables;
    const c = prompts.people.told.columns.units;
    const [unit, above] = [c.unit, c.up].map((name) => units.columns.findIndex((x) => x.name === name));
    const pairs = units.rows.map((r) => [r[unit!], r[above!]]);
    expect(pairs).toContainEqual(['Larkfield > Retail > Finance > Payroll', 'Larkfield > Retail > Finance']);
    expect(pairs).toContainEqual(['Larkfield > Logistics > Finance > Payroll', 'Larkfield > Logistics > Finance']);
    expect(pairs).toContainEqual(['Larkfield', null]);
  });
});

describe('the chart of units', () => {
  it('is without a body that nobody is in any more, and who was there is found all the same', () => {
    const at = knownOf({
      book: {
        seats: [
          { person: 'Ravi Bell', units: ['Larkfield', 'Finance'], post: 'Lead' },
          { person: 'Lena Reyes', units: ['Westbridge', 'Audit'], post: 'Auditor', state: 'past' },
          { person: null, units: ['Fire Service'], post: 'Watch room', phones: ['555-0112'] },
        ],
      },
    });
    expect(treeOf(at).map((u) => u.name)).toEqual(['Larkfield', 'Finance', 'Fire Service']);
    expect(answered(at, 'Lena Reyes', 5).people.map((p) => p.name)).toEqual(['Lena Reyes']);
  });
});

describe('a unit nobody is listed in', () => {
  const at = knownOf({
    rules: {
      units: [
        { name: '안전위원회', under: null },
        { name: '감사위원회', under: null },
      ],
      duties: [{ who: '안전위원회', what: '정기회의', when: '1월과 7월 1일', due: [{ months: [1, 7], day: 1 }] }],
    },
    list: { seats: [{ person: '김하늘', units: ['가온상사', '재무팀'] }] },
  });
  const found = (q: string) => answered(at, q, 5).units.map((u) => u.name);

  it('is found where it has something to do, and not where there is nothing to tell of it', () => {
    expect(found('안전위원회')).toEqual(['안전위원회']);
    expect(found('감사위원회')).toEqual([]);
  });
});

describe('the days of something', () => {
  it('are told as the source has them: a month alone is no day of it', () => {
    expect(daysTold({ on: '2027-01-21' })).toBe('2027-01-21');
    expect(daysTold({ from: '2027-01-21', on: '2027-01-23' })).toBe('2027-01-21~2027-01-23');
    const month = daysTold({ from: '2026-12-01', on: '2026-12-31', only: 'month' });
    expect(month).toContain('2026-12');
    expect(month).not.toContain('2026-12-31');
    const week = daysTold({ from: '2027-01-04', on: '2027-01-10', only: 'week' }, (day) => `<${day}>`);
    expect(week).toBe(prompts.people.told.dates.someDay('<2027-01-04>~<2027-01-10>'));
  });
});

describe('a question that names somebody', () => {
  it('says more where a word that names nothing tells what is asked', () => {
    const word = { stems: [], asking: true };
    known.directory.heard.set('Lena Reyes', new Map([['Lena', { ...word, asking: false }]]));
    known.directory.heard.set('who is Lena Reyes', new Map([['who', word]]));
    known.directory.heard.set('what Lena Reyes answered most', new Map([['answered', { ...word, tells: true }]]));
    expect(saysMore(known, 'Lena Reyes')).toBe(false);
    expect(saysMore(known, 'who is Lena Reyes')).toBe(false);
    expect(saysMore(known, 'what Lena Reyes answered most')).toBe(true);
  });
});

describe('by what somebody was found', () => {
  const at = knownOf({
    list: {
      seats: [
        {
          person: '김하늘',
          also: ['Skye Kim'],
          units: ['가온상사', '재무팀'],
          rank: '사원',
          traits: [{ name: '자격증', value: '정보보안기사' }],
        },
        { person: '이도윤', units: ['가온상사', '정보보안팀'], rank: '과장', post: '팀장' },
      ],
      roles: [{ name: '정보보호책임자', is: '정보보안팀장' }],
    },
  });
  const by = (q: string) => answered(at, q, 5).people.map((p) => [p.name, p.by?.map((x) => x.value) ?? null]);

  it('is said where the line about them does not show it: a trait, another name, a role', () => {
    expect(by('정보보안')).toEqual([
      ['이도윤', null],
      ['김하늘', ['정보보안기사']],
    ]);
    expect(by('Skye Kim')).toEqual([['김하늘', ['Skye Kim']]]);
    expect(by('정보보호책임자')).toEqual([['이도윤', ['정보보호책임자']]]);
  });

  it('is not said where the name, the unit or the rank is what was typed', () => {
    for (const q of ['김하늘', '재무팀 사원']) expect(by(q)).toEqual([['김하늘', null]]);
  });
});

describe('whom only an old source has in a post', () => {
  const at = knownOf(
    Object.fromEntries(
      [
        ['first', '2016-01-29', '김하늘'],
        ['third', '2020-04-29', '이도윤'],
      ].map(([id, date, person]) => [
        id!,
        {
          date: date!,
          title: `업무 문답집 ${id}`,
          seats: [{ person: person!, units: ['가온상사', '법무실'], post: '법무실장', listed: false }],
        },
      ]),
    ),
  );
  const told = prompts.people.told;

  it('is told with the day of that source, whoever the newer one names first', async () => {
    const { people } = answered(at, '법무실장', 5);
    expect(people.map((p) => [p.name, p.when, p.as_of])).toEqual([
      ['이도윤', 'now', '2020-04-29'],
      ['김하늘', 'now', '2016-01-29'],
    ]);
    const unit = (await toldByName(at, '법무실'))!;
    expect(unit.text).toMatch(/이도윤[^\n]*2020-04-29[^\n]*\n[^\n]*김하늘[^\n]*2016-01-29/);
    expect(unit.sources.map((s) => s.id)).toEqual(['third', 'first']);
  });

  it('is told so of a query too, and a post filled in a source of this year is not', async () => {
    const names = { people: 'p', units: 'u', duties: 'd', desks: 'n' };
    const run = async (k: typeof at) => {
      const question = '법무실장이 누구야';
      k.directory.heard.set(question, heardOf(question));
      const asked = (await peopleAsked(k, question, names))!;
      const { row } = told.columns.people;
      const rows = asked.tables.people.rows.map((r) => [r[0]!]);
      return (
        await asked.answer(
          [{ sql: `select "${row}" from p`, says: '법무실장', result: { columns: [row], rows, total: rows.length } }],
          names,
          false,
        )
      ).text.split('\n');
    };
    const lines = await run(at);
    expect(lines[1]).toContain(told.result.asOf);
    expect(lines.slice(2, 4).map((l) => /(이도윤|김하늘).*(\d{4}-\d\d-\d\d)/.exec(l)?.slice(1))).toEqual([
      ['이도윤', '2020-04-29'],
      ['김하늘', '2016-01-29'],
    ]);
    expect(lines).toContain(told.result.old);
    const fresh = await run(
      knownOf({ list: { seats: [{ person: '박서준', units: ['가온상사', '법무실'], post: '법무실장' }] } }),
    );
    expect(fresh.join('\n')).not.toContain(told.result.asOf);
  });
});
