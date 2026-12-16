/**
 * What a proposal records about its words after a review rewrote one of them (review/after-fix.ts):
 * the links, the amendment trail, the earlier clauses cited and people's lines follow the new text,
 * and what is about the page rather than its sentences stays. No database, no model.
 */
import { describe, expect, it } from 'vitest';
import { lineKey } from '../src/compile/human.ts';
import { afterFix } from '../src/review/after-fix.ts';

const KEPT = '- 신고는 [[민원실]]에서 받는다. [@seg_k]';
const GONE = '- [[당직 근무자]]는 매일 보고한다. {{개정:amd_1}} [@seg_a][@seg_old]';
const FIXED = '- 당직 근무자는 평일에는 매일, 휴일에는 주 1회 보고한다. [@seg_a][@seg_b]';

const before = {
  summary: '당직 보고의 주기.',
  body: `## 보고\n${GONE}\n${KEPT}`,
  links: [
    { target: '당직 근무자', display: '당직 근무자', topicId: 'top_officer' },
    { target: '민원실', display: '민원실', topicId: 'top_office' },
  ],
  meta: {
    aliases: ['당직 보고 주기'],
    categories: ['근무'],
    agent: { id: 'edp_writer', name: 'Writer', version: 3 },
    amendments: [{ id: 'amd_1', kind: '개정' }],
    earlier: ['seg_old'],
    human: {
      lines: [
        { h: lineKey(GONE), by: 'editor', seq: 2 },
        { h: lineKey(KEPT), by: 'editor', seq: 2 },
      ],
      summary: { by: 'editor', seq: 2 },
    },
    human_stale: [{ h: lineKey(GONE), label: '제1조', kind: 'modified' as const, at: '2026-01-01T00:00:00.000Z' }],
  },
};

describe('a proposal after a review fixed its text', () => {
  it('links only the names the new text still links to, keeping where they led', () => {
    const r = afterFix(before, { summary: before.summary, body: `## 보고\n${FIXED}\n${KEPT}` });
    expect(r.links).toEqual([{ target: '민원실', display: '민원실', topicId: 'top_office' }]);
  });

  it('leaves a name the fix brought in for the links pass to resolve', () => {
    const r = afterFix(before, {
      summary: before.summary,
      body: `## 보고\n- [[휴일]]에는 주 1회 보고한다. [@seg_b]\n${KEPT}`,
    });
    expect(r.links).toEqual([
      { target: '휴일', display: '휴일', topicId: null },
      { target: '민원실', display: '민원실', topicId: 'top_office' },
    ]);
  });

  it('drops the amendment, the earlier clause and the person’s credit that went with the rewritten line, and keeps the rest', () => {
    const r = afterFix(before, { summary: before.summary, body: `## 보고\n${FIXED}\n${KEPT}` });
    expect(r.meta).toEqual({
      aliases: ['당직 보고 주기'],
      categories: ['근무'],
      agent: { id: 'edp_writer', name: 'Writer', version: 3 },
      amendments: [],
      human: { lines: [{ h: lineKey(KEPT), by: 'editor', seq: 2 }], summary: { by: 'editor', seq: 2 } },
    });
  });

  it('no longer credits a person with a lead the review rewrote', () => {
    const r = afterFix(before, { summary: '당직 보고의 주기와 휴일의 예외.', body: before.body });
    expect(r.meta.human).toEqual({ lines: before.meta.human.lines });
    // The text did not change otherwise: everything else is as it was.
    expect(r.meta).toMatchObject({
      amendments: before.meta.amendments,
      earlier: ['seg_old'],
      human_stale: before.meta.human_stale,
    });
    expect(r.links).toEqual(before.links);
  });

  it('reads a proposal with no record of its lines', () => {
    expect(afterFix({ summary: '', links: [], meta: null }, { summary: '', body: '- 문장. [@seg_a]' })).toEqual({
      links: [],
      meta: {},
    });
  });
});
