/**
 * The shape of a written page, judged without a model (compile/shape.ts), the lead check that
 * uses it, why a page was written again (never without a reason), search text without table
 * syntax, and the writer and verifier of one page opening alike to the letter.
 */
import { describe, expect, it } from 'vitest';
import { sharedSystem } from '../src/compile/prompts.ts';
import {
  foldThin,
  leadFromBody,
  leadSentencesInBody,
  rowsSaidAgain,
  sentenceCount,
  sentencesOf,
  settleLeadRepeats,
  shapeOf,
  withoutEmptyHeadings,
  withoutLedItem,
  withoutLoneItems,
  withoutRepeatedLines,
  withoutTitle,
} from '../src/compile/shape.ts';
import { verifierMessage, writerMessage } from '../src/compile/write/calls.ts';
import { leadRepeatsBody, leaveToLead } from '../src/compile/write/lead.ts';
import { whyRewritten } from '../src/compile/write/task.ts';
import { words } from '../src/content/index.ts';
import { plainText, withoutTableSyntax } from '../src/search/indexer.ts';

describe('sentenceCount', () => {
  it('counts Korean and English sentences by their ends', () => {
    expect(sentenceCount('당직은 일직과 숙직으로 구분한다. 일직은 휴일에 근무한다.')).toBe(2);
    expect(sentenceCount('The board meets twice a year. It may meet more often.')).toBe(2);
    expect(sentenceCount('한 문장이다.[@seg_a]')).toBe(1);
  });

  it('does not take a date or a number for the end of a sentence', () => {
    expect(sentenceCount('2014. 3. 1.부터 시행한다.')).toBe(1);
    expect(sentenceCount('제3조 1. 2. 3.에 따른다.')).toBe(1);
  });

  it('counts a line without a full stop as one, and nothing as none', () => {
    expect(sentenceCount('- 시장·부시장실에 배치되어 근무 중인 자')).toBe(1);
    expect(sentenceCount('   ')).toBe(0);
  });

  it('keeps a citation with the sentence it follows', () => {
    expect(sentencesOf('첫째 문장이다.[@seg_a] 둘째 문장이다[@seg_b]. 셋째.')).toEqual([
      '첫째 문장이다.[@seg_a]',
      '둘째 문장이다[@seg_b].',
      '셋째.',
    ]);
  });
});

describe('shapeOf and foldThin', () => {
  const page = [
    '## 설치 및 임무',
    '',
    '순찰반은 가람시 감사관실이 운영한다.[@seg_a] 순찰 계획을 세워 시행한다.[@seg_a]',
    '',
    '## 자료 협조',
    '',
    '각 구·기관은 순찰에 필요한 자료를 요구받으면 협조하여야 한다.[@seg_a]',
    '',
    '## 결과 보고',
    '',
    '- 각 구는 12월 말까지 보고한다.[@seg_a]',
    '- 감사관실은 1월 말까지 종합하여 보고한다.[@seg_a]',
  ].join('\n');

  it('finds the heading over a single sentence', () => {
    expect(shapeOf(page)).toEqual({ sections: 3, thin: 1, thinHeadings: ['자료 협조'] });
  });

  it('takes the heading away and leaves the sentence under the section before it', () => {
    const f = foldThin(page);
    expect(f.folded).toEqual(['자료 협조']);
    expect(f.into).toEqual(['설치 및 임무']);
    expect(f.body).not.toContain('## 자료 협조');
    expect(f.body).toContain('각 구·기관은 순찰에 필요한 자료를 요구받으면 협조하여야 한다.[@seg_a]');
    // No word changes: the same sentences in the same order, one heading fewer.
    expect(f.body.replace(/## 자료 협조\n\n/, '')).toBe(f.body);
    expect(shapeOf(f.body)).toMatchObject({ sections: 2, thin: 0 });
  });

  it('puts a thin first section at the opening of the page', () => {
    const f = foldThin(
      '## 목적\n\n이 훈령은 당직 근무에 관한 사항을 정한다.[@seg_a]\n\n## 구분\n\n당직은 일직과 숙직이다.[@seg_a] 일직은 휴일에 선다.[@seg_a]',
    );
    expect(f.into).toEqual(['']);
    expect(f.body.startsWith('이 훈령은')).toBe(true);
  });

  it('does not count a table, a list of several items or a quotation as a single sentence', () => {
    const table = '## 기준\n\n| 구분 | 기한 |\n|---|---|\n| 보고 | 12월 말 |';
    expect(shapeOf(table)).toMatchObject({ sections: 1, thin: 0 });
    expect(shapeOf('## 대상\n\n- 임신 중인 자[@seg_a]\n- 출산 후 1년 미만인 자[@seg_a]')).toMatchObject({ thin: 0 });
    // A quotation states nothing of the page's own: the heading over it is empty, not thin, and stays.
    const quoted = '## 원문\n\n> 제5조 당직은 일직과 숙직으로 한다.';
    expect(shapeOf(quoted)).toMatchObject({ sections: 0, thin: 0 });
    expect(foldThin(quoted).body).toBe(quoted);
    // Nor is one put under the heading of another matter whose own line could not be shown to be true.
    const held = '## Signing date\n\n{{원문:seg_a}}\n\n## Subletting\n\nThe tenant may not sublet the flat.[@seg_a]';
    expect(foldThin(`## Rent\n\nRent is 900.[@seg_b]\n\n${held}`).folded).not.toContain('Subletting');
  });

  it('weighs a heading by everything under it, sub-headings included', () => {
    const body =
      '## 임무\n\n### 책임관\n\n책임관은 당직을 총괄한다.[@seg_a] 보고를 받는다.[@seg_a]\n\n### 보조관\n\n보조관은 책임관을 돕는다.[@seg_a]';
    const s = shapeOf(body);
    // The main heading has two sub-sections under it; only the second sub-heading is over one sentence.
    expect(s.thinHeadings).toEqual(['보조관']);
    const f = foldThin(body);
    expect(f.body).toContain('### 책임관');
    expect(f.body).not.toContain('### 보조관');
    expect(f.into).toEqual(['임무']);
  });

  it('puts what several of a team do under the section, and not under the one sub-heading that has more to say', () => {
    const body = [
      '## 주요 업무',
      '',
      '### 연말정산',
      '',
      '차민호 차장이 연말정산을 맡는다.[@seg_duties] 결과는 2월 급여에 넣는다.[@seg_notice]',
      '',
      '### 급여',
      '',
      '서지안 과장이 급여를 계산한다.[@seg_duties]',
      '',
      '### 채용',
      '',
      '김민수 대리가 채용을 맡는다.[@seg_duties]',
      '',
      '## 대직자',
      '',
      '- 차민호 차장: 서지안 과장[@seg_duties]',
      '- 서지안 과장: 김민수 대리[@seg_duties]',
    ].join('\n');
    const f = foldThin(body);
    expect(f.folded).toEqual(['급여', '채용']);
    expect(f.into).toEqual(['주요 업무']);
    expect(f.body.startsWith('## 주요 업무\n\n서지안 과장이 급여를 계산한다.[@seg_duties]\n\n김민수 대리가')).toBe(
      true,
    );
    expect(f.body).toContain('결과는 2월 급여에 넣는다.[@seg_notice]\n\n## 대직자');
    // With no sub-heading left above it, a sentence stays where it is.
    const first = foldThin(
      '## 임무\n\n### 급여\n\n서지안 과장이 계산한다.[@seg_duties]\n\n### 채용\n\n김민수 대리가 맡는다.[@seg_duties]',
    );
    expect(first.body).not.toContain('채용\n');
  });

  it('leaves a page without thin headings as it is', () => {
    const body = '## 구분\n\n당직은 일직과 숙직이다.[@seg_a] 일직은 휴일에 선다.[@seg_a]';
    expect(foldThin(body)).toEqual({ body, folded: [], into: [] });
  });
});

// The two pages where folding put a sentence under the wrong heading, retold with made-up
// sentences of the same shape (the development wiki's pages quote documents that stay out of
// the repository): rev_jw4g17tghgb4z4ph, a page across documents, and rev_kj7563ajw0gmpaq3, an overview.
describe('foldThin keeps a sentence away from a section it has nothing to do with', () => {
  it('on a page across documents: a line from another document keeps its heading', () => {
    const body = [
      '## 당직근무자의 임명',
      '',
      '당직근무자는 근무일 7일 전까지 임명한다.[@seg_roster] 임명되면 바로 알린다.[@seg_roster]',
      '',
      '## 민원 담당자 배려',
      '',
      '부서장은 민원 담당자의 당직근무를 줄여 줄 수 있다.[@seg_civil]',
      '',
      '## 당직근무자의 준수사항',
      '',
      '당직근무자는 근무구역을 떠나지 않는다.[@seg_conduct] 근무 중 명찰을 단다.[@seg_conduct]',
    ].join('\n');
    expect(foldThin(body)).toEqual({ body, folded: [], into: [] });
  });

  it('on an overview: a sub-section on another passage is not read as part of the one above', () => {
    const body = [
      '## 주요 내용',
      '',
      '### 배차 신청',
      '',
      '배차신청서는 운행 2일 전까지 낸다.[@seg_request] 긴급하면 구두로 신청한다.[@seg_request]',
      '',
      '### 운행 기록',
      '',
      '운전자는 운행을 마치면 운행기록부를 적는다.[@seg_log]',
    ].join('\n');
    expect(foldThin(body).body).toBe(body);
  });

  it('folds a sentence into the text above it when they rest on the same passage', () => {
    const body =
      '## 배차\n\n배차신청서는 2일 전까지 낸다.[@seg_request] 반장에게 낸다.[@seg_request]\n\n## 긴급 배차\n\n긴급하면 구두로 신청한다.[@seg_request]\n\n## 운행 기록\n\n기록부를 적는다.[@seg_log] 매일 확인한다.[@seg_log]';
    const f = foldThin(body);
    expect(f.folded).toEqual(['긴급 배차']);
    expect(f.into).toEqual(['배차']);
    expect(f.body).toBe(
      '## 배차\n\n배차신청서는 2일 전까지 낸다.[@seg_request] 반장에게 낸다.[@seg_request]\n\n긴급하면 구두로 신청한다.[@seg_request]\n\n## 운행 기록\n\n기록부를 적는다.[@seg_log] 매일 확인한다.[@seg_log]',
    );
  });

  it('moves a sentence to the start of the next section when that is the one it shares a passage with', () => {
    const body =
      '## 배차\n\n배차신청서는 2일 전까지 낸다.[@seg_request] 반장에게 낸다.[@seg_request]\n\n## 기록 의무\n\n운전자는 기록을 남긴다.[@seg_log]\n\n## 운행 기록\n\n기록부에 시각과 거리를 적는다.[@seg_log] 매일 확인한다.[@seg_log]';
    const f = foldThin(body);
    expect(f.folded).toEqual(['기록 의무']);
    expect(f.into).toEqual(['운행 기록']);
    expect(f.body).toBe(
      '## 배차\n\n배차신청서는 2일 전까지 낸다.[@seg_request] 반장에게 낸다.[@seg_request]\n\n## 운행 기록\n\n운전자는 기록을 남긴다.[@seg_log]\n\n기록부에 시각과 거리를 적는다.[@seg_log] 매일 확인한다.[@seg_log]',
    );
  });

  it('keeps the heading of a line that is no sentence: without it the line says nothing', () => {
    const above = '## 대기 시간\n\n대기 시간은 90분이다.[@seg_wait] 신고를 알린 때부터 센다.[@seg_wait]\n\n';
    const fragment = `${above}## 예외: 바로 옮김\n\n- 구청장이 공고로 정한 산책로 구간[@seg_wait]`;
    expect(foldThin(fragment).body).toBe(fragment);
    const english = `${above}## Moved at once\n\n- the riverside path the mayor has named[@seg_wait]`;
    expect(foldThin(english).folded).toEqual([]);
    const sentence = `${above}## 예외: 바로 옮김\n\n- 산책로에 세운 기기는 바로 옮긴다.[@seg_wait]`;
    expect(foldThin(sentence).folded).toEqual(['예외: 바로 옮김']);
  });

  it('does not move a sub-section sentence into another main section', () => {
    const body =
      '## 신청\n\n### 기록 의무\n\n운전자는 기록을 남긴다.[@seg_log]\n\n## 운행 기록\n\n기록부에 시각을 적는다.[@seg_log] 매일 확인한다.[@seg_log]';
    expect(foldThin(body).body).toBe(body);
  });

  it('folds into an opening paragraph only when it shares a passage with it', () => {
    const related =
      '이 내규는 차량 배차를 정한다.[@seg_purpose]\n\n## 목적\n\n수송지원반의 차량 운용을 정한다.[@seg_purpose]\n\n## 배차\n\n신청서를 낸다.[@seg_request] 2일 전까지다.[@seg_request]';
    expect(foldThin(related)).toMatchObject({ folded: ['목적'], into: [''] });
    const unrelated = related.replace('[@seg_purpose]\n\n## 배차', '[@seg_other]\n\n## 배차');
    expect(foldThin(unrelated).folded).toEqual([]);
  });
});

describe('the lead', () => {
  const body =
    '## 정의\n\n당직은 퇴근 뒤와 휴일에 청사를 지키고 긴급 연락을 받는 근무이다.[@seg_a] 가람시 규정에서 정한다.[@seg_a]';

  it('finds a lead sentence that stands word for word in the body', () => {
    const lead =
      '당직은 퇴근 뒤와 휴일에 청사를 지키고 긴급 연락을 받는 근무이다.[@seg_a] 당직책임관과 보조관이 임무를 나눈다.[@seg_b]';
    expect(leadSentencesInBody(lead, body)).toEqual([
      '당직은 퇴근 뒤와 휴일에 청사를 지키고 긴급 연락을 받는 근무이다.[@seg_a]',
    ]);
    expect(leadRepeatsBody(lead, body)).toBe(true);
  });

  it('is not fooled by spacing, citations or a list marker', () => {
    const lead = '당직은  퇴근 뒤와 휴일에 청사를 지키고 긴급 연락을 받는 근무이다.';
    expect(leadSentencesInBody(lead, `- ${body.split('\n')[2]}`)).toHaveLength(1);
  });

  it('lets a lead say what the body says in other words, and short labels repeat', () => {
    expect(leadRepeatsBody('당직은 근무시간 밖에 청사를 지키는 제도로, 규정이 정한다.[@seg_a]', body)).toBe(false);
    expect(leadSentencesInBody('다음과 같다.', '다음과 같다.')).toEqual([]);
  });

  it('does not take a table cell for a sentence of the body', () => {
    const lead = '보고 기한은 매년 12월 말까지로 정해져 있다.';
    expect(leadSentencesInBody(lead, '| 보고 기한은 매년 12월 말까지로 정해져 있다. |')).toEqual([]);
  });
});

describe('a sentence folded to the top of the page', () => {
  const lead =
    '당직근무는 당직책임관, 당직보조관, 근무원으로 편성되며, 국장급 공무원은 행정국장이 임명한다.[@seg_a] 특정 사유가 있는 자는 당직근무가 유예될 수 있다.[@seg_b]';

  it('is left to the lead that already says it, from the same passage', () => {
    const body =
      '당직근무자는 당직책임관, 당직보조관, 근무원으로 편성된다.[@seg_a]\n\n## 임명\n\n당직근무자는 당직근무일 7일 전까지 임명한다.[@seg_a]';
    const left = leaveToLead(body, lead);
    expect(left.removed).toBe(1);
    expect(left.body.startsWith('## 임명')).toBe(true);
    expect(left.body).toContain('7일 전까지');
  });

  it('stays when it says one thing more, rests on another passage, or has a number the lead lacks', () => {
    for (const opening of [
      '당직근무자는 당직책임관, 당직보조관, 근무원으로 편성되며 당직일지를 작성한다.[@seg_a]',
      '당직근무자는 당직책임관, 당직보조관, 근무원으로 편성된다.[@seg_c]',
      '당직근무자는 당직책임관, 당직보조관, 근무원 3명으로 편성된다.[@seg_a]',
    ]) {
      const body = `${opening}\n\n## 임명\n\n당직근무자는 당직근무일 7일 전까지 임명한다.[@seg_a]`;
      expect(leaveToLead(body, lead)).toEqual({ body, removed: 0 });
    }
  });

  it('takes out the sentence that repeats the lead, and keeps the rest of its line', () => {
    const lead =
      'Identity refers to an attribute or set of attributes that uniquely describes an agency user or entity.[@seg_a]';
    const body =
      'An identity refers to an attribute or set of attributes that uniquely describes an agency user or entity.[@seg_a] The guidelines define identity as synonymous with digital identity.[@seg_b]\n\n## Pillars\n\nThe model treats identity as one of five pillars.[@seg_a]';
    const left = leaveToLead(body, lead);
    expect(left.removed).toBe(1);
    expect(left.body.startsWith('The guidelines define identity as synonymous with digital identity.[@seg_b]')).toBe(
      true,
    );
    expect(left.body).toContain('one of five pillars');
  });

  it('leaves a line whole whose sentences share a citation', () => {
    const lead =
      'Identity refers to an attribute or set of attributes that uniquely describes an agency user or entity.[@seg_a]';
    const body =
      'The maturity model lists it first among the five pillars of zero trust. Identity refers to an attribute or set of attributes that uniquely describes an agency user or entity.[@seg_a]\n\n## Pillars\n\nThe model treats identity as one of five pillars.[@seg_a]';
    expect(leaveToLead(body, lead)).toEqual({ body, removed: 0 });
  });

  it('leaves a line of a list whole when only one of its sentences repeats the lead', () => {
    const body = `- 당직근무자는 당직책임관, 당직보조관, 근무원으로 편성된다.[@seg_a] 근무 시작 전에 신고한다.[@seg_c]\n\n## 임명\n\n당직근무자는 당직근무일 7일 전까지 임명한다.[@seg_a]`;
    expect(leaveToLead(body, lead)).toEqual({ body, removed: 0 });
  });

  it('leaves a list whole that the lead names some items of, and a page without headings after its first paragraph', () => {
    const lead = 'The group has two divisions, Larkfield Energy and Larkfield Retail, under Oscar Jones.[@seg_a]';
    const chart = [
      '- Larkfield Energy[@seg_a]',
      '  - Finance · Vera Walsh[@seg_a]',
      '- Larkfield Retail[@seg_a]',
      '  - Marketing · Ravi Hale[@seg_a]',
    ].join('\n');
    expect(leaveToLead(chart, lead)).toEqual({ body: chart, removed: 0 });
    const names = '- Larkfield Energy[@seg_a]\n- Larkfield Retail[@seg_a]\n\n## Offices\n\nThey are in Leeds.[@seg_a]';
    expect(leaveToLead(names, lead).removed).toBe(2);
    const page = 'The offices are in Leeds.[@seg_a]\n\nThe group has two divisions under Oscar Jones.[@seg_a]';
    expect(leaveToLead(page, lead)).toEqual({ body: page, removed: 0 });
  });

  it('is looked for only above the first heading', () => {
    const body =
      '## 편성\n\n당직근무자는 당직책임관, 당직보조관, 근무원으로 편성된다.[@seg_a] 근무 시작 전에 신고한다.[@seg_a]';
    expect(leaveToLead(body, lead).removed).toBe(0);
  });
});

describe('whyRewritten', () => {
  const base = {
    ordered: false,
    forced: false,
    reread: false,
    reasons: [] as Array<{ type?: unknown }>,
    recipeChanged: false,
    modelChanged: false,
  };
  const why = words.note.why;

  it('names who asked, before what moved', () => {
    expect(whyRewritten({ ...base, ordered: true, reasons: [{ type: 'instruction' }], recipeChanged: true })).toBe(
      why.order,
    );
    expect(whyRewritten({ ...base, patrol: 'review' })).toBe(why.review);
    expect(whyRewritten({ ...base, reread: true })).toBe(words.note.reread);
  });

  it('says what moved around the page', () => {
    expect(whyRewritten({ ...base, reasons: [{ type: 'instruction' }] })).toBe(why.instruction);
    expect(whyRewritten({ ...base, reasons: [{ type: 'source_removed' }] })).toBe(why.removed);
    expect(whyRewritten({ ...base, reasons: [{ type: 'mention' }] })).toBe(why.sources);
    expect(whyRewritten({ ...base, reasons: [{ type: 'access' }] })).toBe(why.access);
    expect(whyRewritten({ ...base, reasons: [{ type: 'demand' }] })).toBe(why.demand);
    expect(whyRewritten({ ...base, patrol: 'refresh' })).toBe(why.refresh);
    expect(whyRewritten({ ...base, recipeChanged: true })).toBe(why.refresh);
    expect(whyRewritten({ ...base, modelChanged: true })).toBe(why.model);
    expect(whyRewritten({ ...base, forced: true })).toBe(why.operator);
  });

  it('is never empty, whatever it is given', () => {
    const flags = [true, false];
    for (const ordered of flags)
      for (const forced of flags)
        for (const reread of flags)
          for (const recipeChanged of flags)
            for (const modelChanged of flags)
              for (const reasons of [[], [{ type: 'unknown' }], [{}]])
                for (const patrol of [undefined, 'refresh', 'review', 'other'])
                  expect(
                    whyRewritten({ ordered, forced, reread, recipeChanged, modelChanged, reasons, patrol }).trim()
                      .length,
                  ).toBeGreaterThan(0);
  });
});

describe('the writer and the verifier of one page', () => {
  it('open alike to the letter, up to the end of the sources', () => {
    const sources =
      '[S1] 가람시 당직 및 비상근무 규정 › 제4조(당직 편성)\n당직근무자는 총무과장이 임명한다.\n\n[S2] 제5조\n당직근무자는 근무 시작 전에 신고한다.';
    const write = `${sharedSystem()}\u0000${writerMessage('section', sources, ['[제목] 당직', '[링크 가능한 글] 없음'])}`;
    const verify = `${sharedSystem()}\u0000${verifierMessage(sources, 'L1: 당직근무자는 총무과장이 임명한다. [1]')}`;
    let same = 0;
    while (same < write.length && write[same] === verify[same]) same++;
    const sourcesEnd = write.indexOf(sources) + sources.length;
    expect(write.indexOf(sources)).toBeGreaterThan(sharedSystem().length);
    expect(same).toBeGreaterThanOrEqual(sourcesEnd);
    // Nothing about the one page stands before the sources.
    expect(write.slice(0, write.indexOf(sources))).not.toContain('당직');
  });
});

describe('search text without table syntax', () => {
  it('turns what was left of cut table rows into one separator', () => {
    expect(withoutTableSyntax('<mark>당직</mark>책임관 · | · | · 보조관 · | · |')).toBe(
      '<mark>당직</mark>책임관 · 보조관',
    );
    expect(
      withoutTableSyntax(
        '구분 · 소속 · 성명 <mark>당직</mark>책임관 · | · | · 보조관 · | · | · <mark>당직</mark>원 · | · | |',
      ),
    ).toBe('구분 · 소속 · 성명 <mark>당직</mark>책임관 · 보조관 · <mark>당직</mark>원');
  });

  it('keeps a row’s cells, without empty cells, ditto marks and the rule under the heading', () => {
    expect(withoutTableSyntax('| 구분 | 소속 | 성명 |\n|---|---|---|\n| 당직책임관 | | 〃 |')).toBe(
      '구분 · 소속 · 성명\n\n당직책임관',
    );
  });

  it('leaves a middle dot inside words alone', () => {
    expect(withoutTableSyntax('당직신고 및 인계·인수 절차')).toBe('당직신고 및 인계·인수 절차');
    expect(withoutTableSyntax('시장·부시장실에 배치된 자')).toBe('시장·부시장실에 배치된 자');
  });

  it('is what the index is given for a page', () => {
    expect(plainText('## 표\n| 구분 | 내용 |\n|---|---|\n| **당직** | 근무 [@seg_abc] |')).toBe(
      '표\n구분 · 내용\n\n당직 · 근무',
    );
  });
});

describe('a lead that still repeats the body after it was written again', () => {
  // 주차관리규정/제정·개정 경위와 부칙 at recipe .7: the lead is the first paragraph under the first heading.
  const contractLead =
    '주차관리규정은 가람시 규정 제101호(2026. 3. 2.)로 제정되었다[@seg_a]. 이후 다음의 규정 번호로 일부개정되었다[@seg_a].';
  const contractBody = [
    '## 제정 및 개정 이력',
    '',
    '주차관리규정은 가람시 규정 제101호(2026. 3. 2.)로 제정되었다[@seg_a]. 이후 다음의 규정 번호로 일부개정되었다[@seg_a].',
    '',
    '- 제117호(2026. 9. 1.)[@seg_a]',
    '- 제123호(2026. 11. 2.)[@seg_a]',
    '',
    '## 부칙별 시행일',
    '',
    '각 부칙은 발령한 날부터 시행한다.[@seg_b] 경과조치는 두지 않는다.[@seg_b]',
  ].join('\n');

  it('loses the copy from the body when the copy is the body’s first paragraph', () => {
    const s = settleLeadRepeats(contractLead, contractBody);
    expect(s.lead).toBe(contractLead);
    expect(s.fromBody).toBe(2);
    expect(s.body).not.toContain('제정되었다');
    // The heading keeps the list it stands over.
    expect(s.body.startsWith('## 제정 및 개정 이력\n\n- 제117호')).toBe(true);
    expect(leadRepeatsBody(s.lead, s.body)).toBe(false);
  });

  // 2026년 업무계획 (a document overview) at recipe .7: the only sentence under the first heading, then a quoted slide.
  it('takes a heading away only when nothing is left under it', () => {
    const lead = '보고순서는 안전한 보행, 편리한 이동, 깨끗한 거리의 세 가지 주요 항목으로 구성된다.[@seg_y][@seg_h]';
    const body =
      '## 구성\n보고순서는 안전한 보행, 편리한 이동, 깨끗한 거리의 세 가지 주요 항목으로 구성된다.[@seg_y][@seg_h]\n\n{{원문:seg_h}}\n\n이 분야는 보도 위 킥보드 정리를 다룬다.[@seg_v]';
    const s = settleLeadRepeats(lead, body);
    expect(s.fromBody).toBe(1);
    expect(s.body).toBe('## 구성\n\n{{원문:seg_h}}\n\n이 분야는 보도 위 킥보드 정리를 다룬다.[@seg_v]');
    const bare = settleLeadRepeats(
      lead,
      '## 구성\n보고순서는 안전한 보행, 편리한 이동, 깨끗한 거리의 세 가지 주요 항목으로 구성된다.[@seg_y]\n\n## 보행\n\n보도 위 킥보드 정리를 다룬다. 둘째 문장이다.[@seg_v]',
    );
    expect(bare.body.startsWith('## 보행')).toBe(true);
  });

  it('loses the copy from the lead when the body says it further down, while the lead keeps a cited sentence', () => {
    const lead =
      '이 규정은 당직근무의 편성과 임무를 정한다.[@s1] 당직책임관은 매일 18시에 당직근무자를 모아 근무 요령을 알려 준다.[@s2]';
    const body =
      '## 편성\n\n당직근무는 당직책임관과 당직보조관으로 편성된다.[@s1] 둘째 문장이다.[@s1]\n\n## 임무\n\n당직책임관은 매일 18시에 당직근무자를 모아 근무 요령을 알려 준다.[@s2] 셋째 문장이다.[@s2]';
    const s = settleLeadRepeats(lead, body);
    expect(s).toMatchObject({
      fromBody: 0,
      fromLead: 1,
      left: 0,
      lead: '이 규정은 당직근무의 편성과 임무를 정한다.[@s1]',
      body,
    });
  });

  it('leaves both when the lead would have nothing left, and says so', () => {
    const lead = '당직책임관은 매일 18시에 당직근무자를 모아 근무 요령을 알려 준다.[@s2]';
    const body =
      '## 편성\n\n당직근무는 당직책임관과 당직보조관으로 편성된다.[@s1] 둘째 문장이다.[@s1]\n\n## 임무\n\n당직책임관은 매일 18시에 당직근무자를 모아 근무 요령을 알려 준다.[@s2] 셋째 문장이다.[@s2]';
    expect(settleLeadRepeats(lead, body)).toEqual({ lead, body, fromBody: 0, fromLead: 0, left: 1 });
  });

  it('changes nothing when nothing repeats', () => {
    const body = '## 편성\n\n당직근무는 당직책임관과 당직보조관으로 편성된다.[@s1] 둘째 문장이다.[@s1]';
    expect(settleLeadRepeats('이 규정은 당직근무의 편성과 임무를 정한다.[@s1]', body)).toMatchObject({
      body,
      fromBody: 0,
      fromLead: 0,
      left: 0,
    });
  });
});

describe('a list item that says a row of a table again', () => {
  const table = [
    '## 근무시간',
    '',
    '| 구분 | 근무시간 | 근거 |',
    '|------|----------|------|',
    '| 일직 | 토요일과 공휴일에 두며, 정상근무일의 근무시간에 준한다. | [@s5] |',
    '| 숙직 | 정상근무시간이 끝난 때부터 다음 날의 정상근무가 시작될 때까지로 한다. | [@s5] |',
    '',
  ];

  it('is taken out when the row cites all it cites; the table stays', () => {
    const body = [
      ...table,
      '- 당직근무시간은 제3조 각 호에 따른다.[@s5]',
      '- 일직은 토요일과 공휴일에 두며, 그 근무시간은 정상근무일의 근무시간에 준한다.[@s5]',
      '- 숙직근무시간은 정상근무시간이 끝난 때부터 다음 날의 정상근무가 시작될 때까지로 한다.[@s5]',
    ].join('\n');
    const r = rowsSaidAgain(body);
    expect(r.dropped).toHaveLength(2);
    expect(r.body).toBe([...table, '- 당직근무시간은 제3조 각 호에 따른다.[@s5]'].join('\n'));
  });

  it('stays when it cites another passage, adds a figure, is in another section, or is a person’s', () => {
    const body = [
      ...table,
      '- 일직은 토요일과 공휴일에 두며, 정상근무일의 근무시간에 준한다.[@s6]',
      '- 일직은 토요일과 공휴일에 두며, 09:00부터 18:00까지 근무한다.[@s5]',
      '- 숙직은 정상근무시간이 끝난 때부터 다음 날의 정상근무가 시작될 때까지로 한다.[@s5]',
      '## 예외',
      '- 일직은 토요일과 공휴일에 두며, 정상근무일의 근무시간에 준한다.[@s5]',
    ].join('\n');
    const theirs = (l: string) => l.startsWith('- 숙직');
    expect(rowsSaidAgain(body, theirs)).toEqual({ body, dropped: [] });
  });

  it('stays where the list tells of something else, however many letters one item shares with a row', () => {
    const rows = ['| 본부 | 팀 | 팀장 |', '|---|---|---|', '| 전략본부 | 자료팀 | 송은채 팀장 [@s1] |'];
    const heads = [
      '- 지원본부: 박채원 본부장[@s1]',
      '- 전략본부: 최은채 본부장[@s1]',
      '- 영업본부: 장주원 본부장[@s1]',
    ];
    const body = [...heads, '', ...rows].join('\n');
    expect(rowsSaidAgain(body)).toEqual({ body, dropped: [] });
    // By itself too: "은채" is in both, and they are two people.
    const one = ['- 전략본부: 최은채 본부장[@s1]', '', ...rows].join('\n');
    expect(rowsSaidAgain(one).dropped).toEqual([]);
    const same = ['- 전략본부 자료팀: 송은채 팀장[@s1]', '', ...rows].join('\n');
    expect(rowsSaidAgain(same).dropped).toHaveLength(1);
  });
});

describe('a line taken apart into sentences', () => {
  it('ends no sentence at a date, a decimal or a numbered item', () => {
    const line =
      '이 규정은 가람시규정 제123호(2026. 11. 2. 개정)이다.[@seg_a] 영업이익률은 8.8%에서 14.5%로 올랐다.[@seg_b] 3. 점검 주기는 다음과 같다.';
    expect(sentencesOf(line)).toEqual([
      '이 규정은 가람시규정 제123호(2026. 11. 2. 개정)이다.[@seg_a]',
      '영업이익률은 8.8%에서 14.5%로 올랐다.[@seg_b]',
      '3. 점검 주기는 다음과 같다.',
    ]);
    // What used to be left behind when the half of a date's sentence that carries the citation was taken out.
    expect(sentencesOf(line).some((s) => /^\d{1,2}\.( \d{1,2}\.)?$/.test(s))).toBe(false);
  });

  it('ends an English sentence at a number, and cuts no date or numbering', () => {
    expect(
      sentencesOf('It is correct as of 1 December 2026.[@seg_a] The switchboard is 020 7946 0000. It lists 52 people.'),
    ).toEqual([
      'It is correct as of 1 December 2026.[@seg_a]',
      'The switchboard is 020 7946 0000.',
      'It lists 52 people.',
    ]);
    for (const one of ['기준일은 2026. 12. 1. IT팀이 정한다', 'Article 3. The scope', 'Version 2.0. Released'])
      expect(sentencesOf(one)).toEqual([one]);
  });

  it('keeps a citation with its sentence wherever it is written, and a mark apart only where asked', () => {
    expect(sentencesOf('첫째다. [@seg_a] 둘째다[@seg_b]. 셋째인가? 넷째다！')).toEqual([
      '첫째다. [@seg_a]',
      '둘째다[@seg_b].',
      '셋째인가?',
      '넷째다！',
    ]);
    const marked = '근무자는 매일 보고한다.{{개정:amd_1}}[@s2] 교대는 2시간마다 한다. [@s3]';
    expect(sentencesOf(marked)).toEqual(['근무자는 매일 보고한다.{{개정:amd_1}}[@s2]', '교대는 2시간마다 한다. [@s3]']);
    expect(sentencesOf(marked, { marksApart: true })).toEqual([
      '근무자는 매일 보고한다.',
      '{{개정:amd_1}}[@s2]',
      '교대는 2시간마다 한다. [@s3]',
    ]);
  });
});

describe('what is left when lines are taken out', () => {
  it('takes away a heading over nothing, and the heading above it when that leaves it with nothing', () => {
    const body = [
      '## 당직근무',
      '',
      '### 임명과 변경',
      '',
      '',
      '### 편성 및 임무',
      '',
      '당직책임관은 계획을 작성한다.[@seg_a]',
      '',
      '## 비상근무',
      '',
      '### 소집',
      '',
    ].join('\n');
    expect(withoutEmptyHeadings(body)).toBe(
      ['## 당직근무', '', '### 편성 및 임무', '', '당직책임관은 계획을 작성한다.[@seg_a]'].join('\n'),
    );
    // A heading over anything at all stays, however little it is.
    for (const full of ['## 시행일\n\n즉시.', '## 개요\n\n자세히: [[당직근무]]', '## 표\n\n{{원문:seg_a}}'])
      expect(withoutEmptyHeadings(full)).toBe(full);
  });

  it('takes away a label over nothing, and leaves one that says something', () => {
    const body =
      '## 배상\n\n책임에 따라 다르다[@seg_a].\n\n**고의로 한 경우**[@seg_a]\n\n**실수로 한 경우**\n\n## 신청\n\n서면으로 한다[@seg_a].';
    expect(withoutEmptyHeadings(body)).toBe(
      '## 배상\n\n책임에 따라 다르다[@seg_a].\n\n## 신청\n\n서면으로 한다[@seg_a].',
    );
    for (const full of [
      '## 배상\n\n**고의로 한 경우**\n\n- 전액을 물어낸다[@seg_a].',
      '## 배상\n\n**합계 1,240명**[@seg_a]',
      '## 배상\n\n**서면으로만 신청한다.**[@seg_a]',
    ])
      expect(withoutEmptyHeadings(full)).toBe(full);
  });

  it('finds a page a lead in its first cited line that is no table row', () => {
    const body = [
      '## 수당',
      '',
      '| 구분 | 금액 |',
      '| --- | --- |',
      '| 상주근무자 | 8,500원 [@seg_t] |',
      '',
      '- 상주근무자에게는 수당을 지급한다.[@seg_a] 금액은 표와 같다.[@seg_t]',
      '',
      '근거 없는 줄.',
    ].join('\n');
    expect(leadFromBody(body)).toBe('상주근무자에게는 수당을 지급한다.[@seg_a] 금액은 표와 같다.[@seg_t]');
    expect(leadFromBody('## 제목\n\n근거 없는 줄.')).toBe('');
  });
});

describe('a statement written twice in one page', () => {
  const said = '파페치는 럭셔리 부티크와 소비자를 연결해주는 비즈니스에서 시작되었다.';

  it("stands once: the first copy keeps its place and the later one's citations, and a heading left over nothing goes", () => {
    const body = [
      '## 성장',
      '',
      `- ${said}[@seg_a]`,
      '- 발란은 2015년에 설립되었다.[@seg_b]',
      '',
      '## 전망',
      '',
      `- ${said}[@seg_a][@seg_c]`,
    ].join('\n');
    const once = withoutRepeatedLines(body);
    expect(once.removed).toBe(1);
    expect(once.body).toBe(
      ['## 성장', '', `- ${said}[@seg_a][@seg_c]`, '- 발란은 2015년에 설립되었다.[@seg_b]'].join('\n'),
    );
  });

  it('is not taken for a repeat when it is a heading, a table row, a passage shown whole or shorter than a sentence', () => {
    const body = [
      '## 개요',
      '',
      '| 구분 | 내용 |',
      '| --- | --- |',
      `| 파페치 | ${said} [@seg_a] |`,
      '',
      '{{원문:seg_a}}',
      '',
      '- 요약[@seg_a]',
      '',
      '## 개요',
      '',
      `| 파페치 | ${said} [@seg_a] |`,
      '',
      '{{원문:seg_a}}',
      '',
      '- 요약[@seg_a]',
    ].join('\n');
    expect(withoutRepeatedLines(body)).toEqual({ body, removed: 0 });
  });
});

describe('a sentence said twice in one paragraph', () => {
  const rule = '견인된 차량의 보관 기간은 30일로 한다';
  const but = '다만, 소유자가 해외에 있는 경우에는 보관 기간을 60일까지 늘릴 수 있다';

  it('stands once, and takes what the later copy cited besides', () => {
    const once = withoutRepeatedLines(
      `## 보관\n\n${rule}[@seg_a]. ${but}. [@seg_a] ${but}[@seg_a][@seg_b]. 보관료는 하루 단위로 받는다[@seg_a].`,
    );
    expect(once.removed).toBe(1);
    expect(once.body).toBe(`## 보관\n\n${rule}[@seg_a]. ${but}. [@seg_a][@seg_b] 보관료는 하루 단위로 받는다[@seg_a].`);
  });

  it('stands once where one mark after it stands for both', () => {
    const once = withoutRepeatedLines(`## 보관\n\n보관료를 받는다. ${but}. [@seg_a] ${but}. 끝나면 돌려준다[@seg_a].`);
    expect(once.removed).toBe(1);
    expect(once.body).toBe(`## 보관\n\n보관료를 받는다. ${but}. [@seg_a] 끝나면 돌려준다[@seg_a].`);
  });

  it('keeps the proviso of a clause and the entries of a list of works whole', () => {
    const proviso = '다만, 맡기는 날의 요금은 관장과 미리 협의하여 정한다';
    for (const body of [
      `## 보관\n\n요금은 접수대가 받는다[@seg_a]. ${proviso}[@seg_a].\n\n제1항에 따른 요금은 접수대가 받고 장부에 적는다. ${proviso}. <2023. 3. 4. 개정>[@seg_a]`,
      '## References\n\n- Rowan, A. (2021). “Glazes fired in a small kiln.” Harbour Pottery Society.[@seg_a]\n- Rowan, A. (2021). “Glazes fired in a small kiln.” https://example.org/glazes. (read on 4 May).[@seg_a]',
      '## References\n\n- U.S. Harbour Pottery Society Office. (2023). “Kilns.” U.S. Harbour Pottery Society Office.[@seg_a]',
    ])
      expect(withoutRepeatedLines(body)).toEqual({ body, removed: 0 });
  });

  it('is not said again before each numbered item it opens', () => {
    const opens = '접수대는 다음 각 호의 일을 본관을 대신하여 맡는다.';
    const once = withoutRepeatedLines(
      `## 접수대\n\n- ${opens} 1. 우산을 받아 두는 일[@seg_a]\n- ${opens} 2. 보관료를 받는 일[@seg_a]`,
    );
    expect(once.body).toBe(`## 접수대\n\n- ${opens} 1. 우산을 받아 두는 일[@seg_a]\n- 2. 보관료를 받는 일[@seg_a]`);
  });

  it('stays under another heading, and from another passage', () => {
    const body = `## 승용차\n\n${rule}[@seg_a]. 보관료를 받는다[@seg_a].\n\n## 화물차\n\n요금은 따로 정한다[@seg_c]. ${rule}[@seg_b]. ${rule}[@seg_c].`;
    expect(withoutRepeatedLines(body)).toEqual({ body, removed: 0 });
  });
});

describe('a list of one item under the line that opens it', () => {
  it('is set in that line', () => {
    expect(withoutLedItem('You can keep them tidy by:\n\n- Reviewing them in one view.\n\nThat is all.')).toBe(
      'You can keep them tidy by reviewing them in one view.\n\nThat is all.',
    );
    expect(withoutLedItem('정리하면:\n- 거치대는 하루 전에 신청한다[@seg_a]')).toBe(
      '정리하면: 거치대는 하루 전에 신청한다[@seg_a]',
    );
  });

  it('stays where there are more, where something hangs on it, and in code', () => {
    for (const body of [
      'Bring:\n- a lamp\n- a lock',
      'Bring:\n\n- a lamp\n\n- a lock',
      'Bring:\n- a lamp\n  - with its battery',
      'Bring:\n\nA lamp.',
      '```\nbring:\n- a lamp\n```',
    ])
      expect(withoutLedItem(body)).toBe(body);
  });
});

describe('a list of one item', () => {
  it('is the paragraph it is, unless a line opens it or another item stands beside it', () => {
    const long = '견인료는 차종에 따라 다르다[@seg_a]. 야간에는 절반을 더 받는다[@seg_a].';
    expect(withoutLoneItems(`## 견인료\n\n- ${long}\n\n## 보관\n\n끝`)).toBe(`## 견인료\n\n${long}\n\n## 보관\n\n끝`);
    for (const body of [
      `## 견인료\n\n- ${long}\n- 할인은 없다[@seg_a].`,
      `## 견인료\n\n견인료는 다음과 같다:\n\n- ${long}`,
      `## 견인료\n\n견인료는 다음과 같이 받는다[@seg_a].\n\n- ${long}`,
      '## 견인료\n\n- 할인 없음[@seg_a]',
      '## 견인료\n\n- 이렇게 적는다[@seg_a].\n\n  ```\n  견인 1\n  ```',
    ])
      expect(withoutLoneItems(body)).toBe(body);
    expect(withoutLoneItems('할인도 있다[@seg_b].\n- 할인은 없다[@seg_a].\n{{원문:seg_a}}')).toBe(
      '할인도 있다[@seg_b].\n\n할인은 없다[@seg_a].\n\n{{원문:seg_a}}',
    );
    expect(withoutLoneItems('- 할인은 없다[@seg_a].', () => true)).toBe('- 할인은 없다[@seg_a].');
    // A number with no other under its heading is no list either; a step after a table is one.
    expect(withoutLoneItems(`## 견인료\n\n1. ${long}\n\n## 보관\n\n1. 끝낸다.\n\n표\n\n2. 닫는다.`)).toBe(
      `## 견인료\n\n${long}\n\n## 보관\n\n1. 끝낸다.\n\n표\n\n2. 닫는다.`,
    );
  });
});

describe('a list made of the paragraph above it', () => {
  const above =
    '반장(班長)은 순찰 경력이 세 해 이상인 사람 가운데서 뽑는다[@seg_a]. 반장의 임기는 두 해로 하되 한 차례 늘릴 수 있다[@seg_a].';

  it('goes, for its lines are sentences of the paragraph with words left out', () => {
    const body = [
      '## 반장',
      '',
      above,
      '',
      '- 반장은 순찰 경력이 세 해 이상인 사람 가운데서 뽑는다[@seg_a].',
      '- 반장이 자리를 비우면 가장 오래 근무한 반원이 그 일을 대신한다[@seg_a].',
    ].join('\n');
    const once = withoutRepeatedLines(body);
    expect(once.removed).toBe(1);
    expect(once.body).not.toContain('- 반장은 순찰');
    expect(once.body).toContain('- 반장이 자리를 비우면');
  });

  it('goes however short, where the paragraph right above it or the same list says it', () => {
    const above = '반납함이 이번 달에 일곱 번 고장 났다[@seg_a]. 교체를 요청하기로 했다[@seg_a].';
    const once = withoutRepeatedLines(`## 반납함\n\n${above}\n\n- 교체를 요청하기로 했다[@seg_a].`);
    expect(once.body.trimEnd()).toBe(`## 반납함\n\n${above}`);
    const twice = '- 제8조는 삭제되었다[@seg_a].\n- 제9조는 한 달 뒤 시행한다[@seg_a].\n- 제8조는 삭제되었다[@seg_a].';
    expect(withoutRepeatedLines(`## 부칙\n\n${twice}`).body).toBe(
      '## 부칙\n\n- 제8조는 삭제되었다[@seg_a].\n- 제9조는 한 달 뒤 시행한다[@seg_a].',
    );
  });

  it('stays in each of two lists, under a line that opens it, and from another passage', () => {
    for (const body of [
      '## 허가\n\n임시 허가는 다음 서류로 받는다[@seg_a].\n\n- 신청서 사본 한 부[@seg_a]\n\n정식 허가에는 도장이 든다[@seg_a].\n\n- 신청서 사본 한 부[@seg_a]',
      '## 허가\n\n교체를 요청하기로 했다[@seg_a]. 할 일은 다음과 같다[@seg_a]:\n\n- 교체를 요청하기로 했다[@seg_a].',
      '## 허가\n\n교체를 요청하기로 했다[@seg_a].\n\n- 교체를 요청하기로 했다[@seg_b].',
      '## 허가\n\n- 본관[@seg_a]\n  - 관장이 허가한다[@seg_a]\n- 별관[@seg_a]\n  - 관장이 허가한다[@seg_a]',
    ])
      expect(withoutRepeatedLines(body)).toEqual({ body, removed: 0 });
  });

  it('stays where it says it of someone else, or from another source', () => {
    const other = [
      '## 반장',
      '',
      above,
      '',
      '- 부반장은 순찰 경력이 세 해 이상인 사람 가운데서 뽑는다[@seg_a].',
      '- 반장은 순찰 경력이 세 해 이상인 사람 가운데서 뽑는다[@seg_b].',
    ].join('\n');
    expect(withoutRepeatedLines(other)).toEqual({ body: other, removed: 0 });
  });

  it('stays under another heading when it is too short to say what it is about', () => {
    const term = '위원의 임기는 두 해로 하며, 한 차례만 이어서 맡을 수 있다[@seg_a].';
    const body = [
      '### 본회의',
      '',
      `위원은 다섯 명으로 한다[@seg_a]. ${term}`,
      '',
      '### 분과회의',
      '',
      `- ${term}`,
    ].join('\n');
    expect(withoutRepeatedLines(body)).toEqual({ body, removed: 0 });
    expect(withoutRepeatedLines(body.replace('### 분과회의\n\n', '')).removed).toBe(1);
    const lists = ['### 본회의', '', `- ${term}`, '', '### 분과회의', '', `- ${term}`].join('\n');
    expect(withoutRepeatedLines(lists)).toEqual({ body: lists, removed: 0 });
  });

  it('keeps a line that opens a list, whose words may open two', () => {
    const opens = '다음 사유가 있으면 임기가 끝나기 전에도 반장을 바꿀 수 있다[@seg_a].';
    const body = ['## 반장', '', opens, '', '- 병가[@seg_a]', '', '## 부반장', '', opens, '', '- 휴직[@seg_a]'].join(
      '\n',
    );
    expect(withoutRepeatedLines(body)).toEqual({ body, removed: 0 });
  });
});

describe('a first heading that says the title again', () => {
  it('goes, and its sub-headings are the sections', () => {
    const body =
      '## Contacts\n\nIt lists 32 people.[@s]\n\n### Legal\n\nTwo teams.[@s]\n\n## Numbers\n\n- Reception[@s]';
    expect(withoutTitle(body, 'Contacts')).toBe(
      'It lists 32 people.[@s]\n\n## Legal\n\nTwo teams.[@s]\n\n## Numbers\n\n- Reception[@s]',
    );
    expect(withoutTitle(body, 'Contacts of the office')).toBe(body);
  });

  it('goes with what the sheet is called only where it is the one section', () => {
    const one = '## On-call rota: Jan 2027\n\nIt covers January.[@s]';
    expect(withoutTitle(one, 'On-call rota')).toBe('It covers January.[@s]');
    const two = `${one}\n\n## On-call rota: Feb 2027\n\nIt covers February.[@s]`;
    expect(withoutTitle(two, 'On-call rota')).toBe(two);
  });
});
