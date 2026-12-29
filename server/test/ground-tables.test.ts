/**
 * What an agent wrote in a table, held to the evidence (social/ground.ts): the rows of a table that is cited once, in the
 * sentence that brings it in, were taken out one by one for want of a citation of their own, and the post published with
 * the head over nothing. The verifier here takes out every line it is shown.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({ verdict: 'drop', shown: [] as string[] }));

vi.mock('../src/db.ts', () => ({ sql: vi.fn(async () => []) }));
vi.mock('../src/llm/client.ts', async (original) => {
  const real = await original<typeof import('../src/llm/client.ts')>();
  return {
    ...real,
    chat: vi.fn(async (o: { user: string }) => {
      const page = o.user.slice(o.user.lastIndexOf('[글]\n'));
      model.shown = [...page.matchAll(/^L\d+: (.*)$/gm)].map((m) => m[1]!);
      return {
        text: JSON.stringify({
          lines: model.shown.map((_, k) => ({ line: k + 1, verdict: model.verdict, quotes: [], why: '근거 없음' })),
        }),
        truncated: false,
        completionTokens: 1,
      };
    }),
  };
});

const { ground } = await import('../src/social/ground.ts');

const passage = (id: string, text: string) => ({
  id,
  document_id: 'doc_a',
  label: text.split('\n')[0]!.slice(0, 20),
  path: [],
  text,
  shown: text,
  tokens: 40,
  role: 'current' as const,
});
const ev = [
  passage(
    'seg_g',
    '제12조(대출 기간의 연장) 회원의 대출 기간은 다음 각 호와 같이 연장할 수 있다.\n1. 정회원 : 14일\n2. 준회원 및 학생 : 7일\n3. 단체 : 1개월',
  ),
  passage('seg_p', '제3조(여는 때) 도서관은 아침 아홉 시에 연다.'),
];
const shown = {
  ev,
  docs: new Map([['doc_a', { id: 'doc_a', title: '별빛도서관 이용 규칙', issued: null, rule_no: null }]]),
} as never;
const written = (rows: string[]) =>
  ['## 얼마나 늘어나나', '', '회원마다 다르다[S1].', '', '| 회원 | 2026년 연장 기간 |', '|---|---|', ...rows].join(
    '\n',
  );

describe('a table in a post', () => {
  beforeEach(() => {
    model.verdict = 'drop';
  });

  it('keeps the rows that are lines of its passage, cited to it, whatever the verifier says of them', async () => {
    const g = await ground(written(['| 정회원 | 14일 |', '| 준회원 및 학생 | 7일 |', '| 단체 | 1개월 |']), shown, {
      pages: [],
      taskId: 't',
      post: true,
    });
    expect(g.text).toContain(
      '| 회원 | 2026년 연장 기간 |\n|---|---|\n| 정회원 | 14일 [@seg_g] |\n| 준회원 및 학생 | 7일 [@seg_g] |\n| 단체 | 1개월 [@seg_g] |',
    );
    expect(g.cited).toEqual(['seg_g']);
    // The head is no statement to be checked.
    expect(model.shown.some((l) => l.includes('2026년'))).toBe(false);
  });

  it('is never left as a head over nothing: its rows come from the passage, or it goes', async () => {
    // Rows that misstate the passage go, and those the passage has take their place.
    const wrong = await ground(
      `늘어나는 기간은 회원마다 다음과 같다[S1].\n\n| 회원 | 연장 기간 |\n|---|---|\n| 정회원 | 40일 |\n| 단체 | 2년 |`,
      shown,
      { pages: [], taskId: 't', post: true },
    );
    expect(wrong.text).not.toContain('40일');
    expect(wrong.text).not.toMatch(/\|---\|---\|\s*$/);
    const nowhere = await ground(
      `## 비교\n\n| 구분 | 본관 | 별관 |\n|---|---|---|\n| 여는 때 | 아홉 시 | 열 시 |\n\n## 끝\n\n즐겁게 읽는다.`,
      shown,
      { pages: [], taskId: 't', post: true },
    );
    expect(nowhere.text).toBe('## 끝\n\n즐겁게 읽는다.');
  });
});
