import { describe, expect, it } from 'vitest';
import { gapsIn, leaning, standsAgain, unjoined, withoutUnanswered } from '../src/social/lean.ts';
import { atTimes, opensBare, saysTheSame } from '../src/social/mend.ts';

describe('words said again', () => {
  it('keeps its citations and brings no figure of its own', () => {
    const before = 'After it, that changes for 40 agencies.[@seg_a] They ask again.';
    expect(saysTheSame(before, 'After the ruling, deference changes for 40 agencies.[@seg_a] They ask again.')).toBe(
      true,
    );
    expect(saysTheSame(before, 'After the ruling, deference changes for 40 agencies. They ask again.')).toBe(false);
    expect(saysTheSame(before, 'After the ruling of 2024, deference changes for 40 agencies.[@seg_a] They ask.')).toBe(
      false,
    );
    expect(saysTheSame(before, 'It changes.[@seg_a]')).toBe(false);
    // A figure of the title over it is known to the reader.
    const so = 'Section 2 provides so.[@seg_a]';
    expect(saysTheSame(so, 'Section 2 raises it to 12 days.[@seg_a]', 'Leave, from 10 days to 12 days')).toBe(true);
    expect(saysTheSame(so, 'Section 2 raises it to 14 days.[@seg_a]', 'Leave, from 10 days to 12 days')).toBe(false);
  });

  it('knows a post that begins with its first heading', () => {
    expect(opensBare('## What went\n\nText.')).toBe(true);
    expect(opensBare('> Updated (30 Dec 2026): a date.\n\n- one\n- two')).toBe(true);
    expect(opensBare('> Updated (30 Dec 2026): a date.\n\nYou sign a lease.\n\n## What went')).toBe(false);
  });
});

describe('a sentence after one that went', () => {
  it('is known by the word that joins it, points back or answers', () => {
    expect(leaning('However, the terms differ.', false)).toBe('joins');
    expect(leaning('However, the terms differ.', true)).toBeNull();
    expect(leaning('So the lease ends on that day.', true)).toBe('joins');
    expect(leaning('So far nobody has asked.', true)).toBeNull();
    expect(leaning('This applies to subtenants too.[@seg_a]', true)).toBe('points');
    expect(leaning('There are two exceptions.', false)).toBeNull();
    expect(leaning('The club solved this by asking for a deposit.', false)).toBe('points');
    expect(leaning('The club asks for this deposit first.', false)).toBeNull();
    expect(leaning('Right.', false)).toBe('answers');
    expect(leaning('A tenant gives notice in writing.', false)).toBeNull();
    expect(leaning('그러나 두 규정은 기한이 다르다.', false)).toBe('joins');
    expect(leaning('다만 부득이하면 미룰 수 있다.', true)).toBeNull();
    expect(leaning('즉, 기한은 그날 끝난다는 뜻이다.', true)).toBe('joins');
    expect(leaning('기한은 그날 끝난다는 뜻이다.', true)).toBe('points');
    expect(leaning('그 이유는 사용량을 하루 단위로 재기 때문이에요.', false)).toBe('points');
    expect(leaning('같은 조 제2항은 예외를 둔다.', false)).toBe('points');
    expect(leaning('같은 건물에 사는 사람도 신청할 수 있다.', false)).toBeNull();
    expect(leaning('담당자가 열쇠를 돌려받아야 한다는 점이다.', false)).toBe('points');
    expect(leaning('까닭은 담당자가 열쇠를 돌려받아야 하기 때문이다.', false)).toBeNull();
    expect(leaning('제2조가 그렇게 정했고, 제3조가 날짜를 적었다.', false)).toBe('points');
    expect(leaning('제2조가 그렇게 정했고, 제3조가 날짜를 적었다.', true)).toBeNull();
    expect(leaning('Section 2 provides so, and section 3 gives the dates.', false)).toBe('points');
    expect(leaning('맞아요.', false)).toBe('answers');
    expect(leaning('기한은 하나가 아니라 두 개이고, 접수하는 곳도 다르거든요.', false)).toBe('points');
    expect(leaning('기한은 하나가 아니라 두 개이고, 접수하는 곳도 다르거든요.', true)).toBeNull();
  });

  it('loses the words that joined it', () => {
    expect(unjoined('However, the terms differ.[@seg_a]')).toBe('The terms differ.[@seg_a]');
    expect(unjoined('And so, in short, it ends.')).toBe('It ends.');
    expect(unjoined('다만 즉, 기한은 그날 끝난다.')).toBe('기한은 그날 끝난다.');
    expect(unjoined('또 다른 예도 있다.')).toBe('또 다른 예도 있다.');
    expect(unjoined('그다음 관리실에 열쇠를 맡긴다.')).toBe('관리실에 열쇠를 맡긴다.');
    expect(unjoined('Next, the keys are handed in.')).toBe('The keys are handed in.');
  });

  it('is found under its heading, in its paragraph or in the next one, and not in a table', () => {
    const written = [
      '## When',
      'It stood.',
      'It went.',
      'This follows.',
      '',
      'All of it went.',
      '',
      'That is why.',
      '| a |',
    ];
    const out = ['## When', 'It stood.', null, 'This follows.', '', null, '', 'That is why.', null];
    const groups = [
      { from: 0, to: 1 },
      { from: 1, to: 4 },
      { from: 4, to: 5 },
      { from: 5, to: 6 },
      { from: 6, to: 7 },
      { from: 7, to: 8 },
      { from: 8, to: 9 },
    ];
    expect(gapsIn(written, out, groups)).toEqual([
      { at: 3, heading: 'When', before: 'It stood.', gone: 'It went.', inPlace: true },
      { at: 7, heading: 'When', before: 'It stood. This follows.', gone: 'All of it went.', inPlace: false },
    ]);
  });

  it('said again names what it pointed at and brings nothing of what went', () => {
    const gap = {
      heading: '보증금은 언제 돌려받나',
      before: '',
      gone: '보증금은 계약이 끝난 날부터 곧바로 돌려받을 수 있다.',
      inPlace: false,
    };
    const was = '이 기한은 임차인이 열쇠를 돌려준 날부터 센다.[@seg_a]';
    expect(standsAgain(was, '보증금을 돌려받는 기한은 임차인이 열쇠를 돌려준 날부터 센다.[@seg_a]', gap, '')).toBe(
      true,
    );
    expect(standsAgain(was, was, gap, '')).toBe(false);
    expect(
      standsAgain(was, '이 기한은 집주인이 세금이나 수리비를 미리 떼고 열쇠를 돌려준 날부터 센다.[@seg_a]', gap, ''),
    ).toBe(false);
    expect(standsAgain(was, '임차인이 열쇠를 돌려준 날부터 센다.[@seg_a]', gap, '')).toBe(false);
    // Without its subject, "남은 기간이 짧으면" names nothing the sentence is about.
    const rule = '이 규정은 남은 기간이 짧으면 석 달을 더 주는 것이다.[@seg_a]';
    expect(standsAgain(rule, '남은 기간이 짧으면 석 달을 더 주는 것이다.[@seg_a]', gap, '')).toBe(false);
    const either = '이 규정은 취소 또는 변경이 있으면 석 달을 더 주는 것이다.[@seg_a]';
    expect(standsAgain(either, '취소 또는 변경이 있으면 석 달을 더 주는 것이다.[@seg_a]', gap, '')).toBe(false);
    expect(
      standsAgain(was, `보증금은 언제 돌려받나? 기한은 임차인이 열쇠를 돌려준 날부터 센다.[@seg_a]`, gap, ''),
    ).toBe(false);
    expect(
      standsAgain(
        was,
        '보증금은 계약이 끝난 날부터 곧바로 돌려받을 수 있고 기한은 열쇠를 돌려준 날부터 센다.[@seg_a]',
        gap,
        '',
      ),
    ).toBe(false);
  });
});

describe('a question whose answer went', () => {
  const left = (written: string[], ...gone: number[]) =>
    withoutUnanswered(
      written,
      written.map((l, i) => (gone.includes(i) ? null : l)),
    ).filter((l) => l !== null);
  const text = [
    '문은 아홉 시에 닫는다.[@seg_a]',
    '',
    '왜 이렇게 정했을까?',
    '',
    '그 시각에 청소를 하기 때문이다.',
    '',
    '여는 시각은 여섯 시다.[@seg_a]',
  ];
  it('goes with it, in its paragraph or the next, and at the end of a text', () => {
    expect(left(text, 4)).toEqual([text[0], '', '', '', text[6]]);
    expect(left(text.slice(0, 5), 4)).toEqual([text[0], '', '']);
  });
  it('stands where its answer does, where it opens the text, and where it cites', () => {
    expect(left(text)).toEqual(text);
    expect(left(text.slice(2), 2)).toEqual(['왜 이렇게 정했을까?', '', '', text[6]]);
    const asked = [text[0]!, '언제 여나요?[@seg_b]', '아침에 연다.'];
    expect(left(asked, 2)).toEqual(asked.slice(0, 2));
  });
});

describe('what may have happened to a reader', () => {
  it('is said of what happens, not of having happened at times', () => {
    expect(atTimes('달력을 보며 날을 세어 본 적이 있을 때가 있다.')).toBe('달력을 보며 날을 세어 볼 때가 있다.');
    expect(atTimes('안내문을 받은 적이 있을 때가 있어요. 막막했던 적 있을 때도 있고요.')).toBe(
      '안내문을 받을 때가 있어요. 막막할 때도 있고요.',
    );
    for (const same of ['가 본 적이 있다.', '기다릴 때가 있다.']) expect(atTimes(same)).toBe(same);
  });
});
