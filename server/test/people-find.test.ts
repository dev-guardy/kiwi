import { describe, expect, it } from 'vitest';
import { find } from '../src/people/find.ts';
import type { Known } from '../src/people/store.ts';
import { rowOf } from '../src/people/view.ts';
import { heardOf, knownOf, partsOfName } from './helpers/people.ts';

const office = knownOf({
  phones: {
    title: '가온상사 직원 연락처',
    issuer: '가온상사',
    units: [{ name: '정보보안센터', under: '가온상사', short: ['정보센터'] }],
    seats: [
      {
        units: ['가온상사', '경영지원본부', '인사총무팀'],
        person: '김하늘',
        rank: '과장',
        post: '팀장',
        phones: ['02-555-0101'],
      },
      { units: ['가온상사', '경영지원본부', '인사총무팀'], person: '박서준', rank: '대리', phones: ['02-555-0102'] },
      { units: ['가온상사', '정보보안센터', '보안관리팀'], person: '이도윤', rank: '과장', phones: ['02-555-0201'] },
      { units: ['가온상사', '정보보안센터', '보안관리팀'], person: '김하늘', rank: '사원', phones: ['02-555-0202'] },
      { units: ['가온상사', '해외영업부', '해외영업1팀'], person: '최지우', rank: '부장', phones: ['02-555-0301'] },
      {
        units: ['가온상사', '해외영업부', '해외영업1팀'],
        person: '정민',
        rank: '과장',
        phones: ['02-555-0302'],
        email: 'min@gaon.example',
      },
    ],
  },
});

/** Who a question finds, each with the unit they are in; a name twice where two have it. */
const found = (q: string, k: Known = office) => {
  k.directory.heard.set(q, heardOf(q));
  for (const w of [q, ...q.split(/\s+/)]) if (!k.parts.has(w)) k.parts.set(w, partsOfName(w));
  const f = find(k.directory, q);
  return f.people
    .filter((h) => f.whole || !f.people.length || h.score >= f.people[0]!.score)
    .map((h) => `${h.card.person.name} ${h.card.stands[0]!.place.unit?.name}`);
};

describe('finding somebody', () => {
  it('has everybody who goes by a name, and tells them apart by where they are', () => {
    expect(found('김하늘').sort()).toEqual(['김하늘 보안관리팀', '김하늘 인사총무팀']);
    expect(found('보안관리팀 김하늘')).toEqual(['김하늘 보안관리팀']);
  });

  it('has nobody who only stands in for them', () => {
    const k = knownOf({
      duties: {
        seats: [
          { units: ['가온상사', '총무팀'], person: '김하늘', rank: '대리' },
          {
            units: ['가온상사', '총무팀'],
            person: '박서준',
            rank: '과장',
            traits: [
              { name: '대직자', value: '김하늘' },
              { name: '입사 구분', value: '공채' },
            ],
          },
        ],
      },
    });
    expect(found('김하늘', k)).toEqual(['김하늘 총무팀']);
    expect(found('공채', k)).toEqual(['박서준 총무팀']);
  });

  it('knows a unit by its short name, and a rank in it', () => {
    expect(found('인총팀 대리')).toEqual(['박서준 인사총무팀']);
    expect(found('정보센터 과장')).toEqual(['이도윤 보안관리팀']);
  });

  it('knows a surname with a rank', () => {
    expect(found('이 과장')).toEqual(['이도윤 보안관리팀']);
    expect(found('최부장')).toEqual(['최지우 해외영업1팀']);
  });

  it('finds whose number it is by all of it or its last figures', () => {
    expect(found('02-555-0301')).toEqual(['최지우 해외영업1팀']);
    expect(found('0202')).toEqual(['김하늘 보안관리팀']);
  });

  it('has nobody for a name that nobody has, and says which word was not found', () => {
    const q = '홍길동';
    office.directory.heard.set(q, heardOf(q));
    office.parts.set(q, [q]);
    const f = find(office.directory, q);
    expect(f.people).toEqual([]);
    expect(f.rest).toEqual(['홍길동']);
  });
});

describe('who is one person', () => {
  it('is told by a number two sources have, though the unit was renamed', () => {
    const k = knownOf({
      old: {
        date: '2026-03-01',
        seats: [{ units: ['가온상사', '총무팀'], person: '김하늘', rank: '대리', phones: ['010-1234-5678'] }],
      },
      now: {
        date: '2027-01-02',
        seats: [{ units: ['가온상사', '인사총무팀'], person: '김하늘', rank: '과장', phones: ['010-1234-5678'] }],
      },
    });
    expect(k.resolved.people).toHaveLength(1);
    const [card] = k.directory.byPerson.values();
    expect(card!.stands[0]!.place.row.said.rank).toBe('과장');
  });

  it('is two where one list has the name twice', () => {
    const k = knownOf({
      list: {
        seats: [
          { units: ['가온상사', '영업팀'], person: '김하늘', rank: '대리' },
          { units: ['가온상사', '영업팀'], person: '김하늘', rank: '사원' },
        ],
      },
    });
    expect(k.resolved.people).toHaveLength(2);
  });
});

describe('whom a source means', () => {
  const list = {
    title: '가온상사 직원 연락처',
    seats: [
      { units: ['가온상사', '창원공장', '생산팀'], person: '김하늘', rank: '대리' },
      { units: ['가온상사', '창원공장', '품질팀'], person: '박서준', rank: '대리' },
      { units: ['가온상사', '창원공장', '보증팀'], person: '이도윤', rank: '과장' },
      { units: ['가온상사', '울산공장', '생산팀'], person: '김하늘', rank: '대리' },
      { units: ['가온상사', '울산공장', '생산팀'], person: '최지우', rank: '과장' },
    ],
  };
  const turn = (who: string, on: string) => ({ who, what: '야간 근무', due: [{ on }], turn: true as const });
  const unitOf = (k: Known, who: string) => {
    const row = k.rows.find((r) => r.kind === 'duty' && r.said.who === who)!;
    return k.resolved.meant
      .get(row.id)!
      .subject.map((m) => ('person' in m ? m.person.places[0]!.unit?.parent?.name : 'nobody'));
  };

  it('is the one of two who is where the others on its roster are', () => {
    const k = knownOf({
      list,
      roster: {
        title: '1월 근무표',
        duties: [
          turn('대리 박서준', '2027-01-05'),
          turn('과장 이도윤', '2027-01-06'),
          turn('대리 김하늘', '2027-01-07'),
        ],
      },
    });
    expect(unitOf(k, '대리 김하늘')).toEqual(['창원공장']);
  });

  it('stays open where the roster says nothing of that either', () => {
    const k = knownOf({ list, roster: { title: '1월 근무표', duties: [turn('대리 김하늘', '2027-01-07')] } });
    expect(unitOf(k, '대리 김하늘')).toEqual(['nobody']);
  });

  it('is the head of a unit by the post, and whoever a rule names for a role', () => {
    const k = knownOf({
      list: {
        seats: [
          { units: ['가온상사', '인사팀'], person: '김하늘', post: '팀장' },
          { units: ['가온상사', '인사팀'], person: '박서준', post: '팀원' },
        ],
      },
      rule: {
        roles: [{ name: '개인정보 보호책임자', is: '인사팀장' }],
        duties: [
          { who: '개인정보 보호책임자', what: '연간 점검' },
          { who: '인사팀장', what: '채용 계획' },
        ],
      },
    });
    const [role] = [...k.resolved.holds.values()];
    expect(role![0]).toMatchObject({ post: '팀장', unit: { name: '인사팀' } });
    const [first, second] = k.rows.filter((r) => r.kind === 'duty').map((r) => k.resolved.meant.get(r.id)!.subject[0]!);
    expect(first).toHaveProperty('role.name', '개인정보 보호책임자');
    expect(second).toMatchObject({ post: '팀장', unit: { name: '인사팀' } });
  });
});

describe('a role somebody has beside their post', () => {
  const seat = (person: string, units: string[], post: string) => ({ person, units: ['Larkfield', ...units], post });
  const k = knownOf({
    list: {
      seats: [
        seat('Dmitri Weir', ['Data Protection'], 'Data Protection Officer'),
        seat('Yasmin Young', ['Data Protection'], 'Senior Privacy Analyst'),
        seat('Petra Silva', ['Data Protection'], 'Privacy Analyst'),
        seat('Andy Smith', ['Data Protection'], 'Privacy Analyst'),
        seat('Joe Tate', ['Information Security'], 'Information Security Manager'),
        seat('Una Rossi', ['Information Security'], 'Security Analyst'),
      ],
    },
    // What a sentence says of a post is of nobody by that name.
    note: { seats: [{ ...seat('Data Protection Manager', ['Information Security'], ''), post: null, listed: false }] },
    policy: {
      roles: [
        { name: 'Chief Information Security Officer', is: 'Information Security Manager' },
        { name: 'Privacy Lead of the company', is: 'head of the Data Protection team' },
      ],
    },
  });

  it.each([
    ['Chief Information Security Officer', 'Joe Tate Information Security'],
    ['CISO', 'Joe Tate Information Security'],
    ['Privacy Lead of the company', 'Dmitri Weir Data Protection'],
  ])('is found by %s', (query, name) => expect(found(query, k)).toEqual([name]));

  it('makes nobody of a post that was read as a name', () => {
    expect(k.resolved.people.map((p) => p.name)).not.toContain('Data Protection Manager');
  });
});

describe('finding somebody whose name has several words', () => {
  const at = (person: string, unit: string, also: string[] = []) => ({ person, units: ['Larkfield', unit], also });
  const staff = knownOf(
    {
      staff: {
        title: 'Larkfield staff list',
        issuer: 'Larkfield',
        seats: [
          at('Katherine Weir', 'Payroll'),
          at('Kate Osei', 'Sales'),
          at('Robert F. Smith', 'Sales', ['Rob']),
          at('Rowan Smith', 'Payroll'),
          at('Susan Lund', 'Payroll', ['Sue']),
          at('Susan Quill', 'Sales'),
          at('Lena van der Berg', 'Sales'),
          at('José Álvarez', 'Payroll'),
        ],
      },
    },
    undefined,
    new Map([
      ['katherine', ['kate', 'kat']],
      ['robert', ['rob', 'bob']],
      ['susan', ['sue']],
    ]),
  );
  it.each([
    ['Bob Smith', ['Robert F. Smith']],
    ['smith robert', ['Robert F. Smith']],
    ['Smith, Robert', ['Robert F. Smith']],
    ['R. Smith', ['Robert F. Smith', 'Rowan Smith']],
    ['van der Berg, Lena', ['Lena van der Berg']],
    ['jose alvarez', ['José Álvarez']],
    // Two letters the other way round, and one left out.
    ['Kahterine Weir', ['Katherine Weir']],
    ['Katherine Wier', ['Katherine Weir']],
    ['Kate', ['Kate Osei', 'Katherine Weir']],
    // What one list says a Susan goes by is what another may go by too.
    ['Sue', ['Susan Lund', 'Susan Quill']],
    ['Kate Payroll', ['Katherine Weir']],
  ])('%s', (q, names) => {
    staff.directory.heard.set(q, new Map());
    const f = find(staff.directory, q);
    expect(f.whole).toBe(true);
    expect(f.people.map((h) => h.card.person.name).sort()).toEqual(names);
  });
});

describe('a number, as a source writes it and as it is asked for', () => {
  const lines = knownOf({
    lines: {
      title: '가온상사 연락처',
      issuer: '가온상사',
      seats: [
        { units: ['가온상사', '총무팀'], person: '김하늘', phones: ['02-555-0134, 0135'] },
        { units: ['가온상사', '물류팀'], person: '박서준', phones: ['042) 555-4504~8'] },
        { units: ['가온상사', '영업팀'], person: '이도윤', phones: ['+82-2-555-0171'] },
        { units: ['가온상사', '해외팀'], person: 'Kate Weir', phones: ['+44 20 7946 0018'] },
        { units: ['가온상사', '품질팀'], person: '최지우', phones: ['02-555-0190 (내선 215)'] },
      ],
    },
  });
  const whose = (q: string) => find(lines.directory, q).people.map((x) => x.card.person.name);
  it.each([
    ['02-555-0134', '김하늘'],
    ['025550135', '김하늘'],
    ['0135', '김하늘'],
    ['042-555-4506', '박서준'],
    ['4508', '박서준'],
    ['02-555-0171', '이도윤'],
    ['02 555 0171', '이도윤'],
    ['+82 2 555 0134', '김하늘'],
    ['020 7946 0018', 'Kate Weir'],
    ['+44 20 7946 0018', 'Kate Weir'],
    ['02-555-0190', '최지우'],
    ['215', '최지우'],
  ])('%s', (q, name) => {
    expect(whose(q)).toEqual([name]);
  });
  it('is dialled as one number', () => {
    const row = (name: string) => rowOf(lines, find(lines.directory, name).people[0]!.card).phones;
    expect(row('김하늘')).toEqual([{ name: null, number: '02-555-0134, 0135', dial: '025550134' }]);
    expect(row('최지우')[0]).toMatchObject({ dial: '025550190' });
    expect(row('이도윤')).toEqual([{ name: null, number: '+82-2-555-0171' }]);
  });
});
