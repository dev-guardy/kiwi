import { describe, expect, it } from 'vitest';
import { fromEditor, toEditor } from '../src/api/edit.ts';
import { mendTables } from '../src/compile/amend.ts';
import { localizeCitations, resolveCitations } from '../src/compile/markup.ts';
import { titleLike } from '../src/compile/patrol.ts';
import { leadRepeatsBody } from '../src/compile/write/lead.ts';
import {
  goneWithTheirList,
  inheritCites,
  placeEmbeds,
  sameWords,
  showOnce,
  tidy,
  withoutSentences,
} from '../src/compile/write/lines.ts';
import {
  isNothing,
  isQuoteHeading,
  isSlidePlace,
  isSpeakerNote,
  PACKS,
  transcriptFigure,
  unlabel,
} from '../src/content/index.ts';
import type { ParsedFile } from '../src/parse/types.ts';
import { figureDescription, figureForReader, figureText, segmentFile } from '../src/segment/segmenter.ts';

const { en, ko } = PACKS;
const firstLine = (text: string) => text.split('\n')[0]!;

describe('the content packs', () => {
  it('name, in each system prompt, the labels the code puts around what a model is shown', () => {
    for (const { words, prompts } of [ko, en]) {
      const sources = firstLine(prompts.shared.sources(''));
      expect(prompts.editorialRules).toContain(sources);
      expect(prompts.editorialRules).toContain(firstLine(prompts.writer.linkable('')));
      expect(prompts.editorialRules).toContain(firstLine(prompts.writer.page('', '')));
      expect(prompts.editorialRules).toContain(`{{${words.embed}:S3}}`);
      expect(prompts.verify.task).toContain(sources);
      expect(prompts.writer.role.changes).toContain(prompts.evidence.before);
      expect(prompts.writer.role.changes).toContain(prompts.evidence.after);
      expect(prompts.evidence.figures('S1')).toContain(`"${words.figure.mark}"`);
      // (The page as it stands is shown between the two blocks the instructions speak of.)
      for (const label of prompts.patch
        .user([], '', '')
        .match(/\[[^\]]+\]/g)!
        .filter((_, i) => i !== 1))
        expect(prompts.patch.system).toContain(label);
      for (const label of prompts.amend
        .user('', '', '')
        .match(/\[[^\]]+\]/g)!
        .slice(1))
        expect(prompts.amend.system).toContain(label);
      const amended = prompts.amend.modified({
        n: 1,
        o: 1,
        s: 2,
        label: '',
        edition: '',
        citing: '',
        was: '',
        now: '',
        gone: '',
        come: '',
        words: 'x',
      });
      expect(prompts.amend.system).toContain(amended.match(/\[[^\]\d]+\]/g)![0]!);
      // The words an amendment changed stand under the name the instructions give them, for the editor and for the writer of a page of changes.
      expect(prompts.amend.system).toContain(amended.match(/\[[^\]\d]+\]/g)!.at(-1)!);
      expect(
        prompts.amend.modified({
          n: 1,
          o: 1,
          s: 2,
          label: '',
          edition: '',
          citing: '',
          was: '',
          now: '',
          gone: '',
          come: '',
          words: '',
        }),
      ).not.toContain(amended.match(/\[[^\]\d]+\]/g)!.at(-1)!);
      expect(prompts.writer.role.changes).toContain(prompts.evidence.differs(['…']).split('…')[0]!.slice(1));
      expect(prompts.lead.system()).toContain(prompts.lead.user('', '').match(/\[[^\]]+\]/g)![1]!);
      expect(prompts.vision.figure.system).toContain(firstLine(prompts.vision.figure.user('x')));
      expect(prompts.vision.slide.system).toContain(firstLine(prompts.vision.slide.user('x')));
      expect(prompts.vision.page.system).toContain(`[${prompts.vision.page.figure}:`);
      expect(prompts.answer.system).toContain(
        firstLine(prompts.answer.user({ passages: '', notes: [], question: '', today: '' })),
      );
    }
  });

  it('carry the rule about the lead in both languages', () => {
    expect(ko.prompts.writer.format).toContain('글자 그대로 되풀이하지 않고');
    expect(en.prompts.writer.format).toContain('does not repeat a sentence of the body word for word');
  });

  it('word the marks an English wiki writes', () => {
    expect(en.words.note.sourceRevision(['Article 3 amended', 'Article 9 added'], 2)).toBe(
      'Source amended: Article 3 amended, Article 9 added and 2 more',
    );
    expect(en.words.note.reverted(7, '')).toBe('Reverted to r7');
    expect(en.words.changed('Article 4', 'removed')).toBe('- Article 4: removed.');
    expect(en.words.assistant.amended('modified', '2026-02-04')).toBe(' ⟨amended 2026-02-04⟩');
    expect(en.words.edition.changes('2026-12-01 No. 9')).toBe('Amendment of 2026-12-01 No. 9');
    expect(en.words.segment.figureOf('Slide 3', 2)).toBe('Figure 2 in Slide 3');
    expect(ko.words.note.sourceRevision(['제3조 수정'], 0)).toBe('원문 개정 반영: 제3조 수정');
    expect(ko.words.note.reverted(7, '오타')).toBe('r7로 되돌림 — 오타');
    expect(ko.words.note.reverted(3, '')).toBe('r3으로 되돌림');
  });
});

describe('what was written in either language is read back', () => {
  it('the quoted-sources heading', () => {
    for (const pack of [ko, en]) {
      expect(isQuoteHeading(`## ${pack.words.heading.quoted}`)).toBe(true);
      expect(isQuoteHeading(`## ${pack.words.heading.related} `)).toBe(true);
    }
    expect(isQuoteHeading('## Sources')).toBe(false);
    expect(isQuoteHeading('### Source text')).toBe(false);
  });

  it('the label a model echoes', () => {
    expect(unlabel('L0 (lead): Staff receive 15 days. [S1]')).toBe('Staff receive 15 days. [S1]');
    expect(unlabel('(lead): Staff receive 15 days.')).toBe('Staff receive 15 days.');
    // Nor what code noted after the line.
    expect(unlabel('The list has 32 people. (code check: not found in the passages cited: 32)')).toBe(
      'The list has 32 people.',
    );
    expect(unlabel('L2: 32명이다. (코드 대조: 계산이 맞지 않음 32 ≠ 30(합계)+1)')).toBe('32명이다.');
    expect(unlabel('L0 (요약): 처리과는 기록물을 관리한다.')).toBe('처리과는 기록물을 관리한다.');
    expect(unlabel('- L2: 연구원은 별도의 법인이다.')).toBe('- 연구원은 별도의 법인이다.');
    expect(unlabel('L3: L3: 연구원은 별도의 법인이다.')).toBe('연구원은 별도의 법인이다.');
    expect(unlabel('- Leave: 15 days')).toBe('- Leave: 15 days');
    expect(unlabel('Leave: 15 days')).toBe('Leave: 15 days');
  });

  it('an empty list, a slide without a title, speaker notes, a picture in a transcript', () => {
    expect(['없음', 'none', 'None', '-'].every(isNothing)).toBe(true);
    expect(isNothing('none of the above')).toBe(false);
    expect(isSlidePlace('슬라이드 12') && isSlidePlace('Slide 4')).toBe(true);
    expect(isSlidePlace('Slide 4 · Overview')).toBe(false);
    expect(isSpeakerNote('발표자 노트: 강조') && isSpeakerNote('Speaker notes: stress this')).toBe(true);
    expect(transcriptFigure('[Figure: a bar chart of leave taken by year]')).toBe('a bar chart of leave taken by year');
    expect(transcriptFigure('![그림: 조직도](page.png)')).toBe('조직도');
    expect(transcriptFigure('[1] Figure')).toBeUndefined();
  });
});

describe('the verbatim-source token', () => {
  const idOf = (n: number) => ({ 1: 'seg_a', 2: 'seg_b' })[n];
  const numberOf = (id: string) => ({ seg_a: 1, seg_b: 2 })[id];

  it('is stored under one name whichever spelling a model used', () => {
    expect(resolveCitations('{{source:S1}}', idOf).text).toBe('{{원문:seg_a}}');
    expect(resolveCitations('{{Source: S2}}', idOf).text).toBe('{{원문:seg_b}}');
    expect(resolveCitations('{{원문:S1}}', idOf)).toMatchObject({ text: '{{원문:seg_a}}', used: ['seg_a'] });
    expect(resolveCitations('{{source:S9}}', idOf)).toMatchObject({ text: '', dropped: 1 });
  });

  it('is shown to a model in the language pages are written in', () => {
    // English: test/english-marks.test.ts.
    expect(localizeCitations('See.[@seg_a]\n{{원문:seg_b}}', numberOf)).toBe('See.[S1]\n{{원문:S2}}');
  });

  it('keeps its stored name in the editor and is taken from a person in either spelling', () => {
    expect(toEditor('{{원문:seg_b}}', numberOf)).toBe('{{원문:2}}');
    expect(fromEditor('{{source:2}}', idOf).text).toBe('{{원문:seg_b}}');
    expect(fromEditor('{{원문: 1}}', idOf).text).toBe('{{원문:seg_a}}');
    expect(fromEditor('{{source:7}}', idOf)).toMatchObject({ text: '', unknown: ['7'] });
  });
});

describe('a figure as text', () => {
  const stored = figureText({
    hash: 'h',
    mime: 'image/png',
    width: 1,
    height: 1,
    caption: '처리 절차',
    reading: { kind: 'diagram', description: '세 단계의 흐름도이다.', text: '접수 → 검토 → 승인' },
  });

  it('is stored with the same markers in every content language', () => {
    expect(stored).toBe('[그림] 처리 절차\n세 단계의 흐름도이다.\n그림 속 글자:\n접수 → 검토 → 승인');
    expect(figureDescription(stored)).toBe('처리 절차\n세 단계의 흐름도이다.');
    // These tests run with the Korean pack, in which a reader's form is the stored one.
    expect(figureForReader(stored)).toBe(stored);
    expect(figureForReader('not a figure')).toBe('not a figure');
  });
});

describe('leadRepeatsBody', () => {
  const body = [
    '## 지정',
    '- 처리과의 장은 기록물관리책임자를 지정한다.[@seg_a]',
    '',
    '## 주기',
    '점검은 분기마다 한다.[@seg_b]{{개정:am_1}}',
  ].join('\n');

  it('fires on a lead that is a line of the body, whatever its citations, marks or list marker', () => {
    expect(leadRepeatsBody('처리과의 장은 기록물관리책임자를 지정한다.[@seg_a][@seg_b]', body)).toBe(true);
    expect(leadRepeatsBody('점검은  분기마다 한다.', body)).toBe(true);
  });

  it('fires when one line of the body is most of the lead', () => {
    expect(leadRepeatsBody('처리과의 장은 기록물관리책임자를 지정한다.[@seg_a] 그 밖에도 있다.', body)).toBe(true);
  });

  it('does not fire on a lead written for the page as a whole', () => {
    expect(leadRepeatsBody('기록물관리책임자의 지정과 분기별 점검 주기를 정한다.[@seg_a][@seg_b]', body)).toBe(false);
    expect(
      leadRepeatsBody(
        '이 글은 처리과의 장은 기록물관리책임자를 지정한다는 것과, 점검 주기, 보고 절차, 보관 기간을 차례로 다룬다.[@seg_a]',
        body,
      ),
    ).toBe(false);
  });

  it('does not judge a lead too short to say anything', () => {
    expect(leadRepeatsBody('지정', body)).toBe(false);
    expect(leadRepeatsBody('', body)).toBe(false);
  });
});

describe('titleLike', () => {
  it('does not take an English question for a title', () => {
    expect(titleLike('how to request leave')).toBe(false);
    expect(titleLike('What is carry-over')).toBe(false);
    expect(titleLike('Annual leave')).toBe(true);
    expect(titleLike('Whole-day leave')).toBe(true);
  });
});

describe('an English regulation', () => {
  const file = (text: string): ParsedFile =>
    ({ format: 'txt', lines: text.split('\n').map((t) => ({ text: t })), warnings: [] }) as ParsedFile;

  it('is cut at its articles and sections, under its chapters', () => {
    const out = segmentFile(
      file(
        [
          'Northfield Staff Leave Policy',
          'Chapter 1 General provisions',
          'Article 1 (Purpose)',
          'This policy sets out the kinds of leave available to staff and how leave is requested and approved.',
          'Article 2 (Scope)',
          'This policy applies to all full-time staff. Part-time staff are covered by Article 9.',
          'Chapter 2 Annual leave',
          'Article 3 (Annual leave)',
          '(1) Staff receive 15 days of annual leave in each calendar year.',
          'Section 4. Carry-over',
          'Up to 5 unused days may be carried over to the following year.',
        ].join('\n'),
      ),
    );
    const labelled = out.segments.map((s) => [s.label, s.path.join(' > ')]);
    expect(labelled).toContainEqual(['Article 1 (Purpose)', 'Chapter 1 General provisions']);
    expect(labelled).toContainEqual(['Article 2 (Scope)', 'Chapter 1 General provisions']);
    expect(labelled).toContainEqual(['Article 3 (Annual leave)', 'Chapter 2 Annual leave']);
    expect(labelled).toContainEqual(['Section 4. Carry-over', 'Chapter 2 Annual leave']);
    expect(out.segments.find((s) => s.label === 'Article 2 (Scope)')!.text).toContain('covered by Article 9.');
  });

  it('does not take a sentence that begins with such a word for a heading', () => {
    const out = segmentFile(
      file(
        [
          '1. Leave',
          'Article 9 applies to part-time staff as well.',
          'Part of the cost is met by the employer',
          'Section headings are for convenience only',
        ].join('\n'),
      ),
    );
    expect(out.segments.map((s) => s.label)).toEqual(['1. Leave']);
  });
});

describe('what holds whatever the writer said', () => {
  it('takes a sentence that may not stand out of its paragraph and leaves the others', () => {
    const rent = 'Rent is 12,800 a month. It is paid by the quarter. It rises by 9% a year.[@seg_a]';
    const may = (sentence: string) => !sentence.includes('9%');
    expect(withoutSentences(rent, may)).toBe('Rent is 12,800 a month. It is paid by the quarter.[@seg_a]');
    expect(withoutSentences(`- ${rent}`, may)).toMatch(/^- Rent .*quarter\.\[@seg_a\]$/);
    // A sentence with a citation of its own is not given the next one's.
    const each = 'Rent is 12,800 a month.[@seg_a] It rises by 9% a year.[@seg_b]';
    expect(withoutSentences(each, may)).toBe('Rent is 12,800 a month.[@seg_a]');
    // A row of a table is one statement; so is a line of which nothing is left.
    expect(withoutSentences('| Rent. | 9% [@seg_a] |', may)).toBeNull();
    expect(withoutSentences('It rises by 9% a year.[@seg_a]', may)).toBeNull();
  });
  it('gives the rows of an uncited table the citation of the sentence about them', () => {
    // The writer cited the table once, in a sentence under it; the rows are not thrown away for it.
    const table = [
      '## 금지 행위',
      '',
      '| 호 | 행위 |',
      '|---|---|',
      '| 1 | 성희롱 등의 행위 |',
      '| 2 | 사행행위 |',
      '',
      '모든 행의 근거는 [@seg_a]이다.',
    ];
    expect(inheritCites(table).slice(4, 6)).toEqual(['| 1 | 성희롱 등의 행위 [@seg_a] |', '| 2 | 사행행위 [@seg_a] |']);
    // The sentence that introduces a table comes before the one that follows it.
    const led = [
      '다음과 같다.[@seg_b]',
      '',
      '| 호 | 행위 |',
      '|---|---|',
      '| 1 | 성희롱 등의 행위 |',
      '',
      '끝.[@seg_a]',
    ];
    expect(inheritCites(led)[4]).toBe('| 1 | 성희롱 등의 행위 [@seg_b] |');
  });

  it('leaves no item of a list behind whose other items were taken out for citing nothing', () => {
    const list = [
      '## Where a dock goes',
      'It must not stand:',
      '- within 3 metres of a crossing',
      '- on tactile paving',
      '',
      '- at a stop',
      '  - within 5 metres of it',
      '- [[District rules]]',
      '- near a station[@seg_a]',
      'Ask the district.',
      '- on a pavement',
    ];
    expect(goneWithTheirList(list, new Set([2]))).toEqual([3]);
    // An item under another is of another list, and one that goes for what it cites takes none with it.
    expect(goneWithTheirList(list, new Set([6]))).toEqual([]);
    expect(goneWithTheirList(list, new Set([8]))).toEqual([]);
    expect(goneWithTheirList(list, new Set([1]))).toEqual([]);
  });

  it('takes a pass that moved no word for no change, whatever more it read', () => {
    const prior = {
      title: '공유 전동킥보드',
      summary: '요약이다.[@seg_a]',
      body: '본문이다.[@seg_a]',
      meta: { aliases: ['전동킥보드'] },
    };
    const built = {
      title: '공유 전동킥보드',
      summary: '요약이다.[@seg_a] ',
      body: '본문이다.[@seg_a]',
      aliases: ['전동킥보드'],
    };
    expect(sameWords(prior, built)).toBe(true);
    // A word, a citation or a name that changed is a change.
    expect(sameWords(prior, { ...built, body: '본문이다.[@seg_b]' })).toBe(false);
    expect(sameWords(prior, { ...built, aliases: ['전동킥보드', '킥보드'] })).toBe(false);
    expect(sameWords({ ...prior, meta: null }, { ...built, aliases: [] })).toBe(true);
  });

  it('cites a table told in the words and the figures of the page to the passage that has them all', () => {
    const rent = {
      id: 'seg_rent',
      text: '| Miete | 01.02.2025 | 12.500,00 | Hafenweg 4 |\n| Strom | 14.02.2025 | 1.402,10 | |',
      comma: true,
    };
    const other = { id: 'seg_other', text: '| Miete | 01.02.2024 | 11.900,00 | Hafenweg 4 |' };
    const page = [
      '| Kind | Day | Amount | Remark |',
      '|---|---|---|---|',
      '| Rent (Miete) | 1 February 2025 | 12,500.00 | 4 Harbour Way (Hafenweg 4) |',
      '| Electricity (Strom) | 14 February 2025 | 1,402.10 | |',
    ];
    expect(
      inheritCites(page, [other, rent])
        .slice(2)
        .every((l) => l.includes('[@seg_rent]')),
    ).toBe(true);
    const wrong = [...page.slice(0, 3), '| Electricity (Strom) | 14 February 2025 | 1,500.10 | |'];
    expect(inheritCites(wrong, [other, rent]).join()).not.toContain('[@');
  });

  it('cites what is written of a source of one passage to that passage, code and headings aside', () => {
    const page = [
      '## Rent',
      'Rent is due on the fifth day of every month.',
      '```',
      'rent = 12 * 1250',
      '```',
      '{{원문:seg_a}}',
    ];
    expect(inheritCites(page, [{ id: 'seg_a', text: 'x' }])).toEqual([
      '## Rent',
      'Rent is due on the fifth day of every month.[@seg_a]',
      ...page.slice(2),
    ]);
    expect(
      inheritCites(page, [
        { id: 'seg_a', text: 'x' },
        { id: 'seg_b', text: 'y' },
      ]),
    ).toEqual(page);
  });

  it('gives a row of a table cited nowhere the passage that holds all its cells', () => {
    // A spreadsheet's page: the table under a heading of its own, nothing cited beside it.
    const sheet = {
      id: 'seg_q',
      text: '| Quarter | Revenue (KRW million) | Rides (thousand) |\n| 2025-Q3 | 38420 | 2,310 |\n| 2025-Q4 | 36,950 | 2,105 |',
    };
    const other = { id: 'seg_o', text: '2025-Q3 매출은 38,420백만 원이다.' };
    const page = [
      '## 분기별 수치',
      '',
      '| 분기 | 매출(백만 원) | 운행(천 회) |',
      '|---|---|---|',
      '| 2025-Q3 | 38,420 | 2,310 |',
      '| 2025-Q4 | 36,950 | **2,105** |',
      '| 2026-Q1 | 39,880 | 2,402 |',
    ];
    const out = inheritCites(page, [other, sheet]);
    expect(out[4]).toBe('| 2025-Q3 | 38,420 | 2,310 [@seg_q] |');
    expect(out[5]).toBe('| 2025-Q4 | 36,950 | **2,105** [@seg_q] |');
    // A row some of whose cells no passage holds is left to the verifier, uncited.
    expect(out[6]).toBe('| 2026-Q1 | 39,880 | 2,402 |');
    // Without the page's passages nothing is guessed.
    expect(inheritCites(page)[4]).toBe('| 2025-Q3 | 38,420 | 2,310 |');
  });

  it('cites a table that sets sources side by side cell by cell, a column to the document it draws on', () => {
    const sk = {
      id: 'seg_sk',
      document_id: 'doc_sk',
      text: 'SK증권은 목표주가를 260,000원으로 제시했다. 투자의견 매수.',
    };
    const kiwoom = {
      id: 'seg_kw',
      document_id: 'doc_kw',
      text: '키움증권 목표주가 330,000원, 투자의견 BUY(Maintain).',
    };
    const daishin = {
      id: 'seg_ds',
      document_id: 'doc_ds',
      text: '대신증권: 목표주가 330,000원 (기존 270,000원), Buy.',
    };
    const daishin2 = {
      id: 'seg_ds2',
      document_id: 'doc_ds',
      text: '대신증권은 2026년 영업이익을 605조원으로 전망한다.',
    };
    const page = [
      '| 구분 | SK증권 | 키움증권 | 대신증권 |',
      '|---|---|---|---|',
      '| 목표주가 | 260,000원 | 330,000원 | 330,000원 |',
      '| 투자의견 | 매수 | BUY(Maintain) | Buy |',
      '| 영업이익 전망 | 제시 안 됨 | 제시 안 됨 | 605조원 |',
      '| 상승여력 | 63.0% | 제시 안 됨 | 제시 안 됨 |',
      '| 기존 목표주가 | 해당 없음 | 해당 없음 | 70,000원 |',
    ];
    const out = inheritCites(page, [sk, kiwoom, daishin, daishin2]);
    // 330,000원 stands in two firms' passages: each column takes its own firm's.
    expect(out[2]).toBe('| 목표주가 | 260,000원 | 330,000원 | 330,000원 [@seg_sk][@seg_kw][@seg_ds] |');
    expect(out[3]).toBe('| 투자의견 | 매수 | BUY(Maintain) | Buy [@seg_sk][@seg_kw][@seg_ds] |');
    // Words of the writer's own ("제시 안 됨") are no evidence and do not stop the row.
    expect(out[4]).toBe('| 영업이익 전망 | 제시 안 됨 | 제시 안 됨 | 605조원 [@seg_ds2] |');
    // A figure no passage states leaves the row uncited, for the verifier to drop; and a figure is found
    // whole ("70,000원" is not stated by "270,000원").
    expect(out[5]).toBe(page[5]);
    expect(out[6]).toBe(page[6]);
    // With one passage there is nothing to set side by side.
    expect(inheritCites(page, [sk])[2]).toBe(page[2]);
  });

  it('finds the rows of a table copied without the rule under its header, once the table is mended', () => {
    const sheet = { id: 'seg_q', text: '| Quarter | Revenue |\n| 2025-Q3 | 38,420 |\n| 2025-Q4 | 36,950 |' };
    const copied = ['## 분기별 수치', '', '| Quarter | Revenue |', '| 2025-Q3 | 38,420 |', '| 2025-Q4 | 36,950 |'];
    const out = inheritCites(mendTables(copied), [sheet]);
    expect(out.slice(2)).toEqual([
      '| Quarter | Revenue |',
      '|---|---|',
      '| 2025-Q3 | 38,420 [@seg_q] |',
      '| 2025-Q4 | 36,950 [@seg_q] |',
    ]);
  });

  it('keeps a statement once, however often it was added', () => {
    const line = '- 교통국 예하 견인사업소·보관소 소속 4급 이하 차량은 현장 지원 차량이다.[@seg_a]';
    const body = ['## 대상', '', line, '- 비고', '', '- 예외 대상 직위는 총 1,284개이다.[@seg_a]', line, '- 비고'].join(
      '\n',
    );
    expect(tidy(body).split('\n')).toEqual([
      '## 대상',
      '',
      line,
      '- 비고',
      '',
      '- 예외 대상 직위는 총 1,284개이다.[@seg_a]',
      '- 비고',
    ]);
    // The rows of a table are not statements to be compared with each other.
    const table = [
      '| 구분 | 내용 |',
      '|---|---|',
      '| 가 | 같은 내용이 서른 자를 넘도록 길게 적혀 있는 칸이다 정말로[@seg_a] |',
      '| 가 | 같은 내용이 서른 자를 넘도록 길게 적혀 있는 칸이다 정말로[@seg_a] |',
    ].join('\n');
    expect(tidy(table)).toBe(table);
  });

  it('reads a table row written as a list item as a list item', () => {
    expect(tidy('- | 동부구 (312) | 견인반 소속이며, 총 312대이다.[@seg_a]')).toBe(
      '- 동부구 (312): 견인반 소속이며, 총 312대이다.[@seg_a]',
    );
  });

  it('shows an embedded source under its sentence, or names it where the sentence needs a name', () => {
    const label = (id: string) => ({ seg_a: '제4조(설치)' })[id];
    expect(placeEmbeds(['설치 근거는 {{원문:seg_a}}에 따른다.'], label)).toEqual([
      '설치 근거는 제4조(설치)에 따른다.[@seg_a]',
    ]);
    expect(placeEmbeds(['신청서에 적는다.[@seg_a] {{원문:seg_a}}'], label)).toEqual([
      '신청서에 적는다.[@seg_a]',
      '',
      '{{원문:seg_a}}',
    ]);
    // One that already stands alone, as a line or as a list item, is left as it is.
    expect(placeEmbeds(['{{원문:seg_a}}', '- {{원문:seg_a}}'], label)).toEqual(['{{원문:seg_a}}', '- {{원문:seg_a}}']);
    // One opening a line, apart from the sentence after it, is the line break left out: shown above the sentence.
    expect(placeEmbeds(['{{원문:seg_a}} 운영본부장은 상임 이사 강현우가 맡는다.[@seg_a]'], label)).toEqual([
      '{{원문:seg_a}}',
      '',
      '운영본부장은 상임 이사 강현우가 맡는다.[@seg_a]',
    ]);
    // Held to its word by a particle, it is still the passage's name.
    expect(placeEmbeds(['{{원문:seg_a}}에 따라 설치한다.'], label)).toEqual(['제4조(설치)에 따라 설치한다.[@seg_a]']);
  });

  it('shows a passage whole once on a page, where it is first shown', () => {
    expect(showOnce(['## 가', '{{원문:seg_a}}', '', '## 나', '{{원문:seg_b}}', '', '{{원문:seg_a}}', '끝.'])).toEqual([
      '## 가',
      '{{원문:seg_a}}',
      '',
      '## 나',
      '{{원문:seg_b}}',
      '',
      '끝.',
    ]);
  });
});
