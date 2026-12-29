import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Duty } from '../src/people/said.ts';

let answer: object;
let asked: string[];
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<object>()),
  chatJson: async (x: { user: string }, schema: { parse: (v: unknown) => unknown }) => {
    asked.push(x.user);
    return schema.parse(answer);
  },
}));
const { untimed, withTitles } = await import('../src/people/title.ts');

const duty = (what: string, more: Partial<Duty> = {}): Duty => ({
  segment_id: 's1',
  who: null,
  what,
  when: '2027. 1. 21.',
  due: [{ on: '2027-01-21' }],
  deadline: false,
  time: null,
  place: null,
  to: null,
  form: null,
  ...more,
});
const named = async (source: string, duties: Duty[], ...titles: object[]) => {
  answer = { titles };
  return (await withTitles(source, duties, () => '')).map((d) => d.what);
};

beforeEach(() => {
  asked = [];
});

describe('what a dated thing is called by itself', () => {
  const minutes = '노사협의회 회의 결과';

  it('says whose meeting the next one is, and leaves alone what is clear', async () => {
    const titles = await named(
      minutes,
      [duty('급여일'), duty('다음 회의')],
      { n: 1, clear: true },
      { n: 2, clear: false, title: '노사협의회 회의' },
    );
    expect(titles).toEqual(['급여일', '노사협의회 회의']);
  });

  it('has no word that the source does not', async () => {
    expect(await named(minutes, [duty('다음 회의')], { n: 1, clear: false, title: '임금 교섭 회의' })).toEqual([
      '다음 회의',
    ]);
    const meets = [duty('Meets', { who: 'Works Council' })];
    expect(await named('Rules', meets, { n: 1, clear: false, title: 'Works Council meeting' })).toEqual([
      'Works Council meeting',
    ]);
    // Words that only hold others together are nobody's.
    const lift = [duty('Results')];
    expect(await named('Lift inspection 2027', lift, { n: 1, clear: false, title: 'Results of the lift inspection' })) //
      .toEqual(['Results of the lift inspection']);
  });

  it('begins as a title does, and a name written with a small letter stays one', async () => {
    const titles = await named('경비 처리 안내', [
      duty('submit expense claims'),
      duty('eHR training'),
      duty('npm 점검'),
    ]);
    expect(titles).toEqual(['Submit expense claims', 'eHR training', 'npm 점검']);
  });

  it('is asked to be short where it takes a sentence of a rule to say it', async () => {
    const said = '정기 재고 조사 결과를 물류팀장에게 보고하고 자산 관리 시스템에 빠짐없이 등록하여야 한다';
    const titles = await named(
      '창고 관리 지침',
      [duty(said), duty('재고 조사')],
      { n: 1, clear: false, title: '재고 조사 결과 보고' },
      { n: 2, clear: true },
    );
    expect(titles).toEqual(['재고 조사 결과 보고', '재고 조사']);
    expect(asked[0]!.split('\n').filter((l) => l.includes('(길다)'))).toEqual([`1. "${said}" (길다)`]);
  });

  it('says nothing twice', async () => {
    expect(
      await named('보안 협의회의', [duty('차기 회의')], { n: 1, clear: false, title: '보안 협의회의 회의' }),
    ).toEqual(['보안 협의회의']);
  });

  it('is not asked of a turn on a roster, nor of what a rule lays down at length for no day', async () => {
    const rule =
      '고객 정보가 유출된 사실을 알게 된 때에는 지체 없이 해당 고객에게 알리고 그 조치 결과를 기록하여 보관한다';
    await named(minutes, [duty('야간 근무', { turn: true }), duty(rule, { due: [] })]);
    expect(asked).toHaveLength(0);
  });

  it('is told of a task on no day only where it then says more', async () => {
    const titles = await named(
      minutes,
      [duty('회의', { due: [] }), duty('임금 협약안을 심의하고 의결', { due: [] })],
      { n: 1, clear: false, title: '노사협의회 회의' },
      { n: 2, clear: false, title: '임금 협약안 심의' },
    );
    expect(titles).toEqual(['노사협의회 회의', '임금 협약안을 심의하고 의결']);
  });
});

describe('a title that says when it is', () => {
  it('says so no longer, the time being told under it', () => {
    expect([
      untimed('Overtime claims reach Payroll by the 10th of every month', 'by the 10th of every month'),
      untimed('매월 5일까지 보안사고 현황 제출', '매월 5일까지'),
      untimed('By 1 March, plans of the regional offices', 'by 1 March'),
    ]).toEqual(['Overtime claims reach Payroll', '보안사고 현황 제출', 'Plans of the regional offices']);
  });

  it('keeps it where nothing much is left without, or what hangs on the time would be', () => {
    expect([
      untimed('매 분기별로 예산 집행 현황 보고', '매 분기별'),
      untimed('Month end', 'month end'),
      untimed('3월 마감', '3월'),
      untimed('Board meeting', 'every Tuesday'),
      untimed('Pay day', null),
    ]).toEqual(['매 분기별로 예산 집행 현황 보고', 'Month end', '3월 마감', 'Board meeting', 'Pay day']);
  });
});
