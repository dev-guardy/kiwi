import { describe, expect, it } from 'vitest';
import {
  asPageTitle,
  bigrams,
  cleanText,
  diceSimilarity,
  normForHash,
  normName,
  openingWords,
  sourceAndPassage,
} from '../src/util/text.ts';

describe('normForHash', () => {
  it('treats typesetting differences as the same text', () => {
    const hwp = '제5조(근무명령) ① 각 부서장등은 「가람시 공무원 수당 규정」 제15조에 따라 접수ㆍ처리한다.';
    const pdf = '제5조(근무명령)  ①각 부서장등은 ｢가람시 공무원 수당 규정｣ 제15조에 따라 접수·처리한다 .';
    expect(normForHash(pdf)).toBe(normForHash(hwp));
  });

  it('keeps what changes a number', () => {
    expect(normForHash('매년 9월 31일까지')).not.toBe(normForHash('매년 9월 30일까지'));
    expect(normForHash('1.5배')).not.toBe(normForHash('15배'));
    expect(normForHash('1,000원')).not.toBe(normForHash('1000원')); // a comma between digits is kept
    expect(normForHash('10~20명')).not.toBe(normForHash('1020명'));
    expect(normForHash('50%')).not.toBe(normForHash('50'));
  });

  it('keeps a change of wording', () => {
    expect(normForHash('기획재정부장관')).not.toBe(normForHash('기획예산처장관'));
  });
});

describe('similarity', () => {
  it('is 1 for the same text and low for unrelated text', () => {
    const a = bigrams('각 부서장등은 매 분기별로 인건비 예산집행현황을 보고하여야 한다');
    expect(diceSimilarity(a, a)).toBe(1);
    expect(diceSimilarity(a, bigrams('당직근무자는 당직실에서 근무한다'))).toBeLessThan(0.3);
  });
});

describe('normName', () => {
  it('matches names written with different spacing and marks', () => {
    expect(normName('가람시 기록관리 규정')).toBe(normName('가람시기록관리규정'));
    expect(normName('접수ㆍ처리')).toBe(normName('접수·처리'));
  });
});

describe('a name set as a page title', () => {
  it('takes a capital where a source wrote the term in running text', () => {
    expect(asPageTitle('risk tolerance')).toBe('Risk tolerance');
    expect(asPageTitle('zero trust architecture')).toBe('Zero trust architecture');
  });
  it('keeps a name cased on purpose, a capital already there, and other scripts', () => {
    for (const name of [
      'iPhone sales',
      'pH',
      'mRNA vaccines',
      'x86 servers',
      'Risk tolerance',
      'GOVERN function',
      '위험 허용도',
      '',
    ])
      expect(asPageTitle(name)).toBe(name);
  });
  it('names the same page as before', () => {
    expect(normName(asPageTitle('residual risk'))).toBe(normName('residual risk'));
  });
});

describe('cleanText', () => {
  it('takes out the zero-width characters, each on its own', () => {
    // U+200B, U+200C, U+200D (the joiner) and U+FEFF go; U+200A and U+200E, next to them in Unicode, stay.
    expect(cleanText('\ufeff접\u200b수\u200c처\u200d리')).toBe('접수처리');
    expect(cleanText('a\u200ab\u200ec')).toBe('a\u200ab\u200ec');
  });
});

describe('header written date first', () => {
  it('reads the edition from an internal guideline', async () => {
    const { readHeader } = await import('../src/segment/segmenter.ts');
    const lines = [
      '인사팀 내부 기록물 취급 지침',
      '',
      '제정 2026. 11. 2. 인사팀 내부지침 제7호',
      '개정 2026. 12. 1. 인사팀 내부지침 제9호',
      '',
      '제1조(목적) …',
    ].map((text) => ({ text }) as never);
    const h = readHeader(lines);
    expect(h.rule_no).toBe('제9호');
    expect(h.issued_date).toBe('2026-12-01');
    expect(h.history?.length).toBe(2);
    // 내부지침 is the kind of rule: 인사팀 issued it. The enactment keeps its name as printed.
    expect(h.issuer).toBe('인사팀');
    expect(h.origin).toBe('인사팀 내부지침 제7호');
  });

  it('takes no entry of the contents for a title, and finds the name in a cover set out as a table', async () => {
    const { readHeader } = await import('../src/segment/segmenter.ts');
    const lines = (texts: string[]) => texts.map((text) => ({ text }) as never);
    // A first page in two columns, read as rows: the history and the title box on the left, the contents on the right.
    const h = readHeader(
      lines([
        '3-1-2-훈07',
        '제정 가람시 훈령 제12호(2008. 1. 23.) 일부 개정 가람시 훈령 제31호(2014. 12. 31.)',
        '제 4 장 물품의 출납 ······························ 27',
        '| | 가람시 물품관리 훈령 | 부 | | ··························· | | 43 |',
        '| | 목 차 | 별 지 | 칙 | ···························· | | 47 |',
        '| 제 1 장 총 | 칙 ··········· 3 | | |',
        '제1조(목적) 이 훈령은 …',
      ]),
    );
    expect(h.title).toBe('가람시 물품관리 훈령');
    expect(h.rule_no).toBe('제31호');
    // A label in a cell is no title; the first plain line still stands in when nothing is named.
    expect(readHeader(lines(['| 관련 규정 | 없음 |', '시설 점검 안내', '제1조(목적) …'])).title).toBe('시설 점검 안내');
  });

  it('takes a date of effect from one line, not from a heading over a date', async () => {
    const { readHeader } = await import('../src/segment/segmenter.ts');
    const lines = (texts: string[]) => texts.map((text) => ({ text }) as never);
    expect(
      readHeader(lines(['소식 제2호', '동부구 세칙 시행', '2026년 6월 1일부터 세칙이 시행되었습니다.'])).effective_date,
    ).toBeUndefined();
    expect(readHeader(lines(['업무 지시', '시행일: 2026. 6. 1.'])).effective_date).toBe('2026-06-01');
  });

  it("takes a file's own headline for its title however long it runs, not the short line under it", async () => {
    const { readHeader } = await import('../src/segment/segmenter.ts');
    const headline =
      'Sam Altman, the prodigy of Silicon Valley, is out at OpenAI after the board lost confidence in his ability to lead the company';
    expect(headline.length).toBeGreaterThan(80);
    // A news article as Markdown: its headline as the top-level heading, then where it is from.
    const article = [
      { text: headline, heading: 1 },
      { text: 'Source: Fortune' },
      { text: 'Published: 2023-11-18' },
      { text: 'The board of OpenAI said on Friday that it had removed its chief executive.' },
    ];
    expect(readHeader(article, headline).title).toBe(headline);
    // A long line that is no heading is prose, as before: the first short line stands for the title.
    expect(
      readHeader([{ text: headline }, { text: 'Quarterly notice' }, { text: 'Body text of the notice follows here.' }])
        .title,
    ).toBe('Quarterly notice');
    // A paragraph set as a heading is no headline.
    expect(
      readHeader([{ text: `${headline} ${headline} ${headline}`, heading: 1 }, { text: 'Quarterly notice' }]).title,
    ).toBe('Quarterly notice');
  });
});

describe('a short internal rule, as read off a scan', () => {
  const text = [
    '차량 운행 및 배차 관리 내규',
    '제정 2026. 9. 14. 수송지원반 내규 제7호',
    '제1조(목적) 이 내규는 배차에 관한 사항을 정함을 목적으로 한다.',
    '제2조(배차 신청) 차량을 사용하려는 부서는 운행 2일 전 16시까지 신청한다.',
    '제3조(운행 기록) 운전자는 운행기록부를 적는다.',
    '제4조(정비 주기) 정기 점검 주기는 다음 표와 같다.',
    '| 차종 | 정기 점검 |',
    '| 승용차 | 6개월 |',
    '부칙 이 내규는 2026년 10월 1일부터 시행한다.',
  ];
  it('dates the edition and keeps the addendum apart from the last article', async () => {
    const { segmentFile } = await import('../src/segment/segmenter.ts');
    const seg = segmentFile({ lines: text.map((t) => ({ text: t })), warnings: [] } as never);
    expect(seg.header.rule_no).toBe('제7호');
    expect(seg.header.issued_date).toBe('2026-09-14');
    expect(seg.header.revision_kind).toBe('제정');
    const last = seg.segments[seg.segments.length - 1]!;
    expect(last.kind).toBe('addendum');
    expect(last.label).toBe('부칙 1');
    expect(seg.segments.find((s) => s.label.startsWith('제4조'))!.text).not.toContain('부칙');
  });
});

describe('slides', () => {
  it('keeps a slide whole and names an untitled one by its first heading-like line', async () => {
    const { segmentFile } = await import('../src/segment/segmenter.ts');
    const lines = [
      { text: '슬라이드 1', heading: 2, page: 1 },
      { text: 'RoveDock 도킹 스테이션 소개', page: 1 },
      { text: '슬라이드 2', heading: 2, page: 2 },
      { text: 'Ⅰ. 서 론', page: 2 },
      { text: '보도에 세워진 킥보드가 보행자의 길을 막아 왔다', page: 2 },
      { text: '1. 추진 배경', page: 2 },
      { text: '도킹 스테이션은 주차 질서의 출발점을 제시하였다', page: 2 },
      { text: '추진 전략', heading: 2, page: 3 },
      { text: '- 설치 구역 확대', page: 3 },
    ];
    const seg = segmentFile({ lines, warnings: [] } as never);
    const labels = seg.segments.map((s) => s.label);
    expect(labels).toEqual(['슬라이드 1', '슬라이드 2 · Ⅰ. 서 론', '1. 추진 배경', '추진 전략']);
    expect(seg.segments[2]!.path).toEqual(['슬라이드 2 · Ⅰ. 서 론']);
    expect(seg.segments.every((s) => s.text.split('\n').length > 1)).toBe(true);
    // In a deck the numbering inside a slide does not divide it.
    const deck = segmentFile({ format: 'pptx', lines, warnings: [] } as never);
    expect(deck.segments.map((s) => s.label)).toEqual(['슬라이드 1', '슬라이드 2 · Ⅰ. 서 론', '추진 전략']);
    expect(deck.segments[1]!.text).toContain('1. 추진 배경');
  });
});

describe('numbers and layouts', () => {
  it('takes a year written short in the source for the year written out', async () => {
    const { inText } = await import('../src/compile/write/lines.ts');
    expect(inText('2018', '(’18년) 도킹 구역 40곳, 615억원')).toBe(true);
    expect(inText('2018', '(18년) 615억원')).toBe(true);
    expect(inText('2018', '18년도 예산')).toBe(true);
    expect(inText('2018', '근속 18년 이상인 사람')).toBe(false);
    expect(inText('2019', '(’18년) 도킹 구역 40곳')).toBe(false);
    expect(inText('615', '615억원')).toBe(true);
  });
  it('tells a slide that is a layout from a slide that is writing', async () => {
    const { laidOut } = await import('../src/parse/office.ts');
    const items = [
      '128억원',
      '1,416억원',
      '· 도크 설치',
      '· 충전 관리',
      '· 견인 연계',
      '· 이용자 교육 패키지',
      '시범운영',
      '도입기(1~3년)',
      '확산·정착기(3~7년)',
      '고도화',
    ];
    expect(laidOut([{ text: '슬라이드 4', heading: 2 }, ...items.map((text) => ({ text }))])).toBe(true);
    const prose = [
      '보도에 세워진 킥보드가 보행자의 길을 막아 왔다.',
      '도킹 스테이션은 주차 질서의 출발점을 제시하였다.',
      '공유 킥보드는 정해진 자리에 세워야 한다.',
      '설치 구역을 확대한다.',
      '충전 방식을 개편한다.',
      '이용자 참여형 안내를 늘린다.',
      '구청과 연계한다.',
      '견인 기준을 바꾼다.',
    ];
    expect(laidOut(prose.map((text) => ({ text })))).toBe(false);
    expect(laidOut([...items.map((text) => ({ text })), { text: '| 구분 | 금액 |', table: true }])).toBe(false);
    expect(laidOut(items.slice(0, 5).map((text) => ({ text })))).toBe(false);
  });
});

describe('descriptions', () => {
  it('takes a Markdown transcript of a scanned page apart into lines', async () => {
    const { linesOfTranscript } = await import('../src/llm/vision.ts');
    const md = [
      '```markdown',
      '# 차량 운행 및 배차 관리 내규',
      '',
      '**제1조(목적)** 이 내규는 배차 신청에 관한 사항을 정한다.',
      '',
      '| 차종 | 정기 점검 |',
      '|---|:---:|',
      '| 승용차 | 6개월 |',
      '|  |  |',
      '[그림: 차량 점검표 양식을 찍은 사진]',
      '---',
      '부칙 이 내규는 2026년 10월 1일부터 시행한다.',
      '```',
    ].join('\n');
    const r = linesOfTranscript(md);
    expect(r.lines).toEqual([
      '차량 운행 및 배차 관리 내규',
      '제1조(목적) 이 내규는 배차 신청에 관한 사항을 정한다.',
      '| 차종 | 정기 점검 |',
      '| 승용차 | 6개월 |',
      '부칙 이 내규는 2026년 10월 1일부터 시행한다.',
    ]);
    expect(r.figures).toEqual(['차량 점검표 양식을 찍은 사진']);
    // A list mark that belongs to the text stays; a row keeps an empty cell in its place.
    expect(linesOfTranscript('- 가. 첫째\n| 구분 |  | 비고 |').lines).toEqual(['- 가. 첫째', '| 구분 |  | 비고 |']);
  });
  it('takes out ideographs that leaked into a Korean description', async () => {
    const { koreanOnly } = await import('../src/llm/vision.ts');
    expect(koreanOnly("'도킹 확대 패키지' 지원方案的 개요를 보여줍니다.", '도킹 확대 패키지')).toBe(
      "'도킹 확대 패키지' 지원 개요를 보여줍니다.",
    );
    expect(koreanOnly('표지에 大韓民國이라고 적혀 있다.', '大韓民國 정부')).toBe('표지에 大韓民國이라고 적혀 있다.');
  });
});

describe('units', () => {
  it('does not take an embedded source or its label for a statement', async () => {
    const { units } = await import('../src/compile/markup.ts');
    const body = [
      '## 지원',
      '도킹 사업은 40개 구역을 지원한다.[@s1]',
      '',
      '**슬라이드 8의 그림**',
      '',
      '{{원문:seg_a1}}',
      '- {{원문:seg_b2}}',
      '**신청할 때 주의할 사항**',
      '신청은 온라인으로 한다.[@s2]',
    ].join('\n');
    expect(units(body).map((u) => u.text)).toEqual([
      '도킹 사업은 40개 구역을 지원한다.[@s1]',
      '**신청할 때 주의할 사항**',
      '신청은 온라인으로 한다.[@s2]',
    ]);
  });
});

describe('openingWords', () => {
  it('gives a short text whole, as one run of words', () => {
    expect(openingWords('거치대는\n40대가   설치되었다.', 80)).toBe('거치대는 40대가 설치되었다.');
  });

  it('cuts a long one at the end of a word, with an ellipsis', () => {
    const text =
      'A bay is one parking position of a dock. Each bay has a locking jaw, a charging contact and a status light.';
    const out = openingWords(text, 48);
    expect(out.length).toBeLessThanOrEqual(48);
    expect(out).toBe('A bay is one parking position of a dock. Each…');
  });
});

describe('sourceAndPassage', () => {
  it.each([
    ['Travel rules', 'Article 3 (Allowances)', 'Travel rules Article 3 (Allowances)'],
    // The passage is named by the title, or by a part of it.
    ['Parking near docks', 'Parking near docks (p. 1)', 'Parking near docks (p. 1)'],
    ['Quarterly report, first half', 'First half', 'Quarterly report, first half'],
    // The title is only spoken of in the passage's name: whose passage it is still has to be said.
    ['규정', '제3조(규정의 적용)', '규정 제3조(규정의 적용)'],
    ['', '제3조', '제3조'],
  ])('%s, %s', (title, label, said) => expect(sourceAndPassage(title, label)).toBe(said));
});
