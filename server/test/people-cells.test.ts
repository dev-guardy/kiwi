import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Apart } from '../src/people/rows.ts';
import { Columns, rowsSaid, settled } from '../src/people/rows.ts';
import { blankSeat, type Said } from '../src/people/said.ts';

/** What the model answers a prompt with, by the list of cells or names it is shown. */
let answer: (shown: string[], turn: number) => object;
let asked: string[][];
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<object>()),
  chatJson: async (x: { user: string }, schema: { parse: (v: unknown) => unknown }) => {
    const shown = [...x.user.matchAll(/^(?:\d+\.|-) (.*)$/gm)].map((m) => m[1]!);
    asked.push(shown);
    return schema.parse(answer(shown, asked.length));
  },
}));
const { cellsApart, madeOf } = await import('../src/people/cells.ts');
const { withBodies, withoutOutsiders } = await import('../src/people/bodies.ts');

beforeEach(() => {
  asked = [];
});

const parts = (more: Partial<Apart>): Apart => ({ unit: [], from: null, post: null, rank: null, name: null, ...more });

describe('the parts of a cell', () => {
  it('are letters of its own, and nearly all of them', () => {
    const cell = '가온상사 대리 김하늘 (휴직)';
    expect(madeOf(cell, parts({ unit: ['가온상사'], rank: '대리', name: '김하늘' }))).toBe(true);
    expect(madeOf(cell, parts({ unit: ['가온물류'], rank: '대리', name: '김하늘' }))).toBe(false);
    expect(madeOf(cell, parts({ name: '김하늘' }))).toBe(false);
    expect(madeOf(cell, parts({}))).toBe(false);
  });

  it('have a unit only in whole words, broken over two lines or not', () => {
    expect(madeOf('영업본부 총무부장', parts({ unit: ['영업본부', '총무부'], post: '장' }))).toBe(false);
    expect(madeOf('영업본부 총무부장', parts({ unit: ['영업본부'], post: '총무부장' }))).toBe(true);
    expect(madeOf('재 무 관리실', parts({ unit: ['재무관리실'] }))).toBe(true);
  });
});

describe('a column whose cells hold several things', () => {
  const apart = async (columns: Record<string, string>, cells: string[][], more: object = {}) => {
    const names = Object.keys(columns);
    const t = {
      columns: names.map((name) => ({ name, type: 'text' })) as never,
      rows: cells as never,
      written: (r: number, k: number) => cells[r]![k] ?? '',
    };
    const is = Columns.parse({
      rows: 'people',
      columns: names.map((column) => ({ column, is: columns[column]!.split(' ') })),
      ...more,
    });
    return cellsApart({ title: '가온상사 직원 명단' }, t, settled(is, t), '직원 명단');
  };
  const cells = (said: Record<string, object>) => (shown: string[]) => ({
    cells: shown.flatMap((c, i) => (said[c] ? [{ n: i + 1, ...said[c] }] : [])),
  });

  it('is asked about where a cell can be parted in more than one way, each cell once', async () => {
    const said = { '영업본부 대리 김하늘': { unit: ['영업본부'], rank: '대리', name: '김하늘' } };
    answer = cells(said);
    const found = await apart({ 성명: 'unit rank name' }, [['영업본부 대리 김하늘'], ['영업본부 대리 김하늘']]);
    expect(found.get('성명')!.get('영업본부 대리 김하늘')).toMatchObject({ unit: ['영업본부'], name: '김하늘' });
    expect(asked).toEqual([['영업본부 대리 김하늘'], ['영업본부 대리 김하늘']]);
  });

  it('is not asked about where each cell holds one thing, or two that what comes round tells apart', async () => {
    await apart({ 사번: 'id', 부서: 'unit' }, [['20417', '영업본부']]);
    await apart({ 성명: 'rank name', 부서: 'unit' }, [['대리 김하늘', '영업본부']]);
    expect(asked).toEqual([]);
  });

  it('is as two of three readings have it, and as nobody has it where the letters are not its own', async () => {
    const cell = '고객 지원팀 김하늘';
    const [right, wrong] = [
      { unit: ['고객 지원팀'], name: '김하늘' },
      { unit: ['고객', '지원팀'], name: '김하늘' },
    ];
    answer = (shown, turn) => cells({ [cell]: turn === 1 ? wrong : right })(shown);
    const settledOn = await apart({ 성명: 'unit name' }, [[cell]]);
    expect(settledOn.get('성명')!.get(cell)!.unit).toEqual(['고객 지원팀']);
    expect(asked).toHaveLength(3);
    answer = cells({ [cell]: { unit: ['고객만족팀'], name: '김하늘' } });
    expect((await apart({ 성명: 'unit name' }, [[cell]])).get('성명')!.size).toBe(0);
  });

  it('has the units in its posts where no other column has any', async () => {
    answer = cells({
      '영업본부 영업1팀장': { unit: ['영업본부'], post: '영업1팀장' },
      '총무부 차장': { unit: ['총무부', '차장'] },
      총무부장: { post: '총무부장' },
    });
    const posts = [
      ['김하늘', '영업본부 영업1팀장'],
      ['박서준', '총무부장'],
      ['이도윤', '총무부 차장'],
    ];
    const found = (await apart({ 성명: 'name', 보직: 'post' }, posts)).get('보직')!;
    expect([...found.values()].map((a) => [a.unit, a.post])).toEqual([
      [['영업본부'], '영업1팀장'],
      [[], '총무부장'],
      // Every cell of a column of posts has one.
      [['총무부'], '차장'],
    ]);
  });

  it('has one meaning for what stands before the names of all of it', async () => {
    const names = ['연구 책임연구원 김하늘', '연구 선임연구원 박서준', '사무 책임매니저 이도윤'];
    answer = cells({
      [names[0]!]: { from: '연구', rank: '책임연구원', name: '김하늘' },
      // Passed over by the model, and seen by what it left.
      [names[1]!]: { rank: '선임연구원', name: '박서준' },
      [names[2]!]: { unit: ['사무'], rank: '책임매니저', name: '이도윤' },
    });
    const found = await apart(
      { 부서: 'unit', 성명: 'rank name' },
      names.map((n) => ['기술연구소', n]),
    );
    expect([...found.get('성명')!.values()].map((a) => [a.unit, a.from])).toEqual([
      [[], '연구'],
      [[], '연구'],
      [[], '사무'],
    ]);
  });

  it('has a name of two letters though what comes round before it was passed over', async () => {
    const names = ['연구 책임 김하늘', '연구 책임 정민', '강산 책임 정민'];
    answer = cells({
      [names[0]!]: { rank: '책임', name: '김하늘' },
      [names[1]!]: { rank: '책임', name: '정민' },
      // Before no other name: it may be somebody that was passed over.
      [names[2]!]: { rank: '책임', name: '정민' },
    });
    const found = await apart(
      { 부서: 'unit', 성명: 'rank name' },
      names.map((n) => ['기술연구소', n]),
    );
    expect([...found.get('성명')!].map(([cell, a]) => [cell, a.from, a.rank, a.name])).toEqual([
      [names[0], '연구', '책임', '김하늘'],
      [names[1], '연구', '책임', '정민'],
    ]);
  });
});

describe('a column of names', () => {
  const list = (names: string[], phones: string[]) => {
    const rows = names.map((n, i) => ['물류팀', n, phones[i] ?? '-']);
    const t = {
      columns: ['부서', '성명', '전화'].map((name) => ({ name, type: 'text' })) as never,
      rows: rows as never,
      written: (r: number, k: number) => rows[r]![k]!,
    };
    const columns = [
      { column: '부서', is: ['unit'] },
      { column: '성명', is: ['name'] },
      { column: '전화', is: ['phone'] },
    ];
    return { t, is: settled(Columns.parse({ rows: 'people', columns }), t) };
  };
  const noNames = (is: Record<string, string>) => (shown: string[]) => ({
    names: shown.map((name) => ({ name, is: is[name] ?? 'person' })),
  });

  it('is looked through for what is no name: a place nobody holds, and a desk that has a number', async () => {
    answer = noNames({ '(공석)': 'vacant', 당직실: 'other' });
    const { t, is } = list(['김하늘', '(공석)', '당직실'], ['555-0101', '', '555-0199']);
    const apart = await cellsApart({ title: '연락처' }, t, is, '연락처');
    const { seats } = rowsSaid(t, is, [{ segment_id: 's1', text: '' }], '', apart);
    expect(seats.map((s) => [s.person, s.post, s.contact.phones.map((p) => p.number)])).toEqual([
      ['김하늘', null, ['555-0101']],
      [null, '당직실', ['555-0199']],
    ]);
  });

  it('of a long list has only those asked about that something speaks against', async () => {
    answer = noNames({});
    const names = Array.from({ length: 120 }, (_, i) => `김${String.fromCharCode(0xac00 + i * 28)}`);
    const { t, is } = list(
      [...names, '미정', '채용 중(2)', names[0]!],
      [...names, '', '555-0103'].map(() => '555-0101'),
    );
    await cellsApart({ title: '연락처' }, t, is, '연락처');
    expect(asked[0]).toEqual([names[0], '채용 중(2)']);
  });
});

describe('a name given for a unit', () => {
  const said: Said = {
    seats: [{ ...blankSeat('s1'), person: '김하늘', units: ['가온상사', '산하 기관', '총무팀'] }],
    units: [
      { segment_id: 's1', name: '총무팀', under: '산하 기관', short: ['총무'], was: [] },
      { segment_id: 's1', name: '영업팀', under: '산하 기관', short: [], was: [] },
      { segment_id: 's1', name: '각 부서', under: '가온상사', short: [], was: [] },
      { segment_id: 's1', name: '물류팀', under: '가온상사', short: [], was: [] },
    ],
    roles: [],
    duties: [],
    as_of: [],
  };
  const judged = (not: Record<string, string>) => (shown: string[]) => ({
    names: shown.map((name) => ({ name, is: not[name] ?? 'one' })),
  });

  it('is left out where it is none of one body, and what is said of the others stays', async () => {
    answer = judged({ '산하 기관': 'several', '각 부서': 'any' });
    const out = await withBodies('가온상사 직제', said);
    expect(out.seats[0]!.units).toEqual(['가온상사', '총무팀']);
    expect(out.units.map((u) => [u.name, u.under])).toEqual([
      ['총무팀', null],
      ['물류팀', '가온상사'],
    ]);
  });

  it('is none where the organisation is spoken of without its name, and stays where it has one', async () => {
    const own = {
      ...said,
      units: [
        { segment_id: 's1', name: '전략본부', under: '회사', short: ['전본'], was: [] },
        { segment_id: 's1', name: '물류팀', under: '가온상사', short: [], was: [] },
      ],
    };
    // The third time it is asked for the name in each.
    answer = (shown, turn) =>
      turn < 3
        ? judged({ 회사: 'unnamed', 가온상사: 'unnamed' })(shown)
        : { names: shown.map((name) => ({ name, own: name === '가온상사' ? '가온' : null })) };
    const out = await withBodies('조직 개편 안내', own);
    expect(asked[2]).toEqual(['가온상사', '회사']);
    expect(out.units.map((u) => [u.name, u.under])).toEqual([
      ['전략본부', null],
      ['물류팀', '가온상사'],
    ]);
  });

  it('stays where only one of two readings takes it for none', async () => {
    answer = (shown, turn) => judged(turn === 1 ? { 총무팀: 'other' } : {})(shown);
    expect(await withBodies('가온상사 직제', said)).toBe(said);
  });

  it('is none where people only write to each other there, and is not asked of where somebody has a post', async () => {
    const seat = (unit: string, more: object = {}) => ({
      ...blankSeat('s1'),
      person: '김하늘',
      units: [unit],
      ...more,
    });
    const chat = { ...said, seats: [seat('#신제품'), seat('총무팀', { post: '팀장' }), seat('영업팀')], units: [] };
    // The first two times it is asked which are bodies at all.
    answer = (shown, turn) => judged(turn > 2 ? { '#신제품': 'talk', 총무팀: 'talk' } : {})(shown);
    const out = await withBodies('신제품 대화방', chat);
    expect(asked[2]).toEqual(['#신제품', '영업팀']);
    expect(out.seats.map((s) => s.units)).toEqual([[], ['총무팀'], ['영업팀']]);
    asked = [];
    answer = (shown, turn) => judged(turn === 3 ? { '#신제품': 'talk' } : {})(shown);
    expect(await withBodies('신제품 대화방', chat)).toBe(chat);
  });
});

describe('the places a list names', () => {
  const seat = (...units: string[]) => ({ ...blankSeat('s1'), person: '김하늘', units, listed: true });
  const said = (seats: ReturnType<typeof seat>[], units: Said['units'] = []): Said => ({
    ...({ seats: [], units: [], roles: [], duties: [], as_of: null } as unknown as Said),
    seats,
    units,
  });
  const under = (name: string, body: string) => ({ segment_id: 's1', name, under: body, short: [], was: [] });
  const is = (...outside: string[]) => {
    answer = (shown) => ({ names: shown.map((name) => ({ name, is: outside.includes(name) ? 'outside' : 'in' })) });
  };

  it('are left by themselves where they are another organisation', async () => {
    is('무역협회');
    const list = said(
      [seat('가온상사', '총무팀'), seat('가온상사', '영업팀'), seat('가온상사', '무역협회', '통상실')],
      [under('총무팀', '가온상사'), under('무역협회', '가온상사'), under('통상실', '무역협회')],
    );
    const now = await withoutOutsiders('가온상사 직원 명단', list);
    expect(now.seats.map((s) => s.units)).toEqual([
      ['가온상사', '총무팀'],
      ['가온상사', '영업팀'],
      ['무역협회', '통상실'],
    ]);
    expect(now.units.map((u) => [u.under, u.name])).toEqual([
      ['가온상사', '총무팀'],
      ['무역협회', '통상실'],
    ]);
  });

  it('are left by themselves where they stand over it, whatever the two readings call that', async () => {
    answer = (shown, turn) => ({
      names: shown.map((name) => ({ name, is: name !== '가온그룹' ? 'in' : turn === 1 ? 'over' : 'outside' })),
    });
    const list = said([seat('가온상사', '총무팀'), seat('가온상사', '영업팀'), seat('가온상사', '가온그룹')]);
    const now = await withoutOutsiders('가온상사 직원 명단', list);
    expect(now.seats.map((s) => s.units)).toEqual([['가온상사', '총무팀'], ['가온상사', '영업팀'], ['가온그룹']]);
  });

  it('are where the list has them unless two readings say otherwise', async () => {
    answer = (shown, turn) => ({ names: shown.map((name) => ({ name, is: turn === 1 ? 'outside' : 'in' })) });
    const list = said([seat('가온상사', '총무팀'), seat('가온상사', '영업팀'), seat('가온상사', '무역협회')]);
    expect(await withoutOutsiders('가온상사 직원 명단', list)).toEqual(list);
  });

  it('are not asked about where there are few, or nothing lies over them', async () => {
    is('무역협회');
    const list = said([seat('가온상사', '총무팀'), seat('가온상사', '무역협회'), seat('영업팀'), seat('구매팀')]);
    expect(await withoutOutsiders('가온상사 직원 명단', list)).toEqual(list);
    expect(asked).toEqual([]);
  });
});
