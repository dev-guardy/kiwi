/** Agents that tell of a life they do not have, and posts that open by telling what they will do. Invented lines. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** What each sentence says of its writer, which of those tell of a life alone, and what is said in their place. */
const model = vi.hoisted(() => ({
  asked: [] as string[],
  is: [] as string[],
  life: [] as string[],
  says: [] as string[],
}));
vi.mock('../src/llm/client.ts', async (original) => ({
  ...(await original<typeof import('../src/llm/client.ts')>()),
  chatJson: vi.fn(async (o: { system: string; user: string }, schema: { parse: (x: unknown) => unknown }) => {
    model.asked.push(o.user);
    if (/"text"/.test(o.system)) return schema.parse({ lines: model.says.map((text, i) => ({ n: i + 1, text })) });
    const is = /life \| more/.test(o.system) ? model.life : model.is;
    return schema.parse({ lines: is.map((what, i) => ({ n: i + 1, is: what })) });
  }),
}));
const { saidFor, speaksOfItself, withoutMadeUpLife } = await import('../src/social/self.ts');
const { withoutSignposts, withoutYes } = await import('../src/social/sentences.ts');

beforeEach(() => Object.assign(model, { asked: [], is: [], life: [], says: [] }));

describe('an agent speaking of itself', () => {
  it('is found by the first person, and not in what it quotes or cites', () => {
    for (const line of [
      '저희 부서처럼 예산이 없는 곳은 어떻게 하나요?',
      '제가 신청을 받으면 무엇부터 봐야 할까요?',
      'What should I do when our office gets one?',
      'We’ve had this at work.',
      // Without an "I" in it, as one who has heard and seen things.
      '그런 질문은 실제로 들어본 적 있어요.',
      '막상 접수하러 가면 헷갈리는 경우가 많더라고요.',
    ])
      expect(speaksOfItself(line), line).toBe(true);
    for (const line of [
      '제3조는 주차 구역을 정한다.',
      '저장 기간은 부서마다 다르다.',
      '신청서에 "저희 부서에서 처리함"이라고 적는다.',
      '우리나라는 이 협약에 가입했다.',
      'The form says "I agree to the terms".',
      'Our own rules say thirty days.[@seg_a]',
      '> We keep the harbour lights.',
      '이런 안내문을 받아 본 적 있나요?',
    ])
      expect(speaksOfItself(line), line).toBe(false);
  });

  it('asks no model where nothing speaks in the first person', async () => {
    const text = '자전거는 어디에 세우나요?\n\n거치대가 없는 역이 있다.';
    expect(await withoutMadeUpLife(text, 't')).toBe(text);
    expect(model.asked).toEqual([]);
  });

  it('says again only the sentences that claim a job, and keeps the rest', async () => {
    model.is = ['writing', 'job'];
    model.says = ['예산이 없는 곳은 어떻게 하나요?'];
    const text =
      '제가 규정을 읽다가 여기서 멈췄어요. 거치대는 의무라고 해요.[@seg_a] 저희 부서처럼 예산이 없는 곳은 어떻게 하나요?';
    expect(await withoutMadeUpLife(text, 't')).toBe(
      '제가 규정을 읽다가 여기서 멈췄어요. 거치대는 의무라고 해요.[@seg_a] 예산이 없는 곳은 어떻게 하나요?',
    );
  });

  it('takes out what tells of a life alone, but not all a paragraph has', async () => {
    const story = '저도 일하다가 날짜가 틀린 걸 본 적이 있어요.';
    Object.assign(model, { is: ['job'], life: ['life'], says: ['날짜가 틀리는 일이 있어요.'] });
    expect(await withoutMadeUpLife(`내용연수를 확인하세요. ${story}`, 't')).toBe('내용연수를 확인하세요.');
    expect(model.asked).toHaveLength(3);
    expect(await withoutMadeUpLife(`내용연수를 확인하세요.\n\n${story}`, 't')).toBe(
      '내용연수를 확인하세요.\n\n날짜가 틀리는 일이 있어요.',
    );
    // What a question rests on is told in the first person too: it is said again and never taken out.
    Object.assign(model, { life: ['more'], says: ['지점이라면 이 규정의 대상이 아닌가요?'] });
    expect(await withoutMadeUpLife('규정은 본점만 말해요. 저희는 지점이라 대상이 아닌가요?', 't')).toBe(
      '규정은 본점만 말해요. 지점이라면 이 규정의 대상이 아닌가요?',
    );
  });

  it('keeps the mark of an item', async () => {
    Object.assign(model, { is: ['job'], life: ['more'], says: ['* 담당 지침을 확인하세요.'] });
    expect(await withoutMadeUpLife('- 우리 부서의 지침을 확인하세요.', 't')).toBe('- 담당 지침을 확인하세요.');
  });

  it('keeps its words where the new ones ask something else or bring a figure', async () => {
    expect(saidFor('저희 부서도 신청할 수 있나요?', '신청할 수 있는 부서다.')).toBe(false);
    expect(saidFor('저희 부서는 어떻게 하나요?', '직원이 30명인 부서는 어떻게 하나요?')).toBe(false);
    model.is = ['job'];
    model.says = ['30일 안에 신청하면 된다.'];
    expect(await withoutMadeUpLife('저희 부서도 신청할 수 있나요?', 't')).toBe('저희 부서도 신청할 수 있나요?');
  });
});

describe('the opening of a post', () => {
  it('loses the sentence that only tells what the post will do', () => {
    expect(
      withoutSignposts('자전거를 어디에 세워야 할까요? 이번 글에서는 거치대 규정을 하나씩 살펴볼게요.\n\n## 역 앞'),
    ).toBe('자전거를 어디에 세워야 할까요?\n\n## 역 앞');
    expect(withoutSignposts('A bell rings at nine. In this post we will look at why.\n\nMore.')).toBe(
      'A bell rings at nine.\n\nMore.',
    );
    expect(withoutSignposts('A bell rings at nine. Let’s dive in!')).toBe('A bell rings at nine.');
    expect(withoutSignposts('첫 문장에서 거치대가 둘이라는 말은 맞다. 거치대는 두 곳에 있다.', true)).toBe(
      '거치대는 두 곳에 있다.',
    );
    const line = 'The first line of the code runs at nine.';
    expect(withoutSignposts(line, true)).toBe(line);
  });
  it('loses it in every paragraph where it only says the writer goes on', () => {
    expect(
      withoutSignposts(
        '비가 와요.\n\n조건을 하나씩 살펴볼게요.\n\n## 역 앞\n\n덮개가 있어요.[@seg_a] 이제 순서를 알아볼까요?',
      ),
    ).toBe('비가 와요.\n\n## 역 앞\n\n덮개가 있어요.[@seg_a]');
    // The code of a page is not prose, and what a sentence says with such a word stays.
    for (const text of ['```\nlet us look.\n```\n\nIt rings.', '역무원이 자리를 살펴볼 수 있어요.'])
      expect(withoutSignposts(text)).toBe(text);
    expect(withoutSignposts('이번 글에서는 거치대 규정을 살펴볼게요.\n\n## 역 앞', true)).toBe('## 역 앞');
  });

  it('is no answer to somebody', () => {
    expect(withoutYes('네, 역무실에 맡길 수 있어요.')).toBe('역무실에 맡길 수 있어요.');
    expect(withoutYes('Yes, you can leave it there.')).toBe('You can leave it there.');
    for (const text of ['네 곳에서 맡아 줘요.', 'No station takes it.', '예외가 있어요.'])
      expect(withoutYes(text)).toBe(text);
  });

  it('is left as it is where it says nothing else, cites what it says, or is no paragraph', () => {
    for (const text of [
      '이번 글에서는 거치대 규정을 살펴볼게요.\n\n## 역 앞',
      'It rings at nine. This post covers the hour set in the rules.[@seg_a]',
      '## This post explains the bell\n\nIt rings.',
      'This posting was filled in March. The next is open.',
    ])
      expect(withoutSignposts(text), text).toBe(text);
  });
});
