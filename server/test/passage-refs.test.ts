/**
 * What a passage refers to (segment/refs.ts), and the places a query asks for by number (search/places.ts): names in
 * brackets and out of them, short names, "같은 법", lists and ranges, and what is no reference at all. Every rule here is
 * made up. No model and no database.
 */
import { describe, expect, it } from 'vitest';
import { holdsWords, nameRuns, placesIn } from '../src/search/places.ts';
import { namesOfTitle, namingOf, type PassageRead, refsOf } from '../src/segment/refs.ts';

const article = (n: number, text: string): PassageRead => ({ key: `제${n}조`, kind: 'article', text });
/** The references of `text`, in a source of twelve articles called `title`, as "name place" (the source's own: the place alone). */
const refs = (text: string, o: { title?: string; more?: PassageRead[]; held?: string[]; kind?: string } = {}) => {
  const passages = [
    ...Array.from({ length: 12 }, (_, i) => article(i + 1, `제${i + 1}조(조항) 정한다.`)),
    ...(o.more ?? []),
  ];
  const naming = namingOf(o.title ?? '가람시 도서관 운영 규정', passages, o.held);
  return refsOf({ key: '제20조', kind: o.kind ?? 'article', text }, naming).map((r) =>
    [r.printed, r.place].filter(Boolean).join(' '),
  );
};

describe('a source named with a place in it', () => {
  it('is read in brackets, with its paragraph and item, and out of them', () => {
    expect(refs('「도서관법」 제28조제1항제2호에 따른다.')).toEqual(['도서관법', '도서관법 제28조']);
    expect(refs('도서관법 제6조의2에 따른 자료를 말한다.')).toEqual(['도서관법 제6조의2']);
    expect(refs('도서관법 시행령 별표 2에 따른다.')).toEqual(['도서관법 시행령 별표 2']);
  });

  it('is one name however many words it has, where the name is known', () => {
    expect(
      refs('공공시설의 이용에 관한 법률 제4조에 따른 이용료는 받지 않는다.', {
        held: ['공공시설의이용에관한법률'],
      }),
    ).toEqual(['공공시설의 이용에 관한 법률 제4조']);
  });

  it('is the same source by its short name in brackets, and without the number and date beside its name', () => {
    const more = [article(1, '이 규정은 「공공시설의 이용에 관한 법률」(이하 “이용법”이라 한다)을 정한다.')];
    expect(refs('「이용법」 제9조 및 「이용법」 시행령 제2조에 따른다.', { more })).toEqual([
      '공공시설의 이용에 관한 법률',
      '공공시설의 이용에 관한 법률 제9조',
      '공공시설의 이용에 관한 법률 시행령 제2조',
    ]);
    expect(refs('「도서관법 시행령(대통령령 제12345호, 2011. 5. 24.)」 제3조를 본다.')).toEqual([
      '도서관법 시행령',
      '도서관법 시행령 제3조',
    ]);
  });

  it('is named with the word before a kind many rules share', () => {
    expect(refs('회원정보 보호법 제13조에 따라 지운다.')).toEqual(['회원정보 보호법 제13조']);
    expect(refs('회원정보 보호법 시행령 제3조에 따른다.')).toEqual(['회원정보 보호법 시행령 제3조']);
    expect(refs('독감 예방법 제7조에 따른다.')).toEqual(['독감 예방법 제7조']);
  });

  it('is not one of the source’s own places because its name could not be read whole', () => {
    expect(refs('이 경우 공공시설의 이용에 관한 법률 제5조 및 제7조에 따른다.')).toEqual([]);
  });

  it('is called by the short name the source gives it', () => {
    const more = [
      article(
        1,
        '이 규정은 「공공시설의 이용에 관한 법률」(이하 “법”이라 한다) 및 같은 법 시행령(이하 “영”이라 한다)을 정한다.',
      ),
    ];
    expect(refs('법 제9조 및 영 제11조에 따른다.', { more })).toEqual([
      '공공시설의 이용에 관한 법률 제9조',
      '공공시설의 이용에 관한 법률 시행령 제11조',
    ]);
  });

  it('is one of several given their short names at once, by the kind of each', () => {
    const each = [
      article(
        1,
        '이 규정은 「공공시설의 이용에 관한 법률」 및 동법시행령, 동법시행규칙과 「열람실 특례규정」 (이하 각각 "법" 및 "시행령", "시행규칙"과 "특례규정"이라 한다.)에서 정하는 사항을 정한다.',
      ),
    ];
    expect(refs('법 제9조, 시행령 제18조제3항 및 특례규정 제2조', { more: each })).toEqual([
      '공공시설의 이용에 관한 법률 제9조',
      '공공시설의 이용에 관한 법률 시행령 제18조',
      '열람실 특례규정 제2조',
    ]);
    const together = [
      article(1, '이 규정은 「도서관법」, 같은 법 시행령 및 시행규칙(이하 "법, 영, 규칙" 이라 한다)의 시행을 정한다.'),
    ];
    expect(refs('법 제9조와 영 제11조, 규칙 제2조', { more: together })).toEqual([
      '도서관법 제9조',
      '도서관법 시행령 제11조',
      '도서관법 시행규칙 제2조',
    ]);
  });

  it('is the decree of the act that was given a short name, though the decree was given none', () => {
    const more = [article(1, '이 규정은 「도서관법」(이하 “법”이라 한다)에 따른 사항을 정한다.')];
    expect(refs('시행령 제3조제1항에 따른다.', { more })).toEqual(['도서관법 시행령 제3조']);
  });

  it('is not the source itself where a word for the rules of others stands alone and what it means was not read', () => {
    expect(refs('시행령 제3조제1항 및 제5조에 따른다.')).toEqual([]);
    expect(refs('이 경우 법 제4조를 준용한다.')).toEqual([]);
    // The one act named so far is meant.
    expect(refs('「도서관법」에 따른 자료는 법 제4조를 준용한다.')).toEqual(['도서관법', '도서관법 제4조']);
    // A decree calls itself so.
    expect(refs('영 제3조에 따른다.', { title: '도서관법 시행령' })).toEqual(['제3조']);
  });

  it('is what the answer it stands in calls so, in a collection of answers', () => {
    const answer = (key: string, text: string): PassageRead => ({ key, kind: 'section', text });
    const passages = [
      answer('1. 대출#1', '「도서관법」(이하 ‘법’이라 함) 제3조는 대출을 정한다.'),
      answer('1. 대출#2', '따라서 법 제5조에 따른다.'),
      answer('2. 관람', '법 제7조에 따른다.'),
    ];
    const naming = namingOf('도서관 질의응답집', passages);
    const said = (i: number) => refsOf(passages[i]!, naming).map((r) => [r.printed, r.place].filter(Boolean).join(' '));
    expect(said(1)).toEqual(['도서관법 제5조']);
    expect(said(2)).toEqual([]);
  });

  it('is what a decree calls its act without saying so', () => {
    expect(refs('법 제9조제2항에서 정하는 사람을 말한다.', { title: '도서관법 시행령' })).toEqual(['도서관법 제9조']);
  });

  it('is the last one named of the kind said, for "위 훈령", "같은 영" and "이 훈령" in a collection', () => {
    const inCollection = (text: string) => {
      const answer = { key: '대출 › 3', kind: 'section', text };
      return refsOf(answer, namingOf('가람시 도서관 해석집', [answer])).map((r) =>
        [r.printed, r.place].filter(Boolean).join(' '),
      );
    };
    expect(inCollection('「열람실 관리 훈령」 제4조와 「도서관법」 제2조를 보면, 위 훈령 제8조가 적용된다.')).toEqual([
      '열람실 관리 훈령',
      '열람실 관리 훈령 제4조',
      '도서관법',
      '도서관법 제2조',
      '열람실 관리 훈령 제8조',
    ]);
    expect(inCollection('「열람실 관리 훈령」 제4조는 대상을 정하고, 이 훈령 제8조는 범위를 정한다.')).toEqual([
      '열람실 관리 훈령',
      '열람실 관리 훈령 제4조',
      '열람실 관리 훈령 제8조',
    ]);
    // "위 법" is an act; "동법" just after a directive may be either.
    expect(inCollection('「도서관법」 제2조, 「열람실 관리 훈령」 제4조와 위 법 제7조를 본다.').at(-1)).toBe(
      '도서관법 제7조',
    );
    expect(inCollection('「도서관법」 제2조, 「열람실 관리 훈령」 제4조와 동법 제7조를 본다.').at(-1)).toBe(
      '열람실 관리 훈령 제4조',
    );
    // Of an act alone, "위 훈령" is none that was named.
    expect(inCollection('「도서관법」 제2조와 위 훈령 제8조를 본다.')).toEqual(['도서관법', '도서관법 제2조']);
  });

  it('is a decree with a name of its own', () => {
    expect(refs('「도서관법」 제2조와 사서공무원임용령 제9조의2를 본다.')).toEqual([
      '도서관법',
      '도서관법 제2조',
      '사서공무원임용령 제9조의2',
    ]);
    expect(refs('사서공무원임용령 제9조와 임용령 제11조를 본다.')).toEqual([
      '사서공무원임용령 제9조',
      '사서공무원임용령 제11조',
    ]);
    expect(refs('시장의 명령 제3조')).toEqual(['제3조']);
  });

  it('is none where an amendment tells which number an article had', () => {
    expect(refs('회원의 자격을 정한다.\n[종전 제4조는 제5조로 이동 <2021. 3. 2.>]')).toEqual([]);
    expect(refs('제5조에 따른다.\n[제7조에서 이동, 종전 제3조는 제4조로 이동 <2021. 3. 2.>]')).toEqual(['제5조']);
  });

  it('is the last one named, for "같은 법" and "동법 시행령"', () => {
    expect(refs('「도서관법」 제3조와 같은 법 제5조, 동법 시행령 제7조를 준용한다.')).toEqual([
      '도서관법',
      '도서관법 제3조',
      '도서관법 제5조',
      '도서관법 시행령 제7조',
    ]);
  });
});

describe('a place with no name', () => {
  it('is of the source named just before it in a list, and each article of a range is named', () => {
    expect(refs('「도서관법」 제30조, 제32조 및 제34조부터 제36조까지')).toEqual([
      '도서관법',
      '도서관법 제30조',
      '도서관법 제32조',
      '도서관법 제34조',
      '도서관법 제35조',
      '도서관법 제36조',
    ]);
  });

  it('is of the source itself, where it has such an article', () => {
    expect(refs('제3조에 따른 신청은 이 규정 제5조의 절차를 따른다. 제88조는 적용하지 않는다.')).toEqual([
      '제3조',
      '제5조',
    ]);
  });

  it('is no reference where it heads an article, or stands in an addendum that changes another rule', () => {
    expect(refs('제3조(대출 기한) 대출 기한은 두 주로 한다.')).toEqual([]);
    expect(
      refs('부칙\n제1조(시행일) 이 규정은 공포한 날부터 시행한다.\n제3조 중 “두 주”를 “석 주”로 한다.', {
        kind: 'addendum',
      }),
    ).toEqual([]);
  });

  it('is not made of what an order is issued as, nor of money', () => {
    expect(refs('대통령령으로 정하는 바에 따라 예산 28조원을 쓴다.')).toEqual([]);
  });
});

describe('the names of a source', () => {
  it('are its title and the short name it is printed with', () => {
    expect(namesOfTitle('공공시설의 이용에 관한 법률 ( 약칭: 공공시설법 )')).toEqual([
      '공공시설의이용에관한법률',
      '공공시설법',
    ]);
    expect(namesOfTitle('도서관 운영 편람 (제3판)')).toEqual(['도서관운영편람']);
  });
});

describe('the places a query asks for', () => {
  const keys = (q: string) => placesIn(q).places.map((p) => [p.before, ...p.keys]);

  it('are read however the number is typed', () => {
    expect(keys('도서관법 28조')).toEqual([['도서관법', '제28조']]);
    expect(keys('도서관법 제 28 조의 2')).toEqual([['도서관법', '제28조의2']]);
    expect(keys('도서관법28조가 뭐야')).toEqual([['도서관법', '제28조']]);
    expect(keys('도서관 규정 별지 제5호 서식')).toEqual([['도서관 규정', '별지 5']]);
    expect(keys('도서관 규정 3장 요약')).toEqual([['도서관 규정', '제3장']]);
  });

  it('are every one of a list or a range, each with the name before it', () => {
    expect(keys('도서관법 27, 28조')).toEqual([['도서관법', '제27조', '제28조']]);
    expect(keys('도서관법 27~29조')).toEqual([['도서관법', '제27조', '제28조', '제29조']]);
    expect(keys('도서관법 28조랑 박물관법 3조')).toEqual([
      ['도서관법', '제28조'],
      ['박물관법', '제3조'],
    ]);
  });

  it('are asked for down to the paragraph, and an addendum by its articles', () => {
    const parts = (q: string) => placesIn(q).places.map((p) => [p.keys.at(-1), p.part]);
    expect(parts('도서관법 28조 2항')).toEqual([['제28조', { paragraph: 2 }]]);
    expect(parts('도서관법 제28조제1항제3호와 제30조')).toEqual([
      ['제28조', { paragraph: 1, item: '3' }],
      ['제30조', undefined],
    ]);
    expect(parts('도서관법 부칙 2조')).toEqual([['부칙', { article: '제2조' }]]);
  });

  it('take no name from what joins one to the next', () => {
    expect(keys('도서관법 제26조부터 제28조까지')).toEqual([
      ['도서관법', '제26조'],
      ['', '제27조', '제28조'],
    ]);
  });

  it('are not money, nor a word that begins so', () => {
    expect(keys('예산 28조원 집행')).toEqual([]);
    expect(keys('2조치 사항')).toEqual([]);
  });

  it('are of a source whose title holds the words typed, in their order', () => {
    expect(holdsWords('가람시도서관운영및대출규정', ['도서관', '규정에서'])).toBe(true);
    expect(holdsWords('가람시도서관운영및대출규정', ['규정', '도서관'])).toBe(false);
    expect(nameRuns('도서관 규정에서')[0]!.norms).toContain('도서관규정');
  });
});

describe('words that end as a name of a rule does and name none', () => {
  it('are a way of doing something, and the time of a notice', () => {
    expect(refs('회원정보의 파기방법 제13조에 따른다.')).toEqual([]);
    expect(refs('모집공고시 제11조에 따른 사항을 알린다.')).toEqual(['제11조']);
  });

  it('are the title of an appendix, with the article of its own source beside it', () => {
    expect(refs('등록번호 표시방법(제3조제2항 관련)\n| 가 | 나 |', { kind: 'appendix' })).toEqual(['제3조']);
    expect(refs('근무자 안전규칙(제5조, 제7조 관련)', { kind: 'appendix' })).toEqual(['제5조', '제7조']);
    expect(refs('「도서관법」(제3조 관련)')).toEqual(['도서관법', '도서관법 제3조']);
  });
});
