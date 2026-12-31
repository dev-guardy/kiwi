/**
 * A verifier's reply cut short (the model ran to its token limit, or was stopped going round in
 * circles) still judged the lines before the cut: those verdicts stand, and only the lines it did
 * not reach are asked again, in halves when nothing at all came back. A line still without a
 * verdict is not published as if it had passed: it is held back and counted, and a call that fails
 * outright changes no line and fails the check, which holds the page for a person. A reply is
 * allowed only the length its lines could need. A line stands only with words quoted from a
 * passage it cites, found there by code.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = { lines: Array<Record<string, unknown>> } | 'cut' | 'fail' | { partial: string };
const model = vi.hoisted(() => ({
  /** Answers one verify call, given the numbers of the lines it was shown (0 is the lead). */
  answer: (_shown: number[]): Answer => ({ lines: [] }),
  asked: [] as Array<{ shown: number[]; page: string; maxTokens: number; stopWhenRepeating?: boolean }>,
}));

vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chat: vi.fn(async (o: { user: string; maxTokens: number; stopWhenRepeating?: boolean }) => {
      const page = o.user.slice(o.user.lastIndexOf('[글]\n'));
      const shown = [...page.matchAll(/^L(\d+)/gm)].map((m) => Number(m[1]));
      model.asked.push({ shown, page, maxTokens: o.maxTokens, stopWhenRepeating: o.stopWhenRepeating });
      const a = model.answer(shown);
      if (a === 'fail') throw new Error('502 bad gateway');
      if (a === 'cut') return { text: '{"lines":[{"line":1,"verdict":"o', truncated: true };
      if ('partial' in a) return { text: a.partial, truncated: true };
      return { text: JSON.stringify(a), truncated: false };
    }),
  };
});

const { numberSource } = await import('../src/compile/write/evidence.ts');
const { verify, verifyReplyCap, VERIFY_REPLY_MAX } = await import('../src/compile/write/verify.ts');
const { ungroundedNumbers } = await import('../src/compile/markup.ts');
const { extractJson } = await import('../src/llm/client.ts');

const clause = '당직근무자는 시민안전과장이 임명한다.';
const ev = [
  {
    id: 'seg_a',
    document_id: 'doc_a',
    label: '제4조(당직 편성)',
    path: [],
    text: clause,
    shown: clause,
    tokens: 12,
    role: 'current' as const,
  },
];
const docs = new Map([
  [
    'doc_a',
    {
      id: 'doc_a',
      title: '가람시 당직 및 비상근무 규정',
      audience_id: 'aud_all',
      level: 0,
      rule_no: null,
      issuer: null,
      issued: null,
      revision_kind: null,
    },
  ],
]);
const lines = Array.from({ length: 6 }, (_, i) => `- 당직근무자 ${i + 1}번 줄은 시민안전과장이 임명한다.[@seg_a]`);
const lead = '당직근무자는 시민안전과장이 임명한다.[@seg_a]';
/** A verifier that passes the lines it is shown, quoting the clause. */
const ok = (shown: number[]) => ({
  lines: shown.map((line) => ({
    line,
    verdict: 'ok',
    kind: 'fact',
    quotes: [{ s: 1, quote: '시민안전과장이 임명한다' }],
  })),
});

beforeEach(() => {
  model.asked.length = 0;
  model.answer = ok;
});

describe('a verifier’s reply cut short', () => {
  it('keeps the verdicts it reached and asks again only about the lines it did not', async () => {
    // The first reply judges the lead and lines 1–2 and breaks off; the second is asked about lines 3–6 alone.
    model.answer = (shown) =>
      shown.length === 7 ? { partial: `${JSON.stringify(ok([0, 1, 2])).slice(0, -2)},{"line":3,"verd` } : ok(shown);
    const v = await verify(lines, lead, ev, docs, new Set(), 'task_test');
    expect(model.asked.map((a) => a.shown)).toEqual([
      [0, 1, 2, 3, 4, 5, 6],
      [1, 2, 3, 4],
    ]);
    expect(v.stats).toMatchObject({ failed: false, ok: 7, unverified: 0 });
    expect(v.lines).toEqual(lines);
    expect(v.summary).toBe(lead);
  });

  it('is asked again in halves when nothing came back, and the verdicts of the halves are applied', async () => {
    model.answer = (shown) =>
      shown.filter((n) => n > 0).length > 3
        ? 'cut'
        : {
            lines: [
              { line: 1, verdict: 'drop', kind: 'fact', problem: 'not_stated', why: '근거 없음' },
              ...ok(shown.filter((n) => n !== 1)).lines,
            ],
          };
    const v = await verify(lines, lead, ev, docs, new Set(), 'task_test');
    expect(v.stats.failed).toBe(false);
    expect(v.stats.drop).toBe(2);
    expect(v.stats.unsupported).toBe(2);
    // The first and the fourth line were line 1 of their half.
    expect(v.lines.map((l) => l !== null)).toEqual([false, true, true, false, true, true]);
    expect(model.asked.map((a) => a.shown)).toEqual([
      [0, 1, 2, 3, 4, 5, 6],
      [0, 1, 2, 3],
      [1, 2, 3],
    ]);
  });

  it('holds back the lines that never got a verdict, showing the passage they cite in its own words instead, once', async () => {
    model.answer = () => 'cut';
    const v = await verify(lines, lead, ev, docs, new Set(), 'task_test');
    expect(v.stats.unverified).toBe(7);
    expect(v.lines).toEqual(['{{원문:seg_a}}', null, null, null, null, null]);
    expect(v.summary).toBeNull();
    expect(v.held.map((h) => h.why)).toEqual(Array(7).fill('unverified'));
  });

  it('shows nothing in the place of a line whose source is not shown: readers would be given nothing', async () => {
    model.answer = () => 'cut';
    const kept = new Map([['doc_a', { ...docs.get('doc_a')!, title: '', kept: '가람시 당직 및 비상근무 규정' }]]);
    const v = await verify(lines, lead, ev, kept, new Set(), 'task_test');
    expect(v.lines).toEqual(Array(6).fill(null));
    expect(v.stats.unverified).toBe(7);
  });

  it('changes no line and fails the check when the call itself fails', async () => {
    model.answer = () => 'fail';
    const v = await verify(lines, lead, ev, docs, new Set(), 'task_test');
    expect(v.stats.failed).toBe(true);
    expect(v.lines).toEqual(lines);
  });

  it('is never taken for a complete list of verdicts', () => {
    const cut = '{"lines":[{"line":3,"verdict":"drop","cites":[],"text":"","why":"근거 없음"},{"line":7,"verd';
    expect(() => extractJson(cut)).toThrow();
    // A list the model closed is its whole answer, whatever it went on to write after it.
    expect(extractJson('{"lines":[{"line":2,"verdict":"drop"}]}{"lines":[{"li')).toEqual({
      lines: [{ line: 2, verdict: 'drop' }],
    });
    // A complete reply that the model padded with blank space until the limit is complete.
    expect(extractJson(`{"lines":[]}${'\n'.repeat(50)}`)).toEqual({ lines: [] });
  });

  it('is read whole where the text in it shows code between fences', () => {
    const post = { dek: 'Keys', body: 'List them:\n\n```bash\nzfs list -o name\n```\n\nThen [unload] them.' };
    const json = JSON.stringify(post);
    expect(extractJson(json)).toEqual(post);
    expect(extractJson(`Here it is:\n${json}\nDone.`)).toEqual(post);
    expect(extractJson(`\`\`\`json\n${json}\n\`\`\``)).toEqual(post);
    expect(extractJson('```\n[{"n":1}]\n```\nThat is all {so far}.')).toEqual([{ n: 1 }]);
    expect(() => extractJson('```bash\nls\n```')).toThrow('no JSON found');
  });
});

describe('a line the verifier passes', () => {
  it('stands only with words quoted from a passage it cites, and the words are kept with it', async () => {
    model.answer = (shown) => ({
      lines: shown.map((line) => ({
        line,
        verdict: 'ok',
        kind: line === 2 ? 'opinion' : 'fact',
        quotes: [{ s: 1, quote: line === 1 ? '시민안전과장이 지명한다' : '시민안전과장이 임명한다' }],
      })),
    });
    const v = await verify(lines.slice(0, 2), lead, ev, docs, new Set(), 'task_test');
    // Line 1 quoted words the passage does not hold: the passage is shown in its place.
    expect(v.lines[0]).toBe('{{원문:seg_a}}');
    expect(v.stats.unquoted).toBe(1);
    const second = [...v.support.values()].find((s) => s.kind === 'opinion')!;
    expect(second.quotes).toEqual([{ segment_id: 'seg_a', quote: '시민안전과장이 임명한다', start: 7, end: 19 }]);
  });

  it('is cited to the passage its words were quoted from, where it cites another or none', async () => {
    const other = {
      ...ev[0]!,
      id: 'seg_b',
      label: '제5조(당직 신고)',
      text: '당직자는 근무 전에 당직반장에게 신고한다.',
    };
    const both = [...ev, { ...other, shown: other.text }];
    model.answer = (shown) => ({
      lines: shown.map((line) => ({
        line,
        verdict: 'ok',
        kind: 'fact',
        quotes: [{ s: 2, quote: '근무 전에 당직반장에게 신고한다' }],
      })),
    });
    const said = '당직자는 근무 전에 당직반장에게 신고한다.';
    const v = await verify([`- ${said}[@seg_a]`], said, both, docs, new Set(), 'task_test');
    expect(v.lines).toEqual([`- ${said}[@seg_b]`]);
    expect(v.summary).toBe(`${said}[@seg_b]`);
    expect(v.stats.unquoted).toBe(0);

    // The verifier gave the number of the passage cited, and the words of the one beside it.
    model.answer = (shown) => ({
      lines: shown.map((line) => ({
        line,
        verdict: 'ok',
        kind: 'fact',
        quotes: [{ s: 1, quote: '근무 전에 당직반장에게 신고한다' }],
      })),
    });
    const w = await verify([`- ${said}[@seg_a]`], '', both, docs, new Set(), 'task_test', false);
    expect(w.lines).toEqual([`- ${said}[@seg_b]`]);
  });

  it('is held back without its passage shown where an overview has that passage for a page of its own', async () => {
    model.answer = (shown) => ({
      lines: shown.map((line) => ({
        line,
        verdict: 'ok',
        kind: 'fact',
        quotes: [{ s: 1, quote: '시민안전과장이 지명한다' }],
      })),
    });
    const forPage = ev.map((e) => ({ ...e, group: 'page:top_duty' }));
    const v = await verify(lines.slice(0, 1), lead, forPage, docs, new Set(), 'task_test');
    // The page says it all; shown here whole, the passage would only repeat it.
    expect(v.lines[0]).toBeNull();
    expect(v.held[0]?.why).toBe('unquoted');
  });

  it('is asked with code’s reading of its numbers, not for the model to compare digits', async () => {
    await verify(['- 당직은 12명이 선다.[@seg_a]'], '', ev, docs, new Set(), 'task_test', false);
    expect(model.asked[0]!.stopWhenRepeating).toBe(true);
  });
});

describe('the length a verifier’s reply may take', () => {
  it('is what its lines could need corrected in full with a quote, at least 2048 tokens and at most the general limit', () => {
    expect(verifyReplyCap(['L1: 짧은 줄이다. [1]'])).toBe(2048);
    const long = Array.from(
      { length: 60 },
      (_, i) =>
        `L${i + 1}: ${'당직근무자는 시민안전과장이 임명하며 근무 시작 전에 당직반장에게 신고한다. '.repeat(2)}[1]`,
    );
    expect(verifyReplyCap(long)).toBe(VERIFY_REPLY_MAX);
    const some = long.slice(0, 12);
    expect(verifyReplyCap(some.slice(0, 6))).toBeGreaterThan(2048);
    expect(verifyReplyCap(some)).toBeLessThan(VERIFY_REPLY_MAX);
  });

  it('is what the verifier is given', async () => {
    await verify(lines, lead, ev, docs, new Set(), 'task_test');
    expect(model.asked).toHaveLength(1);
    expect(model.asked[0]!.maxTokens).toBeGreaterThanOrEqual(2048);
    expect(model.asked[0]!.maxTokens).toBeLessThan(VERIFY_REPLY_MAX);
  });
});

describe('the numbers a passage grounds', () => {
  it('include those of the heading it is shown under', () => {
    // An addendum's number and date stand in its heading, not in its text.
    const addendum = { label: '부칙 <제117호 2026.11.2.>', text: '이 규정은 2027년 11월 2일부터 시행한다.' };
    expect(ungroundedNumbers('| 제117호 | 2026.11.2. | 2027년 11월 2일 |', [addendum.text])).not.toEqual([]);
    expect(ungroundedNumbers('| 제117호 | 2026.11.2. | 2027년 11월 2일 |', [numberSource(addendum)])).toEqual([]);
  });

  it('are found when a line writes a date with dots and no spaces, as its source does', () => {
    expect(ungroundedNumbers('2026.11.2. 제정되었다.', ['2026.11.2. 제정'])).toEqual([]);
    expect(ungroundedNumbers('2026.11.2. 제정되었다.', ['2026. 11. 2. 제정'])).toEqual([]);
    expect(ungroundedNumbers('2026.11.3. 제정되었다.', ['2026.11.2. 제정'])).toEqual(['3']);
    // A numbered list item is not a date.
    expect(ungroundedNumbers('12. 3일 이내에 보고한다.', ['3일 이내에 보고한다.'])).toEqual([]);
  });

  it('do not include what the system added to a heading, or a picture’s label', () => {
    // "(2/3)" numbers the pieces of a long clause; it says nothing about the clause.
    expect(
      ungroundedNumbers('보존기간은 3년이다.', [
        numberSource({ label: '제33조(보존기간) (2/3)', text: '보존기간은 10년이다.' }),
      ]),
    ).toEqual(['3']);
    const picture = { label: '제5조의 그림 4', text: '[그림] 조직도\n책임관 아래 보조관 2명' };
    expect(numberSource(picture)).toBe(picture.text);
  });
});

describe('a citation nothing was quoted from', () => {
  const dock = '도크는 베이 여섯 개로 이루어진다.';
  const power = '충전 전력은 베이당 350W이다.';
  const two = [
    {
      id: 'seg_a',
      document_id: 'doc_m',
      label: '1. 개요',
      path: [],
      text: dock,
      shown: dock,
      tokens: 10,
      role: 'current' as const,
    },
    {
      id: 'seg_b',
      document_id: 'doc_m',
      label: '2. 전원',
      path: [],
      text: power,
      shown: power,
      tokens: 10,
      role: 'current' as const,
    },
  ];
  const manual = new Map([
    [
      'doc_m',
      {
        id: 'doc_m',
        title: '도크 설명서',
        audience_id: 'aud_all',
        level: 0,
        rule_no: null,
        issuer: null,
        issued: null,
        revision_kind: null,
      },
    ],
  ]);
  const quotingFirst = (shown: number[]) => ({
    lines: shown.map((line) => ({
      line,
      verdict: 'ok',
      kind: 'fact',
      quotes: [{ s: 1, quote: '베이 여섯 개로 이루어진다' }],
    })),
  });

  it('stays when it alone holds a figure of the line, which code found there', async () => {
    model.answer = quotingFirst;
    const v = await verify(
      ['- 도크는 베이 여섯 개이고, 충전 전력은 베이당 350W이다.[@seg_a][@seg_b]'],
      '',
      two,
      manual,
      new Set(),
      'task_test',
      false,
    );
    expect(v.lines[0]).toBe('- 도크는 베이 여섯 개이고, 충전 전력은 베이당 350W이다.[@seg_a][@seg_b]');
    expect(v.stats.cites_unquoted).toBe(0);
  });

  it('stays when it alone holds a sentence of the line', async () => {
    model.answer = quotingFirst;
    const said = two[1]!.text.split('\n')[0]!.slice(0, 80);
    const v = await verify(
      [`도크는 베이 여섯 개로 이루어진다. ${said}[@seg_a][@seg_b]`],
      '',
      two,
      manual,
      new Set(),
      'task_test',
      false,
    );
    expect(v.lines[0]).toContain('[@seg_a][@seg_b]');
  });

  it('is taken off when it holds nothing of the line', async () => {
    model.answer = quotingFirst;
    const v = await verify(
      ['- 도크는 베이 여섯 개로 이루어진다.[@seg_a][@seg_b]'],
      '',
      two,
      manual,
      new Set(),
      'task_test',
      false,
    );
    expect(v.lines[0]).toBe('- 도크는 베이 여섯 개로 이루어진다.[@seg_a]');
    expect(v.stats.cites_unquoted).toBe(1);
  });
});

describe('what the verifier is shown of a line', () => {
  it('is where it stands on its page, said again only where that changes', async () => {
    model.asked = [];
    model.answer = ok;
    const page = [
      '## 당직비',
      '',
      '평일에 서는 경우[@seg_a]',
      '',
      '| 시간 | 금액 |',
      '|---|---|',
      '| 저녁까지 서는 당직 | 만원 [@seg_a] |',
      '| 밤새 서는 당직 | 이만원 [@seg_a] |',
    ];
    await verify(page, '', ev, docs, new Set(), 'tsk_1', false);
    expect(model.asked[0]!.page.split('\n').slice(1)).toEqual([
      '[자리: 당직비]',
      'L1: 평일에 서는 경우[S1]',
      '[자리: 당직비 > 평일에 서는 경우 / 열: 시간 | 금액]',
      'L2: | 저녁까지 서는 당직 | 만원 [S1] |',
      'L3: | 밤새 서는 당직 | 이만원 [S1] |',
    ]);
    // Lines that are not the whole of a page are given where they stand.
    await verify([page[6]!], '', ev, docs, new Set(), 'tsk_1', false, [{ under: ['당직비', '휴일'], columns: [] }]);
    expect(model.asked[1]!.page.split('\n')[1]).toBe('[자리: 당직비 > 휴일]');
  });
});

describe('a line in its passage’s own words', () => {
  const own = `- ${clause}[@seg_a]`;
  const said = async (verdict: Record<string, unknown>) => {
    model.answer = (shown) => ({ lines: shown.map((line) => ({ line, kind: 'fact', ...verdict })) });
    return (await verify([own], '', ev as never, docs as never, new Set(), 'tsk_v', false)).lines[0];
  };

  it('stays where the verifier finds it in no passage, or quotes what is not there', async () => {
    expect(await said({ verdict: 'drop', problem: 'not_stated', quotes: [] })).toBe(own);
    expect(await said({ verdict: 'ok', quotes: [{ s: 1, quote: '총무과장이 임명하기로 한다' }] })).toBe(own);
  });

  it('goes where something else is wrong with it', async () => {
    expect(await said({ verdict: 'drop', problem: 'time', quotes: [] })).toBeNull();
  });
});
