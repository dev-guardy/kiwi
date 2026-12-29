import { describe, expect, it } from 'vitest';
import { withFormer } from '../src/people/former.ts';
import { besideRows } from '../src/people/read.ts';
import { agree, agreed, type CellsApart, Columns, type Former, rowsSaid, settled } from '../src/people/rows.ts';

type Cell = string | null;
const table = (names: string[], rows: Cell[][], dates: string[] = []) => ({
  columns: names.map((name) => ({ name, type: dates.includes(name) ? 'date' : 'text' })) as never,
  rows: rows as never,
  written: (r: number, k: number) => rows[r]![k] ?? '',
});
const markdown = (names: string[], rows: Cell[][]) =>
  [names, names.map(() => '---'), ...rows].map((r) => `| ${r.map((c) => c ?? '').join(' | ')} |`).join('\n');
/** What a model says of a table: what each of its columns holds, and the rest. */
const said = (columns: Record<string, string>, more: object) =>
  Columns.parse({ columns: Object.entries(columns).map(([column, is]) => ({ column, is: is.split(' ') })), ...more });
const read = (rows: Cell[][], columns: Record<string, string>, more: object, title = '') => {
  const names = Object.keys(columns);
  const t = table(names, rows);
  return rowsSaid(t, settled(said(columns, more), t), [{ segment_id: 's1', text: markdown(names, rows) }], title);
};

describe('a list of people', () => {
  const columns = { 부서: 'unit', 직위: 'post', 성명: 'name', 전화번호: 'phone', 비고: 'more' };
  const rows: Cell[][] = [
    ['인사팀', '팀장', '김하늘', '02-555-0101', null],
    ['인사팀', '과장', '박서준', '02-555-0102', '휴직'],
    ['총무팀', '팀장', '공석', '02-555-0201', null],
  ];
  const is = { rows: 'people', org: ['가온상사'], empty: ['공석'] };

  it('has each with where they are and how they are reached', () => {
    const { seats } = read(rows, columns, is);
    expect(seats.map((s) => [s.person, s.units, s.post, s.contact.phones[0]?.number])).toEqual([
      ['김하늘', ['가온상사', '인사팀'], '팀장', '02-555-0101'],
      ['박서준', ['가온상사', '인사팀'], '과장', '02-555-0102'],
      // Nobody holds it, and it is there all the same.
      [null, ['가온상사', '총무팀'], '팀장', '02-555-0201'],
    ]);
    expect(seats[1]!.traits).toEqual([{ name: '비고', value: '휴직' }]);
    expect(seats.every((s) => s.listed)).toBe(true);
  });

  it('says what stands beside a name in its cell, and gives a column without a name none of its own', () => {
    const table: Cell[][] = [
      ['인사팀장', '김하늘 (공채 3기)', '02-555-0101'],
      ['총무팀장', '박서준', '02-555-0201'],
    ];
    const { seats } = read(table, { '열 1': 'post', '열 2': 'name more', '열 3': 'phone' }, { ...is, empty: [] });
    expect(seats.map((s) => [s.person, s.traits, s.contact.phones[0]])).toEqual([
      ['김하늘', [{ name: '비고', value: '공채 3기' }], { name: null, number: '02-555-0101' }],
      ['박서준', [], { name: null, number: '02-555-0201' }],
    ]);
  });

  it('keeps out a column that is said to be private, telephone numbers or not', () => {
    const { seats } = read(
      [['인사팀', '팀장', '김하늘', '02-555-0101', '02-555-9901']],
      { 부서: 'unit', 직위: 'post', 성명: 'name', 전화번호: 'phone', '자택 전화': 'private' },
      is,
    );
    expect(seats[0]!.contact.phones.map((p) => p.number)).toEqual(['02-555-0101']);
    expect(JSON.stringify(seats)).not.toContain('9901');
  });

  it('has a name whose parts stand in two columns, or the wrong way round in one', () => {
    const apart = read(
      [['Weir', 'Kofi', 'Payroll']],
      { 'Last name': 'surname', 'First name': 'first_name', Team: 'unit' },
      { rows: 'people' },
    );
    expect(apart.seats.map((s) => s.person)).toEqual(['Kofi Weir']);
    const korean = read(
      [['김', '하늘', '총무팀']],
      { 성: 'surname', 이름: 'first_name', 부서: 'unit' },
      { rows: 'people' },
    );
    expect(korean.seats.map((s) => s.person)).toEqual(['김하늘']);
    const turned = read(
      [['Weir, Kofi', 'Payroll']],
      { Employee: 'surname first_name', Team: 'unit' },
      { rows: 'people' },
    );
    expect(turned.seats.map((s) => s.person)).toEqual(['Kofi Weir']);
  });

  it('sees for itself which comes first where a cell holds a name and a rank', () => {
    const of = (cells: string[], is: string) =>
      read(
        cells.map((c) => [c, '급여']),
        { 담당: is, 업무: 'duties' },
        { rows: 'people' },
      ).seats.map((s) => [s.person, s.rank]);
    const behind = ['박서준 과장', '김하늘 대리', '이도윤 대리'];
    const want = [
      ['박서준', '과장'],
      ['김하늘', '대리'],
      ['이도윤', '대리'],
    ];
    expect(of(behind, 'name rank')).toEqual(want);
    expect(of(behind, 'rank name')).toEqual(want);
    expect(of(['과장 박서준', '대리 김하늘', '대리 이도윤'], 'name rank')).toEqual(want);
    // A name with no rank, and a rank nobody holds.
    expect(of(['과장 박서준', '한지우', '대리 김하늘', '대리 이도윤', '과장'], 'rank name')).toEqual([
      want[0],
      ['한지우', null],
      want[1],
      want[2],
    ]);
    // Too few to see: as it was said.
    expect(of(['박서준 과장'], 'name rank')).toEqual([['박서준', '과장']]);
  });

  it('parts a unit and a post in one cell only at a mark', () => {
    const of = (cell: string, is: string) =>
      read([['김하늘', cell]], { 성명: 'name', 보직: is }, { rows: 'people' }).seats.map((s) => [s.units, s.post]);
    expect(of('총무팀 / 팀장', 'unit post')).toEqual([[['총무팀'], '팀장']]);
    expect(of('팀장(총무팀)', 'post unit')).toEqual([[['총무팀'], '팀장']]);
    // What of it is the post is told by the units the wiki knows (units.ts).
    expect(of('관리본부 총무팀장', 'unit post')).toEqual([[['관리본부 총무팀장'], null]]);
    const moved = read(
      [['김하늘', '관리본부 총무팀장', '영업본부 영업1팀장', '2027-01-01']],
      { 성명: 'name', '현 보직': 'unit post', '신 보직': 'to_unit to_post', 발령일: 'on' },
      { rows: 'moves' },
    );
    expect(moved.seats.map((s) => [s.units, s.post, s.from])).toEqual([
      [['관리본부 총무팀장'], null, null],
      [['영업본부 영업1팀장'], null, '2027-01-01'],
    ]);
  });

  it('has what a cell of several things was taken apart into', () => {
    const apart = (unit: string[], more: object) => ({ unit, from: null, post: null, rank: null, name: null, ...more });
    const cells = new Map([
      [
        '성명',
        new Map([
          ['가온상사 영업본부 대리 김하늘', apart(['가온상사', '영업본부'], { rank: '대리', name: '김하늘' })],
          ['가온상사 고객 지원팀 과장 박서준', apart(['가온상사', '고객 지원팀'], { rank: '과장', name: '박서준' })],
        ]),
      ],
    ]);
    const rows = [['가온상사 영업본부 대리 김하늘[3]'], ['가온상사 고객 지원팀 과장 박서준']];
    const seats = (columns: Record<string, string>, rows: Cell[][], cells: CellsApart) => {
      const t = table(Object.keys(columns), rows);
      const text = markdown(Object.keys(columns), rows);
      return rowsSaid(t, settled(said(columns, { rows: 'people' }), t), [{ segment_id: 's1', text }], '', cells).seats;
    };
    expect(seats({ 성명: 'unit rank name' }, rows, cells).map((s) => [s.person, s.units, s.rank])).toEqual([
      ['김하늘', ['가온상사', '영업본부'], '대리'],
      ['박서준', ['가온상사', '고객 지원팀'], '과장'],
    ]);
    // A branch of people before the names is something to find them by, and no unit.
    const branch = new Map([
      ['성명', new Map([['연구직 책임 김하늘', apart([], { from: '연구직', rank: '책임', name: '김하늘' })]])],
    ]);
    const [one] = seats({ 부서: 'unit', 성명: 'rank name' }, [['기술연구소', '연구직 책임 김하늘']], branch);
    expect(one).toMatchObject({ person: '김하늘', units: ['기술연구소'], rank: '책임' });
    expect(one!.traits.map((t) => t.value)).toEqual(['연구직']);
    // A second post is told by a word that is in neither part of its cell.
    const parted = new Map([
      [
        '보직',
        new Map([
          ['총무팀장', apart([], { post: '총무팀장' })],
          ['겸 구매부 구매팀장', apart(['구매부'], { post: '구매팀장' })],
        ]),
      ],
    ]);
    const list = [
      ['김하늘', '총무팀장'],
      ['김하늘', '겸 구매부 구매팀장'],
    ];
    expect(seats({ 성명: 'name', 보직: 'unit post' }, list, parted).map((s) => [s.post, s.row])).toEqual([
      ['총무팀장', 0],
      ['구매팀장', 0],
    ]);
  });

  it('is of the unit a numbered heading names, and of none that puts several together', () => {
    const units = (org: string[], first = '총무팀') =>
      read([[first, '김하늘']], { 부서: 'unit', 성명: 'name' }, { rows: 'people', org }).seats[0]!.units;
    expect(units(['3.2. 영업본부[4]'])).toEqual(['영업본부', '총무팀']);
    expect(units(['본사 및 지방 사무소'], '본사')).toEqual(['본사']);
  });

  it('has a post held besides another without the word that says so', () => {
    const of = (post: string) =>
      read([['김하늘', '총무팀', post]], { 성명: 'name', 부서: 'unit', 보직: 'post' }, { rows: 'people' }).seats[0]!
        .post;
    expect(of('겸 정보보호책임자')).toBe('정보보호책임자');
    expect(of('concurrently Treasurer')).toBe('Treasurer');
  });

  it('has nobody and no number where a form leaves them to be filled in', () => {
    const rows = [
      ['김하늘', '총무팀장', '02-555-0101'],
      ['○○○', '영업팀장', '02-555-0102'],
      ['김○○', '구매팀장', '000-0000-0000'],
    ];
    const { seats } = read(rows, { 성명: 'name', 보직: 'post', 전화: 'phone' }, { rows: 'people' });
    expect(seats.map((s) => [s.person, s.post, s.contact.phones.map((p) => p.number)])).toEqual([
      ['김하늘', '총무팀장', ['02-555-0101']],
      [null, '영업팀장', ['02-555-0102']],
      ['김○○', '구매팀장', []],
    ]);
  });

  it('has a line that says so for a second post of whoever the line above is of', () => {
    const rows = (posts: Array<[string, string]>) =>
      read(posts, { 성명: 'name', 보직: 'post' }, { rows: 'people' }).seats.map((s) => [s.person, s.post, s.row]);
    expect(
      rows([
        ['김하늘', '총무팀장'],
        ['김하늘', '겸 안전보건실장'],
        ['김하늘', '겸 감사팀장'],
        ['박서준', '겸 구매팀장'],
        ['김하늘', '영업팀장'],
      ]),
    ).toEqual([
      ['김하늘', '총무팀장', 0],
      ['김하늘', '안전보건실장', 0],
      ['김하늘', '감사팀장', 0],
      ['박서준', '구매팀장', 3],
      ['김하늘', '영업팀장', 4],
    ]);
  });

  it('takes no company for that of every row where the rows name their own', () => {
    const units = (rows: string[], org: string[]) =>
      read(
        rows.map((u) => ['김하늘', u]),
        { 성명: 'name', 소속: 'unit' },
        { rows: 'people', org },
      ).seats.map((s) => s.units);
    expect(units(['가온상사 총무팀', '가온물류 운영팀'], ['가온상사', '가온물류'])).toEqual([
      ['가온상사 총무팀'],
      ['가온물류 운영팀'],
    ]);
    expect(units(['가온상사 총무팀', '인사팀'], ['가온그룹', '가온상사'])).toEqual([
      ['가온그룹', '가온상사 총무팀'],
      ['가온그룹', '가온상사', '인사팀'],
    ]);
  });

  it('is as of the day that is written over it, and of none that is not', () => {
    const when = (as_of: string, title: string) => read(rows, columns, { ...is, as_of }, title).as_of;
    expect(when('2026-11', 'contacts_2026-11.csv')).toEqual(['2026-11']);
    expect(when('2026-11-30', '비상연락망 (2026. 11.)')).toEqual(['2026-11']);
    expect(when('2026-11', '비상연락망')).toEqual([]);
  });

  it('has everybody a cell names, and no number of the row for any of them', () => {
    const { seats } = read(
      [
        ['Helpdesk', 'Kate Weir / Rob Smith', 'E-17', '555-0101'],
        ['Payroll', 'Ana Reyes', 'E-18', '555-0102'],
      ],
      { Team: 'unit', Contact: 'name', 'Staff no.': 'id', Phone: 'phone' },
      { rows: 'people' },
    );
    expect(seats.map((s) => [s.person, s.units[0], !!s.key])).toEqual([
      ['Kate Weir', 'Helpdesk', true],
      ['Rob Smith', 'Helpdesk', false],
      ['Ana Reyes', 'Payroll', true],
    ]);
  });

  it('knows a desk by what else is told of it, where the column of names is empty', () => {
    const { seats } = read(
      [
        ['1', 'Maintenance', 'Front desk', null, '555-0110'],
        ['2', 'Maintenance', 'Night shift', null, '555-0111'],
      ],
      { No: 'rest', Team: 'unit', Line: 'rest', Name: 'name', Phone: 'phone' },
      { rows: 'desks' },
    );
    expect(seats.map((s) => [s.person, s.units[0], s.post])).toEqual([
      [null, 'Maintenance', 'Front desk'],
      [null, 'Maintenance', 'Night shift'],
    ]);
  });

  it('has the larger unit first, whichever way round the columns are', () => {
    const rows = [
      ['Payroll', 'Finance', 'Ana Reyes'],
      ['Billing', 'Finance', 'Ben Osei'],
      ['Fleet', 'Operations', 'Kofi Weir'],
      ['Customs', 'Operations', 'Pia Lund'],
    ];
    const { seats } = read(rows, { Team: 'unit', Division: 'unit', Name: 'name' }, { rows: 'people' });
    expect(seats.map((s) => s.units.join(' > '))).toEqual([
      'Finance > Payroll',
      'Finance > Billing',
      'Operations > Fleet',
      'Operations > Customs',
    ]);
    // Every company has a "Finance": that says of neither column that it is the larger.
    const same = read(
      [
        ['North', 'Finance', 'Ana Reyes'],
        ['North', 'Sales', 'Ben Osei'],
        ['South', 'Finance', 'Kofi Weir'],
        ['South', 'Sales', 'Pia Lund'],
      ],
      { Company: 'unit', Team: 'unit', Name: 'name' },
      { rows: 'people' },
    );
    expect(same.seats[2]!.units).toEqual(['South', 'Finance']);
  });
});

describe('what a model says of the columns', () => {
  const t = table(['Name', 'Backup', 'Team', 'Covers'], []);

  it('is put in the terms of the kind of row', () => {
    const made = settled(said({ Name: 'name', Backup: 'name', Team: 'unit', Covers: 'what' }, { rows: 'people' }), t);
    // A row is of one person: a second name is somebody's beside them.
    expect(made.columns.map((c) => c.is)).toEqual([['name'], ['more'], ['unit'], ['duties']]);
    const rota = table(['Week', 'Primary', 'Secondary'], []);
    const turns = settled(said({ Week: 'on', Primary: 'name', Secondary: 'who' }, { rows: 'shifts' }), rota);
    expect(turns.columns.map((c) => c.is)).toEqual([['on'], ['shift'], ['shift']]);
  });

  it('has no unit in a post of one word where another column has the units', () => {
    const columns = { 부서: 'unit', '직위(직책)': 'unit post' };
    const held = (cell: string) =>
      settled(said(columns, { rows: 'people' }), table(Object.keys(columns), [['총무팀', cell]])).columns[1]!.is;
    expect(held('부장(팀장)')).toEqual(['post']);
    expect(held('영업본부 팀장')).toEqual(['unit', 'post']);
  });

  it('is what most of the answers say, column by column', () => {
    const one = said({ Name: 'name', Backup: 'more', Team: 'unit', Covers: 'duties' }, { rows: 'people' });
    const two = said({ Name: 'name', Backup: 'rest', Team: 'post', Covers: 'duties' }, { rows: 'people' });
    const three = said({ Name: 'name', Backup: 'more', Team: 'unit', Covers: 'rest' }, { rows: 'people' });
    expect(agree(one, two, t)).toBe(false);
    expect(agreed([two, one, three], t).columns.map((c) => c.is.join())).toEqual(['name', 'more', 'unit', 'duties']);
    // An answer that takes the table for something else has no say in what its columns hold.
    const other = said({ Name: 'what', Backup: 'who', Team: 'who', Covers: 'who' }, { rows: 'dates' });
    expect(agreed([other, one, one], t)).toMatchObject({ rows: 'people', columns: one.columns });
  });
  it('is of the company most say, and has what only one of them saw over the table', () => {
    const says = (more: object) => said({ Name: 'name', Backup: 'more', Team: 'unit', Covers: 'duties' }, more);
    const one = says({ rows: 'people', org: ['Larkfield', 'Payroll'], as_of: '2026-11' });
    const two = says({ rows: 'people', org: ['Larkfield'] });
    expect(agree(one, two, t)).toBe(false);
    expect(agreed([one, two, two], t)).toMatchObject({ org: ['Larkfield'], as_of: '2026-11' });
  });
});

describe('a table of dates', () => {
  const is = { rows: 'dates', year: 2026 };
  const columns = { 날짜: 'on', 시간: 'time', 일정: 'what', 담당: 'who' };

  it('has each thing on its day at its hour, and goes on into the next year', () => {
    const { duties } = read(
      [
        ['12. 28.', '10:00', '재고 점검', '창고팀'],
        ['12. 31.', null, '종무식', '총무팀'],
        ['1. 4.', '09:00', '시무식', '총무팀'],
      ],
      columns,
      is,
    );
    expect(duties.map((d) => [d.what, d.due, d.time, d.who])).toEqual([
      ['재고 점검', [{ on: '2026-12-28' }], '10:00', '창고팀'],
      ['종무식', [{ on: '2026-12-31' }], null, '총무팀'],
      ['시무식', [{ on: '2027-01-04' }], '09:00', '총무팀'],
    ]);
  });

  it('takes two figures for a month and a day only where it shows which is which', () => {
    const days = (...said: string[]) =>
      read(
        said.map((s) => [s, 'Stocktake']),
        { When: 'on', Event: 'what' },
        { rows: 'dates', year: 2027 },
      ).duties.map((d) => (d.due.length ? d.due : d.when));
    // The language of the tests has an order of its own; a figure past twelve overrules it.
    expect(days('1. 5.', '1/15')).toEqual([[{ on: '2027-01-05' }], [{ on: '2027-01-15' }]]);
    expect(days('5/1', '15/1')).toEqual([[{ on: '2027-01-05' }], [{ on: '2027-01-15' }]]);
    expect(days('3월 5일(금)')).toEqual([[{ on: '2027-03-05' }]]);
    // In words, or with more figures than two, it is no month and day.
    expect(days('4 Jan to 10 Jan', '11 Jan - 17 Jan')).toEqual(['4 Jan to 10 Jan', '11 Jan - 17 Jan']);
  });

  it('leaves an hour told in words to be made out with its day', () => {
    const { duties } = read([['12. 28.', '오후 2시', '재고 점검', '창고팀']], columns, is);
    expect(duties[0]).toMatchObject({ when: '2026-12-28 오후 2시', due: [], time: null, head: '날짜' });
  });

  it('has a stretch from one column to another', () => {
    const { duties } = read(
      [
        ['2027-01-04', '2027-01-15', '연말정산 자료 제출'],
        ['2027-02-01', '2027-02-01', '설명회'],
      ],
      // The second of two days is the last, though both were called the day.
      { 시작: 'on', 종료: 'on', 일정: 'what' },
      { rows: 'dates' },
    );
    expect(duties.map((d) => d.due)).toEqual([[{ from: '2027-01-04', on: '2027-01-15' }], [{ on: '2027-02-01' }]]);
    // Whether they are the last days for it is told by the heading they stood under (when.ts).
    expect(duties.map((d) => d.head)).toEqual(['종료', '종료']);
  });

  it('has whose turn it is for each column of a roster', () => {
    const { duties } = read(
      [
        ['2027-01-05', '김하늘', '박서준'],
        ['2027-01-06', '이도윤', null],
      ],
      { 날짜: 'on', 주간: 'shift', 야간: 'shift' },
      { rows: 'shifts' },
    );
    expect(duties.map((d) => [d.due, d.what, d.who, d.turn])).toEqual([
      [[{ on: '2027-01-05' }], '주간', '김하늘', true],
      [[{ on: '2027-01-05' }], '야간', '박서준', true],
      [[{ on: '2027-01-06' }], '주간', '이도윤', true],
    ]);
  });

  it('says what a rota is of where its columns do not', () => {
    const { duties } = read(
      [['2027-01-04', 'Kofi Weir', 'Ana Reyes']],
      { 'Week of': 'on', Primary: 'shift', 'On-call lead': 'shift' },
      { rows: 'shifts', duty: 'On-call' },
    );
    expect(duties.map((d) => d.what)).toEqual(['On-call: Primary', 'On-call lead']);
  });
});

describe('what a passage says beside its list', () => {
  const list = markdown(
    ['Name', 'Team'],
    [
      ['Nina Ortega', 'Recruitment'],
      ['Mei Young', 'Recruitment'],
    ],
  );
  const beside = (text: string) =>
    besideRows({
      segment_id: 's1',
      ordinal: 0,
      kind: 'section',
      label: 'People (2/3)',
      path: ['Contacts'],
      text,
      tokens: 100,
    }).text;

  it('is read, though it is one line over the table', () => {
    expect(beside(`People\nChief People Officer: Amara Ito (020 7946 1240)\n${list}`)).toBe(
      'People\nChief People Officer: Amara Ito (020 7946 1240)',
    );
  });
  it('is nothing where that is what it is called, or what was left out of it', () => {
    expect(beside(`People\n${list}\n… 40 rows left out …`)).toBe('');
  });
  it('is a note in a box as well', () => {
    expect(beside(`${list}\n\n| Out of hours | 020 7946 1998 |`)).toBe('| Out of hours | 020 7946 1998 |');
  });
});

describe('a list with those who are there no longer', () => {
  const time = (from: string | null = null, until: string | null = null, past = false) => ({ from, until, past });
  const list = (rows: Cell[][], columns: Record<string, string>, former: Former, more: object = {}) => {
    const names = Object.keys(columns);
    const t = table(names, rows);
    const is = withFormer(settled(said(columns, { rows: 'people', ...more }), t), t, former);
    return rowsSaid(t, is, [{ segment_id: 's1', text: markdown(names, rows) }], '', undefined, former).seats.map(
      (s) => [s.person, s.units.join('>'), s.post, s.state, s.until, s.listed],
    );
  };

  it('has all who held an office in turn as they were, and the last of them there still', () => {
    const rows = [
      ['김하늘', '2015. 3. ~ 2023. 2.'],
      ['박서준', '2023. 3. ~ 현재'],
    ];
    const times = [time('2015-03', '2023-02'), time('2023-03')];
    const former = { now: false, was: new Set<number>(), times, office: '대표이사' };
    expect(list(rows, { 성명: 'name', '재임 기간': 'more' }, former, { org: ['가온상사'] })).toEqual([
      ['김하늘', '가온상사', '대표이사', 'now', '2023-02', false],
      ['박서준', '가온상사', '대표이사', 'now', null, false],
    ]);
  });

  it('has somebody whose status says they left in the past, and the others where they are', () => {
    const rows = [
      ['영업팀', '김하늘', '재직'],
      ['총무팀', '이도윤', '퇴직'],
    ];
    const former = { now: true, was: new Set<number>(), times: [time(), time(null, null, true)] };
    expect(list(rows, { 부서: 'unit', 성명: 'name', 상태: 'more' }, former)).toEqual([
      ['김하늘', '영업팀', null, 'now', null, true],
      ['이도윤', '총무팀', null, 'past', null, false],
    ]);
  });

  it('has where somebody was before beside where they are, and by itself where that is all it says', () => {
    const both = { now: true, was: new Set([2]), times: [time()] };
    expect(list([['김하늘', '기획팀', '영업팀']], { 성명: 'name', 부서: 'unit', '전 소속': 'unit' }, both)).toEqual([
      ['김하늘', '기획팀', null, 'now', null, true],
      ['김하늘', '영업팀', null, 'past', null, false],
    ]);
    const only = { now: true, was: new Set([0]), times: [time()] };
    expect(list([['물류센터장', '박서준']], { '이전 직책': 'post', 이름: 'name' }, only)).toEqual([
      ['박서준', '', '물류센터장', 'past', null, false],
    ]);
  });

  it('has the term of a member for that of their seat in the body, and not of their place at work', () => {
    const former = { now: true, was: new Set<number>(), times: [time('2026-01', '2026-06')] };
    const columns = { 성명: 'name', 소속: 'unit', 임기: 'more' };
    expect(list([['김하늘', '총무팀', '2026. 1. ~ 6.']], columns, former, { group: '안전위원회' })).toEqual([
      ['김하늘', '총무팀', null, 'now', null, true],
      ['김하늘', '안전위원회', null, 'now', '2026-06', true],
    ]);
  });
});
