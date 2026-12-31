/**
 * How much of a passage the lines that cite it carry (compile/write/carried.ts, linesCarried and carriedBy): the measure a
 * page is held to when it is written and a document when its coverage is taken (compile/coverage.ts).
 */
import { describe, expect, it } from 'vitest';
import {
  addsIn,
  carriedBy,
  citedLines,
  findGaps,
  linesCarried,
  markedIn,
  onlyItsName,
  withoutBareNames,
  withoutRowsHad,
} from '../src/compile/write/carried.ts';
import { writtenOut } from '../src/compile/write/evidence.ts';
import { exempt, standingOf } from '../src/compile/write/lines.ts';

const rule = [
  '제12조(특별휴가) 특별휴가는 30일 이내로 하며 소속 부서장이 허가한다.',
  '다만 부득이한 사유가 있으면 10일의 범위에서 한 차례 연장할 수 있다.',
].join('\n');

describe('messages people wrote one another', () => {
  const talk = {
    id: 'seg_t',
    document_id: 'doc_t',
    label: '2026-03-14',
    path: [],
    text: [
      '[09:02] Mara Quill: Boiler inspection moved to Thursday 10:00',
      '[09:03] Mara Quill: 2026-03-14 09:01:12 WARN pump-2 pressure 1.8 below 2.0',
      '[09:04] Teo Lind: ok. who tells the tenants?',
    ].join('\n'),
    shown: '',
    tokens: 60,
    role: 'current' as const,
    talk: true,
  };

  it('are owed a mention, and no line by itself', () => {
    expect(findGaps('The boiler is inspected on Thursday.', '', [talk])).toEqual([
      { ev: talk, lines: [], covered: 0, brief: true },
    ]);
    const page = 'Mara Quill moved the boiler inspection to Thursday.[@seg_t]';
    expect(findGaps(page, '', [talk])).toEqual([]);
    expect(findGaps(page, '', [{ ...talk, talk: false }])[0]!.lines).toHaveLength(2);
    expect(carriedBy(page, '', [talk])).toEqual({ lines: 0, carried: 0 });
  });
});

describe('a passage that lists people', () => {
  const ev = (more: object) => ({
    id: 'seg_a',
    document_id: 'doc_a',
    label: 'Directory',
    path: [],
    text: [
      '| Division | Surname | First name | Post |',
      '|---|---|---|---|',
      '| Finance | Walsh | Vera | Finance Director |',
      '| Finance | Novak | Susan | Accounts Payable Manager |',
      'Between 18:00 and 08:00 the switchboard forwards every call to the duty engineer.',
    ].join('\n'),
    shown: '',
    tokens: 80,
    role: 'current' as const,
    ...more,
  });
  const page = 'The directory gives the division, surname, first name and post of each.[@seg_a]';

  it('is owed by a page for all but the lines of its people', () => {
    const missing = (e: ReturnType<typeof ev>) => findGaps(page, '', [e]).flatMap((g) => g.lines);
    expect(missing(ev({}))).toContain('| Finance | Novak | Susan | Accounts Payable Manager |');
    expect(missing(ev({ lists: ['Vera Walsh', 'Susan Novak'] }))).toEqual([
      'Between 18:00 and 08:00 the switchboard forwards every call to the duty engineer.',
    ]);
    expect(carriedBy(page, '', [ev({ lists: ['Vera Walsh', 'Susan Novak'] })])).toEqual({ lines: 1, carried: 0 });
  });

  it('is not asked for at all where it holds nothing but telephone numbers', () => {
    const bare = ev({ label: 'Telephone', text: 'Telephone\n- 020 7946 1000' });
    expect(findGaps('The office is open.', '', [bare])).toEqual([]);
    // Whose they are may be said, and saying it is enough.
    const useful = ev({ label: 'Useful numbers', text: 'Useful numbers\n- Reception: 020 7946 1000' });
    expect(findGaps('The office is open.', '', [useful])).toHaveLength(1);
    expect(findGaps('Useful numbers are listed for Reception.[@seg_a]', '', [useful])).toEqual([]);
    const post = ev({
      label: 'Post room',
      text: 'Post room\nParcels are handed out in the morning. Call 020 7946 1000.',
    });
    expect(findGaps('The office is open.', '', [post])).toHaveLength(1);
  });
});

describe('the lines of a passage a page carries', () => {
  it('asks for no telephone number or address, which a page may not hold, and for what stands beside it', () => {
    const line = 'Chief People Officer: Amara Ito, 020 7946 1240, aito@larkfield.example';
    expect(linesCarried(line, 'The Chief People Officer is Amara Ito.').missing).toEqual([]);
    expect(linesCarried(line, 'The department recruits.').missing).toHaveLength(1);
    expect(linesCarried('020 7946 1240', 'The department recruits.').lines).toBe(0);
  });

  it('asks for no head of a table told in sentences, and knows a date however it is written', () => {
    const table =
      '| 할 일 | 맡은 사람 | 기한 |\n|---|---|---|\n| 매출 자료 정리 | 김민수 사원(해외사업팀) | 2027. 1. 8. |';
    expect(linesCarried(table, '매출 자료 정리는 해외사업팀 김민수 사원이 2027년 1월 8일까지 한다.').missing).toEqual(
      [],
    );
    expect(linesCarried(table, '매출 자료 정리는 해외사업팀 김민수 사원이 한다.').missing).toHaveLength(1);
    // Told by the figures under it where the passage has no rule; of a table of words alone, any row may be the first.
    const bare = '| 맡은 업무의 이름 | 맡은 사람의 이름 | 마치는 날 |\n| 매출 자료 정리 | 김민수 사원 | 2027. 1. 8. |';
    expect(linesCarried(bare, '매출 자료 정리는 김민수 사원이 2027년 1월 8일까지 한다.').missing).toEqual([]);
    expect(linesCarried(bare.replace('2027. 1. 8.', '연초'), '자료 정리').missing).toHaveLength(2);
  });

  it('asks for no paper size printed at the foot of a form, and for one that is a rule', () => {
    const lines = (text: string) => linesCarried(text, '없음').missing;
    expect(
      lines('210mm×297mm[백상지(80g/㎡) 또는 중질지(80g/㎡)]\n| 210㎜×297㎜(보존용지(2종) 70g/㎡) | 〃 |'),
    ).toEqual([]);
    expect(lines('평가 위원의 소속과 성명을 쓴다 210mm×297mm[백상지 80g/㎡]')).toEqual([
      '평가 위원의 소속과 성명을 쓴다',
    ]);
    const rule = '표지는 210mm×297mm 백상지 80g/㎡로 만들고 등을 풀로 붙인다';
    expect(lines(rule)).toEqual([rule]);
  });
  it('counts a line carried when its words and its figures are in the lines citing it', () => {
    const c = linesCarried(
      rule,
      '특별휴가는 30일 이내로 하고 소속 부서장이 허가한다.[@seg_a] 부득이한 사유가 있으면 10일의 범위에서 한 차례 연장할 수 있다.[@seg_a]',
    );
    expect(c).toMatchObject({ lines: 2, carried: 2, missing: [], figures: 2, figuresCarried: 2 });
  });

  it('finds a line left out, and a line whose figure is absent though its words are there', () => {
    const one = linesCarried(rule, '특별휴가는 30일 이내로 하며 소속 부서장이 허가한다.[@seg_a]');
    expect(one).toMatchObject({ lines: 2, carried: 1 });
    expect(one.missing).toEqual(['다만 부득이한 사유가 있으면 10일의 범위에서 한 차례 연장할 수 있다.']);
    const noFigure = linesCarried(
      rule,
      '특별휴가는 이내로 하며 소속 부서장이 허가한다.[@seg_a] 다만 부득이한 사유가 있으면 10일의 범위에서 한 차례 연장할 수 있다.[@seg_a]',
    );
    expect(noFigure).toMatchObject({ lines: 2, carried: 1, figures: 2, figuresCarried: 1 });
  });

  it('does not ask a page for the moment a paragraph of a recording was said', () => {
    const c = linesCarried(
      '[0:00] 어린이 자료실 공사는 3월 12일에 시작한다.\n[1:04:46] 반납함 고장 신고가 이번 달에 7건 있었다.',
      '어린이 자료실 공사는 3월 12일에 시작한다[@seg_a]. 반납함 고장 신고가 이번 달에 7건 있었다[@seg_a].',
    );
    expect(c).toMatchObject({ lines: 2, carried: 2, missing: [], figures: 3, figuresCarried: 3 });
  });

  it('does not ask a page for when a paragraph was amended, nor for what number the article had', () => {
    const amended = [
      '제12조(특별휴가) ① 특별휴가는 소속 부서장이 허가한다. <개정 2019. 3. 5., 2024. 10. 1.>',
      '② 휴가를 마치면 사흘 안에 결과를 알린다. <신설 2024. 10. 1.>',
      '[전문개정 2019. 3. 5.]',
      '[종전 제12조의2는 제12조의3으로 이동 <2024. 10. 1.>]',
    ].join('\n');
    const page = '특별휴가는 소속 부서장이 허가한다.[@seg_a] 휴가를 마치면 사흘 안에 결과를 알린다.[@seg_a]';
    expect(linesCarried(amended, page)).toMatchObject({ lines: 2, carried: 2, missing: [], figures: 0 });
    // A date the paragraph itself sets is still owed.
    expect(linesCarried('① 이 규정은 2024. 10. 1.부터 새로 임용한 사람에게 적용한다.', page).missing).toHaveLength(1);
  });

  it('counts the rows of a table apart, and passes over the rule under its head', () => {
    const table = [
      '| 구분 | 최저자본금 | 비금융주력자 한도 |',
      '| --- | --- | --- |',
      '| 시중은행 | 1,000억원 | 4% |',
      '| 지방은행 | 250억원 | 15% |',
      '| 인터넷은행 | 250억원 | 34% |',
    ].join('\n');
    const c = linesCarried(
      table,
      '최저자본금은 시중은행 1,000억원, 지방은행 250억원이고 비금융주력자 한도는 시중은행 4%, 지방은행 15%이다.[@seg_t] 구분별 최저자본금과 비금융주력자 한도는 다음과 같다.[@seg_t]',
    );
    expect(c.rows).toBe(3);
    // The row of the internet banks was left out: its 34% is nowhere.
    expect(c.rowsCarried).toBe(2);
    expect(c.missing).toEqual(['| 인터넷은행 | 250억원 | 34% |']);
  });

  it('counts nothing carried of a passage no line cites', () => {
    expect(linesCarried(rule, '')).toMatchObject({ lines: 2, carried: 0, lost: expect.any(Number) });
  });

  it('looks for a line in another script than the page by its figures alone', () => {
    // A Korean rule on an English page: no pair of letters is shared, however faithfully it was carried over.
    const english =
      'Special leave is granted by the head of the department for up to 30 days.[@seg_a] It may be extended once, by up to 10 days, for unavoidable reasons.[@seg_a]';
    expect(linesCarried(rule, english)).toMatchObject({ lines: 2, carried: 2, missing: [] });
    // Without the second figure, the second line is the one left out.
    const short = linesCarried(
      rule,
      'Special leave is granted by the head of the department for up to 30 days.[@seg_a]',
    );
    expect(short).toMatchObject({ lines: 2, carried: 1 });
    expect(short.missing).toEqual(['다만 부득이한 사유가 있으면 10일의 범위에서 한 차례 연장할 수 있다.']);
  });

  it('does not look for a line in another script that has no figure: there is nothing to look for it by', () => {
    const source = [
      '이 규정은 가람시 직원의 휴가에 관한 사항을 정함을 목적으로 한다.',
      '특별휴가는 30일 이내로 한다.',
    ].join('\n');
    const c = linesCarried(source, 'Special leave runs to 30 days at most.[@seg_a]');
    expect(c).toMatchObject({ lines: 1, carried: 1 });
  });

  it('skips lines too short to say anything', () => {
    expect(linesCarried('제1장 총칙\n휴가', '')).toMatchObject({ lines: 0, carried: 0 });
  });
});

describe('what a page carries of the passages it owes', () => {
  const owed = [
    { id: 'seg_a', text: rule },
    { id: 'seg_b', text: '휴가 중 연락처를 소속 부서에 알려야 하며 복귀 예정일을 지켜야 한다.' },
  ];

  it('adds up the lines of every passage owed', () => {
    const body =
      '특별휴가는 30일 이내로 하며 소속 부서장이 허가한다.[@seg_a]\n다만 부득이한 사유가 있으면 10일의 범위에서 한 차례 연장할 수 있다.[@seg_a]';
    expect(carriedBy(body, '', owed)).toEqual({ lines: 3, carried: 2 });
  });

  it('takes a passage shown whole as carried word for word', () => {
    expect(carriedBy('## 원문\n\n{{원문:seg_b}}', '', owed)).toEqual({ lines: 3, carried: 1 });
  });

  it('reads the lead with the body', () => {
    expect(carriedBy('', '특별휴가는 30일 이내로 하며 소속 부서장이 허가한다.[@seg_a]', owed).carried).toBe(1);
  });
});

describe('what is written out rather than shown whole', () => {
  it('is a passage of prose, whatever its length', () => {
    expect(
      writtenOut({
        kind: 'section',
        text: '금융회사들은 새로운 환경변화에 따라 금융의 역할을 재정립해야 한다.\n녹색채권 발행이 늘어날 것이다.',
      }),
    ).toBe(true);
    expect(writtenOut({ text: 'The council approved the plan after two readings.' })).toBe(true);
  });

  it('is not a picture, the text of a rule, or a passage that is mostly a table', () => {
    expect(writtenOut({ kind: 'figure', text: '[그림] 선형 그래프' })).toBe(false);
    expect(writtenOut({ text: '[그림] 막대 그래프로, 2024년 매출을 보여 준다.' })).toBe(false);
    expect(
      writtenOut({ kind: 'article', text: '제3조(점검 주기) 보안점검관은 분기마다 1회 사무실 보안점검을 실시한다.' }),
    ).toBe(false);
    expect(
      writtenOut({
        kind: 'section',
        text: '3. 총지출 (단위: 조원)\n| 구분 | 2023 | 2024 |\n| --- | --- | --- |\n| 총지출 | 638.7 | 656.6 |',
      }),
    ).toBe(false);
  });
});

describe('the additions a reply gives', () => {
  const reply =
    '<add section="대출">\n- 한 사람이 다섯 권까지 빌린다.[S1]\n</add>\n<add section="이용">\n| 월 | 대출 |\n| --- | --- |\n| 1월 | 120 |[S2]\n| 2월 | 1';
  const said = (truncated: boolean) => addsIn(reply, truncated).map((m) => [m[1], m[2]!.trim().split('\n').at(-1)]);

  it('keeps the whole lines of one the reply ran out of room in', () => {
    expect(said(true)).toEqual([
      ['대출', '- 한 사람이 다섯 권까지 빌린다.[S1]'],
      ['이용', '| 1월 | 120 |[S2]'],
    ]);
    expect(said(false)).toHaveLength(1);
  });
});

describe('what a page still owes of its passages', () => {
  const ev = (id: string, label: string, text: string) => ({ id, label, text }) as never;

  it('owes nothing of a passage that is only its own heading, and the clauses under it as usual', () => {
    const heading = ev('seg_h', '5. Site requirements', '5. Site requirements');
    const clause = ev('seg_c', '5.1 Ground', '5.1 Ground\nThe ground must be level within 2 cm over the footprint.');
    expect(onlyItsName(heading)).toBe(true);
    expect(onlyItsName(clause)).toBe(false);
    expect(findGaps('A page that says nothing of either.', '', [heading, clause]).map((g) => g.ev.id)).toEqual([
      'seg_c',
    ]);
  });
});

describe('a section of an overview that has the name of its page and nothing of it', () => {
  const passages = new Map([
    [
      'seg_a',
      {
        text: '제5조(조기 반납) ① 대출 기간이 끝나기 전에 자료를 돌려주면 다음 대출의 연장 횟수를 하나 더한다.\n② 분관에 돌려준 자료도 같다.',
      },
    ],
    [
      'seg_b',
      {
        text: '제6조(연체) 돌려주지 않은 자료가 있으면 그 자료를 돌려줄 때까지 새로 빌릴 수 없고, 연체한 날수만큼 대출을 멈춘다.',
      },
    ],
    [
      'seg_e',
      {
        text: 'Late returns. A borrower with an overdue item may not borrow again until it has been returned to any branch.',
      },
    ],
  ]);
  const said = '## 연체\n\n연체한 자료를 돌려줄 때까지 새로 빌릴 수 없고, 연체한 날수만큼 대출을 멈춘다[@seg_b].';

  it('is taken back to be asked for, and what it said returns where nothing better came', () => {
    for (const stub of [
      '이 글은 조기 반납에 관한 사항을 다룬다[@seg_a].\n\n- 조기 반납은 이 규정에서 정한다[@seg_a].',
      '- 제5조에 따른 조기 반납은 이 규정에서 정한다[@seg_a].',
    ]) {
      const out = withoutBareNames(`## 조기 반납\n\n${stub}\n\n${said}`, passages, '별빛도서관 대출 규정');
      expect(out.bare).toEqual(['seg_a']);
      expect(out.body).not.toContain('조기 반납은');
      expect(out.body).toContain(said);
      expect(out.put(out.body)).toContain(stub);
      const better = out.body.replace('## 조기 반납\n', '## 조기 반납\n\n일찍 돌려주면 연장 횟수가 는다[@seg_a].');
      expect(out.put(better).replace(/\n+/g, '\n')).toBe(better.replace(/\n+/g, '\n'));
    }
    const english = withoutBareNames(
      '## Late returns\n\nThis part covers matters concerning late returns.[@seg_e]',
      passages,
      'Lending rules',
    );
    expect(english.bare).toEqual(['seg_e']);
  });

  it('is left alone when it says something: words of its own, a line of the passage, a figure, or a table', () => {
    for (const body of [
      said,
      '## 조기 반납\n\n분관에 돌려준 자료도 같다[@seg_a].',
      '## 조기 반납\n\n조기 반납은 2회까지다[@seg_a].',
      '## 조기 반납\n\n| 조기 반납 | 연장 |\n| --- | --- |\n| 분관 | 같음 [@seg_a] |',
      '## 다른 자료\n\n다른 자료도 있다[@seg_x].',
    ])
      expect(withoutBareNames(body, passages, '별빛도서관 대출 규정')).toMatchObject({ body, bare: [] });
  });
});

describe('the page before, as its writer is shown it', () => {
  const body = [
    '## 분실 유형별 배상',
    '',
    '유형마다 배상 수준이 정해져 있다[@seg_old].',
    '',
    '| 유형 | 전액 | 반액 |',
    '|---|---|---|',
    '| 우산을 잃어버림 | ◉ | [@seg_old] |',
    '',
    '**고의로 한 경우**',
    '',
    '| 금액 | 1만원 미만 |',
    '|---|---|',
    '| 배상 | 전액 [@seg_old] |',
    '',
    '## 신청',
    '',
    '| 창구 | 시간 |',
    '|---|---|',
    '| 본관 | 9시 [@seg_new] |',
  ].join('\n');

  it('has no column names over rows that are gone, nor labels over nothing', () => {
    expect(
      standingOf(body, (id) => id === 'seg_new')
        .split('\n')
        .filter(Boolean),
    ).toEqual(['## 분실 유형별 배상', '## 신청', '| 창구 | 시간 |', '|---|---|', '| 본관 | 9시 [@seg_new] |']);
  });

  it('is whole where every passage stands, and nothing where none does', () => {
    expect(standingOf(body, () => true)).toBe(body);
    expect(standingOf(body, () => false)).toBe('');
  });
});

describe('what a page is asked to add', () => {
  const forms = [
    '[Form 2] Berth receipt',
    '| Vessel | Length |',
    '[Form 3] Mooring log',
    '| Keeper | Hours on watch |',
  ].join('\n');

  it('is marked in its passage, under the form it is a field of', () => {
    expect(markedIn(forms, ['| Keeper | Hours on watch |'])).toBe(
      [
        '  [Form 2] Berth receipt',
        '  | Vessel | Length |',
        '  [Form 3] Mooring log',
        '▶ | Keeper | Hours on watch |',
      ].join('\n'),
    );
  });

  it('leaves the moment of a recording beside the line that is missing', () => {
    expect(markedIn('[0:12] The kiln is fired twice a week.', ['The kiln is fired twice a week.'])).toBe(
      '▶ [0:12] The kiln is fired twice a week.',
    );
  });
});

describe('a table of keys and what they do', () => {
  const passage = {
    id: 'seg_k',
    text: [
      'Trim the sails',
      '| Action at the winch | Key |',
      '| Haul in the mainsail | h |',
      '| Let it out again | l |',
    ].join('\n'),
  };
  const page = [
    '| Action at the winch | Key |',
    '|---|---|',
    '| Haul in the mainsail | h[@seg_k] |',
    '| Let it out again | l[@seg_k] |',
  ].join('\n');

  it('is carried with its head, which cites nothing', () => {
    expect(carriedBy(page, 'Trim the sails with two keys.[@seg_k]', [passage])).toEqual({ lines: 4, carried: 4 });
    expect(citedLines(page)[0]).toEqual({ line: '| Action at the winch | Key |', ids: ['seg_k'] });
  });

  it('is not put on the page again by an answer that gives it whole', () => {
    const lines = page.split('\n');
    expect(withoutRowsHad(`Two keys do it.[@seg_k]\n${page}`, lines)).toBe('Two keys do it.[@seg_k]');
    expect(withoutRowsHad(`${page}\n| Reef it before a squall | r[@seg_k] |`, lines)).toBe(
      '| Action at the winch | Key |\n|---|---|\n| Reef it before a squall | r[@seg_k] |',
    );
  });

  it('has what a block of code says told by the line over it', () => {
    expect(citedLines('To haul in:[@seg_k]\n\n```\nwinch h\n```\nDone.').map((l) => l.ids.length)).toEqual([
      1, 0, 1, 1, 1, 0,
    ]);
  });
});

describe('a line that needs no citation', () => {
  it('is a label over a table, however long, and not a sentence in bold', () => {
    expect(exempt('**대여한 책을 기한 안에 돌려주지 못한 사람에게 적용하는 경우**', '')).toBe(true);
    expect(exempt('**Where the keeper did not take the care that was called for**', '')).toBe(true);
    expect(exempt('**서고 안에서는 불을 피우는 기구를 어떤 경우에도 쓰지 않는다.**', '')).toBe(false);
  });
});
