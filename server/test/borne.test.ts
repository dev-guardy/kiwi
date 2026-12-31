/** What a post says as true without a source, held to the passages it was written from. Invented lines. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocInfo, Ev } from '../src/compile/write/types.ts';

/** What the model says of each uncited sentence by itself (nothing new unless told here), and its other replies in order. */
const model = vi.hoisted(() => ({
  asked: [] as string[],
  says: [] as unknown[],
  weighed: [] as string[],
  adds: [] as Array<[words: string, ...is: string[]]>,
  down: false,
}));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
    const sentence = /\[문장\]\n(?!1\. )(.+)$/.exec(o.user)?.[1];
    if (sentence) {
      if (model.down) throw new Error('no answer');
      model.weighed.push(o.user);
      const kinds = model.adds.find(([words]) => sentence.includes(words));
      return schema.parse({ says: '', is: kinds ? (kinds.length > 2 ? kinds.splice(1, 1)[0] : kinds[1]) : 'talk' });
    }
    model.asked.push(o.user);
    const next = model.says.shift();
    if (next === undefined) throw new Error('no answer');
    return schema.parse(typeof next === 'string' ? { opening: next } : { lines: next });
  }),
}));
const { around, borneOut, mayState } = await import('../src/social/borne.ts');
const { withOpening } = await import('../src/social/mend.ts');
const { givesExample, ruleOf } = await import('../src/social/worked.ts');
const { closedAs } = await import('../src/compile/write/lines.ts');
const { turnsOn } = await import('../src/social/ground.ts');

const passage = (id: string, text: string): Ev =>
  ({ id, document_id: 'doc_a', kind: 'text', label: '제3조', text, shown: text, path: [], page_start: 1 }) as never;
const shown = {
  ev: [
    passage('seg_a', '제3조(보관) 자전거는 지정된 거치대에 둔다. 거치대가 없는 역에서는 역무실에 맡길 수 있다.'),
    passage('seg_b', '제4조(대여) 헬멧은 대여할 때 함께 내준다.'),
  ],
  docs: new Map([['doc_a', { id: 'doc_a', title: '자전거 이용 안내' } as unknown as DocInfo]]),
};

beforeEach(() => Object.assign(model, { asked: [], says: [], weighed: [], adds: [], down: false }));

describe('a sentence that cites nothing', () => {
  it('is asked about when it is prose of some length', () => {
    for (const s of ['역무실에 맡기면 분실이 줄어들기 때문이다.', '- 헬멧은 대여소에서 함께 내주는 물건이다.'])
      expect(mayState(s), s).toBe(true);
    for (const s of [
      '## 자전거는 어디에 두나',
      '안 돼요.',
      '자전거는 어디에 두어야 할까요?',
      '맡길 수 있는 곳은 다음과 같다:',
      '거치대에 두는 것이 원칙이다.[@seg_a]',
      '맡긴 자전거는 30일 안에 찾아가야 한다.',
      '| 역 | 거치대 | 역무실 | 비고 |',
      '',
    ])
      expect(mayState(s), s).toBe(false);
  });

  it('is taken out when it tells what no passage has, and cited when one says it after all', async () => {
    model.adds = [
      ['역무실이 받아 준다', 'adds'],
      ['도난을 줄이려는', 'adds'],
      ['먼저 봐 두면', 'adds', 'follows'],
    ];
    model.says = [
      [
        { n: 1, s: 1, quote: '거치대가 없는 역에서는 역무실에 맡길 수 있다' },
        { n: 2, s: 0, quote: '' },
      ],
      [{ n: 1, s: 0, quote: '' }],
      [{ n: 1, is: 'told' }],
    ];
    const out = await borneOut(
      [
        '자전거는 거치대에 둔다.[@seg_a]',
        '거치대가 없으면 역무실이 받아 준다.',
        '이렇게 한 가장 큰 이유는 도난을 줄이려는 데 있다.',
        '타기 전에 역무실 위치를 먼저 봐 두면 좋다.',
        '이제 하나씩 따라가 볼 차례다.',
      ],
      shown,
      't',
    );
    expect(out).toEqual([
      '자전거는 거치대에 둔다.[@seg_a]',
      '거치대가 없으면 역무실이 받아 준다.[@seg_a]',
      null,
      '타기 전에 역무실 위치를 먼저 봐 두면 좋다.',
      '이제 하나씩 따라가 볼 차례다.',
    ]);
    // Each is asked about by itself, with the text and the passages it cites; twice before anything is made of it.
    expect(model.weighed).toHaveLength(7);
    expect(model.weighed[0]).toContain('자전거는 거치대에 둔다.[출처]');
    expect(model.weighed[0]).toContain('제3조(보관)');
    expect(model.weighed[0]).not.toContain('헬멧');
    // The one not found is looked for once more by itself.
    expect(model.asked[1]).toContain('1. 이렇게 한 가장 큰 이유는');
    expect(model.asked).toHaveLength(3);
  });

  it('is not saved by words no passage has, nor by a passage it goes beyond', async () => {
    model.adds = [
      ['쓰지 않는 사람이', 'adds'],
      ['부상을 막기', 'adds'],
      ['다른 물건도', 'adds'],
    ];
    model.says = [
      [
        { n: 1, s: 2, quote: '헬멧을 쓰지 않는 사람이 많다' },
        { n: 2, s: 2, quote: '헬멧은 대여할 때 함께 내준다' },
        { n: 3, s: 2, quote: '헬멧은 대여할 때 함께 내준다' },
      ],
      [{ n: 1, s: 0, quote: '' }],
      [
        { n: 1, is: 'guess' },
        { n: 2, is: 'follows' },
      ],
    ];
    const out = await borneOut(
      [
        '실제로는 헬멧을 쓰지 않는 사람이 많다.',
        '헬멧을 함께 내주는 것은 머리 부상을 막기 위해서다.',
        '빌려 가는 다른 물건도 마찬가지로 함께 내준다.',
      ],
      shown,
      't',
    );
    expect(out).toEqual([null, null, null]);
  });

  it('stays where the model does not answer, or finds nothing it adds', async () => {
    const lines = ['역무실은 자전거를 맡아 주는 곳이다.', '한 번쯤 확인해 볼 만한 이야기다.'];
    expect(await borneOut(lines, shown, 't')).toEqual(lines);
    expect(model.asked).toHaveLength(0);
    model.down = true;
    expect(await borneOut(lines, shown, 't')).toEqual(lines);
    Object.assign(model, { down: false, adds: [['맡아 주는 곳', 'adds']] });
    model.says = [[{ n: 1, s: 1, quote: '역무실에 맡길 수 있다' }], []];
    expect(await borneOut(lines, shown, 't')).toEqual(lines);
  });

  it('is weighed against the words around its quote', () => {
    const long = `${'가'.repeat(900)} 역무실에 맡길 수 있다. ${'나'.repeat(900)}`;
    const cut = around(long, '역무실에 맡길 수 있다');
    expect(cut).toContain('역무실에 맡길 수 있다');
    expect(cut.length).toBe(1400);
  });
});

describe('the opening a post is given', () => {
  const post = '## 거치대가 없는 역\n\n역무실에 맡길 수 있다.[@seg_a]';
  const o = { title: '역에 자전거를 둘 곳이 없다면', dek: '', voice: 'plain', taskId: 't', shown };
  const asks = '역에 내렸는데 거치대가 보이지 않으면 자전거를 어디에 둬야 할까?';
  const guess = '이 규정 뒤에는 도난을 줄이려는 치밀한 계산이 숨어 있다.';

  it('keeps what holds and loses the reason no passage gives', async () => {
    model.adds = [['치밀한 계산', 'adds']];
    model.says = [`${asks} ${guess}`, [], []];
    expect(await withOpening(post, o)).toBe(`${asks}\n\n${post}`);
    // Only its own sentences are weighed; the post is read with them.
    expect(model.weighed).toHaveLength(2);
    expect(model.weighed[0]).toContain('역무실에 맡길 수 있다.');
  });

  it('is asked for once more where its first sentence does not hold, and then left out', async () => {
    model.adds = [['치밀한 계산', 'adds']];
    model.says = [`${guess} ${asks}`, [], [], asks];
    expect(await withOpening(post, o)).toBe(`${asks}\n\n${post}`);
    model.says = [guess, [], [], guess, [], []];
    expect(await withOpening(post, o)).toBe(post);
  });

  it('takes the place of one the checks left with next to nothing', async () => {
    model.says = [asks];
    expect(await withOpening(`이유는 간단해요.\n\n${post}`, o)).toBe(`${asks}\n\n${post}`);
    for (const stands of [
      `거치대가 없으면 맡긴다.[@seg_a]\n\n${post}`,
      `역마다 거치대가 놓인 자리도, 자전거를 맡아 주는 시간도 서로 다르게 정해 두었다.\n\n${post}`,
    ])
      expect(await withOpening(stands, o)).toBe(stands);
  });
});

describe('an example worked out for the reader', () => {
  it('is a sentence that says so and has something to work out', () => {
    for (const s of [
      '예를 들어 금요일에 맡겼다면 다음 주 월요일이 1일째예요.[@seg_a]',
      '- 보관료는 하루 단위로 매기므로, 가령 3일을 맡기면 3,000원이다.',
      'For example, a bicycle left on a Friday is kept until Monday.',
    ])
      expect(givesExample(s), s).toBe(true);
    for (const s of ['예를 들어 헬멧도 함께 내줘요.', '3일을 맡기면 3,000원이다.', '## 예를 들어 3일이면'])
      expect(givesExample(s), s).toBe(false);
  });

  it('is worked out from the passages it cites, or those cited last before it under its heading', () => {
    const units = [
      '맡기는 날도 셉니다.[@seg_a]',
      null,
      '예를 들어 3일이면 어떨까요.',
      '## 헬멧',
      '예를 들어 2개를 빌려요.',
    ];
    expect(ruleOf(units, 2)).toEqual(['seg_a']);
    expect(ruleOf(units, 4)).toEqual([]);
  });
});

describe('a sentence put right', () => {
  it('is closed as the one it stands for was', () => {
    expect(closedAs('하루는 맡아 준다.[@seg_a]', '2018년 답변에 따르면, 하루는 맡아 준다[@seg_a]')).toBe(
      '2018년 답변에 따르면, 하루는 맡아 준다.[@seg_a]',
    );
    expect(closedAs('It is kept for a day[@seg_a].', 'It is kept for two days[@seg_a]')).toBe(
      'It is kept for two days.[@seg_a]',
    );
    for (const [was, now] of [
      ['하루 보관[@seg_a]', '이틀 보관[@seg_a]'],
      ['하루는 맡아 준다.[@seg_a]', '이틀은 맡아 준다.[@seg_a]'],
      ['It is kept for a day.', 'It is kept for these:'],
    ] as const)
      expect(closedAs(was, now)).toBe(now);
  });
});

describe('a sentence that goes on from the figure before it', () => {
  it('is weighed for what it tells', () => {
    const lines = [
      '맡아 두는 기간은 30일이다.[@seg_a]',
      '30일로 모자라는 사람도 있다.',
      '30일이나 60일로 모자라는 사람도 있다.',
      '제3조의 30일을 넘긴 자전거는 치운다.',
      '30일이 지나면 알려 준다.',
    ];
    const p = [{ from: 0, to: 3 }];
    expect(turnsOn(lines, p)).toEqual([1]);
    expect(turnsOn(lines, [{ from: 3, to: 5 }])).toEqual([]);
    expect(mayState(lines[1]!)).toBe(false);
    expect(mayState(lines[1]!, true)).toBe(true);
  });
});
