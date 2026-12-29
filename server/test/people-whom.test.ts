import { describe, expect, it } from 'vitest';
import { whoIs } from '../src/people/view.ts';
import { knownOf } from './helpers/people.ts';

type Told = Parameters<typeof knownOf>[0];
/** Who each task of the wiki falls to, by who the source says does it. */
function doers(told: Told, forms?: Parameters<typeof knownOf>[2]): Record<string, string[]> {
  const k = knownOf(told, undefined, forms);
  return Object.fromEntries(
    k.rows.flatMap((r) =>
      r.kind === 'duty' ? [[r.said.who, whoIs(k, k.resolved.meant.get(r.id)!.subject).map((x) => x.name)]] : [],
    ),
  );
}
const does = (...who: string[]) => who.map((w) => ({ who: w, what: 'the yearly report' }));

const staff = {
  title: 'Larkfield staff list',
  issuer: 'Larkfield',
  seats: [
    { units: ['Larkfield', 'Data Protection'], person: 'Dmitri Weir', post: 'Data Protection Officer' },
    { units: ['Larkfield', 'Data Protection'], person: 'Petra Silva', post: 'Privacy Analyst' },
    { units: ['Larkfield', 'Logistics', 'Operations'], person: 'Quentin Rossi', post: 'Director' },
    { units: ['Larkfield', 'Logistics', 'Operations'], person: 'Una Osei', post: 'Planner' },
    { units: ['Larkfield', 'Retail', 'Operations'], person: 'Joe Tate', post: 'Director' },
    { units: ['Larkfield', 'Retail', 'Operations'], person: 'Matthew McAllister', post: 'Planner' },
  ],
};

describe('whoever a task falls to', () => {
  it('is found by the short form of a role the source lays down, or of a post', () => {
    const policy = {
      roles: [{ name: 'Data Protection Officer of the group', is: 'head of the Data Protection team' }],
    };
    expect(doers({ staff, policy: { ...policy, duties: does('DPO') } })).toEqual({ DPO: ['Dmitri Weir'] });
    expect(doers({ staff, plan: { duties: does('DPO') } })).toEqual({ DPO: ['Dmitri Weir'] });
  });

  it('is nobody by a grade that several have, though it is short for the post of one', () => {
    const list = {
      title: '가온항공 임직원 명단',
      seats: [
        { units: ['가온항공', '정비팀'], person: '김하늘', post: '기술장' },
        { units: ['가온항공', '운항팀'], person: '박서준', rank: '기장' },
        { units: ['가온항공', '운항팀'], person: '이도윤', rank: '기장' },
      ],
    };
    const chart = { roles: [{ name: '훈련본부장', is: '기장' }], duties: does('훈련본부장') };
    expect(doers({ list, chart })).toEqual({ 훈련본부장: [] });
  });

  it('is the head of a unit in the body it is said to be of', () => {
    const plan = { duties: does('Operations Director of Logistics', 'Operations Director of Larkfield') };
    expect(doers({ staff, plan })).toEqual({
      'Operations Director of Logistics': ['Quentin Rossi'],
      'Operations Director of Larkfield': [],
    });
  });

  it('is somebody by their family name only where they are in the same source', () => {
    const minutes = {
      title: 'People Forum, 10 December',
      seats: [{ units: ['People Forum'], person: 'Matthew McAllister', post: 'chair', listed: false }],
      duties: does('McAllister'),
    };
    expect(doers({ staff, minutes })).toEqual({ McAllister: ['Matthew McAllister'] });
    expect(doers({ staff, plan: { duties: does('McAllister') } })).toEqual({ McAllister: [] });
  });

  it('is each of several in one breath, where all of them are somebody', () => {
    const plan = { duties: does('Data Protection and Logistics', 'Data Protection and the auditors') };
    expect(doers({ staff, plan })).toEqual({
      'Data Protection and Logistics': ['Data Protection', 'Logistics'],
      'Data Protection and the auditors': [],
    });
  });

  it('is told by their post again where a source says of the role nothing but what it is', () => {
    const law = {
      roles: [{ name: 'Data Protection Officer', is: 'a person of proven reliability' }],
      duties: does('Data Protection Officer'),
    };
    expect(doers({ staff, law })).toEqual({ 'Data Protection Officer': ['Dmitri Weir'] });
  });
});

const at = (company: string, unit: string, person: string, post = '팀장') => ({
  units: ['가온그룹', company, unit],
  person,
  post,
});
const group = {
  title: '가온그룹 전화번호부',
  issuer: '가온그룹',
  seats: [
    at('가온홀딩스', '인사팀', '김하늘'),
    at('가온홀딩스', '법무팀', '박서준'),
    at('가온홀딩스', '재무팀', '이도윤'),
    at('가온홀딩스', '전략기획팀', '최지우'),
    at('가온상사', '인사팀', '정다은'),
    at('가온상사', '재무팀', '강민재'),
    at('가온물류', '인사팀', '윤서아'),
    at('가온물류', '법무팀', '임도현'),
  ],
};

describe('a unit several bodies have', () => {
  it('is the one of the body its part of the source is about', () => {
    const plan = { title: '2027년 주요 일정', duties: [{ ...does('인사팀')[0]!, over: ['가온상사 2027년 일정'] }] };
    const k = knownOf({ group, plan });
    const [duty] = k.rows.filter((r) => r.kind === 'duty');
    expect(k.resolved.meant.get(duty!.id)!.subject).toMatchObject([{ unit: { parent: { name: '가온상사' } } }]);
    expect(doers({ group, plan: { duties: does('인사팀') } })).toEqual({ 인사팀: [] });
  });

  it('is in the one body that has all the units said behind a word nothing explains', () => {
    const plan = { duties: does('지주 인사팀장', '지주 법무팀', '지주 재무팀', '지주 인사팀', '지주 전략팀') };
    const k = knownOf({ group, plan });
    const holding = k.resolved.units.find((u) => u.name === '가온홀딩스')!;
    expect([...holding.names.keys()]).toContain('지주');
    expect(doers({ group, plan })).toMatchObject({ '지주 인사팀장': ['김하늘'], '지주 전략팀': ['전략기획팀'] });
    // Two of them say nothing yet, and what is said of the one there is points at nothing.
    const few = knownOf({ group, plan: { duties: does('지주 인사팀', '지주 법무팀', '해당 전략기획팀') } });
    expect(few.resolved.units.flatMap((u) => [...u.names.keys()])).not.toContain('지주');
  });

  it('is every one of them, where each is said to do it', () => {
    const plan = {
      issuer: '가온그룹',
      duties: does('각 사 인사팀장', '각 인사팀장', '각 사 전략기획팀장', '각 부서의 장'),
    };
    expect(doers({ group, plan })).toEqual({
      '각 사 인사팀장': ['김하늘', '정다은', '윤서아'],
      '각 인사팀장': ['김하늘', '정다은', '윤서아'],
      // Of one alone it is not known who the others are.
      '각 사 전략기획팀장': [],
      '각 부서의 장': [],
    });
  });
});
