/** The sections a post does without, and an opening that does not ask. Invented subjects. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** What the model says of a section, by words it has; "answers" or "more" where nothing is told here. */
const model = vi.hoisted(() => ({
  beside: [] as string[],
  again: [] as string[],
  unsure: '',
  opening: '',
  asked: [] as string[],
  down: false,
}));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { user: string; temperature: number }, schema: { parse: (x: unknown) => unknown }) => {
    if (model.down) throw new Error('no answer');
    model.asked.push(o.user);
    if (o.user.includes('[첫 문단]')) return schema.parse({ opening: model.opening });
    const section = o.user.split('[절]\n')[1]!;
    if (o.temperature && model.unsure && section.includes(model.unsure)) return schema.parse({ is: 'part' });
    const [kinds, is, other] = o.user.startsWith('[제목]')
      ? [model.beside, 'other', 'part']
      : [model.again, 'again', 'more'];
    return schema.parse({ is: kinds.some((w) => section.includes(w)) ? is : other });
  }),
}));
const { takesUpTitle, withoutIdleSections } = await import('../src/social/idle-sections.ts');
const { saidStraight } = await import('../src/social/mend.ts');

const o = { title: '역에 자전거를 둘 곳이 없다면', dek: '', taskId: 't' };
const section = (head: string, text: string) => `## ${head}\n\n${text}`;
const opening = '거치대가 없는 역에서는 역무실이 자전거를 맡아 줘요.[@seg_a]';
const parts = [
  section('어디에 맡기나', '역무실에 맡겨요.[@seg_a]'),
  section('언제까지 찾나', '30일 안에 찾아가요.[@seg_b]'),
  section('헬멧 빌리기', '헬멧은 대여소에서 내줘요.[@seg_c]'),
  section('맡길 때 알아 둘 점', '역무실에서 맡아 준다는 점이 중요해요.'),
];
const post = [opening, ...parts].join('\n\n');

beforeEach(() => Object.assign(model, { beside: [], again: [], unsure: '', opening: '', asked: [], down: false }));

describe('a section of a post', () => {
  it('goes when it is beside the title, or tells again what stands over it', async () => {
    Object.assign(model, { beside: ['헬멧'], again: ['중요해요'] });
    expect(await withoutIdleSections(post, o)).toBe([opening, parts[0], parts[1]].join('\n\n'));
    // Read without its marks, and the second time with what stands over it.
    expect(model.asked.join('\n')).not.toContain('[@seg');
    expect(model.asked.at(-1)).toContain('[앞부분]\n역에 자전거를 둘 곳이 없다면\n\n거치대가 없는 역에서는');
  });

  it('stays when its heading takes up two words of the title, whatever the model says it is about', async () => {
    model.beside = ['헬멧', '보관함'];
    const title = '헬멧 잃어버리기 전에, 대여소는 누가 지키나요?';
    const lost = [
      opening,
      parts[0],
      section('헬멧을 잃어버리면 누구에게 알리나요?', '헬멧은 대여소에 알려요.[@seg_c]'),
      parts[1],
    ].join('\n\n');
    expect(await withoutIdleSections(lost, { ...o, title })).toBe(lost);
    expect(takesUpTitle(title, '## 헬멧 보관함은 어디에 있나요?')).toBe(false);
    // The ending of a question is no word of the title.
    expect(takesUpTitle('휴가를 나눠 쓸 수 있나요?', '## 휴가를 미룰 때 알아 둘 게 있나요?')).toBe(false);
    expect(takesUpTitle('Before you lose a helmet: who keeps the depot?', '## Reporting a lost helmet')).toBe(false);
    expect(
      takesUpTitle('Before you lose a helmet: who keeps the depot?', '## If a helmet is missing from the depot'),
    ).toBe(true);
  });

  it('stays when the model takes it back, does not answer, or holds a picture nothing else shows', async () => {
    Object.assign(model, { beside: ['헬멧'], unsure: '헬멧' });
    expect(await withoutIdleSections(post, o)).toBe(post);
    Object.assign(model, { beside: ['헬멧'], unsure: '', down: true });
    expect(await withoutIdleSections(post, o)).toBe(post);
    Object.assign(model, { beside: [], again: ['중요해요'], down: false });
    const shown = post.replace('중요해요.', '중요해요.\n\n{{원문:seg_f}}');
    expect(await withoutIdleSections(shown, o)).toBe(shown);
  });

  it('keeps one that rests on its sources, whatever it is about', async () => {
    model.beside = ['헬멧'];
    const founded = '## 헬멧\n\n헬멧을 빌려줘요[@seg_a]. 하루 동안 써요[@seg_b]. 역무실에 돌려줘요[@seg_c].';
    const whole = [opening, parts[0], parts[1], founded].join('\n\n');
    expect(await withoutIdleSections(whole, o)).toBe(whole);
  });

  it('takes out one whose answer the checks took, and asks nobody', async () => {
    const asks = '## 비가 오면?\n\n비 오는 날도 있잖아요? 그땐 어떻게 할까요?';
    model.asked = [];
    expect(await withoutIdleSections([opening, parts[0], parts[1], asks].join('\n\n'), o)).toBe(
      [opening, parts[0], parts[1]].join('\n\n'),
    );
    expect(model.asked).toHaveLength(0);
  });

  it('never leaves a post with fewer than two', async () => {
    model.beside = ['역무실', '30일', '헬멧'];
    expect(await withoutIdleSections(post, o)).toBe([opening, parts[0], parts[1]].join('\n\n'));
    const two = [opening, parts[0], parts[1]].join('\n\n');
    model.asked = [];
    expect(await withoutIdleSections(two, o)).toBe(two);
    expect(model.asked).toHaveLength(0);
  });
});

describe('the opening of a post', () => {
  const asks = '역에 거치대가 없다는 사실, 알고 계셨나요? 그런 역에서는 역무실이 맡아 줘요.[@seg_a]';
  const tells = '거치대가 없는 역이 있어요. 그런 역에서는 역무실이 맡아 줘요.';

  it('tells what it asked, with the same citations', async () => {
    model.opening = `${tells}[1]`;
    expect(await saidStraight(`${asks}\n\n${parts[0]}`, { ...o, asks: true })).toBe(`${tells}[@seg_a]\n\n${parts[0]}`);
    model.opening = tells;
    expect(await saidStraight(asks, { ...o, asks: true })).toBe(asks);
    model.opening = '거치대가 없으면 어디에 둘까요? 역무실이 맡아 줘요.[1]';
    expect(await saidStraight(asks, { ...o, asks: true })).toBe(asks);
  });

  it('tells only as far as it asked, and leaves what comes after as it stands', async () => {
    model.asked = [];
    model.opening = `${tells}[1]`;
    const rest = '열쇠는 밤 열 시에 돌려받아요.[@seg_b] 주말에도 같아요.[@seg_c]';
    expect(await saidStraight(`${asks} ${rest}`, { ...o, asks: true })).toBe(`${tells}[@seg_a] ${rest}`);
    expect(model.asked[0]).not.toContain('밤 열 시');
  });

  it('is not told as something the writer went through', async () => {
    const met = '역에 내려서 자전거를 둘 곳이 없었던 적 있나요? 역무실이 맡아 줘요.[@seg_a]';
    model.opening = '역에 내려서 자전거를 둘 곳이 없었던 적이 있어요. 역무실이 맡아 줘요.[1]';
    expect(await saidStraight(met, { ...o, asks: true })).toBe(met);
    model.opening = '역에 내리면 자전거를 둘 곳이 없을 때가 있어요. 역무실이 맡아 줘요.[1]';
    expect(await saidStraight(met, { ...o, asks: true })).toBe(
      '역에 내리면 자전거를 둘 곳이 없을 때가 있어요. 역무실이 맡아 줘요.[@seg_a]',
    );
  });

  it('may ask one question of its own where that is its way of setting out', async () => {
    const own = '거치대가 없으면 자전거를 어디에 둘까요? 역무실이 맡아 줘요.[@seg_a]';
    model.opening = `${tells}[1]`;
    expect(await saidStraight(own, { ...o, asks: true })).toBe(own);
    expect(await saidStraight(own, { ...o, asks: false })).toBe(`${tells}[@seg_a]`);
  });
});
