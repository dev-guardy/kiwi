import { describe, expect, it } from 'vitest';
import { knownOf } from './helpers/people.ts';

interface Sits {
  person: string;
  units: string[];
  post?: string;
  listed?: boolean;
}
const seat = (person: string, units: string[], post?: string): Sits => ({ person, units, ...(post ? { post } : {}) });
const unitsOf = (told: Record<string, Sits[]>) => {
  const known = knownOf(
    Object.fromEntries(Object.entries(told).map(([title, seats]) => [title, { title, date: '2026-12-01', seats }])),
  );
  return known.resolved.units.map((u) => u.key).sort();
};

describe('units written in one cell', () => {
  const people = ['김하늘', '박서준', '이도윤', '최지우', '정하윤', '강민서'];
  const TEAMS = ['인사팀', '총무팀', '재무팀', '법무팀', '구매팀', '홍보팀'];
  const list = (company: string) => people.map((p, i) => seat(p, [company, TEAMS[i]!]));

  it('are one in the other where the first of them is a unit, though nothing else names the second', () => {
    // "가온상사 본사" of one list, and the company alone in another: the teams of both are the same.
    const keys = unitsOf({ phones: list('가온상사 본사'), chart: list('가온상사') });
    expect(keys).toContain('가온상사>본사>인사팀');
    expect(keys.filter((k) => k.endsWith('인사팀'))).toHaveLength(1);
  });

  it('are a unit once, where a cell says its name twice', () => {
    const keys = unitsOf({ phones: people.map((p, i) => seat(p, ['가온상사', '가온상사', TEAMS[i]!])) });
    expect(keys).toContain('가온상사>인사팀');
    expect(keys.filter((k) => k.split('>').some((x) => !x))).toEqual([]);
    expect(keys.filter((k) => !k.includes('>'))).toEqual(['가온상사']);
  });

  it('are one unit where no part of the name is one', () => {
    const keys = unitsOf({ phones: people.map((p) => seat(p, ['가온상사', '고객 만족 센터'])) });
    expect(keys).toEqual(['가온상사', '가온상사>고객만족센터']);
  });
});

describe('a group in English', () => {
  const OFFICERS = ['Amara Ito', 'Michael Silva', 'Joan Reyes'];
  const DIVISIONS = ['People Operations', 'Legal', 'Finance'];
  const heads = OFFICERS.map((p, i) => ({ ...seat(p, ['Larkfield Group', 'Services', DIVISIONS[i]!]), listed: false }));
  const companies = ['Larkfield Retail', 'Larkfield Energy'].flatMap((c, k) =>
    ['Sales', 'Operations', 'Stores'].map((d, i) => ({
      ...seat(`Head ${k}${i}`, ['Larkfield Group', c, d]),
      listed: false,
    })),
  );
  const staff = ['Recruitment', 'Contracts', 'Payroll'].map((t, i) => seat(`Staff ${i}`, ['Larkfield', 'Services', t]));
  const payroll = [
    ...OFFICERS.map((p, i) => seat(p, ['Larkfield', 'Services', DIVISIONS[i]!])),
    ...staff,
    seat('Theo Brown', ['Larkfield Retail', 'Sales']),
    seat('Iris Bell', ['Larkfield Energy', 'Operations']),
  ];

  it('is one body under its long and its short name, though the chart has companies the list puts beside it', () => {
    const keys = unitsOf({ chart: [...heads, ...companies], payroll });
    expect(keys).toContain('larkfieldgroup>services>recruitment');
    expect(keys.filter((k) => !k.includes('>'))).toEqual(['larkfieldgroup']);
    expect(keys).toContain('larkfieldgroup>larkfieldretail>sales');
  });

  it('is not one with a company that has the same divisions and other people', () => {
    const other = DIVISIONS.map((d, i) => seat(`Other ${i}`, ['Larkfield Trust', 'Services', d]));
    const keys = unitsOf({
      payroll: payroll.slice(0, 6),
      trust: [...other, seat('Una Lund', ['Larkfield Trust', 'Grants'])],
    });
    expect(keys.filter((k) => !k.includes('>'))).toEqual(['larkfield', 'larkfieldtrust']);
  });

  it('has a company where the chart puts it, by whatever name its own list calls it', () => {
    const TEAMS = ['Finance', 'Fleet', 'Sales', 'Service Desk', 'Warehouse'];
    const drivers = (company: string) => TEAMS.map((t, i) => seat(`Driver ${'ABCDE'[i]}`, [company, t]));
    const chart = [
      ...heads,
      { ...seat('Driver A', ['Larkfield Group', 'Larkfield Logistics', 'Finance']), listed: false },
    ];
    for (const told of [
      { chart, roster: drivers('Larkfield Logistics'), contacts: drivers('LF Haulage') },
      { contacts: drivers('LF Haulage'), roster: drivers('Larkfield Logistics'), chart },
    ]) {
      const keys = unitsOf(told);
      expect(keys).toContain('larkfieldgroup>larkfieldlogistics');
      expect(keys.filter((k) => k.endsWith('fleet'))).toHaveLength(1);
      expect(keys.some((k) => k.includes('lfhaulage'))).toBe(false);
    }
  });

  it('stays where its chart has it, whatever one sentence seems to say', () => {
    const keys = unitsOf({
      chart: [...heads, ...companies],
      news: [{ ...seat('Omar Costa', ['Larkfield Energy', 'Services']), listed: false }],
    });
    expect(keys.filter((k) => k.endsWith('services'))).toEqual(['larkfieldgroup>services']);
  });

  it('has a unit where three sources put together say it is', () => {
    const keys = unitsOf({
      chart: [{ ...seat('Joan Reyes', ['Larkfield Group', 'Services', 'Technology']), listed: false }],
      list: [seat('Joe Tate', ['Larkfield Group', 'Services', 'Security'])],
      note: [{ ...seat('Nina Vance', ['Technology', 'Security']), listed: false }],
    });
    expect(keys.filter((k) => k.endsWith('security'))).toEqual(['larkfieldgroup>services>technology>security']);
  });

  it('is called with a small word behind the name of a unit', () => {
    const keys = unitsOf({
      list: [seat('Dmitri Weir', ['Services', 'Data Protection'])],
      policy: [{ ...seat('Elena Lund', ['Services', 'Data Protection team']), listed: false }],
    });
    expect(keys).toEqual(['services', 'services>dataprotection']);
  });
});

describe('two bodies of one name', () => {
  const chart = (company: string, unit: string, teams: string[]) =>
    teams.map((t, i) => seat(`${company} ${t} ${i}`, [company, unit, t]));

  it('are two where neither has a unit of the other, though one is told without its company', () => {
    const keys = unitsOf({
      ours: chart('가온상사', '관리본부', ['인사팀', '총무팀', '재무팀']),
      abroad: ['번역팀', '통관팀', '현지지원팀'].map((t, i) => seat(`Staff ${i}`, ['관리본부', t])),
    });
    expect(keys).toContain('가온상사>관리본부>인사팀');
    expect(keys).toContain('관리본부>번역팀');
  });

  it('are one where they have a unit in common', () => {
    const { units } = knownOf({
      ours: { seats: chart('가온상사', '관리본부', ['인사팀', '총무팀', '재무팀']) },
      note: { seats: ['인사팀', '번역팀'].map((t, i) => seat(`Staff ${i}`, ['관리본부', t])) },
    }).resolved;
    expect(units.filter((u) => u.name === '관리본부')).toHaveLength(1);
    expect(units.find((u) => u.name === '번역팀')!.parent).toMatchObject({
      name: '관리본부',
      key: '가온상사>관리본부',
    });
  });
});

describe('a unit told with fewer of those over it', () => {
  const finance = (keys: string[]) => keys.filter((k) => k.endsWith('재무팀'));
  const group = [
    seat('김하늘', ['가온그룹', '재무팀'], '팀장'),
    seat('박서준', ['가온그룹', '재무팀'], '대리'),
    seat('최지우', ['가온그룹', '홍보팀'], '팀장'),
  ];
  const company = [
    seat('이도윤', ['가온그룹', '가온물류', '재무팀'], '팀장'),
    seat('정하윤', ['가온그룹', '가온물류', '재무팀'], '대리'),
    seat('강민서', ['가온그룹', '가온물류', '운송팀'], '팀장'),
  ];

  it('is another than that of the one company the group holds, in one list or in two', () => {
    const both = ['가온그룹>가온물류>재무팀', '가온그룹>재무팀'];
    expect(finance(unitsOf({ all: [...group, ...company] }))).toEqual(both);
    expect(finance(unitsOf({ group, company }))).toEqual(both);
  });

  it('is another too where the list of the company does not say whose it is', () => {
    const own = company.map((s) => ({ ...s, units: s.units.slice(1) }));
    const { units } = knownOf({
      group: { seats: group },
      company: { seats: own },
      chart: { seats: [seat('한가람', ['가온그룹', '가온물류'], '대표이사')] },
    }).resolved;
    const teams = units.filter((u) => u.name === '재무팀');
    expect(teams.map((u) => u.parent?.name).sort()).toEqual(['가온그룹', '가온물류']);
  });

  it('is the same where somebody is in both, or the one list has next to nobody of it', () => {
    const short = [seat('이도윤', ['가온그룹', '재무팀'], '팀장'), seat('윤서아', ['가온그룹', '재무팀'], '사원')];
    expect(finance(unitsOf({ short, company }))).toEqual(['가온그룹>가온물류>재무팀']);
    expect(finance(unitsOf({ short: [seat('윤서아', ['가온그룹', '재무팀'], '사원')], company }))).toHaveLength(1);
  });

  it('is one with that of another source where what lies over it is known only from both together', () => {
    // One source has the school beside the works, another has it in them, and only the third knows that the works lie in the office.
    const { units } = knownOf({
      register: {
        units: [
          { name: '관리본부', under: '경영부문' },
          { name: '경영부문', under: '가온그룹' },
          { name: '교육원', under: '관리본부' },
          { name: '운영단', under: '가온그룹' },
        ],
      },
      handbook: { units: [{ name: '운영단', under: '관리본부' }] },
      list: { seats: ['김하늘', '박서준', '최지우'].map((p) => seat(p, ['가온그룹', '운영단', '교육원'])) },
    }).resolved;
    expect(units.filter((u) => u.name === '교육원').map((u) => u.key)).toEqual([
      '가온그룹>경영부문>관리본부>운영단>교육원',
    ]);
  });
});

describe('a post written with its unit in one word', () => {
  const placeOf = (post: string) => {
    const known = knownOf({
      list: {
        title: '직원 명단',
        seats: ['인사팀', '총무팀', '총무부'].map((t, i) => ({ ...seat(`Staff ${i}`, ['가온상사', t], '차장') })),
      },
      news: { title: '인사 소식', seats: [{ ...seat('김하늘', ['가온상사'], post), listed: false }] },
    });
    const own = known.resolved.people.find((p) => p.name === '김하늘')!.places[0]!;
    return [own.unit?.name, own.post];
  };

  it('is of the unit it names, where the company has that one', () => {
    expect(placeOf('총무부장')).toEqual(['총무부', '총무부장']);
    expect(placeOf('물류부장')).toEqual(['가온상사', '물류부장']);
  });
});
