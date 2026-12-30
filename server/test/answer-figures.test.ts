/**
 * The answer above the results states no figure its sources do not have (api/answer.ts, compile/stated.ts): said in
 * another way or unit, counted, or worked out from others, a figure is the sources' own; one that is nowhere is not shown.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type ModelServer, modelServer, type Reply } from './helpers/model-server.ts';

vi.mock('../src/db.ts', () => ({ sql: () => Promise.resolve([]), withLock: vi.fn() }));

const { figureCheck } = await import('../src/compile/stated.ts');
const unfound = (said: string, sources: string[], about: string[] = []) => figureCheck(sources, about)(said);
const { Checked, Noted, writeAnswer } = await import('../src/api/answer.ts');
const { live } = await import('../src/config.ts');

const ACCOUNTS = `| (십억원) | 2024 | 2025 |
| 매출액 | 233,598 | 702,835 |
| 영업이익 | 1,500 | 11,157 |
목표주가는 1,500,000원이다. 비율은 0.262%에서 0.245%로 낮아졌다. 최저고도는 1만 8,000피트다. Orders came to $38.9bn.`;

describe('the figures of an answer', () => {
  it.each([
    ['the same number', '매출액은 702,835십억원이다.'],
    ['another unit, rounded', '매출액은 약 702.8조 원, 앞 해에는 233.6조원이다.'],
    ['two steps of units', '영업이익은 11조 1,570억원이다.'],
    ['a price in tens of thousands', '목표주가는 150만원이다.'],
    ['a height written out', '최저고도는 18,000피트이다.'],
    ['a difference of two it gives', '비율은 0.262%에서 0.245%로 0.017%포인트 낮아졌다.'],
    ['a rate of change', '매출은 233,598에서 702,835로 200.9% 늘었다.'],
    ['an English unit in Korean', '수주는 389억 달러이다.'],
    ['its own citations and a year', '2027년에도 같다[12].'],
  ])('%s is found', (_, said) => {
    expect(unfound(said, [ACCOUNTS])).toEqual([]);
  });

  it.each([
    ['기준금리는 3.50%다.', '기준금리는 3.5%이다.'],
    ['수수료는 $2.50.', '수수료는 $2.5이다.'],
    ['Notice is given thirty days before.', '30일 전에 알려야 한다.'],
    ['위원은 열두 명으로 한다.', '위원은 12명이다.'],
    ['임기는 삼십일로 한다.', '임기는 30일이다.'],
    ['점호는 22:00에 한다.', '점호는 오후 10시에 한다.'],
    ['점호는 오후 10시에 한다.', '점호는 22:00에 한다.'],
    ['오전 9시부터 받는다.', '09:00부터 받는다.'],
    ['시행일은 2026년 3월 5일이다.', '시행일은 2026-03-05이다.'],
    ['⑩ 위원장은 회의를 연다.', '제10항에 따라 연다.'],
    ['면적은 15,000㎡이다.', '면적은 1만 5,000㎡이다.'],
    ['It raised $3,500,000.', 'It raised $3.5M.'],
    ['금리를 25bp 올렸다.', '금리를 0.25%포인트 올렸다.'],
    ['금리를 0.25%p 올렸다.', '금리를 25bp 올렸다.'],
    ['점유율은 29.7%다.', '점유율은 약 30%이다.'],
    ['매출은 702.8조 원이다.', '매출은 약 700조 원이다.'],
    ['응답자는 1,534명이다.', '응답자는 1,500여 명이다.'],
  ])('%s says what %s says', (source, said) => {
    expect(unfound(said, [source])).toEqual([]);
  });

  it('a count of what is there is found, and a sum of what it gives', () => {
    const posts = '위원은 국장, 과장, 팀장, 담당, 서무, 회계, 감사, 법무, 홍보, 시설, 전산으로 한다.';
    expect(unfound('위원은 모두 11명이다.', [posts])).toEqual([]);
    expect(unfound('위원은 모두 14명이다.', [posts])).toEqual(['14']);
    const table = `| 부서 | 구분 |\n${Array.from({ length: 24 }, (_, i) => `| ${i}과 | ${i % 2 ? '현장' : '본부'} |`).join('\n')}`;
    expect(unfound('부서는 24개이고 12개가 현장이다.', [table])).toEqual([]);
    expect(unfound('1팀 110명, 2팀 220명, 3팀 340명으로 모두 670명이다.', ['110 220 340'])).toEqual([]);
    expect(unfound('남자 5명과 여자 7명으로 모두 12명이다.', ['남자 5명, 여자 7명'])).toEqual([]);
  });

  it('an article’s number and a count of days make no percentage', () => {
    const rule = '제35조와 제50조에 따라 60일 이내에 뽑고 25일 안에 알린다.';
    expect(unfound('제35조와 제50조에 따라 뽑는다. 뽑힌 비율은 85%이다.', [rule])).toEqual(['85']);
    expect(unfound('60일 이내에 뽑고 25일 안에 알리며 비율은 85%이다.', [rule])).toEqual(['85']);
    expect(unfound('제73조에 따른다.', [rule])).toEqual(['73']);
  });

  it('one that is nowhere is not, however it is cited', () => {
    expect(unfound('선발된 인원은 1,200명이고 보직된 비율은 85%이다[1].', [ACCOUNTS])).toEqual(['1200', '85']);
    expect(unfound('주당순이익은 -7,544원이다[1].', [ACCOUNTS])).toEqual(['7544']);
  });

  it('what the question says may be said again', () => {
    expect(unfound('35명이라는 말은 자료에 없다.', [ACCOUNTS])).toEqual(['35']);
    expect(unfound('35명이라는 말은 자료에 없다.', [ACCOUNTS], ['정원이 35명 맞아?'])).toEqual([]);
  });
});

describe('text checked as it arrives', () => {
  const written = (text: string, whole = false) => {
    const shown: string[] = [];
    const checked = new Checked(
      (t) => unfound(t, [ACCOUNTS]),
      (t) => void shown.push(t),
      whole,
    );
    for (const c of text) checked.push(c);
    checked.end();
    return { shown, text: shown.join(''), bad: checked.bad };
  };

  it('lets words through as they come and holds a sentence from its first digit', () => {
    const { shown, text, bad } = written('매출액은 702,835십억원이다[1]. 늘었다.\n- 영업이익은 11,157이다');
    expect(text).toBe('매출액은 702,835십억원이다[1]. 늘었다.\n- 영업이익은 11,157이다');
    expect(bad).toEqual([]);
    expect(shown).toContain('702,835십억원이다[1].');
    expect(shown.length).toBeGreaterThan(5);
  });

  it('waits for what a figure given first is worked out from', () => {
    const said = '매출은 200.9% 늘었다[1]. 233,598십억원에서 702,835십억원이 되었다[1].';
    expect(written(said)).toMatchObject({ text: said, bad: [] });
    expect(written(said, true)).toMatchObject({ text: said, bad: [] });
  });

  it('takes the citation after the full stop out with its sentence', () => {
    expect(written('인원은 1,200명이다. [1]', true)).toMatchObject({ text: '', bad: ['1200'] });
    expect(written('인원은 1,200명이다. [1] 매출액은 702,835십억원이다. [1]', true).text.trim()).toBe(
      '매출액은 702,835십억원이다. [1]',
    );
  });

  it('leaves out the sentence with a figure from nowhere, and nothing of it where whole sentences are held', () => {
    expect(written('늘었다. 인원은 1,200명이다. 끝이다.', true)).toMatchObject({
      text: '늘었다. 끝이다.',
      bad: ['1200'],
    });
  });
});

describe('writing the answer', () => {
  let server: ModelServer;
  let replies: Reply[] = [];
  const kept = { baseUrl: live.llm.baseUrl, model: live.llm.model };
  beforeAll(async () => {
    server = await modelServer({ reply: () => replies.shift() ?? { text: 'OK' } });
    Object.assign(live.llm, { baseUrl: `${server.url}/v1`, model: 'small' });
  });
  afterAll(async () => {
    Object.assign(live.llm, kept);
    await server.close();
  });
  const write = async (...texts: string[]) => written(false, texts);
  const written = async (brief: boolean, texts: string[]) => {
    replies = texts.map((text) => ({ text }));
    server.asked.length = 0;
    let shown = '';
    const said = await writeAnswer(
      {
        passages: [`[1] 가람시 결산\n${ACCOUNTS}`],
        notes: [],
        question: '몇 명을 뽑았어?',
        today: '2026-12-27',
        brief,
      },
      (t) => (shown += t),
      () => (shown = ''),
    );
    return { ...said, shown, asked: server.asked.map((a) => JSON.stringify(a.body)) };
  };

  it('is written once where its figures are the sources’ own', async () => {
    const a = await write('매출액은 702.8조 원이다[1].');
    expect(a).toMatchObject({ shown: '매출액은 702.8조 원이다[1].', empty: false, again: false });
    expect(a.asked).toHaveLength(1);
  });

  it('is written again where it has turned to another language than the question, and the first is never shown', async () => {
    replies = [
      '매출액은 702.8조 원으로 두 해 전보다 크게 늘었고 영업이익도 함께 늘었다[1].',
      '売上高は大きく伸び、営業利益も増えた[1]。',
    ].map((text) => ({ text }));
    server.asked.length = 0;
    const shown: string[] = [];
    await writeAnswer(
      {
        passages: [`[1] 가람시 결산\n${ACCOUNTS}`],
        notes: [],
        question: '売上高はどうなりましたか',
        today: '2026-12-27',
        brief: true,
        language: 'ja',
      },
      (t) => shown.push(t),
      () => shown.push('again'),
    );
    expect(shown.join('')).toBe('売上高は大きく伸び、営業利益も増えた[1]。');
    expect(JSON.stringify(server.asked[1]!.body)).toContain('日本語で');
  });

  it('is put into the language of the question where it has turned twice', async () => {
    const own = '매출액은 702.8조 원으로 두 해 전보다 크게 늘었고 영업이익도 함께 늘었다[1].';
    replies = [own, own, '売上高は702.8兆ウォンに伸びた[1]。'].map((text) => ({ text }));
    server.asked.length = 0;
    const shown: string[] = [];
    const said = await writeAnswer(
      {
        passages: [`[1] 가람시 결산\n${ACCOUNTS}`],
        notes: [],
        question: '売上高はどうなりましたか',
        today: '2026-12-27',
        language: 'ja',
      },
      (t) => shown.push(t),
      () => shown.push('again'),
    );
    expect(shown.join('')).toBe('売上高は702.8兆ウォンに伸びた[1]。');
    expect(said).toEqual({ empty: false, again: false });
    expect(server.asked).toHaveLength(3);
    const last = JSON.stringify(server.asked[2]!.body);
    expect(last).toContain('크게 늘었고');
    expect(last).not.toContain('가람시 결산');
  });

  it('keeps the mark of a list it begins with', async () => {
    expect((await write('- 매출액: 702.8조 원[1]\n- 결산: 가람시[1]')).shown).toBe(
      '- 매출액: 702.8조 원[1]\n- 결산: 가람시[1]',
    );
  });

  it('is asked for once more, told which figures are nowhere', async () => {
    const a = await write('뽑은 사람은 1,200명이다[1].', '뽑은 사람 수는 자료에 없다.');
    expect(a).toMatchObject({ shown: '뽑은 사람 수는 자료에 없다.', empty: false, again: true });
    expect(a.asked).toHaveLength(2);
    expect(a.asked[1]).toContain('수치가 있었다: 1,200명.');
  });

  it('goes without a sentence that states one again, and is none where nothing is left', async () => {
    const some = await write('1,200명이다[1].', '1,200명이다[1]. 매출액은 702,835십억원이다[1].');
    expect(some.shown.trim()).toBe('매출액은 702,835십억원이다[1].');
    expect(await write('1,200명이다[1].', '1,200명이다[1].')).toMatchObject({ shown: '', empty: true });
    // Nor are its citations alone, written as a range.
    expect(await write('모두 1,200명이다. [1]~[12]', '모두 1,200명이다. [1]~[12]')).toMatchObject({
      shown: '',
      empty: true,
    });
    // Nor is what is left between two of them one: a blank line, a mark.
    expect(await write('1,200명이다[1].', '1,200명이다. [1]\n\n비율은 85%이다[1].')).toMatchObject({
      shown: '',
      empty: true,
    });
  });

  it('is shown without what it noted down first, where the answer is short', async () => {
    const a = await written(true, ['근거:\n- [1] 매출액·2025 = 702,835십억원\n답: 매출액은 702,835십억원이다[1].']);
    expect(a).toMatchObject({ shown: '매출액은 702,835십억원이다[1].', empty: false, again: false });
    expect(a.asked[0]).toContain('근거:');
    // The word for nothing is known after the notes as well.
    const nothing = '근거:\n- 없음\n답: 찾은 자료에는 이 질문에 대한 내용이 없다.';
    expect(await written(true, [nothing, nothing])).toMatchObject({ shown: '', empty: true });
    // One that stops among its notes is asked for the answer alone.
    const cut = await written(true, ['근거:\n- [1] 매출액 = 702,835', '매출액은 702,835십억원이다[1].']);
    expect(cut).toMatchObject({ shown: '매출액은 702,835십억원이다[1].', again: false });
    expect(cut.asked[1]).not.toContain('근거:');
  });
});

describe('an answer that says there is none', () => {
  let server: ModelServer;
  let replies: string[] = [];
  const kept = { baseUrl: live.llm.baseUrl, model: live.llm.model };
  beforeAll(async () => {
    server = await modelServer({ reply: () => ({ text: replies.shift() ?? 'OK' }) });
    Object.assign(live.llm, { baseUrl: `${server.url}/v1`, model: 'small' });
  });
  afterAll(async () => {
    Object.assign(live.llm, kept);
    await server.close();
  });
  const NONE = '찾은 자료에는 이 질문에 대한 내용이 없다.';
  const ask = async (texts: string[], widen?: Parameters<typeof writeAnswer>[4]) => {
    replies = texts;
    server.asked.length = 0;
    let shown = '';
    const said = await writeAnswer(
      {
        passages: ['[1] 별빛도서관 규칙\n책은 한 번에 5권까지 빌린다.'],
        notes: [],
        question: '최대 몇 권을 대출해?',
        today: '2026-12-27',
      },
      (t) => (shown += t),
      () => (shown = ''),
      undefined,
      widen,
    );
    return { ...said, shown, asked: server.asked.map((a) => JSON.stringify(a.body)) };
  };

  it('is read for once more before it is taken', async () => {
    const a = await ask([NONE, '근거:\n- [1] 한 번에 5권\n답: 5권까지 빌린다[1].']);
    expect(a).toMatchObject({ shown: '5권까지 빌린다[1].', empty: false });
    expect(a.asked).toHaveLength(2);
    expect(a.asked[1]).toContain('한 번 더 본다');
    expect(await ask([NONE, NONE])).toMatchObject({ shown: '', empty: true });
  });

  it('is read for in what a search in other words adds, its figures checked against that as well', async () => {
    const a = await ask([NONE, '답: 교직원은 12권이다[2].'], async () => ({
      passages: ['[1] 별빛도서관 규칙\n책은 한 번에 5권까지 빌린다.', '[2] 교직원 안내\n교직원은 12권까지 빌린다.'],
      notes: [],
    }));
    expect(a).toMatchObject({ shown: '교직원은 12권이다[2].', empty: false, again: false });
    expect(a.asked[1]).toContain('교직원 안내');
  });

  it('is known in words of its own, and shown with what comes near where the second reading has nothing more', async () => {
    const near = '자료에는 최대 대출 수가 적혀 있지 않다. 다만 한 번에 5권까지 빌린다고 한다[1].';
    expect((await ask([near, '답: 5권이다[1].'])).shown).toBe('5권이다[1].');
    expect(await ask([near, NONE])).toMatchObject({ shown: near, empty: false });
  });

  it('is no answer where all it goes on to is what the sources are about instead', async () => {
    const other = '찾은 자료에는 이 질문에 대한 내용이 없다. 자료는 등대 점등과 항만 요금을 다룰 뿐이다.';
    expect(await ask([other, other])).toMatchObject({ shown: '', empty: true });
  });

  it('is told of a figure that stands nowhere as it was written, so that the number of a paragraph can be left out', async () => {
    const a = await ask(['제10항에 따라 5권이다[1].', '5권이다[1].']);
    expect(a).toMatchObject({ shown: '5권이다[1].', again: true });
    expect(a.asked[1]).toContain('제10항');
  });
});

describe('the notes before an answer', () => {
  const read = (text: string, step = 1) => {
    const shown: string[] = [];
    const noted = new Noted({ begins: '근거', answer: '답' }, (t) => void shown.push(t));
    for (let i = 0; i < text.length; i += step) noted.push(text.slice(i, i + step));
    return { text: shown.join(''), cut: noted.end() };
  };

  it.each([
    ['as asked', '근거:\n- [1] 정원 = 30명\n답: 30명이다[1].', '30명이다[1].'],
    ['with its marks in bold', '**근거:**\n- [1] 답변 기한: 5일\n\n**답:** **5일**이다[1].', '**5일**이다[1].'],
    ['on a line of its own', '근거:\n- 없음\n답:\n- 30명[1]\n- 5일[1]', '- 30명[1]\n- 5일[1]'],
    ['with the word for the answer alone', '답: 30명이다[1].', '30명이다[1].'],
    ['with that word as one of its own', '답변 기한은 5일이다[1].', '답변 기한은 5일이다[1].'],
    ['left out', '30명이다[1]. 답: 라는 말은 없다.', '30명이다[1]. 답: 라는 말은 없다.'],
  ])('are kept back, %s', (_, text, answer) => {
    for (const step of [1, 7, 500]) expect(read(text, step)).toEqual({ text: answer, cut: false });
  });

  it('are no answer by themselves', () => {
    expect(read('근거:\n- [1] 정원 = 30명')).toEqual({ text: '', cut: true });
    expect(read('근거:\n- [1] 정원 = 30명\n답: ')).toEqual({ text: '', cut: true });
  });
});
