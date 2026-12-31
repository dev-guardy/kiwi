/** What an answer says to the question held to its passages (social/settled.ts). Invented lines. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocInfo, Ev } from '../src/compile/write/types.ts';

const model = vi.hoisted(() => ({ asked: [] as string[], says: [] as unknown[] }));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push(o.user);
    const next = model.says.shift();
    if (next === undefined) throw new Error('no answer');
    return schema.parse(next);
  }),
}));
const { asFarAsSourcesGo, settled } = await import('../src/social/settled.ts');

const passage = (id: string, text: string): Ev =>
  ({ id, document_id: 'doc_a', kind: 'text', label: '1', text, shown: text, path: [], page_start: 1 }) as never;
const shown = {
  ev: [
    passage('seg_a', '온실 물주기 장치가 6번 화단에서 샌다. 누리가 밸브를 주문한다.'),
    passage('seg_b', '온실 예산은 640만 원이다. 부품값은 예산에서 낸다.'),
  ],
  docs: new Map([['doc_a', { id: 'doc_a', title: '온실 모임 회의록' } as unknown as DocInfo]]),
};
const question = '새는 밸브 값은 누가 내나요?';
const ask = (text: string) => settled(question, text, shown, 'tsk_1');

beforeEach(() => Object.assign(model, { asked: [], says: [] }));

describe('what an answer says to the question', () => {
  it('stands as the model finds it, read with the passages it cites', async () => {
    model.says = [{ words: '부품값은 예산에서 낸다.', is: 'told' }];
    expect(await ask('부품값이라 예산에서 내요.[@seg_b]')).toBe('told');
    expect(model.asked).toHaveLength(1);
    expect(model.asked[0]).toContain('부품값은 예산에서 낸다.');
    expect(model.asked[0]).not.toContain('6번 화단');
    // The answer is read as its reader reads it.
    expect(model.asked[0]).not.toContain('[@seg_b]');
  });

  it('is asked about again with every passage where it guesses at what it cites', async () => {
    model.says = [
      { words: '', is: 'guess' },
      { words: '부품값은 예산에서 낸다.', is: 'told' },
    ];
    expect(await ask('누리가 주문하니 예산에서 내요.[@seg_a]')).toBe('told');
    expect(model.asked[1]).toContain('부품값은 예산에서 낸다.');
    model.says = [{ is: 'guess' }, { is: 'guess' }];
    expect(await ask('누리가 주문하니 누리가 내요.[@seg_a]')).toBe('guess');
  });

  it('is a guess where it is called told and no words tell it', async () => {
    model.says = [
      { words: ' ', is: 'told' },
      { words: null, is: 'follows' },
    ];
    expect(await ask('학교가 내요.[@seg_a]')).toBe('guess');
  });

  it('may say that no source tells', async () => {
    model.says = [{ words: '', is: 'unsaid' }];
    expect(await ask('회의록에는 누가 내는지 적혀 있지 않아요.[@seg_a]')).toBe('unsaid');
    expect(model.asked).toHaveLength(1);
  });

  it('is left alone where the question fails', async () => {
    expect(await ask('예산에서 내요.[@seg_a]')).toBeUndefined();
    expect(await settled(question, '예산에서 내요.', { ev: [], docs: new Map() }, 'tsk_1')).toBeUndefined();
  });
});

describe('an answer said again as far as the sources go', () => {
  it('is written from the passages by number', async () => {
    model.says = [{ answer: ' 누리가 밸브를 주문한다[S1]. 누가 내는지는 적혀 있지 않다. ' }];
    const said = await asFarAsSourcesGo(question, '누리가 내요.[@seg_a]', shown, { voice: 'warm', taskId: 'tsk_1' });
    expect(said).toBe('누리가 밸브를 주문한다[S1]. 누가 내는지는 적혀 있지 않다.');
    expect(model.asked[0]).toContain('누리가 내요.[S1]');
  });
});
