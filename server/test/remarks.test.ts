import { describe, expect, it } from 'vitest';
import { inReadersWords, unremarked } from '../src/social/remarks.ts';

const passage = '별관 대여실은 평일에 연다(단, 방학 중에는 토요일에도 연다). 대여는 관장의 승인을 받아야 한다.';
const put = (was: string, now: string | null) => unremarked([was], [now], () => passage)[0];

describe('what a check says of its own work', () => {
  it('is taken off where it follows a sentence', () => {
    const was = '대여는 관장의 승인을 받아야 해요[@seg_a].';
    for (const remark of [
      '(단, 이 내용은 한 기여자의 의견을 담은 자료에 근거함).',
      '(누리백과 기여자, 2026-12-17).',
      '(2019년 답변에 따르면 관장의 승인을 기준으로 한 것이에요.)',
    ])
      expect(put(was, `${was} ${remark}`)).toBe(was);
    expect(
      put('대여는 관장이 승인한다.[@seg_a]', '대여는 관장이 승인한다(S5는 기여자의 전망을 담은 자료임).[@seg_a]'),
    ).toBe('대여는 관장이 승인한다.[@seg_a]');
    const said = 'A loan needs the head to agree[@seg_a].';
    expect(put(said, `${said} (Note: this rests on what a contributor thinks.)`)).toBe(said);
  });

  it('is said before the sentence where it says whose words they are', () => {
    expect(put('대여실은 평일에 열어요[@seg_a].', '(2015년 당시 규정에 따르면) 대여실은 평일에 열어요[@seg_a].')).toBe(
      '2015년 당시 규정에 따르면, 대여실은 평일에 열어요[@seg_a].',
    );
  });

  it('takes the sentence along that is nothing else', () => {
    expect(put('방문객은 글을 쓸 수 없어요.', '방문객이 글을 쓸 수 없다는 내용은 근거에 없어요[@seg_a].')).toBeNull();
    expect(put('Visitors may not post.', 'The passages do not say that visitors may post[@seg_a].')).toBeNull();
    expect(put('그 규정은 원문에 없어요[@seg_a].', '그 규정은 원문에 없어요[@seg_b].')).toBe(
      '그 규정은 원문에 없어요[@seg_b].',
    );
  });

  it('leaves a condition the passage sets, and brackets that were written', () => {
    const now = '대여실은 평일에 열어요(단, 방학 중에는 토요일에도 연다)[@seg_a].';
    expect(put('대여실은 평일에 열어요[@seg_a].', now)).toBe(now);
    const own = '대여실(본관 1층 안쪽 방)은 평일에 열어요[@seg_b].';
    expect(put('대여실(본관 1층 안쪽 방)은 매일 열어요[@seg_a].', own)).toBe(own);
    const row = '| 대여실 | 평일(누리백과 기여자, 2026) [@seg_a] |';
    expect(put('| 대여실 | 평일 [@seg_a] |', row)).toBe(row);
  });
});

describe('what an agent calls its papers', () => {
  it('is said as a reader knows it', () => {
    for (const [was, now] of [
      ['[자료]에는 연체료 규정이 없어요.', '찾아본 자료에는 연체료 규정이 없어요.'],
      ['그런데 제가 확인한 [자료]에는 연체료가 없어요.', '그런데 제가 확인한 자료에는 연체료가 없어요.'],
      ['현재 주어진 자료만으로는 알 수 없다.', '찾아본 자료만으로는 알 수 없다.'],
      ['제공된 자료 조각에는 관장 이야기가 없다.', '찾아본 자료에는 관장 이야기가 없다.'],
      ['시행령 조각이 없어서 횟수는 몰라요.', '시행령이 없어서 횟수는 몰라요.'],
      ['설명해 줄 자료 조각이 없어요.', '설명해 줄 자료가 없어요.'],
      ['[자료] 「대여 규칙」에는 없어요.', '「대여 규칙」에는 없어요.'],
      ['[질문]에서 말한 대여실은 별관이에요.', '질문에서 말한 대여실은 별관이에요.'],
      ['The provided passages do not say who signs.', 'The passages I found do not say who signs.'],
      ['[Sources] do not say who signs.', 'The sources I found do not say who signs.'],
      [
        'Nobody signs. No other source in the provided materials says more.',
        'Nobody signs. No other source in the materials I found says more.',
      ],
    ])
      expect(inReadersWords(was!)).toBe(now);
  });

  it('is left where a source tells of papers handed in, and in a link', () => {
    for (const s of [
      '신청인에게 제공된 자료에는 표지를 붙인다[@seg_a].',
      'Keep the provided documents for a year[@seg_a].',
      '자세한 것은 [자료](https://example.org)에 있다.',
      '[질문] 별관은 언제 여나요?',
    ])
      expect(inReadersWords(s)).toBe(s);
  });
});
