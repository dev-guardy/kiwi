/**
 * How much of a passage the lines that cite it carry (compile/write/carried.ts, linesCarried and carriedBy): the measure a
 * page is held to when it is written and a document when its coverage is taken (compile/coverage.ts).
 */
import { describe, expect, it } from 'vitest';
import { carriedBy, findGaps, linesCarried, onlyItsName } from '../src/compile/write/carried.ts';
import { writtenOut } from '../src/compile/write/evidence.ts';

const rule = [
  '제12조(특별휴가) 특별휴가는 30일 이내로 하며 소속 부서장이 허가한다.',
  '다만 부득이한 사유가 있으면 10일의 범위에서 한 차례 연장할 수 있다.',
].join('\n');

describe('the lines of a passage a page carries', () => {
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
    expect(c.rows).toBe(4);
    // The row of the internet banks was left out: its 34% is nowhere.
    expect(c.rowsCarried).toBe(3);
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
