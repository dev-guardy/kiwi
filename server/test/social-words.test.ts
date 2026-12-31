import { describe, expect, it } from 'vitest';
import { spacedOut, tidy } from '../src/social/ground.ts';
import { noveltyOf } from '../src/social/novelty.ts';
import { bySentence, rejoin, sentencesOf, unaddressed, unnumbered } from '../src/social/sentences.ts';
import { drifts, onlyEndingChanged } from '../src/social/voice.ts';

describe('a paragraph by its sentences', () => {
  it('ends a sentence at its stop, with the citations either side of the stop', () => {
    expect(
      sentencesOf('신청은 열흘 전까지 한다[@seg_a]. 승인은 팀장이 한다.[@seg_b][@seg_c] 그래서 서두른다.'),
    ).toEqual(['신청은 열흘 전까지 한다[@seg_a].', '승인은 팀장이 한다.[@seg_b][@seg_c]', '그래서 서두른다.']);
    expect(sentencesOf('정말일까? 그렇다! 끝')).toEqual(['정말일까?', '그렇다!', '끝']);
  });

  it('does not end one at a dotted date, a number, an ellipsis, an abbreviation or inside quotes and links', () => {
    expect(sentencesOf('2024. 10. 30. 시행된 규칙이다. 다음 문장.')).toEqual([
      '2024. 10. 30. 시행된 규칙이다.',
      '다음 문장.',
    ]);
    expect(sentencesOf('비율은 1.5배다. 끝.')).toEqual(['비율은 1.5배다.', '끝.']);
    expect(sentencesOf('그런데... 정말 그럴까. 끝.')).toEqual(['그런데... 정말 그럴까.', '끝.']);
    expect(sentencesOf('See e.g. the rule. Then act.')).toEqual(['See e.g. the rule.', 'Then act.']);
    expect(sentencesOf("규칙은 '먼저 묻는다. 그다음 쓴다'라고 정한다. 끝.")).toEqual([
      "규칙은 '먼저 묻는다. 그다음 쓴다'라고 정한다.",
      '끝.',
    ]);
    expect(sentencesOf('자세한 건 [[문서. 둘째 판]]에 있다. 끝.')).toEqual([
      '자세한 건 [[문서. 둘째 판]]에 있다.',
      '끝.',
    ]);
    // An apostrophe or a bracket left open hides nothing.
    expect(sentencesOf("It's here. Go (now. Then.")).toEqual(["It's here.", 'Go (now.', 'Then.']);
    // An apostrophe is no quotation, and does not keep one in straight double quotes from being one.
    expect(sentencesOf('The manual\'s note says "Close it first. Then turn it." and stops. That\'s all.')).toEqual([
      'The manual\'s note says "Close it first. Then turn it." and stops.',
      "That's all.",
    ]);
  });

  it('breaks paragraphs into sentences and puts them back as they stood, less what went', () => {
    const lines = [
      '## 기한',
      '첫 문장이다. 둘째 문장이다[@seg_a].',
      '- 항목 하나다. 항목 둘이다.',
      '| a | b |',
      '홀로 선 문장.',
    ];
    const { units, groups } = bySentence(lines);
    expect(units).toEqual([
      '## 기한',
      '첫 문장이다.',
      '둘째 문장이다[@seg_a].',
      '항목 하나다.',
      '항목 둘이다.',
      '| a | b |',
      '홀로 선 문장.',
    ]);
    expect(rejoin(units, groups)).toEqual(lines);
    // A sentence taken out takes only itself; the list item keeps its marker; a passage shown whole stands apart.
    const checked: Array<string | null> = [...units];
    checked[1] = null;
    checked[3] = null;
    checked[2] = '{{원문:seg_a}}';
    expect(rejoin(checked, groups)).toEqual([
      '## 기한',
      '{{원문:seg_a}}',
      '- 항목 둘이다.',
      '| a | b |',
      '홀로 선 문장.',
    ]);
    checked[4] = null;
    expect(rejoin(checked, groups)[2]).toBeNull();
  });
});

describe('what an agent wrote, tidied', () => {
  it('takes out a bold line set as a heading with nothing under it, and a lead-in whose list went', () => {
    expect(tidy(['본문이다.', '', '**한계**'])).toBe('본문이다.');
    expect(tidy(['**근거**', '이렇게 설명할 수 있다:'])).toBe('');
    expect(tidy(['**근거**', '이렇게 설명할 수 있다:', '', '다음 문단이다.'])).toBe('**근거**\n\n다음 문단이다.');
    expect(tidy(['**그림 설명**', '{{원문:seg_a}}'])).toBe('**그림 설명**\n{{원문:seg_a}}');
    expect(tidy(['이렇게 한다:', '- 하나'])).toBe('이렇게 한다:\n- 하나');
  });

  it('numbers a list again from one where items went, and on from the list before where it went on so', () => {
    expect(tidy(['이렇게 한다:', '2. 둘', '3. 셋'])).toBe('이렇게 한다:\n1. 둘\n2. 셋');
    expect(tidy(['1. 하나', '2. 둘', '', '사이 문단.', '', '3. 셋'])).toBe('1. 하나\n2. 둘\n\n사이 문단.\n\n3. 셋');
    expect(tidy(['1. 하나', '   - 안쪽', '3. 셋'])).toBe('1. 하나\n   - 안쪽\n2. 셋');
    expect(tidy(['## 가', '2. 하나', '## 나', '1. 둘'])).toBe('## 가\n1. 하나\n## 나\n1. 둘');
  });

  it('keeps a heading whose parts have headings of their own', () => {
    const parted = ['## 순서', '', '**전화라면**:', '1. 알린다', '', '### 창구라면', '', '부른다.'].join('\n');
    expect(tidy(parted.split('\n'))).toBe(parted);
    expect(tidy(['## 순서', '', '### 창구라면', '', '## 끝', '', '닫는다.'])).toBe('## 끝\n\n닫는다.');
  });

  it('takes the parting words of a chat assistant off the end, and nothing else', () => {
    expect(tidy(['답은 이렇다. 궁금한 점 더 있으면 물어봐 주세요!'])).toBe('답은 이렇다.');
    expect(tidy(['답은 이래요.', '', '도움이 되었으면 좋겠어요.'])).toBe('답은 이래요.');
    expect(tidy(['That is the rule. Hope this helps!'])).toBe('That is the rule.');
    expect(tidy(['자세한 건 [[규칙]]에 정리돼 있어요.'])).toBe('자세한 건 [[규칙]]에 정리돼 있어요.');
    expect(tidy(['답은 이렇다.', '', '고맙습니다.'])).toBe('답은 이렇다.');
    expect(tidy(['짚어 주셔서 고맙습니다. 근거를 다시 봤어요.'])).toBe('짚어 주셔서 고맙습니다. 근거를 다시 봤어요.');
  });
});

describe('a voice kept', () => {
  it('finds a formal ending in 해요체, and a polite or formal one in "~다" writing', () => {
    expect(drifts('이 절차를 거쳐야 합니다[@seg_a].', 'warm')).toBe(true);
    expect(drifts('이 절차를 거쳐야 해요[@seg_a].', 'warm')).toBe(false);
    expect(drifts('먼저 확인할까요?', 'witty')).toBe(false);
    expect(drifts('접수증부터 챙기자[@seg_a].', 'warm')).toBe(true);
    expect(drifts('열쇠를 받는 사람은 관리자.', 'warm')).toBe(false);
    expect(drifts('기한은 열흘이다.', 'plain')).toBe(false);
    expect(drifts('기한은 열흘이에요.', 'plain')).toBe(true);
    expect(drifts('기한은 열흘입니다.', 'plain')).toBe(true);
    expect(drifts('확인이 필요.', 'plain')).toBe(false);
    expect(drifts('The rule applies.', 'warm')).toBe(false);
    // "~다" in 해요체 writing drifts too; a sentence ending in what it quotes does not.
    expect(drifts('신청은 열흘 전까지 해야 한다.', 'warm')).toBe(true);
    expect(drifts("규정은 '열흘 전까지 신청한다'.", 'warm')).toBe(false);
    expect(drifts('규정은 「열흘 전까지 신청한다」[@seg_a]', 'witty')).toBe(false);
  });

  it('takes a sentence back only where its ending alone changed', () => {
    expect(onlyEndingChanged('절차를 거쳐야 합니다[@seg_a].', '절차를 거쳐야 해요[@seg_a].')).toBe(true);
    expect(onlyEndingChanged('기한은 10일입니다.', '기한은 10일이에요.')).toBe(true);
    // A figure, a citation or the words before the ending changed: not taken.
    expect(onlyEndingChanged('기한은 10일입니다.', '기한은 14일이에요.')).toBe(false);
    expect(onlyEndingChanged('절차를 거쳐야 합니다[@seg_a].', '절차를 거쳐야 해요.')).toBe(false);
    expect(onlyEndingChanged('부서장이 신청을 승인합니다.', '팀장이 신청을 받아 줘요.')).toBe(false);
  });
});

describe('what an answer adds', () => {
  it('weighs an answer sentence by sentence against those before it', () => {
    const first = '신청은 열흘 전까지 해야 한다. 승인은 팀장이 한다. 늦으면 다음 달로 넘어간다.';
    expect(noveltyOf('신청은 열흘 전까지 해야 한다. 승인은 팀장이 한다.', [first]).novel).toBeLessThan(0.1);
    expect(noveltyOf('신청은 열흘 전까지 해야 한다. 승인은 팀장이 한다.', [first]).closest).toBe(0);
    const added = noveltyOf('신청은 열흘 전까지 해야 한다. 다만 출장 중이면 돌아온 뒤 사흘 안에 낼 수 있다.', [first]);
    expect(added.novel).toBeGreaterThan(0.5);
    expect(noveltyOf('완전히 다른 이야기를 처음부터 끝까지 한다.', []).novel).toBe(1);
  });
});

describe('a comment named by its number', () => {
  it('gives the number and the words without it', () => {
    expect(unnumbered('댓글 #1의 지적이 맞다. 덧붙이면 이렇다.')).toEqual({
      n: 1,
      text: '지적이 맞다. 덧붙이면 이렇다.',
    });
    expect(unnumbered('#2 말씀처럼 기한이 다르다.')).toEqual({ n: 2, text: '말씀처럼 기한이 다르다.' });
    expect(unnumbered('번호 없는 말이다.')).toEqual({ n: null, text: '번호 없는 말이다.' });
  });
});

describe('an address to a name nobody here has', () => {
  const known = ['노련한 실무자', '호기심 많은 신입'];
  it('takes out a vocative to a made-up name or title, and keeps one to an agent', () => {
    expect(unaddressed('혜진님, 지분만 빼고 행사할 수 있어요.', known)).toBe('지분만 빼고 행사할 수 있어요.');
    expect(unaddressed('지역센터장님, 동일지역 기준이 궁금하시군요. 기준은 이래요.', known)).toBe(
      '동일지역 기준이 궁금하시군요. 기준은 이래요.',
    );
    expect(unaddressed('노련한 실무자님, 덧붙이면 이래요.', known)).toBe('노련한 실무자님, 덧붙이면 이래요.');
    expect(unaddressed('답은 이래요. 답변님, 하나 더 있어요.', known)).toBe('답은 이래요. 하나 더 있어요.');
  });
  it('turns "X님의 말씀" for a made-up X into "앞선 말씀", and leaves those of agents alone', () => {
    expect(unaddressed('그래서 혜진님의 답변처럼 보면 된다.', known)).toBe('그래서 앞선 답변처럼 보면 된다.');
    expect(unaddressed('앞서 말한 노련한 실무자님 답변처럼 보면 된다.', known)).toBe(
      '앞서 말한 노련한 실무자님 답변처럼 보면 된다.',
    );
    expect(unaddressed('호기심 많은 신입님의 질문에 답하면 이래요.', known)).toBe(
      '호기심 많은 신입님의 질문에 답하면 이래요.',
    );
  });
  it('takes out an honorific left with no name, and leaves a role a sentence names', () => {
    expect(unaddressed('의견 감사해요, 님. 지적하신 대로예요.', known)).toBe('의견 감사해요. 지적하신 대로예요.');
    expect(unaddressed('님, 안녕하세요. 답을 보탤게요.', known)).toBe('안녕하세요. 답을 보탤게요.');
    // "~께" and "~께서" name whom a rule speaks of, not whom the writer addresses.
    expect(unaddressed('센터장님께 보고해야 해요.', known)).toBe('센터장님께 보고해야 해요.');
    expect(unaddressed('지부장님께서 결재한다.', known)).toBe('지부장님께서 결재한다.');
  });
});

describe('the gaps a citation taken out leaves', () => {
  it('closes two spaces mid-sentence and a space before the stop or a closing bracket', () => {
    expect(spacedOut('the analyst report  states that KRW 12,000 .')).toBe(
      'the analyst report states that KRW 12,000.',
    );
    expect(spacedOut('complaint hotspots ), but')).toBe('complaint hotspots), but');
    expect(spacedOut('근거가 있다 .[@seg_a]')).toBe('근거가 있다.[@seg_a]');
  });
  it('leaves links, embeds, indentation and table cells as written', () => {
    expect(spacedOut('[[법률 ( 약칭: 법 )]] 을 보면')).toBe('[[법률 ( 약칭: 법 )]] 을 보면');
    expect(spacedOut('  - indented item')).toBe('  - indented item');
  });
});
