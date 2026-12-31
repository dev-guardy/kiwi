import { beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({ is: (_: string): string => 'about', asked: [] as string[] }));
vi.mock('../src/llm/client.ts', () => ({
  chatJson: vi.fn(async (o: { user: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push(o.user);
    return schema.parse({ is: model.is(o.user) });
  }),
}));

const { takenApart, withRelated } = await import('../src/compile/write/related.ts');

const TEXT: Record<string, string> = {
  seg_a: '거치대는 역 앞에 둔다.',
  seg_b: '거치대 옆의 화단은 구청이 가꾼다.',
  seg_c: '차례\n1. 거치대\n2. 화단',
};
const o = {
  title: '거치대',
  taskId: 'tsk_1',
  passage: (id: string) => (TEXT[id] ? { name: `자료 ${id}`, text: TEXT[id] } : undefined),
};
const line = (id: string) => `- 자료 ${id}[@${id}]`;
const page = '## 뜻\n\n거치대는 자전거를 세워 두는 틀이다[@seg_z].';
const listing = (...ids: string[]) => `${page}\n\n## 관련 원문\n\n${ids.map(line).join('\n')}`;

describe('the related sources of a page', () => {
  beforeEach(() => {
    model.asked = [];
    model.is = (user) => (user.includes('차례') ? 'name' : user.includes('화단') ? 'touches' : 'about');
  });

  it('are those that tell of its subject', async () => {
    expect(await withRelated(page, ['seg_a', 'seg_b', 'seg_c'].map(line), o)).toBe(listing('seg_a'));
    expect(await withRelated(page, [line('seg_c')], o)).toBe(page);
    expect(await withRelated(page, [], o)).toBe(page);
  });

  it('stand in one list, the ones the page had looked at with the new ones', async () => {
    const twice = `${listing('seg_b', 'seg_a')}\n\n## 관련 원문\n\n${line('seg_a')}`;
    expect(await withRelated(twice, [line('seg_a')], o)).toBe(listing('seg_a'));
    // Once for what falls out at the first answer, twice for what stays.
    expect(model.asked).toHaveLength(3);
  });

  it('stay where a person wrote the line, the model does not answer, or the passage is not at hand', async () => {
    expect(await withRelated(listing('seg_b'), [], { ...o, theirs: () => true })).toBe(listing('seg_b'));
    expect(await withRelated(listing('seg_y'), [], o)).toBe(listing('seg_y'));
    model.is = () => {
      throw new Error('no answer');
    };
    expect(await withRelated(listing('seg_b'), [], o)).toBe(listing('seg_b'));
  });

  it('leave what else stands under the heading, and the sections after it, where they are', () => {
    const body = `${page}\n\n## 관련 원문\n\n{{원문:seg_a}}\n${line('seg_b')}\n\n## 끝\n\n끝이다[@seg_a].`;
    expect(takenApart(body)).toEqual({
      body: `${page}\n\n## 끝\n\n끝이다[@seg_a].`,
      listed: [line('seg_b')],
      rest: ['{{원문:seg_a}}'],
    });
  });
});
