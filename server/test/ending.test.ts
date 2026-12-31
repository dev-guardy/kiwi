/** Where a post ends, and what is left of one the checks went over. Invented subjects. */
import { describe, expect, it } from 'vitest';
import { headingsInOrder, recounted, reordered } from '../src/social/counted.ts';
import { pagesUnder, plainEnd } from '../src/social/ending.ts';
import { ledNowhere } from '../src/social/ground.ts';
import { datedOnce, onlyDated, undated } from '../src/social/said-once.ts';

const post = `거치대가 없는 역에서는 역무실이 자전거를 맡아 줘요.[@seg_a]

## 어디에 맡기나

거치대가 없는 역에서는 역무실에 자전거를 맡길 수 있어요[@seg_a]. 맡긴 자전거는 30일 안에 찾아가야 해요[@seg_b].`;

describe('a post', () => {
  it('ends without a section that says it again', () => {
    const recap = `${post}

## 정리

- 거치대가 없으면 역무실에 자전거를 맡길 수 있어요[@seg_a].
- 맡긴 자전거는 30일 안에 찾아가야 해요[@seg_b].

자전거, 이제 마음 놓고 타 볼까요? 더 자세한 내용은 [[자전거 보관]]에서 확인할 수 있어요.`;
    expect(plainEnd(recap)).toBe(post);
    expect(plainEnd(recap.replace('## 정리', '## 핵심 정리하면'))).toBe(post);
    expect(plainEnd(recap.replace('## 정리', '## 정리하면, 어떻게 맡기나요?'))).toBe(post);
    expect(plainEnd(recap.replace('## 정리', '## In short'))).toBe(post);
  });

  it('keeps what only that section tells, under the section before it', () => {
    const more = '헬멧은 역무실에서 함께 빌려 가는 물건으로 정해 두었어요[@seg_c].';
    expect(plainEnd(`${post}\n\n## 정리\n\n- 거치대가 없으면 역무실에 맡길 수 있어요[@seg_a].\n- ${more}`)).toBe(
      `${post}\n\n${more}`,
    );
    const two = ['- 보관료는 하루 700원이에요[@seg_a].', '- 접수는 1층에서 받아요[@seg_c].'].join('\n');
    expect(plainEnd(`${post}\n\n## 요약\n\n${two}`)).toBe(`${post}\n\n${two}`);
  });

  it('keeps a last section that tells something, whatever it is called', () => {
    const told = `${post}\n\n## 정리해 둘 서류\n\n찾아갈 때는 접수증을 내야 해요[@seg_d].`;
    expect(plainEnd(told)).toBe(told);
    const alone = '## 정리\n\n거치대가 없으면 역무실에 맡겨요[@seg_a].';
    expect(plainEnd(alone)).toBe(alone);
  });

  it('ends without a wish for the reader or the name of a page to read', () => {
    expect(plainEnd(`${post}\n\n자전거를 타는 하루가 조금 더 편해지길 바라요.`)).toBe(post);
    expect(plainEnd(`${post} 자세한 절차는 [[자전거 보관]]을 참고해 보세요.`)).toBe(post);
    expect(plainEnd(`${post}\n\n거치대가 없는 역에서는 역무실에 맡길 수 있다는 점을 꼭 기억하세요.[@seg_a]`)).toBe(
      post,
    );
    // One that says something besides stays, and so does a link in the middle.
    const says = `${post} [[자전거 보관]]은 역마다 정해 둔 자리에서 해요.`;
    expect(plainEnd(says)).toBe(says);
  });

  it('ends without a heading over a lead to nothing', () => {
    expect(plainEnd(`${post}\n\n## 얼마나 드나\n\n간단한 예로 차이를 살펴볼게요.`)).toBe(post);
  });

  it('has no paragraph that leads to what the checks took', () => {
    const written = [
      '비가 온다.',
      '맡긴다.[@seg_a]',
      '## 비 오는 날',
      '하나 더 있다.',
      '덮개를 준다.[@seg_b]',
      '끝까지 덮는다.',
    ];
    const groups = [
      { from: 0, to: 2 },
      { from: 2, to: 3 },
      { from: 3, to: 5 },
      { from: 5, to: 6 },
    ];
    const without = (...gone: number[]) => written.map((l, i) => (gone.includes(i) ? null : l));
    expect(ledNowhere(without(4), written, groups)).toEqual(without(3, 4));
    // What lost its beginning is mended instead (mend.ts), and an opening may set a scene and no more.
    expect(ledNowhere(without(3), written, groups)).toEqual(without(3));
    expect(ledNowhere(without(1), written, groups)).toEqual(without(1));
  });
});

describe('what a text counts', () => {
  const four = `맡기는 까닭은 네 가지예요[@seg_a].\n\n- 비를 피해요.\n- 도난을 막아요.\n- 길을 비워요.\n- 고쳐 줘요.`;

  it('is counted again when the checks took some of it', () => {
    const three = four.replace('\n- 길을 비워요.', '');
    expect(recounted(three, four)).toBe(three.replace('네 가지', '여러 가지'));
    expect(recounted(four, four)).toBe(four);
    // The writer counted otherwise itself: two of them in one item, say.
    expect(recounted(three, three)).toBe(three);
    const en = 'There are three reasons for it:\n\n- Rain.\n- Theft.\n- Repairs.';
    expect(recounted(en.replace('\n- Theft.', ''), en)).toBe(
      'There are several reasons for it:\n\n- Rain.\n- Repairs.',
    );
  });

  it('has its headings numbered on where one between them went', () => {
    expect(headingsInOrder('## Q1. 어디에\n\nㄱ\n\n## Q3. 언제\n\nㄴ\n\n## Q4. 누가')).toBe(
      '## Q1. 어디에\n\nㄱ\n\n## Q2. 언제\n\nㄴ\n\n## Q3. 누가',
    );
    expect(headingsInOrder('## 2단계: 덮는다\n\n## 3단계: 채운다')).toBe('## 1단계: 덮는다\n\n## 2단계: 채운다');
    for (const text of ['## 3월에 바뀐 것\n\n## 10일 안에', '## 2019. 4. 회신', '### 1. 가\n\n### 2. 나\n\n### 1. 다'])
      expect(headingsInOrder(text)).toBe(text);
  });

  it('is numbered in words from the first', () => {
    expect(reordered('첫째, 접수증을 써요[@seg_a]. 셋째, 자물쇠를 채워요[@seg_b].')).toBe(
      '첫째, 접수증을 써요[@seg_a]. 둘째, 자물쇠를 채워요[@seg_b].',
    );
    expect(reordered('## 맡길 때\n\n셋째, 자물쇠를 채워요[@seg_b].')).toBe('## 맡길 때\n\n자물쇠를 채워요[@seg_b].');
    expect(reordered('Second, the lock is closed.')).toBe('The lock is closed.');
    // Whose words they are may stand before the number.
    const by = '첫째, 접수증을 써요. 2018년 답변에 따르면, 둘째, 자물쇠를 채워요.';
    expect(reordered(by)).toBe(by);
    const twice = '첫째, 써요. 둘째, 채워요.\n첫째, 내요. 둘째, 받아요.';
    expect(reordered(twice)).toBe(twice);
  });
});

describe('when a source spoke', () => {
  it('is said once in a paragraph', () => {
    expect(
      datedOnce(
        '2019년 답변에 따르면, 역무실은 자전거를 맡아요[@seg_a]. 2019년 당시 안내서 제3조는 거치대를 먼저 쓰라고 해요[@seg_b]. 2019년 답변에 따르면 헬멧은 함께 내줘요[@seg_a].',
      ),
    ).toBe(
      '2019년 답변에 따르면, 역무실은 자전거를 맡아요[@seg_a]. 안내서 제3조는 거치대를 먼저 쓰라고 해요[@seg_b]. 헬멧은 함께 내줘요[@seg_a].',
    );
    expect(
      datedOnce('According to a reply of 2019, it is kept there. According to a reply of 2019, a helmet is lent.'),
    ).toBe('According to a reply of 2019, it is kept there. A helmet is lent.');
  });

  it('is said once in a text all of whose sources spoke that year', () => {
    const text =
      '2019년 답변에 따르면 맡아 줘요[@seg_a].\n\n## 헬멧\n\n2019년 답변에 따르면, 헬멧도 내줘요[@seg_a]. 다만 2019년 답변에 따르면 하루만이에요[@seg_a].';
    expect(datedOnce(text, true)).toBe(
      '2019년 답변에 따르면 맡아 줘요[@seg_a].\n\n## 헬멧\n\n헬멧도 내줘요[@seg_a]. 다만 하루만이에요[@seg_a].',
    );
  });

  it('is not said again for the year of an example', () => {
    const text =
      '2019년 답변에 따르면 맡아 줘요[@seg_a].\n\n2025년 3월 1일에 맡겼다면 그날부터예요[@seg_a].\n\n2019년 답변에 따르면, 헬멧도 내줘요[@seg_a].';
    expect(datedOnce(text, true)).toBe(text.replace('2019년 답변에 따르면, 헬멧', '헬멧'));
    expect(datedOnce(text)).toBe(text);
  });

  it('stands after the word a sentence turns on', () => {
    expect(datedOnce('2019년 답변에 따르면, 다만 헬멧은 따로 내줘요[@seg_a].')).toBe(
      '다만 2019년 답변에 따르면, 헬멧은 따로 내줘요[@seg_a].',
    );
    expect(datedOnce('2019년 답변에 따르면 맡아 줘요. 하지만 2019년 답변에 따르면 헬멧은 아니에요.')).toBe(
      '2019년 답변에 따르면 맡아 줘요. 하지만 헬멧은 아니에요.',
    );
  });

  it('is said again after another year, and in the next paragraph', () => {
    for (const text of [
      '2019년 답변에 따르면 맡아 줘요. 2021년에 안내서가 바뀌었어요. 2019년 당시 요금은 없었어요.',
      '2019년 답변에 따르면 맡아 줘요.\n\n2019년 답변에 따르면 헬멧도 내줘요.',
      '| 2019년 당시 | 2019년 당시 |',
    ])
      expect(datedOnce(text)).toBe(text);
  });
});

describe('the pages an answer hands its reader on to', () => {
  const said = '거치대가 없는 역에서는 역무실에 맡길 수 있어요[@seg_a].';

  it('stand under it on one line', () => {
    expect(pagesUnder(`${said} 자세한 건 [[자전거 보관]]과 [[역무실 이용]]에 정리돼 있어요.`, '관련 글')).toBe(
      `${said}\n\n관련 글: [[자전거 보관]], [[역무실 이용]]`,
    );
    expect(pagesUnder('Leave it at the office.[@seg_a] It is set out in [[Bicycles at stations]].', 'See also')).toBe(
      'Leave it at the office.[@seg_a]\n\nSee also: [[Bicycles at stations]]',
    );
    expect(pagesUnder(`${said}\n\n**더 읽기**\n\n[[자전거 보관]] 글을 참고하세요.`, '관련 글')).toBe(
      `${said}\n\n관련 글: [[자전거 보관]]`,
    );
  });

  it('are not named again where the text links to them, nor taken from a sentence that says something', () => {
    const linked = `[[자전거 보관]]에 따라 역무실에 맡길 수 있어요[@seg_a].`;
    expect(pagesUnder(`${linked} 자세한 건 [[자전거 보관]]을 참고하세요.`, '관련 글')).toBe(linked);
    const tells = `${said} 자세한 요금은 [[자전거 보관]] 별표 1에 정리돼 있고, 하루 단위로 매겨져요.`;
    expect(pagesUnder(tells, '관련 글')).toBe(tells);
    expect(pagesUnder('자세한 건 [[자전거 보관]]에 정리돼 있어요.', '관련 글')).toBe(
      '자세한 건 [[자전거 보관]]에 정리돼 있어요.',
    );
  });
});

describe('a year the check adds', () => {
  const written = [
    '역무실은 2019년에 자전거를 맡아 주겠다고 답했다.[@seg_a]',
    '안내서 제3조는 거치대를 먼저 쓰라고 규정한다.[@seg_a]',
    '헬멧을 두는 자리는 따로 있다.[@seg_a]',
    '맡긴 자전거는 하루 안에 찾아야 한다.[@seg_a]',
    '## 헬멧',
    '헬멧은 함께 내준다.[@seg_a]',
  ];
  const checked = [
    written[0]!,
    '2019년 답변은 안내서 제3조가 거치대를 먼저 쓰라고 규정한다고 보았다.[@seg_a]',
    '2019년 답변에 따르면, 헬멧을 두는 자리는 따로 있다.[@seg_b]',
    '2019년 답변에 따르면, 맡긴 자전거는 이틀 안에 찾을 수 있다.[@seg_a]',
    '## 헬멧',
    '2019년 답변에 따르면, 헬멧은 함께 내준다.[@seg_a]',
  ];

  it('is taken off again where it stands already, and what else was put right stays', () => {
    expect(undated(written, checked, false)).toEqual([
      written[0],
      written[1],
      '헬멧을 두는 자리는 따로 있다.[@seg_b]',
      checked[3],
      '## 헬멧',
      checked[5],
    ]);
    expect(undated(written, checked, true)[5]).toBe(written[5]);
  });

  it('is told from a sentence that says something else', () => {
    expect(onlyDated('Helmets are lent.', 'According to a reply of 2019, helmets are lent.')).toBe(true);
    expect(onlyDated('Helmets are lent.', 'The 2019 reply said that helmets are lent.')).toBe(true);
    expect(onlyDated('Helmets are lent.', 'According to a reply of 2019, helmets are sold.')).toBe(false);
    expect(onlyDated('하루는 신청할 수 있다.', '2019년 답변은 하루는 신청해야 한다고 보았다.')).toBe(false);
  });
});
