/**
 * The page audit: each check finds what it is for and leaves a sound page alone. Pure: the
 * pages are written here, no database and no model.
 */
import { describe, expect, it } from 'vitest';
import {
  type AuditPage,
  type AuditWorld,
  auditAcross,
  auditPage,
  type Check,
  NEAR_DUPLICATE,
  resemblance,
  sentenceCount,
  sketch,
  summarize,
} from '../src/eval/audit.ts';

const world: AuditWorld = {
  segment: (id) => (id === 'seg_gone' ? undefined : id.startsWith('fig_') ? 'figure' : 'text'),
  pagesNamed: (norm) => (norm === '없는글' ? [] : norm === '휴가' ? ['art_1'] : ['art_other']),
};

const sound: AuditPage = {
  id: 'art_1',
  topicId: 'top_1',
  kind: 'section',
  title: '휴가',
  summary: '휴가의 종류와 신청 절차를 다룬다.[@seg_a]',
  body: [
    '## 종류',
    '',
    '휴가는 연가, 공가, 특별휴가로 나눈다.[@seg_a] 연가는 연 21일이다.[@seg_a]',
    '',
    '| 구분 | 일수 |',
    '|---|---|',
    '| 연가 | 21일[@seg_a] |',
    '| 공가 | 필요한 기간[@seg_a] |',
    '',
    '## 절차',
    '',
    '- 부서장에게 신청한다.[@seg_b]',
    '- 승인을 받은 뒤 출발한다.[@seg_b]',
  ].join('\n'),
  evidence: ['seg_a', 'seg_b', 'fig_1'],
  amendments: [],
};

const found = (page: Partial<AuditPage>): Check[] => [
  ...new Set(auditPage({ ...sound, ...page }, world).map((f) => f.check)),
];

describe('the page audit', () => {
  it('finds nothing on a sound page', () => {
    expect(found({})).toEqual([]);
  });

  it('holds the lead to what a lead is', () => {
    expect(found({ summary: '' })).toEqual(['lead.missing']);
    expect(found({ summary: '휴가의 종류와 신청 절차를 다룬다.' })).toEqual(['lead.uncited']);
    expect(found({ summary: '휴가는 연가, 공가, 특별휴가로 나눈다.[@seg_a]' })).toEqual(['lead.repeats']);
    expect(found({ summary: '하나다. 둘이다. 셋이다. 넷이다. 다섯이다.[@seg_a]' })).toEqual(['lead.long']);
    // A date is not three sentences.
    expect(sentenceCount('2014. 3. 1. 시행한다.[@seg_a]')).toBe(1);
    // A lead a person wrote needs no citation.
    expect(found({ summary: '휴가 안내.', human: { lines: [], summary: { by: '담당', seq: 2 } } })).toEqual([]);
  });

  it('finds statements with no source, and lets stand what the writing step lets stand', () => {
    expect(found({ body: `${sound.body}\n- 휴가 중에는 연락이 닿아야 한다고 정하고 있다.` })).toEqual(['line.uncited']);
    // A pointer to another page, a lead-in to a list and a label state nothing.
    expect(
      found({ body: `${sound.body}\n\n자세한 절차는 [[특별휴가]]를 참조한다.\n\n다음과 같다:\n\n- 비고` }),
    ).toEqual([]);
  });

  it('does not judge the lines leading to the detail as writing (compile/detail.ts)', () => {
    // Long titles with numbers in them: as a statement this would need a source.
    const more =
      '자세히: [[가람시 당직 및 비상근무 규정 제2장 당직근무자의 임무와 2026년 개정 내용|당직근무자의 임무]] · [[가람시 당직 및 비상근무 규정 제3장 비상근무의 발령과 해제 절차|비상근무의 발령과 해제]]';
    expect(found({ body: `${sound.body}\n\n${more}` })).toEqual([]);
    // A heading over one sentence is still that, with the line under it.
    expect(found({ body: `${sound.body}\n\n## 비고\n\n연가는 나누어 쓸 수 있다.[@seg_a]\n\n${more}` })).toEqual([
      'section.thin',
    ]);
  });

  it('finds citations that lead nowhere', () => {
    expect(found({ body: `${sound.body}\n- 신청서는 별지 서식으로 낸다.[@seg_x]` })).toEqual(['cite.outside']);
    expect(found({ body: `${sound.body}\n- 신청서는 별지 서식으로 낸다.[@seg_gone]` })).toEqual(['cite.gone']);
    expect(found({ body: `${sound.body}\n- 절차는 그림과 같다.[@fig_1]` })).toEqual(['figure.unshown']);
    expect(found({ body: `${sound.body}\n- 절차는 그림과 같다.[@fig_1]\n\n{{원문:fig_1}}` })).toEqual([]);
  });

  it('finds a citation standing where a word of the sentence should be', () => {
    expect(found({ body: `${sound.body}\n- [@seg_a]은 신청서를 별지 서식으로 내도록 한다.[@seg_a]` })).toContain(
      'cite.as_word',
    );
    expect(found({ body: `${sound.body}\n- According to [@seg_a], the form is in the annex.` })).toContain(
      'cite.as_word',
    );
  });

  it('finds the same statement twice, as lines or as a table cell said again in prose', () => {
    const twice = '- 특별휴가는 경조사와 본인의 질병에 한하여 부서장이 승인한 기간만큼 준다.[@seg_b]';
    expect(found({ body: `${sound.body}\n${twice}\n${twice}` })).toEqual(['line.repeated']);
    const cell = '경조사와 본인의 질병에 한하여 부서장이 승인한 기간만큼 준다';
    expect(
      found({
        body: `${sound.body}\n\n| 구분 | 내용 |\n|---|---|\n| 특별휴가 | ${cell}[@seg_b] |\n\n특별휴가는 ${cell}.[@seg_b]`,
      }),
    ).toEqual(['line.repeated']);
  });

  it('finds sections that hold nothing or one sentence, and headings out of step', () => {
    expect(
      found({
        body: `${sound.body}\n\n## 기타\n\n## 끝\n\n- 끝맺는 내용이 여기에 있다.[@seg_b]\n- 하나 더 있다.[@seg_b]`,
      }),
    ).toEqual(['section.empty']);
    expect(found({ body: `${sound.body}\n\n## 시행일\n\n발령한 날부터 시행한다.[@seg_b]` })).toEqual(['section.thin']);
    expect(found({ body: sound.body.replace('## 절차', '#### 절차') })).toEqual(['heading.jump']);
    expect(found({ body: sound.body.replace('## 절차', '## 종류') })).toEqual(['heading.repeated']);
  });

  it('finds tables a renderer would not draw', () => {
    expect(found({ body: sound.body.replace('|---|---|\n', '') })).toContain('table.broken');
    expect(found({ body: sound.body.replace('| 연가 | 21일[@seg_a] |', '| 연가 | 21일[@seg_a] | 덤 |') })).toEqual([
      'table.broken',
    ]);
  });

  it('finds links, embeds, marks and markup that are not what they should be', () => {
    expect(found({ body: `${sound.body}\n- [[없는 글]]에서 정한 바에 따라 신청한다.[@seg_b]` })).toEqual([
      'link.pending',
    ]);
    expect(found({ body: `${sound.body}\n- [[휴가]]의 정의에 따라 신청한다.[@seg_b]` })).toEqual(['link.self']);
    expect(found({ body: `${sound.body}\n- 근거는 {{원문:seg_b}}에 따른다.[@seg_b]` })).toEqual(['embed.inline']);
    expect(found({ body: sound.body.replace('신청한다.[@seg_b]', '신청한다.{{개정:am_1}}[@seg_b]') })).toEqual([
      'mark.orphan',
    ]);
    expect(
      found({ body: sound.body.replace('신청한다.[@seg_b]', '신청한다.{{개정:am_1}}[@seg_b]'), amendments: ['am_1'] }),
    ).toEqual([]);
    expect(found({ body: `${sound.body}\n- 승인 기준은 [S3]에 있다.[@seg_b]` })).toEqual(['markup.raw']);
  });

  it('finds a picture or a numbered table the text points at and the page does not show', () => {
    expect(found({ body: `${sound.body}\n- 절차는 그림 2와 같이 진행한다.[@seg_b]` })).toEqual(['figure.unshown']);
    expect(found({ body: '## 기준\n\n- 지급 기준은 표 3에 따른다.[@seg_b]\n- 별표 2는 따로 둔다.[@seg_b]' })).toEqual([
      'table.unshown',
    ]);
  });

  it('says what the writing step recorded about a page', () => {
    expect(found({ stats: { dropped_uncited: 3 } })).toEqual(['line.dropped']);
    expect(found({ stats: { verify: { failed: true } } })).toEqual(['check.skipped']);
  });

  it('does not judge the sources quoted under a page', () => {
    expect(found({ body: `${sound.body}\n\n## 원문 그대로 보기\n\n**제5조**\n\n{{원문:seg_b}}` })).toEqual([]);
  });
});

describe('pages held against each other', () => {
  const text = (n: number) =>
    Array.from(
      { length: 40 },
      (_, i) => `- 제${i + n}조는 각급 기관의 장이 매년 ${i + n}월 말까지 결과를 보고하도록 정한다.[@seg_a]`,
    ).join('\n');
  const page = (id: string, topicId: string, title: string, body: string) => ({ id, topicId, title, body });

  it('finds a title two topics share, a page twice, and a page nearly twice', () => {
    const pages = [
      page('a', 't1', '규정/보고', text(1)),
      page('b', 't2', '규정/보고', text(1)),
      page('c', 't3', '규정/결과 보고', `${text(1)}\n- 한 줄만 다르다.[@seg_a]`),
      page('d', 't4', '규정/다른 것', text(500)),
      // The same topic for other readers is not a duplicate.
      page('e', 't1', '규정/보고', text(1)),
    ];
    const out = auditAcross(pages);
    const checks = (id: string) => [...new Set((out.get(id) ?? []).map((f) => f.check))].sort();
    expect(checks('a')).toEqual(['page.duplicate', 'page.near', 'title.shared']);
    expect(checks('c')).toEqual(['page.near']);
    expect(checks('d')).toEqual([]);
    expect(out.get('e')!.some((f) => f.detail === '규정/보고' && f.check === 'title.shared')).toBe(true);
  });

  it('estimates how alike two texts are from their sketches', () => {
    const a = sketch(text(1).replace(/\s/g, ''));
    expect(resemblance(a, a)).toBe(1);
    expect(resemblance(a, sketch(text(900).replace(/\s/g, '')))).toBeLessThan(NEAR_DUPLICATE);
  });

  it('counts pages once per check and keeps a few to look at', () => {
    const r = summarize(
      [
        {
          id: 'a',
          title: 'A',
          kind: 'section',
          findings: [
            { check: 'section.thin', detail: 'x' },
            { check: 'section.thin', detail: 'y' },
          ],
        },
        { id: 'b', title: 'B', kind: 'concept', findings: [] },
      ],
      1,
    );
    expect(r.checks['section.thin']).toEqual({ pages: 1, findings: 2, by_kind: { section: 1 } });
    expect(r.clean).toBe(1);
    expect(r.examples['section.thin']).toEqual([{ id: 'a', title: 'A', detail: 'x' }]);
  });
});
