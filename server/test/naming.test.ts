/** What a post is called once it is written (social/naming.ts), with the model replaced by a stub. Invented lines. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({
  names: [] as Array<{ title: string; dek: string }>,
  held: [] as string[],
  asked: [] as string[],
  down: false,
}));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { user: string; system: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push(o.user);
    if (model.down) throw new Error('no answer');
    if (o.user.includes('[줄]')) return schema.parse({ is: model.held.shift() ?? 'told' });
    return schema.parse(model.names.shift() ?? { title: '', dek: '' });
  }),
}));
const { namedFrom, saidBy, tellsMore, wayOf, wellNamed } = await import('../src/social/naming.ts');

const body = '## 신청\n\n자전거 거치대는 하루 전에 신청한다.[@seg_a]\n\n## 반납\n\n열쇠는 밤 열 시에 돌려준다.[@seg_b]';
/** Names a post may be planned under, one for each way they are dealt. */
const planned = (way: string) => {
  for (let i = 0; ; i++) if (wayOf(`거치대, 써도 될까? ${i}`) === way) return `거치대, 써도 될까? ${i}`;
};
const name = (way: string, deks = ['거치대는 미리 신청해요.'], free = () => true) =>
  namedFrom(body, { title: planned(way), deks }, { taskId: 't', free });

beforeEach(() => Object.assign(model, { names: [], held: [], asked: [], down: false }));

describe('a name', () => {
  it('is of the way it is asked for in, and in one piece', () => {
    expect(wellNamed('거치대는 하루 전에 신청한다', 'tells', true)).toBe(true);
    expect(wellNamed('거치대 신청 기한', 'tells', true)).toBe(false);
    expect(wellNamed('거치대를 하루 전에 신청하는 순서', 'thing', true)).toBe(true);
    expect(wellNamed('거치대를 신청할 때', 'thing', true)).toBe(false);
    expect(wellNamed('거치대는 언제 신청하나요?', 'asks', true)).toBe(true);
    expect(wellNamed('거치대는 언제 신청하나요?', 'thing', true)).toBe(false);
    // A word set before its question, a headline with its explanation, and nouns strung together.
    expect(wellNamed('거치대, 언제 신청하나요?', 'asks', true)).toBe(false);
    expect(wellNamed('거치대 신청: 하루 전에 한다', 'tells', true)).toBe(false);
    expect(wellNamed('자전거거치대사용신청기한과절차', 'thing', true)).toBe(false);
    // What names the post in place of what it tells.
    expect(wellNamed('거치대를 신청하는 순서를 설명하는 글', 'thing', true)).toBe(false);
    expect(wellNamed('거치대 신청 안내', 'thing', true)).toBe(false);
    expect(wellNamed('The rack closes at 10:30 on Sundays', 'tells', false)).toBe(true);
    expect(wellNamed('Bike racks: a guide', 'thing', false)).toBe(false);
  });

  it('has a line under it that tells something more', () => {
    expect(tellsMore('거치대는 하루 전에 신청한다', '열쇠는 밤 열 시까지 돌려준다.')).toBe(true);
    expect(tellsMore('거치대, 언제 신청하나요?', '거치대, 언제 신청하나요?')).toBe(false);
    expect(tellsMore('거치대는 하루 전에 신청한다', '신청부터 반납까지 단계별로 안내')).toBe(false);
    expect(tellsMore('거치대는 하루 전에 신청한다', '')).toBe(false);
  });

  it('is dealt by the name a post was planned under, each way some of the time', () => {
    const dealt = Array.from({ length: 300 }, (_, i) => wayOf(`post ${i}`));
    expect(wayOf('post 7')).toBe(dealt[7]);
    for (const way of ['tells', 'thing', 'asks']) {
      const share = dealt.filter((w) => w === way).length / dealt.length;
      expect(share).toBeGreaterThan(0.08);
      expect(share).toBeLessThan(0.7);
    }
  });
});

describe('a written post', () => {
  it('is named from its text, not from the name it was planned under', async () => {
    model.names = [{ title: '거치대는 하루 전에 신청한다.', dek: '열쇠는 밤 열 시까지 돌려준다.' }];
    expect(await name('tells')).toEqual({ title: '거치대는 하루 전에 신청한다', dek: '열쇠는 밤 열 시까지 돌려준다.' });
    expect(model.asked[0]).toContain('하루 전에 신청한다');
    expect(model.asked[0]).not.toContain('써도 될까');
    expect(model.asked[0]).not.toContain('@seg');
  });

  it('is asked for another name where the first is taken, of another way or not in the text', async () => {
    model.names = [
      { title: '거치대는 언제 신청하나요?', dek: '하루 전.' },
      { title: '거치대는 하루 전에 신청한다', dek: '벌금은 만 원이다.' },
      { title: '열쇠는 밤 열 시에 돌려준다', dek: '거치대는 하루 전에 신청한다.' },
    ];
    model.held = ['adds', 'adds'];
    expect((await name('tells')).title).toBe('열쇠는 밤 열 시에 돌려준다');
  });

  it('has a line under it that says something, not what the post does', async () => {
    model.names = [
      { title: '거치대는 하루 전에 신청한다', dek: '신청 방법과 반납 시간을 한눈에 정리했다.' },
      { title: '거치대는 하루 전에 신청한다', dek: '열쇠는 밤 열 시까지 돌려준다.' },
    ];
    expect((await name('tells')).dek).toBe('열쇠는 밤 열 시까지 돌려준다.');
  });

  it('keeps its planned name where none holds, over a line the text says', async () => {
    model.held = ['adds', 'adds', 'told'];
    expect(await name('tells', ['거치대는 하루에 만 원이에요.', '거치대는 미리 신청해요.'])).toEqual({
      title: planned('tells'),
      dek: '거치대는 미리 신청해요.',
    });
    model.held = ['adds', 'adds'];
    expect((await name('tells', ['거치대는 하루에 만 원이에요.'])).dek).toBe('');
    model.names = [{ title: '거치대는 하루 전에 신청한다', dek: '열쇠는 밤 열 시까지다.' }];
    expect((await name('tells', [], () => false)).title).toBe(planned('tells'));
  });

  it('is called by a question only where the post answers it', async () => {
    model.names = [
      { title: '거치대는 하루에 얼마인가요?', dek: '하루 전에 신청한다.' },
      { title: '거치대는 언제 신청하나요?', dek: '열쇠는 밤 열 시까지 돌려준다.' },
    ];
    const put: string[] = [];
    const answered = async (question: string) => put.push(question) > 1;
    const named = await namedFrom(
      body,
      { title: planned('asks'), deks: [] },
      { taskId: 't', free: () => true, answered },
    );
    expect(named.title).toBe('거치대는 언제 신청하나요?');
    expect(put).toEqual(['거치대는 하루에 얼마인가요?', '거치대는 언제 신청하나요?']);
  });

  it('keeps what it has where the model does not answer', async () => {
    model.down = true;
    expect(await name('asks')).toEqual({ title: planned('asks'), dek: '거치대는 미리 신청해요.' });
  });

  it('is held not to say a line only where the model says so twice', async () => {
    model.held = ['adds', 'told'];
    expect(await saidBy(body, '거치대는 미리 신청한다.', 't')).toBe(true);
    model.held = ['adds', 'adds'];
    expect(await saidBy(body, '거치대는 하루에 만 원이다.', 't')).toBe(false);
  });
});
