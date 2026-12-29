/**
 * How a question is to be searched, as the model that reads it says (search/plan.ts): the model is
 * stood in for here, so only what is done with its reply is tested. No database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const reply = vi.hoisted(() => ({ next: undefined as unknown, wait: 0, calls: 0 }));

vi.mock('../src/config.ts', async (original) => {
  const real = await original<typeof import('../src/config.ts')>();
  return {
    ...real,
    config: {
      ...real.config,
      llm: { ...real.config.llm, baseUrl: 'http://model.test', model: 'stand-in' },
      searchPlan: { on: true, timeoutMs: 50 },
    },
  };
});

vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chatJson: vi.fn(async (_o: unknown, schema: { parse: (x: unknown) => unknown }) => {
      reply.calls++;
      if (reply.wait) await new Promise((done) => setTimeout(done, reply.wait));
      return schema.parse(reply.next);
    }),
  };
});

const { forgetPlans, planning, planQuestion, planSearches } = await import('../src/search/plan.ts');

beforeEach(() => {
  forgetPlans();
  Object.assign(reply, { next: undefined, wait: 0, calls: 0 });
});

describe('a question as the model reads it', () => {
  it('is searched by what the model says to look for where more is told than the question', async () => {
    reply.next = { searches: ['단체 회원 대출 권수'], whole: false };
    for (const told of [
      `${'대출 창구에서 있었던 일을 먼저 적습니다. '.repeat(15)}단체 회원은 몇 권까지 빌릴 수 있나요?`,
      '독서 모임에서 책을 함께 읽으려고 합니다. 단체 회원은 몇 권까지 빌릴 수 있나요?',
      '상황: 독서 모임에서 책을 함께 읽으려고 함\n질문: 단체 회원 대출 권수',
    ])
      expect((await planQuestion(told)).searches).toEqual(['단체 회원 대출 권수']);
    // One sentence keeps its own words.
    expect((await planQuestion('단체 회원은 한 번에 몇 권까지 빌릴 수 있나요?')).searches).toEqual([
      '단체 회원은 한 번에 몇 권까지 빌릴 수 있나요?',
    ]);
  });

  it('keeps the names the question says in the search the model made of it, and none it does not say', async () => {
    const told = '한빛증권 보고서를 보고 있습니다. 거기서 북부상사의 내년 현금흐름은 얼마로 나와 있나요?';
    reply.next = { searches: ['북부상사 내년 현금흐름'], named: [{ issuer: '한빛증권', title: '한빛증권 보고서' }] };
    expect((await planQuestion(told)).searches).toEqual(['한빛증권 보고서 북부상사 내년 현금흐름']);
    forgetPlans();
    reply.next = { searches: ['내년 현금흐름'], named: [{ issuer: '북부상사', title: '사내 재무 자료' }] };
    expect((await planQuestion(told)).searches).toEqual(['북부상사 내년 현금흐름']);
  });

  const two = '북부 창고의 상자 수와 남부 창고의 보고 기한은 각각 무엇인가?';

  it('is one search per thing asked, four at most, each once', async () => {
    reply.next = {
      searches: ['북부 창고의 상자 수', ' 남부 창고의  보고 기한 ', '북부 창고의 상자 수', '셋째', '넷째', '다섯째'],
      whole: false,
    };
    expect(await planQuestion(two)).toEqual({
      searches: ['북부 창고의 상자 수', '남부 창고의 보고 기한', '셋째', '넷째'],
      whole: false,
      across: false,
    });
    // Asked once: the same question is read from what was kept.
    expect(await planSearches(two)).toEqual(['북부 창고의 상자 수', '남부 창고의 보고 기한', '셋째', '넷째']);
    expect(reply.calls).toBe(1);
  });

  it('reads a reply that lists more searches than it may for its first ones, and does not leave the question unplanned', async () => {
    const ten = Array.from({ length: 10 }, (_, k) => `${k + 1}번 창고의 상자 수`);
    reply.next = { searches: ten, named: ten.map((_, k) => ({ title: `${k + 1}번 창고 내규` })) };
    const planned = await planQuestion('1번부터 10번까지 창고마다 상자를 몇 개 보관하는가?');
    expect(planned.searches.length).toBeGreaterThan(1);
    expect(planned.searches).toEqual(ten.slice(0, planned.searches.length));
    expect(planned.named?.map((n) => n?.title)).toEqual(
      ten.slice(0, planned.searches.length).map((_, k) => `${k + 1}번 창고 내규`),
    );
  });

  it('is the question itself, in the asker’s words, when it asks one thing', async () => {
    reply.next = { searches: ['북부 창고 상자 수 (다른 말로)'] };
    expect(await planQuestion('북부 창고는 상자를 몇 개까지 보관할 수 있는가?')).toEqual({
      searches: ['북부 창고는 상자를 몇 개까지 보관할 수 있는가?'],
      whole: false,
      across: false,
    });
  });

  it('is one search about the whole source when the model says so, whatever searches it wrote', async () => {
    reply.next = { searches: ['창고 운영 내규 목적', '창고 운영 내규 구성'], whole: true };
    expect(await planQuestion('창고 운영 내규는 전체적으로 무엇을 정하고 있는가?')).toEqual({
      searches: ['창고 운영 내규는 전체적으로 무엇을 정하고 있는가?'],
      whole: true,
      across: false,
    });
  });

  it('says when the answer is short, and not of a question about a whole source', async () => {
    reply.next = { searches: ['북부 창고 상자 수'], brief: true };
    expect(await planQuestion('북부 창고는 상자를 몇 개까지 보관할 수 있는가?')).toEqual({
      searches: ['북부 창고는 상자를 몇 개까지 보관할 수 있는가?'],
      whole: false,
      across: false,
      brief: true,
    });
    // Asked for an account, or for a whole source, it is no short answer, whatever the reply says.
    reply.next = { searches: ['창고 운영 내규 점검 절차'], brief: false };
    expect((await planQuestion('창고 운영 내규는 점검을 어떻게 하도록 정하고 있는가?')).brief).toBeUndefined();
    reply.next = { searches: ['창고 운영 내규'], whole: true, brief: true };
    expect((await planQuestion('창고 운영 내규는 전체적으로 무엇을 정하고 있는가?')).brief).toBeUndefined();
  });

  it('says which source each search names, as far as the question says, in the order of the searches', async () => {
    reply.next = {
      searches: ['동해증권 1월 28일자 보고서의 영업이익 추정'],
      named: [{ issuer: ' 동해증권 ', date: '2026-01-28', title: null }],
    };
    const one = '동해증권이 2026년 1월 28일자 보고서에서 추정한 내년 영업이익은 얼마인가?';
    expect(await planQuestion(one)).toEqual({
      searches: [one],
      whole: false,
      across: false,
      named: [{ issuer: '동해증권', date: '2026-01-28' }],
    });
    // Two searches, the second about no document in particular; a search written twice keeps the source said with it first.
    reply.next = {
      searches: ['창고 운영 내규의 점검 주기', '남부 창고의 보고 기한', '창고 운영 내규의 점검 주기'],
      named: [{ title: '창고 운영 내규' }, null, { title: '다른 내규' }],
    };
    expect(await planQuestion('창고 운영 내규의 점검 주기와 남부 창고의 보고 기한은 각각 무엇인가?')).toEqual({
      searches: ['창고 운영 내규의 점검 주기', '남부 창고의 보고 기한'],
      whole: false,
      across: false,
      named: [{ title: '창고 운영 내규' }, undefined],
    });
  });

  it('keeps of a named source only what a search can use, and names none for a question across sources', async () => {
    // A date in words is no date; a source of which nothing usable is said is not named.
    reply.next = { searches: ['북부 창고의 상자 수'], named: [{ issuer: '', date: '작년 봄', title: '  ' }] };
    expect(await planQuestion('북부 창고는 작년 봄에 상자를 몇 개 보관했는가?')).toEqual({
      searches: ['북부 창고는 작년 봄에 상자를 몇 개 보관했는가?'],
      whole: false,
      across: false,
    });
    reply.next = { searches: ['증권사별 내년 영업이익 전망'], across: true, named: [{ issuer: '동해증권' }] };
    expect(await planQuestion('증권사들은 내년 영업이익을 각각 얼마로 보는가?')).toEqual({
      searches: ['증권사들은 내년 영업이익을 각각 얼마로 보는가?'],
      whole: false,
      across: true,
    });
    // A month or a year is a date as much as a day.
    reply.next = { searches: ['동해증권 5월 보고서의 목표주가'], named: [{ issuer: '동해증권', date: '2026-05' }] };
    expect((await planQuestion('동해증권이 2026년 5월에 낸 보고서의 목표주가는 얼마인가?')).named).toEqual([
      { issuer: '동해증권', date: '2026-05' },
    ]);
  });

  it('is about what several sources say when the model says so, and then about no one source as a whole', async () => {
    reply.next = { searches: ['창고 내규들의 점검 주기'], whole: true, across: true };
    expect(await planQuestion('북부와 남부 창고 내규는 점검 주기를 각각 어떻게 정하고 있는가?')).toEqual({
      searches: ['북부와 남부 창고 내규는 점검 주기를 각각 어떻게 정하고 있는가?'],
      whole: false,
      across: true,
    });
    // Asked of several sources and split by the model into a search for each: the searches stand.
    reply.next = { searches: ['북부 창고 내규 점검 주기', '남부 창고 내규 점검 주기'], across: true };
    expect(await planQuestion('북부 창고 내규와 남부 창고 내규의 점검 주기는 각각 어떻게 되는가?')).toEqual({
      searches: ['북부 창고 내규 점검 주기', '남부 창고 내규 점검 주기'],
      whole: false,
      across: true,
    });
    // And each search keeps the source it names: what one firm says is looked for within that firm's report.
    reply.next = {
      searches: ['내년 영업이익 전망', '내년 영업이익 전망 하향 여부'],
      across: true,
      named: [{ issuer: '동해증권' }, { issuer: '서해증권', date: '2026-02' }],
    };
    expect(
      await planQuestion('동해증권은 내년 영업이익을 얼마로 보고, 서해증권의 2월 보고서는 그 전망을 낮췄는가?'),
    ).toEqual({
      searches: ['내년 영업이익 전망', '내년 영업이익 전망 하향 여부'],
      whole: false,
      across: true,
      named: [{ issuer: '동해증권' }, { issuer: '서해증권', date: '2026-02' }],
    });
  });

  it('is searched as it stands when the model is late or fails, and nothing of that is kept', async () => {
    reply.next = { searches: ['가', '나'], whole: true };
    reply.wait = 200;
    expect(await planQuestion(two)).toEqual({ searches: [two], late: true });
    // The late reading was not kept: asked again, the model is heard this time.
    reply.wait = 0;
    expect(await planQuestion(two)).toEqual({ searches: [two], whole: true, across: false });
    expect(reply.calls).toBe(2);
    reply.next = 'not a plan';
    forgetPlans();
    // Failed or late, the plan says so: whoever depends on the reading (a measurement) may ask again.
    expect(await planQuestion(two)).toEqual({ searches: [two], late: true });
  });

  it('counts what was asked, what came late and what failed, for a measurement to report', async () => {
    const before = { ...planning };
    reply.next = { searches: ['가', '나'] };
    await planQuestion(two);
    reply.wait = 200;
    await planQuestion(`${two} 그리고 또 하나는?`);
    reply.wait = 0;
    reply.next = 'not a plan';
    await planQuestion(`${two} 마지막으로 하나 더는?`);
    // Read from what was kept: not asked again.
    await planQuestion(two);
    expect({
      asked: planning.asked - before.asked,
      late: planning.late - before.late,
      failed: planning.failed - before.failed,
    }).toEqual({ asked: 3, late: 1, failed: 1 });
  });

  it('is not put to the model when it is a name or a few words', async () => {
    reply.next = { searches: ['가', '나'], whole: true };
    // Nobody read it: whether it asks about a whole source is left open.
    expect(await planQuestion('당직근무 예규')).toEqual({ searches: ['당직근무 예규'] });
    expect(reply.calls).toBe(0);
  });
});
