/**
 * Claims and what supports them (compile/claims.ts, compile/numbers.ts): quotes found in their
 * passages by code, computed values worked out again, numbers that rest on passages read in
 * doubt, opinions and forecasts attributed, contact details kept off pages, and a verifier's
 * reply read also when it was cut short. No database and no model: the passages are written here.
 */
import { describe, expect, it } from 'vitest';
import {
  type Attribution,
  attributed,
  beforeCites,
  brokenAtQuote,
  claimsHeld,
  clippedQuote,
  defectOf,
  gateClaims,
  heldReason,
  type LineSupport,
  lineAsWritten,
  locate,
  locateByWords,
  quoteInParts,
  readVerdicts,
  rowSupport,
  titleOnly,
  VerifyReply,
  validQuotes,
  verdictsIn,
  withoutContact,
  withoutContactEmbeds,
  withoutContactLines,
  withoutEmptied,
} from '../src/compile/claims.ts';
import { lineKey } from '../src/compile/human.ts';
import {
  agrees,
  asInputs,
  type CitedPassage,
  computedIn,
  computedProblems,
  evaluate,
  missingFigures,
  untrustedFigures,
} from '../src/compile/numbers.ts';
import { repeating } from '../src/llm/repeat.ts';

describe('a quote', () => {
  const passage = '제4조(당직 편성) ① 당직근무자는\n총무과장이   임명한다.\n② 당직근무는 매일 한다.';

  it('is found in its passage with the spacing evened out, and its place is the place in the stored text', () => {
    const spans = locate('당직근무자는 총무과장이 임명한다.', passage)!;
    expect(spans).toHaveLength(1);
    expect(passage.slice(spans[0]!.start, spans[0]!.end)).toBe('당직근무자는\n총무과장이   임명한다.');
  });

  it('shortened with an ellipsis is found piece by piece, in order, and not out of order', () => {
    expect(locate('당직근무자는 … 매일 한다', passage)).toHaveLength(2);
    expect(locate('매일 한다 … 당직근무자는', passage)).toBeUndefined();
  });

  it('is found in a few long stretches when the passage was read with a box of figures interleaved', () => {
    const page =
      '대다수 기존 운영사의 RD2 도입이 지연되며, 신규 업체 대비 TP 48,000 원 상향 운영상 열위가 이어진다. 도킹스테이션은 표준모델로 상용 Company Data\n화까지 협업이 필수적이다.';
    const spans = locate('신규 업체 대비 운영상 열위가 이어진다', page)!;
    expect(spans.map((s) => page.slice(s.start, s.end))).toEqual(['신규 업체 대비', '운영상 열위가 이어진다']);
    expect(locate('도킹스테이션은 표준모델로 상용화까지 협업이 필수적이다.', page)).toHaveLength(2);
  });

  it('is found down one column of a page whose columns were read into each other line by line', () => {
    // A leaflet in columns: each line of the paragraph runs into a line of the next column, negations and all.
    const leaflet = [
      '덧눈꺼풀은 속눈썹이 안구에 닿아 상처를 만드는 눈꺼풀의 이상입니다. 눈썹이 찌르게 되면 눈을 비비거나 눈을',
      '사시는수술을꼭해야하나요?',
      '깜빡이는 것이 첫 증상일 수도 있고 눈물고임, 눈부심, 결',
      '사시라고 반드시 수술을 해야 하는 것은 아닙니다만 비수 막충혈, 눈곱, 난시 등이 발생할 수 있습니다.',
    ].join('\n');
    const quote =
      '눈썹이 찌르게 되면 눈을 비비거나 눈을 깜빡이는 것이 첫 증상일 수도 있고 눈물고임, 눈부심, 결막충혈, 눈곱, 난시 등이 발생할 수 있습니다.';
    const spans = locate(quote, leaflet)!;
    expect(spans.map((s) => leaflet.slice(s.start, s.end))).toEqual([
      '눈썹이 찌르게 되면 눈을 비비거나 눈을',
      '깜빡이는 것이 첫 증상일 수도 있고 눈물고임, 눈부심, 결',
      '막충혈, 눈곱, 난시 등이 발생할 수 있습니다.',
    ]);
    // Many such breaks, down the right-hand column this time, each skipping the left-hand column's part of a line.
    const sideBySide = Array.from(
      { length: 6 },
      (_, k) => `왼쪽 단의 ${k + 1}번째 줄은 상관이 없지 않은 이야기 오른쪽 단의 ${k + 1}번째 줄에 이어지는 문장`,
    ).join('\n');
    expect(
      locate(Array.from({ length: 6 }, (_, k) => `오른쪽 단의 ${k + 1}번째 줄에 이어지는 문장`).join(' '), sideBySide),
    ).toHaveLength(6);
  });

  it('is not run across lines where an omission could turn what it says', () => {
    // A single break across a line is held to the rule of breaks between words: a negation in between stops it.
    const once = '총무과장은 당직근무자를\n선발하지 않으며 국장이\n당직근무자를 임명하여야 한다.';
    expect(locate('총무과장은 당직근무자를 임명하여야 한다.', once)).toBeUndefined();
    // A line that qualifies the one before, a "not" at the edge of what is skipped, a break inside a word.
    const rule = '당직근무자는 총무과장이 임명한다.\n다만, 휴일에는 국장이 임명한다.\n당직근무는 매일 한다.';
    expect(locate('당직근무자는 총무과장이 임명한다. 당직근무는 매일 한다.', rule)).toBeUndefined();
    const english =
      'The duty officer is appointed by the manager of the\nsupport office, who shall not\nappoint a deputy of the same unit; the officer\nworks every day of the week.';
    expect(
      locate('the manager of the support office, who shall appoint a deputy of the same unit', english),
    ).toBeUndefined();
    const far = `당직근무자는 총무과장이\n${'다른 단의 긴 줄 '.repeat(30)}\n임명하며 매일 근무한다.\n${'다른 단의 긴 줄 '.repeat(30)}\n그 밖의 일은 국장이 정한다.`;
    expect(locate('당직근무자는 총무과장이 임명하며 매일 근무한다. 그 밖의 일은 국장이 정한다.', far)).toBeUndefined();
  });

  it('is not put together from stretches that change what the passage says', () => {
    // A negation or an exception between the stretches, a number made of two, words picked from far apart.
    expect(locate('총무과장이 임명한다.', '총무과장이 임명하지 아니한다.')).toBeUndefined();
    expect(
      locate('당직근무자는 총무과장이 임명한다.', '당직근무자는 총무과장이 다만 휴일에는 국장이 임명한다.'),
    ).toBeUndefined();
    expect(locate('목표주가는 48,000원으로 정했다', '목표주가는 48원, 주당순이익 000원으로 정했다')).toBeUndefined();
    expect(locate('당직근무자는 매일 근무한다', `당직근무자는 ${'가'.repeat(100)} 매일 근무한다`)).toBeUndefined();
  });

  it('is found with its spacing ignored when a file read from a PDF lost the spaces between words', () => {
    const read = '본 연구는 1993년 1월부터 1998년 6월까지 5년 6개월동안 원주기독병원에 암으로입원하였던 6824명 중에서';
    const spans = locate('5년 6개월 동안 원주기독병원에 암으로 입원하였던 6824명', read)!;
    expect(spans.map((x) => read.slice(x.start, x.end))).toEqual([
      '5년 6개월동안 원주기독병원에 암으로입원하였던 6824명',
    ]);
    // Shortened with an ellipsis, piece by piece and in order.
    expect(locate('6개월 동안 원주기독병원 … 암으로 입원하였던 6824명', read)).toHaveLength(2);
    // A word that differs is still a word that differs, and a short piece is not looked for so.
    expect(locate('5년 6개월 동안 원주기독병원에 암으로 퇴원하였던 6824명', read)).toBeUndefined();
    expect(locate('6개월 동안 … 암으로입원', read.replace('6개월동안', '6개월 이상'))).toBeUndefined();
  });

  it('is not found when a single word differs: a quote is the passage’s own words or it is not a quote', () => {
    expect(locate('당직근무자는 총무과장이 지명한다.', passage)).toBeUndefined();
    expect(locate('', passage)).toBeUndefined();
  });

  it('counts only in a passage the line cites', () => {
    const shown = [
      { id: 'seg_a', label: '제4조', text: passage, shown: passage },
      { id: 'seg_b', label: '제5조', text: '당직책임관은 과장급으로 한다.', shown: '당직책임관은 과장급으로 한다.' },
    ];
    const quotes = [
      { n: 1, quote: '총무과장이 임명한다' },
      { n: 2, quote: '당직책임관은 과장급으로 한다' },
    ];
    const valid = validQuotes(quotes, new Set(['seg_a']), (n) => shown[n - 1]);
    expect(valid.map((q) => q.segment_id)).toEqual(['seg_a']);
    expect(valid[0]).toMatchObject({ quote: '총무과장이   임명한다' });
    // A quote given the number of another passage the line cites is found where it stands; never in one the line does not cite.
    const swapped = [{ n: 2, quote: '총무과장이 임명한다' }];
    expect(
      validQuotes(swapped, new Set(['seg_a', 'seg_b']), (n) => shown[n - 1], shown).map((q) => q.segment_id),
    ).toEqual(['seg_a']);
    expect(validQuotes(swapped, new Set(['seg_b']), (n) => shown[n - 1], shown)).toEqual([]);
  });

  it('is found by its words where something stands between them that is no part of the sentence', () => {
    const words = (quote: string, text: string) => {
      const at = locateByWords(quote, text);
      return at && text.slice(at.start, at.end);
    };
    const ruling =
      'The board weighs the rule of the harbour with care. 14 H.R. Opinion of the Board\nIt leaves the weight as-\nsigned to each quay as it was.';
    // The head of a page in the middle of it, a word cut at the end of a line, a reference left out.
    expect(
      words('The board weighs the rule of the harbour with care. It leaves the weight assigned to each quay', ruling),
    ).toBe(ruling.slice(0, ruling.indexOf(' as it was')));
    const cited = 'Lamps are lit at dusk (Reeve, 2019, p. 12) and put out at dawn by the keeper of the light.';
    expect(words('Lamps are lit at dusk and put out at dawn by the keeper', cited)).toBe(
      cited.slice(0, cited.indexOf(' of the light')),
    );
    // Another number, a word that turns it round, and a few words anywhere are no quote.
    expect(words('Lamps are lit at dusk and put out at 5 by the keeper of the light', cited)).toBeUndefined();
    expect(words('Lamps are lit at dusk and never put out at dawn by the keeper of the light', cited)).toBeUndefined();
    expect(
      words('The boats are not kept in the harbour over winter', 'The boats are kept in the harbour over winter.'),
    ).toBeUndefined();
    expect(
      words('The boats are kept in the harbour over winter', 'The boats are not kept in the harbour over winter.'),
    ).toBeUndefined();
    expect(words('lit at dusk', cited)).toBeUndefined();
  });

  it('is found where the passage marks its marks another way, or sets it out as a table', () => {
    // A model writes the marks it usually writes: straight quotes, a tilde, a middle dot; it leaves out a table's bars.
    expect(locate("'24년 이후에는 증가세 유지 예상", '경기회복에 따라 ’24년 이후에는 증가세 유지 예상')).toHaveLength(
      1,
    );
    expect(
      locate("의무지출은 '23~'27년 기간 중 연평균 5.0% 증가", '□ 의무지출은 ’23∼’27년 기간 중 연평균 5.0% 증가'),
    ).toHaveLength(1);
    expect(locate('보건·의료 서비스 확대', '보건ㆍ의료 서비스 확대')).toHaveLength(1);
    expect(
      locate('디지털 럭셔리 부상 기술 발전으로 희소성 확보', '| 디지털 럭셔리 부상 | 기술 발전으로 | 희소성 확보 |'),
    ).toHaveLength(1);
    // A letter or a digit is never made alike.
    expect(
      locate("'25년 이후에는 증가세 유지 예상", '경기회복에 따라 ’24년 이후에는 증가세 유지 예상'),
    ).toBeUndefined();
  });

  it('of no more than its source’s title stands for nothing the line says', () => {
    // A research note's cover block: the title, the byline and date, a notice.
    const titles: Record<string, string> = {
      seg_cover: '거치대 주변 공유 전동킥보드의 주차 준수',
      seg_rule: '가람시 공유 전동킥보드 주차 관리 규정',
    };
    const titleOf = (id: string) => titles[id];
    const q = (segment_id: string, quote: string) => ({ segment_id, quote });
    expect(titleOnly([q('seg_cover', '거치대 주변 공유 전동킥보드의 주차 준수')], titleOf)).toBe(true);
    // Part of the title, spaced or punctuated differently, is still the title.
    expect(titleOnly([q('seg_cover', '공유 전동킥보드의  주차-준수')], titleOf)).toBe(true);
    // Words of the passage beyond its title, in this quote or another, carry the line.
    expect(
      titleOnly(
        [q('seg_cover', '거치대 주변 공유 전동킥보드의 주차 준수'), q('seg_rule', '거치대에 주차하여야 한다')],
        titleOf,
      ),
    ).toBe(false);
    expect(titleOnly([q('seg_cover', '가람 도시모빌리티 연구실 · 실무 노트 2026-03')], titleOf)).toBe(false);
    // Another source's title is not this source's: only the source a quote comes from counts.
    expect(titleOnly([q('seg_rule', '거치대 주변 공유 전동킥보드의 주차 준수')], titleOf)).toBe(false);
    // No quote, or a source of unknown title, is left to the other checks.
    expect(titleOnly([], titleOf)).toBe(false);
    expect(titleOnly([q('seg_other', '주차 준수')], titleOf)).toBe(false);
  });
});

describe('a verifier’s reply', () => {
  it('gives each line its verdict, kind and problem, the first verdict of a line counting', () => {
    const v = readVerdicts(
      VerifyReply.parse({
        lines: [
          { line: 1, verdict: 'ok', kind: 'forecast', quotes: [{ s: 'S2', quote: '흑자 전환을 예상한다' }] },
          { line: 1, verdict: 'drop', kind: 'fact' },
          { line: 2, verdict: 'fix', kind: 'opinion', problem: 'opinion_as_fact', text: '나인폴드증권은 … [S1]' },
          { line: 3, verdict: 'maybe', kind: 'fact' },
          { line: 4, verdict: 'cite', kind: 'guess', cites: ['S3'] },
        ],
      }),
    );
    expect(v.get(1)).toMatchObject({
      verdict: 'ok',
      kind: 'forecast',
      quotes: [{ n: 2, quote: '흑자 전환을 예상한다' }],
    });
    expect(v.get(2)).toMatchObject({ verdict: 'fix', problem: 'opinion_as_fact' });
    expect(v.has(3)).toBe(false);
    expect(v.get(4)).toMatchObject({ kind: 'fact', cites: [3] });
  });

  it('cut short is read up to its last complete entry, a brace inside a quote not counting', () => {
    const cut =
      '{"lines":[{"line":1,"verdict":"ok","kind":"fact","quotes":[{"s":1,"quote":"표 {가} 깨졌다"}]},{"line":2,"verdict":"drop","kind":"fact"},{"line":3,"verdict":"o';
    const v = verdictsIn(cut);
    expect([...v.keys()]).toEqual([1, 2]);
    expect(v.get(1)!.quotes[0]!.quote).toBe('표 {가} 깨졌다');
    expect(verdictsIn('죄송합니다, 판단할 수 없습니다.').size).toBe(0);
  });

  it('is read when it echoes the labels it was shown and leaves fields null, as a real model did', () => {
    const reply = `{
  "lines": [
    { "line": "L0 (요약)", "verdict": "ok", "kind": "synthesis", "problem": null, "quotes": [{ "s": "S2", "quote": "일직과 숙직으로 구분 한다." }], "cites": [], "text": null, "why": "근거와 일치" },
    { "line": "L1", "verdict": "ok", "kind": "fact", "problem": null, "quotes": [{ "s": 1, "quote": null }], "cites": null, "text": "", "why": null },
    { "line": "", "verdict": "drop" }
  ]
}`;
    const v = verdictsIn(reply);
    expect([...v.keys()]).toEqual([0, 1]);
    expect(v.get(0)).toMatchObject({
      kind: 'synthesis',
      text: '',
      quotes: [{ n: 2, quote: '일직과 숙직으로 구분 한다.' }],
    });
    expect(v.get(1)).toMatchObject({ quotes: [], cites: [], why: '' });
  });

  it('takes a correction broken off at a quotation mark for none', () => {
    const line = '다만, 단서에서 "감액 사유가 생긴 날이 속하는 달까지 감액하지 아니한다."고 규정한다. [@seg_a]';
    expect(brokenAtQuote('다만, 단서에서 [S1]', line)).toBe(true);
    expect(brokenAtQuote('다만, 같은 항 단서에서', line)).toBe(true);
    // Said without the quotation, quoted in full, or a line that never had one.
    expect(brokenAtQuote('다만, 단서에서 감액하지 않도록 규정한다. [S1]', line)).toBe(false);
    expect(brokenAtQuote(line, line)).toBe(false);
    expect(brokenAtQuote('다만, 단서에서', '다만, 단서에서 감액하지 않도록 규정한다.')).toBe(false);
  });

  it('counts a re-cited line as a linking defect and a misread one as a reading defect', () => {
    expect(defectOf({ verdict: 'cite', problem: 'wrong_passage' })).toBe('linking');
    expect(defectOf({ verdict: 'fix', problem: 'scope' })).toBe('misread');
    expect(defectOf({ verdict: 'drop', problem: null })).toBe('unsupported');
    expect(defectOf({ verdict: 'ok', problem: null })).toBeNull();
  });

  it('going round in circles is told before the token limit, and a sound reply is not', () => {
    const loop = `{"lines":[{"line":1,"why":"`.concat('5.7, 6.4가 아니라 5.7, 6.4가 아님. '.repeat(80));
    expect(repeating(loop)).toBe(true);
    // A sound reply, laid out with indentation, in which one passage supports forty lines in a row
    // with the same quotation and the same reason: only the line numbers differ.
    const quote =
      '당직근무자는 총무과장이 임명하며, 근무 시작 30분 전에 당직책임관에게 신고하고 근무 중 이상이 있으면 즉시 보고한다';
    const sound = JSON.stringify(
      {
        lines: Array.from({ length: 40 }, (_, i) => ({
          line: i + 1,
          verdict: 'ok',
          kind: 'fact',
          problem: null,
          quotes: [{ s: 3, quote }],
          cites: null,
          text: null,
          why: '모든 내용이 근거 조각과 일치한다',
        })),
      },
      null,
      6,
    );
    for (let end = 600; end <= sound.length; end += 200) expect(repeating(sound.slice(0, end))).toBe(false);
  });

  it('a reply stuck on one mark is told, and a table of many columns is not', () => {
    // A verifier quoting a table of contents wrote its leader dots until the limit.
    const dots = `{"lines":[{"line":1,"quotes":[{"s":2,"quote":"제1장 총칙 `.concat('·'.repeat(2000));
    expect(repeating(dots)).toBe(true);
    expect(repeating(`제1장 총칙 ${'· '.repeat(1000)}`)).toBe(true);
    const wide = `| ${Array.from({ length: 160 }, (_, i) => `열${i + 1}`).join(' | ')} |\n|${'---|'.repeat(160)}`;
    expect(repeating(wide)).toBe(false);
  });
});

describe('a computed value', () => {
  it('is read with its formula and unit', () => {
    const [c] = computedIn('영업이익은 4월 전망보다 185억 원{{계산:1,824-1,639}} 낮다. [@seg_a]');
    expect(c).toMatchObject({ value: '185', unit: '억 원', formula: '1,824-1,639', inputs: ['1824', '1639'] });
    expect(asInputs('185억 원{{계산:1,824-1,639}} 낮다')).toContain('1824억 원 1639억 원');
  });

  it('is worked out again to the precision it is written in; a formula of anything but numbers is not one', () => {
    expect(evaluate('(1,824-1,639)/1,639*100')).toBeCloseTo(11.287, 3);
    expect(evaluate('2 ** 3')).toBeUndefined();
    expect(evaluate('process.exit()')).toBeUndefined();
    expect(evaluate('1/0')).toBeUndefined();
    expect(agrees({ value: '11.3', formula: '(1,824-1,639)/1,639*100' })).toBe('ok');
    expect(agrees({ value: '12.3', formula: '(1,824-1,639)/1,639*100' })).toBe('wrong');
    expect(agrees({ value: '185', formula: '1,639-1,824' })).toBe('ok');
    expect(agrees({ value: '185', formula: '' })).toBe('invalid');
  });

  it('must take every input from a passage its line cites, and may not add up different authors’ figures', () => {
    const a: CitedPassage = { id: 'seg_a', document_id: 'doc_a', text: '2026년 영업이익 전망 1,824억 원' };
    const b: CitedPassage = { id: 'seg_b', document_id: 'doc_b', text: '2026년 영업이익 전망 1,639억 원' };
    expect(computedProblems('185억 원{{계산:1,824-1,639}} 높다', [a, b])).toEqual([]);
    expect(computedProblems('평균 1,731.5억 원{{계산:(1,824+1,639)/2}}', [a, b]).map((p) => p.why)).toEqual(['blend']);
    expect(computedProblems('185억 원{{계산:1,824-1,639}} 높다', [a]).map((p) => p.why)).toEqual(['ungrounded']);
    expect(computedProblems('195억 원{{계산:1,824-1,639}} 높다', [a, b]).map((p) => p.why)).toEqual(['wrong']);
  });
});

describe('the numbers of a line', () => {
  const flat: CitedPassage = {
    id: 'seg_t',
    document_id: 'doc_a',
    text: '수익 예상\n2025 2026F\n4,210 4,630 512 590 380 441\n2026년 순이익은 441억 원으로 늘어난다.',
    untrusted: true,
  };
  const prose: CitedPassage = { id: 'seg_p', document_id: 'doc_a', text: '2026년 영업이익은 590억 원으로 예상한다.' };

  it('that stand only in a passage whose table was not read reliably are not published on it alone', () => {
    expect(untrustedFigures('2026년 매출액은 4,630억 원이다.', [flat])).toEqual(['4630']);
    // The same figure also stated in prose: it no longer rests on the broken table alone.
    expect(untrustedFigures('2026년 영업이익은 590억 원이다.', [flat, prose])).toEqual([]);
    // A sentence of the flagged passage states it: it was read with what it is the number of.
    expect(untrustedFigures('2026년 순이익은 441억 원이다.', [flat])).toEqual([]);
  });

  it('must stand in the passages the line cites or in what is known of their document', () => {
    expect(missingFigures('영업이익은 590억 원이다.', [prose])).toEqual([]);
    expect(missingFigures('영업이익은 950억 원이다.', [prose])).toEqual(['950']);
    expect(missingFigures('제117호에 따른다.', [prose], ['규정 제117호'])).toEqual([]);
  });
});

describe('the checks code makes after the verifier', () => {
  const passages = new Map([
    [
      'seg_f',
      {
        id: 'seg_f',
        document_id: 'doc_n',
        label: '전망',
        text: '2026년 영업이익은 590억 원으로 흑자 전환을 예상한다.',
      },
    ],
    ['seg_t', { id: 'seg_t', document_id: 'doc_n', label: '표', text: '매출액 4,210 4,630 4,980', untrusted: true }],
  ]);
  const attributions = new Map<string, Attribution>([['doc_n', { names: ['나인폴드증권'], date: '2026-03-27' }]]);
  const forecast = '- 2026년 영업이익은 590억 원으로 흑자 전환할 것이다.[@seg_f]';
  const claimed = new Map<string, LineSupport>([
    [lineKey(forecast), { key: lineKey(forecast), kind: 'forecast', verdict: 'ok', quotes: [] }],
  ]);
  const gate = (body: string) =>
    gateClaims({
      body,
      summary: '',
      title: '흑자 전환 전망',
      passages,
      attributions,
      about: new Map(),
      claimed,
      keep: () => false,
    });

  it('give a forecast that names neither who nor when its source and date, inside the sentence', () => {
    const g = gate(forecast);
    expect(g.body).toBe('- 2026년 영업이익은 590억 원으로 흑자 전환할 것이다(나인폴드증권, 2026. 3. 27.).[@seg_f]');
    expect(g.stats.attributed_by_rule).toBe(1);
    expect(g.rekeyed.get(lineKey(forecast))).toBe(lineKey(g.body));
    // A citation before the stop: the note goes before both, not after the sentence as a line of its own.
    expect(beforeCites('흑자 전환할 것이다[@seg_f].', '(나인폴드증권, 2026. 3. 27.)')).toBe(
      '흑자 전환할 것이다(나인폴드증권, 2026. 3. 27.)[@seg_f].',
    );
    expect(beforeCites('Profit will turn positive [@seg_f][@seg_g].', ' (Ninefold, 27 March 2026)')).toBe(
      'Profit will turn positive (Ninefold, 27 March 2026)[@seg_f][@seg_g].',
    );
    expect(beforeCites('Profit will turn positive', ' (Ninefold, 2026)')).toBe(
      'Profit will turn positive (Ninefold, 2026)',
    );
  });

  it('say who and when once where a reader reads on: the lead, or a line before under the same heading', () => {
    const second = '- 흑자 전환은 2026년에 이루어질 것이다.[@seg_f]';
    const both = new Map(claimed).set(lineKey(second), {
      key: lineKey(second),
      kind: 'forecast',
      verdict: 'ok',
      quotes: [],
    });
    const run = (body: string, summary = '') =>
      gateClaims({
        body,
        summary,
        title: '흑자 전환 전망',
        passages,
        attributions,
        about: new Map(),
        claimed: both,
        keep: () => false,
      });
    const one = run(['## 전망', forecast, second].join('\n'));
    expect(one.body.split('\n')).toEqual([
      '## 전망',
      '- 2026년 영업이익은 590억 원으로 흑자 전환할 것이다(나인폴드증권, 2026. 3. 27.).[@seg_f]',
      second,
    ]);
    expect(one.stats.attributed_by_rule).toBe(1);
    // Under another heading a reader may have come straight there: it is said again.
    expect(run(['## 올해', forecast, '## 내년', second].join('\n')).stats.attributed_by_rule).toBe(2);
    // A lead that says who and when says it for the page.
    expect(
      run([forecast, second].join('\n'), '나인폴드증권은 2026년 3월 27일 보고서에서 흑자 전환을 예상했다.[@seg_f]')
        .stats.attributed_by_rule,
    ).toBe(0);
  });

  it('leave a forecast that says who and when as it is', () => {
    expect(
      attributed('나인폴드증권은 2026년 3월 보고서에서 흑자 전환을 예상했다', [
        { names: ['나인폴드증권'], date: '2026-03-27' },
      ]),
    ).toBe(true);
    expect(attributed('흑자 전환이 예상된다', [{ names: [] }])).toBeUndefined();
  });

  it('take a forecast for dated only by the year and month it was made, never by the period it is about', () => {
    const firm = [{ names: ['Ninefold Research'], date: '2026-04-14' }];
    for (const said of [
      'Ninefold Research는 2026년 4월 보고서에서',
      'Ninefold Research (2026. 4. 14.)',
      'Ninefold Research, 2026-04-14',
      'Ninefold Research said in April 2026',
      'Ninefold Research on 14 Apr 2026',
      'Ninefold Research on April 14, 2026',
    ])
      expect([said, attributed(said, firm)]).toEqual([said, true]);
    // The period a forecast is about, a year alone, or another month of the year do not say when it was made.
    for (const not of [
      'Ninefold Research는 FY2026 매출 전망을 낮췄다',
      'Ninefold Research는 2026E 영업이익을',
      'Ninefold Research는 2026년 보고서에서',
      'Ninefold Research는 2026년 8월 보고서에서',
    ])
      expect([not, attributed(not, firm)]).toEqual([not, false]);
    // A source dated by its year alone is dated by the year.
    expect(attributed('Ninefold Research (2026)', [{ names: ['Ninefold Research'], date: '2026' }])).toBe(true);
  });

  it('hold back a figure resting on a broken table alone, and drop one no cited passage holds', () => {
    const g = gate(
      ['- 2026년 매출액은 4,630억 원이다.[@seg_t]', '- 2026년 영업이익은 950억 원이다.[@seg_f]'].join('\n'),
    );
    expect(g.body).toBe('');
    expect(g.held.map((h) => h.why)).toEqual(['untrusted_number', 'number_not_cited']);
    expect(g.held[0]).toMatchObject({ numbers: ['4630'], passage: '표' });
    // Taken out of the page, not holding it: the figures were read unreliably, not made up.
    expect(g.stats).toMatchObject({ untrusted: 1, dropped: 1, lead_untrusted: false });
    expect(claimsHeld({ verify: { checked: 2 }, claims: g.stats })).toEqual({ held: false, count: 1 });
  });

  it('hold the page for a person when its lead rests on figures read unreliably, saying why in words', () => {
    const g = gateClaims({
      body: forecast,
      summary: '2026년 매출액은 4,630억 원이다.[@seg_t]',
      title: '흑자 전환 전망',
      passages,
      attributions,
      about: new Map(),
      claimed,
      keep: () => false,
    });
    expect(g.summary).toBe('');
    const stats = { verify: { checked: 2 }, claims: { ...g.stats, held_lines: g.held } };
    expect(claimsHeld(stats).held).toBe(true);
    const reason = heldReason(stats) as {
      type: string;
      note: string;
      lines: Array<{ reason: string; numbers?: string[] }>;
    };
    expect(reason.type).toBe('claims_held');
    expect(reason.note).toContain('첫머리');
    expect(reason.lines[0]).toMatchObject({
      numbers: ['4630'],
      reason: expect.stringContaining('표를 온전히 읽지 못한'),
    });
  });

  it('leave no column standing over nothing where the contact details of a table went', () => {
    const table = [
      '| Name | Post | Email | Phone |',
      '|---|---|---|---|',
      '| Amara Ito | Chief People Officer | [@seg_f] | |',
      '| Rui Garcia | Recruiter | | [@seg_g] |',
    ];
    expect(withoutEmptied(['Text.', ...table, 'More.'])).toEqual([
      'Text.',
      '| Name | Post |',
      '|---|---|',
      '| Amara Ito | Chief People Officer [@seg_f] |',
      '| Rui Garcia | Recruiter [@seg_g] |',
      'More.',
    ]);
    // One that a row fills stays, and so does a table with a person's line in it.
    const filled = [...table.slice(0, 3), '| Rui Garcia | Recruiter | by post | |'];
    expect(withoutEmptied(filled)[0]).toBe('| Name | Post | Email |');
    expect(withoutEmptied(table, (n) => n === 2)).toEqual(table);
  });

  it('take out personal contact details, and an embedded passage that holds them', () => {
    expect(withoutContact('- 문의: 연구원 (전화 02-1234-5678, research@example.invalid)[@seg_f]')).toBe(
      '- 문의: 연구원[@seg_f]',
    );
    // An extension given in a sentence takes the sentence; a rule number or a count of the same shape is no contact.
    expect(withoutContact('- 당직 근무는 일직과 숙직으로 나눈다. 작성관의 연락처는 700-4185이다.[@seg_f]')).toBe(
      '- 당직 근무는 일직과 숙직으로 나눈다.[@seg_f]',
    );
    expect(withoutContact('작성관의 연락처는 700-4185이다.[@seg_f] 당직은 오전 9시에 시작한다.[@seg_g]')).toBe(
      '당직은 오전 9시에 시작한다.[@seg_g][@seg_f]',
    );
    const extension = gateClaims({
      body: '- 작성관의 연락처는 700-4185이다.[@seg_f]',
      summary: '',
      title: '당직',
      passages,
      attributions,
      about: new Map(),
      claimed,
      keep: () => false,
    });
    expect(extension.body).toBe('');
    expect(withoutContact('규정 제700-4185호와 2025-2026년 계획을 따른다.[@seg_f]')).toBe(
      '규정 제700-4185호와 2025-2026년 계획을 따른다.[@seg_f]',
    );
    // Brackets of contact details go alone; a sentence that would be left as "전화번호는 이다" goes whole, a date's stops not ending it.
    expect(withoutContact('이 규정의 작성관은 총무과 당직담당(전화 700-4185)이며, 가람시장이 발령한다.[@seg_f]')).toBe(
      '이 규정의 작성관은 총무과 당직담당이며, 가람시장이 발령한다.[@seg_f]',
    );
    expect(
      withoutContact(
        '제125호(2026. 4. 30.) 개정 당시 작성관은 제도담당이며, 전화번호는 02-123-4567이다. 다음 개정은 없다.[@seg_f]',
      ),
    ).toBe('다음 개정은 없다.[@seg_f]');
    expect(withoutContact('| 교육원 | 무료 교육 | ☎ 02-1234-5678, www.example.invalid |')).toBe(
      '| 교육원 | 무료 교육 | www.example.invalid |',
    );
    // Nor do the brackets leave their space behind; numbers as Britain and North America write them are numbers too.
    expect(withoutContact('The Chief People Officer is Amara Ito (aito@larkfield.example).[@seg_f]')).toBe(
      'The Chief People Officer is Amara Ito.[@seg_f]',
    );
    for (const number of ['0113 496 0201', '020 7946 0000', '07700 900001', '(202) 555-0143', '202-555-0143'])
      expect(withoutContact(`| Owen Lindqvist | Managing Director | ${number} |`), number).toBe(
        '| Owen Lindqvist | Managing Director | |',
      );
    expect(withoutContact('ISO 27001, 2019-2024, 1 200 350 people and 0.113 496 0201')).toBe(
      'ISO 27001, 2019-2024, 1 200 350 people and 0.113 496 0201',
    );
    // A list is completed from its passage without them: what was taken out does not come back that way.
    const useful =
      'Useful numbers\n\n- IT Service Desk: 020 7946 1999\n- Post room: ground floor\n- Reception: 020 7946 1000';
    expect(withoutContactLines(useful)).toBe(
      'Useful numbers\n\n- IT Service Desk\n- Post room: ground floor\n- Reception',
    );
    expect(withoutContact('- 안내 데스크: 02-1234-5678[@seg_f]')).toBe('- 안내 데스크[@seg_f]');
    expect(withoutContact('- 전화번호: 02-1234-5678[@seg_f]')).not.toContain('전화');
    const body = '본문이다.[@seg_f]\n\n**연락처**\n\n{{원문:seg_c}}';
    expect(withoutContactEmbeds(body, (id) => (id === 'seg_c' ? 'Tel. 02-1234-5678' : undefined))).toEqual({
      body: '본문이다.[@seg_f]',
      removed: 2,
    });
  });
});

describe('a draft', () => {
  it('is held for a person when the verifier could not be asked, or when half or more of at least four lines failed', () => {
    expect(claimsHeld({ verify: { checked: 3, failed: true } }).held).toBe(true);
    expect(claimsHeld({ verify: { checked: 8, drop: 2, unverified: 1, unquoted: 1 } })).toEqual({
      held: true,
      count: 4,
    });
    expect(claimsHeld({ verify: { checked: 20, drop: 3, unquoted: 1 } }).held).toBe(false);
    expect(claimsHeld({}).held).toBe(false);
  });
});

describe('a table row the verifier passed, where no quote of it is found', () => {
  // A table whose cells were read run together: three bodies under one heading, three values in a cell.
  const runTogether = {
    id: 'seg_t',
    text: '<표> 공공기관 인력 현황\n| 구분 | 공기업 준정부기관 기타공공기관 |\n| 2018 | 139,503 105,247 134,704 | 176 253 411 | 139,327 104,994 134,293 |',
  };

  it('stands on its cells when every value and every name is in the passage it cites', () => {
    const quotes = rowSupport('| 2018 | 준정부기관 | 105,247 | 253 | 104,994 |[@seg_t]', [runTogether])!;
    expect(quotes).toBeDefined();
    expect(quotes.every((q) => q.segment_id === 'seg_t')).toBe(true);
    expect(quotes.map((q) => q.quote)).toContain('준정부기관');
  });

  it('stands on its cells from a run of values per column', () => {
    const runs = {
      id: 'seg_r',
      text: '경제성장률 전망\n2019 2020 2021\n3.4 △12.7 △30.1 △16.3\n△1.8 △22.3 △48.6 △40.4',
    };
    expect(rowSupport('| 2019 | 3.4 | △1.8 |[@seg_r]', [runs])).toBeDefined();
  });

  it('does not stand when a value is in none of its passages', () => {
    expect(rowSupport('| 2018 | 준정부기관 | 105,248 | 253 | 104,994 |[@seg_t]', [runTogether])).toBeUndefined();
  });

  it('does not stand when a name is in none of its passages', () => {
    expect(rowSupport('| 2018 | 지방공기업 | 105,247 | 253 | 104,994 |[@seg_t]', [runTogether])).toBeUndefined();
  });

  it('does not look for a name the page wrote in another script than its passages', () => {
    expect(rowSupport('| 2018 | Quasi-governmental bodies | 105,247 | 253 |[@seg_t]', [runTogether])).toBeDefined();
  });

  it('is no support for what is not a row of a table', () => {
    expect(rowSupport('준정부기관은 105,247명이다.[@seg_t]', [runTogether])).toBeUndefined();
    expect(rowSupport('| 2018 |[@seg_t]', [runTogether])).toBeUndefined();
  });
});

describe('a quote the verifier put together from places of a passage', () => {
  const passage = (text: string, label = '가온로보틱스 실적 (3쪽)') => ({ id: 'seg_p', label, text, shown: text });
  const table = passage(
    '| (십억원) | 2024 | 2025 | 2026E |\n| 매출액 | 1,204 | 1,377 | 1,512 |\n| 영업이익 | 88 | -12 | 95 |',
  );
  const rule = passage(
    '② 위원회는 위원장 1명과 부위원장 1명을 둔다. ③ 위원은 본부장이 위촉한다. ④ 위원의 임기는 2년으로 한다. 다만, 한 번은 연임할 수 있다.',
    '제7조(심의위원회의 구성)',
  );
  const texts = (quote: string, p: ReturnType<typeof passage>) => quoteInParts(quote, p)?.map((q) => q.quote);

  it('stands where a name of a row and one of its figures do, and marks both', () => {
    expect(texts('매출액 | 1,512', table)).toEqual(['매출액', '1,512']);
    // Every place it marks is where it says it is.
    for (const q of quoteInParts('매출액 | 1,512', table)!) expect(table.text.slice(q.start, q.end)).toBe(q.quote);
  });

  it('does not stand on a figure the passage has only inside another, or on a name it does not have', () => {
    expect(texts('매출액 | 512', table)).toBeUndefined();
    expect(texts('매출액 | 1,513', table)).toBeUndefined();
    expect(texts('당기순이익 | 1,512', table)).toBeUndefined();
  });

  it('stands where the paragraphs of a rule do, the one between them left out', () => {
    expect(texts('② 위원회는 위원장 1명과 부위원장 1명을 둔다. ④ 위원의 임기는 2년으로 한다.', rule)).toEqual([
      '② 위원회는 위원장 1명과 부위원장 1명을 둔다.',
      '④ 위원의 임기는 2년으로 한다.',
    ]);
  });

  it('reads past the number of the paragraph a sentence is said to be of', () => {
    expect(texts('제7조제3항 위원은 본부장이 위촉한다.', rule)).toEqual(['위원은 본부장이 위촉한다.']);
  });

  it('takes a sentence as it stands or not at all', () => {
    expect(texts('위원은 위원장이 위촉한다.', rule)).toBeUndefined();
    expect(texts('위원의 임기는 2년으로 하며 연임할 수 있다.', rule)).toBeUndefined();
    expect(texts('위원장의 임기는 2년으로 한다. / 위원은 위원장이 위촉한다.', rule)).toBeUndefined();
  });

  it('stands on the boxes of a slide, one of their words cut by its layout', () => {
    const slide = passage('종 전\n개별사업 위주 지원\n변 경\n패키지 지원\n지원 대상 확대');
    expect(texts('종전 개별사업 위주 지원 / 변경 패키지 지원', slide)?.length).toBeGreaterThan(0);
  });

  it('does not stand on a word that denies and is not there', () => {
    const slide = passage('지원 대상\n가람시 소상공인\n융자 한도 3억원');
    expect(texts('지원 대상 / 가람시 소상공인 / 융자 없음 3억원', slide)).toBeUndefined();
  });
});

describe('a quote kept within its length', () => {
  it('is cut where a word ends, never inside one', () => {
    const long = `${'an organization manages its cybersecurity risks '.repeat(6)}and its current and/or target posture`;
    const kept = clippedQuote(long);
    expect(kept.length).toBeLessThanOrEqual(300);
    expect(long.startsWith(kept)).toBe(true);
    expect(long[kept.length]).toBe(' ');
    expect(clippedQuote('short words')).toBe('short words');
  });
});

describe('a line in its passage’s own words', () => {
  const at = (line: string, text: string) => lineAsWritten(line, [{ id: 'seg_a', text }])?.map((q) => q.quote);
  const menu =
    'Copy text from a leaflet\nOn a computer, select the text.\n- Copy as quote copies the text, followed by a link to it.\n- Copy link copies a link to that passage.';

  it('stands on the sentence it says, an item of a list or one of a paragraph', () => {
    expect(at('- **Copy as quote** copies the text, followed by a link to it.[@seg_a]', menu)).toEqual([
      'Copy as quote copies the text, followed by a link to it.',
    ]);
    const rule = '제4조(당직 편성) ① 당직근무자는\n총무과장이 임명한다. ② 당직근무는 매일 한다.';
    expect(at('1. 당직근무자는 총무과장이 임명한다. 당직근무는 매일 한다.', rule)).toBeUndefined();
    expect(at('- 당직근무자는 총무과장이 임명한다.[@seg_a]', rule)).toEqual(['당직근무자는 총무과장이 임명한다.']);
    expect(
      at('2. 집단으로 상관에게 항의하는 행위를 한다', '1. 결사 및 단체행동\n2. 집단으로 상관에게 항의하는 행위를 한다'),
    ).toHaveLength(1);
  });

  it('stands on no part of one, no heading and no other words', () => {
    expect(at('The gate stays shut on Sundays.', 'Nobody says that the gate stays shut on Sundays.')).toBeUndefined();
    expect(at('Copy text from a leaflet', menu)).toBeUndefined();
    expect(at('Copy link copies a link to the page.', menu)).toBeUndefined();
    expect(at('On a computer, select the text. Then print it on paper.', menu)).toBeUndefined();
  });
});
