/**
 * The way from a summary page to the detail (compile/detail.ts): where the lines go, that they
 * are written again rather than piled up, that they are not searched, and that they never lead
 * a reader to a page some readers of the summary could not open (that part: detail-db.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { DETAIL_PER_SECTION, type DetailTarget, placeDetail, withoutDetail } from '../src/compile/detail.ts';
import { isDetailLine, words } from '../src/content/index.ts';
import { plainText } from '../src/search/indexer.ts';

const t = (title: string, segments: string[], display = title.split('/').pop()!): DetailTarget => ({
  topicId: `top_${title}`,
  title,
  display,
  segments,
});

// The overview of a training deck, as recipe .7 wrote it: a few lines where the deck's pages say a lot.
const overview = [
  '공유 킥보드 주차 위반의 개념과 판단 기준, 신고와 조치 절차를 다룬다.[@s1]',
  '',
  '## 판단 기준',
  '',
  '세운 장소, 세운 시간, 위반 요건으로 판단한다.[@s2][@s3] 보행자의 통행을 실제로 막은 경우여야 한다.[@s3]',
  '',
  '## 신고와 조치',
  '',
  '운영사는 신고를 받으면 지체 없이 기기를 옮겨야 한다.[@s4] 반복 위반자에게 경고를 보내야 한다.[@s5]',
  '',
  '## 원문 그대로 보기',
  '',
  '{{원문:s6}}',
].join('\n');

describe('lines leading to the detail', () => {
  const targets = [
    t('교육자료/판단 기준', ['s2', 's3']),
    t('교육자료/위반 요건', ['s3']),
    t('교육자료/이동과 조치', ['s4', 's5', 's9']),
    t('교육자료/개요', ['s1']),
  ];

  it('go under the section that cites the passages the target rests on', () => {
    const { body, links } = placeDetail(overview, targets, words.more);
    const lines = body.split('\n');
    const under = (heading: string) => lines.slice(lines.indexOf(heading)).find(isDetailLine);
    expect(under('## 판단 기준')).toBe(
      `${words.more}: [[교육자료/판단 기준|판단 기준]] · [[교육자료/위반 요건|위반 요건]]`,
    );
    expect(under('## 신고와 조치')).toBe(`${words.more}: [[교육자료/이동과 조치|이동과 조치]]`);
    // The opening cites s1 too.
    expect(lines[2]).toBe(`${words.more}: [[교육자료/개요|개요]]`);
    expect(links.map((l) => l.topicId).sort()).toEqual(targets.map((x) => x.topicId).sort());
    // Nothing is put under the sources quoted at the end.
    expect(body.endsWith('{{원문:s6}}')).toBe(true);
  });

  it('are written again, not added to, on the next pass', () => {
    const once = placeDetail(overview, targets, words.more).body;
    expect(placeDetail(once, targets, words.more).body).toBe(once);
    expect(withoutDetail(once)).toBe(overview);
    // A target that is gone takes its link with it.
    expect(placeDetail(once, targets.slice(2), words.more).body).not.toContain('판단 기준]]');
  });

  it('put each target once, where most of its passages are cited, and few under one section', () => {
    const many = ['a', 'b', 'c', 'd', 'e'].map((x, i) => t(`교육자료/${x}`, i === 0 ? ['s2', 's3', 's4'] : ['s2']));
    const { body, links } = placeDetail(overview, many, words.more);
    // All five rest on passages cited under 판단 기준; a list of five is cut to the first few, the most shared first.
    expect(links).toHaveLength(DETAIL_PER_SECTION);
    expect(links[0]!.target).toBe('교육자료/a');
    expect(body.split('\n').filter((l) => l.includes('[[교육자료/a|a]]'))).toHaveLength(1);
  });

  it('go under the section headed with the name of their page where two pages rest on one passage', () => {
    const parts = [
      '## 명단 (1부)',
      '',
      '앞의 보직들을 다룬다.[@s7]',
      '',
      '## 명단 (2부)',
      '',
      '나머지 보직들을 다룬다.[@s7]',
    ].join('\n');
    const { body } = placeDetail(parts, [t('자료/명단 (1부)', ['s7']), t('자료/명단 (2부)', ['s7'])], words.more);
    const lines = body.split('\n');
    const under = (heading: string) => lines.slice(lines.indexOf(heading) + 1).find(isDetailLine);
    expect(under('## 명단 (1부)')).toBe(`${words.more}: [[자료/명단 (1부)|명단 (1부)]]`);
    expect(under('## 명단 (2부)')).toBe(`${words.more}: [[자료/명단 (2부)|명단 (2부)]]`);
    // Its name alone takes no link where the section cites none of the page's passages.
    const elsewhere = parts.replace('나머지 보직들을 다룬다.[@s7]', '나머지 보직들을 다룬다.[@s8]');
    expect(placeDetail(elsewhere, [t('자료/명단 (2부)', ['s7'])], words.more).body.split('\n')[4]).toBe(
      `${words.more}: [[자료/명단 (2부)|명단 (2부)]]`,
    );
  });

  it('leave out what the page links to already', () => {
    const linked = overview.replace('운영사는 신고를', '[[교육자료/이동과 조치|이동]] 결과 운영사는 신고를');
    expect(placeDetail(linked, targets, words.more).links.map((l) => l.target)).not.toContain('교육자료/이동과 조치');
  });

  it('are recognised in either language and nothing else is', () => {
    expect(isDetailLine('자세히: [[가/나|나]] · [[가/다]]')).toBe(true);
    expect(isDetailLine('In detail: [[A/B|B]]')).toBe(true);
    expect(isDetailLine('자세히: [[가/나]] 참조')).toBe(false);
    expect(isDetailLine('자세한 내용은 [[가/나]]에 있다.[@s1]')).toBe(false);
  });

  it('are not searched', () => {
    const { body } = placeDetail(overview, targets, words.more);
    expect(plainText(body)).not.toContain(words.more);
    expect(plainText(body)).not.toContain('개요');
  });
});
