/** The source a short answer rests on, named where the model names none (api/rests-on.ts, api/answer.ts). */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { type ModelServer, modelServer } from './helpers/model-server.ts';

vi.mock('../src/db.ts', () => ({ sql: () => Promise.resolve([]), withLock: vi.fn() }));

let reply = '';
const server: ModelServer = await modelServer({ reply: () => ({ text: reply }) });
Object.assign(process.env, { LLM_BASE_URL: `${server.url}/v1`, LLM_MODEL: 'small', CONTENT_LANG: 'ko' });
const { writeAnswer } = await import('../src/api/answer.ts');
const { restsOn } = await import('../src/api/rests-on.ts');
afterAll(() => server.close());

const PASSAGES = [
  '[1] 별빛도서관 규칙\n책은 한 번에 5권까지 빌린다. 빌린 책은 14일 안에 돌려준다.',
  '[2] 별빛도서관 문의 대장\n2025-03-02 서누리: 좌석 예약\n2025-04-09 도윤슬: 좌석 예약',
];

describe('the source of an answer that names none', () => {
  it('is the passage that has what it says', () => {
    expect(restsOn('책은 한 번에 5권까지 빌린다.', PASSAGES, [])).toBe('[1]');
    expect(restsOn('책은 한 번에 7권까지 빌린다.', PASSAGES, [])).toBe('');
    expect(restsOn('수영장은 여름에만 연다.', PASSAGES, [])).toBe('');
  });

  it('is what was counted, for a count no passage has', () => {
    expect(restsOn('좌석 예약에 관한 문의는 모두 9건으로 가장 많다.', PASSAGES, [2])).toBe('[2]');
  });

  it('is left alone where the answer has its own, or is long', () => {
    expect(restsOn('책은 한 번에 5권까지 빌린다[1].', PASSAGES, [2])).toBe('');
    expect(restsOn('책은 한 번에 5권까지 빌린다. '.repeat(40), PASSAGES, [2])).toBe('');
  });

  const written = async (text: string, counted: number[]) => {
    reply = text;
    let shown = '';
    await writeAnswer(
      {
        passages: PASSAGES,
        notes: ['문의는 모두 9건이다.'],
        question: '문의가 몇 건이야?',
        today: '2026-12-29',
        counted,
      },
      (t) => (shown += t),
      () => (shown = ''),
    );
    return shown;
  };
  it('stands where the model named the part of the prompt the count was in', async () => {
    expect(await written('문의는 모두 9건이다 [알림][자료].', [1, 2])).toBe('문의는 모두 9건이다[1][2].');
    expect(await written('문의는 모두 9건이다 [알림].', [])).toBe('문의는 모두 9건이다.');
  });
  it('is set at the end otherwise, and not where nothing is said to be found', async () => {
    expect(await written('문의는 모두 9건이다.', [2])).toBe('문의는 모두 9건이다.[2]');
    expect(await written('찾은 자료에는 수영장 문의가 없다.', [2])).not.toContain('[');
  });
});
