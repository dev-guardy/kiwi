/** Editions of one rule held as sources of their own: the newest is read first, or the one asked for (search/editions.ts). */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db.ts', () => ({ sql: () => Promise.resolve([]), withLock: vi.fn() }));
const { inOrder, newestFirst } = await import('../src/search/editions.ts');

describe('the editions of a rule', () => {
  const editions = [
    { number: '제2019-3호', as_of: null },
    { number: '제2024-015호', as_of: '2024-04-12' },
    { number: '제2026-29호', as_of: '2026-10-07' },
  ];
  const first = (q: string) => inOrder(editions, q)[0]!.number;

  it('are read from the newest, one without a date last', () => {
    expect(inOrder(editions, '서고 관리 지침 5조').map((e) => e.number)).toEqual([
      '제2026-29호',
      '제2024-015호',
      '제2019-3호',
    ]);
  });

  it('are read from the one a query names by its number or its year', () => {
    expect(first('제2024-015호 서고 관리 지침 5조')).toBe('제2024-015호');
    expect(first('2024년 서고 관리 지침에서는 어땠어?')).toBe('제2024-015호');
    expect(first('제2019-3호의 5조')).toBe('제2019-3호');
    expect(first('보존기간이 20240년인가')).toBe('제2026-29호');
  });
});

describe('a list of passages', () => {
  const edition = (turn: number, rule = 'r') => ({ rule, turn, sure: true, as_of: null });
  const p = (turn: number | undefined, heading: string, text: string, rule?: string) => ({
    ...(turn === undefined ? {} : { edition: edition(turn, rule) }),
    heading,
    text,
  });
  const order = (list: ReturnType<typeof p>[]) => newestFirst(list, (x) => x).map((x) => list.indexOf(x));

  it('has the articles of the newer edition where those of the older were found first', () => {
    expect(
      order([
        p(1, '제5조(회수)', '가람이 회수한다.'),
        p(undefined, '제5조(회수)', '다른 규정이다.'),
        p(0, '제7조(회수)', '나래가 회수하고 대장에 적는다.'),
        p(1, '제6조(파기)', '파기한다.'),
      ]),
    ).toEqual([2, 1, 0, 3]);
  });

  it('changes nothing under another heading, in another rule, or where the newer is first', () => {
    const list = [p(1, '제5조(회수)', 'ㄱ'), p(0, '제6조(파기)', 'ㄴ'), p(0, '제5조(회수)', 'ㄷ', 'other')];
    expect(order(list)).toEqual([0, 1, 2]);
    expect(order([p(0, '제5조(회수)', 'ㄱ'), p(1, '제5조(회수)', 'ㄴ')])).toEqual([0, 1]);
  });

  it('changes what is no article only where the two say much the same', () => {
    const same = '서고의 온도는 18도에서 22도 사이로 지키고 습도는 40퍼센트에서 55퍼센트 사이로 지킨다.';
    expect(order([p(1, '서고 환경', `${same} 매달 잰다.`), p(0, '서고 환경', `${same} 매주 잰다.`)])).toEqual([1, 0]);
    expect(
      order([
        p(1, '실적', '3분기 매출은 가람관이 이끌어 앞 분기보다 크게 늘었다.'),
        p(0, '실적', '4분기에는 휴관이 길어 방문객이 줄고 매출도 함께 줄었다.'),
      ]),
    ).toEqual([0, 1]);
  });
});
