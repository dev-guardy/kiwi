/** Headings that ask, held to what stands under them (social/asked-headings.ts), with the model replaced by a stub. Invented lines. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({
  beside: [] as string[],
  heads: [] as string[],
  asked: [] as string[],
  down: false,
}));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push(o.user);
    if (model.down) throw new Error('no answer');
    if (o.user.includes('[글의 제목]')) return schema.parse({ heading: model.heads.shift() ?? '' });
    return schema.parse({ is: model.beside.some((h) => o.user.includes(h)) ? 'beside' : 'answers' });
  }),
}));
const { askedIn, headingsAnswered } = await import('../src/social/asked-headings.ts');

const post = [
  '거치대는 미리 신청한다.[@seg_a]',
  '',
  '## 언제 신청하나요?',
  '',
  '하루 전에 신청한다.[@seg_a]',
  '',
  '## 하루에 얼마인가요?',
  '',
  '열쇠는 밤 열 시에 돌려준다.[@seg_b]',
  '',
  '## 반납',
  '',
  '관리실에 낸다.[@seg_b]',
].join('\n');
const held = (questions: boolean, text = post) => headingsAnswered(text, { title: '거치대', questions, taskId: 't' });
const heads = (text: string) => text.split('\n').filter((l) => l.startsWith('#'));

beforeEach(() => Object.assign(model, { beside: ['얼마인가요'], heads: [], asked: [], down: false }));

describe('a heading that asks', () => {
  it('is found where something stands under it', () => {
    const parts = '앞말\n## 언제 하나요?\n하루 전.\n## 얼마인가요?\n\n## 반납\n밤 열 시.'.split(/\n(?=##)/);
    expect(askedIn(parts).map((a) => [a.at, a.heading])).toEqual([[1, '언제 하나요?']]);
  });

  it('gives way to what its section tells where that does not answer it', async () => {
    model.heads = ['열쇠를 돌려주는 때'];
    const out = await held(false);
    expect(heads(out)).toEqual(['## 언제 신청하나요?', '## 열쇠를 돌려주는 때', '## 반납']);
    expect(out.replace('열쇠를 돌려주는 때', '하루에 얼마인가요?')).toBe(post);
  });

  it('becomes another question in a post of questions, one the section answers', async () => {
    model.beside.push('어디서 받나요');
    model.heads = ['열쇠를 돌려주는 때', '열쇠는 어디서 받나요?', '이것은 언제 하나요?', '열쇠는 언제 돌려주나요?'];
    expect(heads(await held(true))[1]).toBe('## 하루에 얼마인가요?');
    model.heads = ['열쇠는 어디서 받나요?', '열쇠는 언제 돌려주나요?'];
    expect(heads(await held(true))[1]).toBe('## 열쇠는 언제 돌려주나요?');
  });

  it('stays where no other is found, where a picture may be the answer, and where the model does not answer', async () => {
    model.heads = ['반납', '하루에 얼마인가요?', ''];
    expect(await held(false)).toBe(post);
    const shown = post.replace('열쇠는 밤 열 시에 돌려준다.[@seg_b]', '{{원문:seg_c}}');
    model.heads = ['열쇠를 돌려주는 때'];
    expect(await held(false, shown)).toBe(shown);
    model.down = true;
    expect(await held(false)).toBe(post);
  });
});
