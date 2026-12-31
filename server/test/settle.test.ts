/**
 * Settling by rule what the agents could not settle between themselves (review/settle.ts): which
 * claims go, what is left of the text, when what is left is a page, and when a draft is set aside
 * for saying less than the page it would replace. No database, no model.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db.ts', () => ({ sql: Object.assign(() => Promise.resolve([]), { json: (v: unknown) => v }) }));

const { PAGE_MIN_CLAIMS, minorRemarks, standsAsPage, thinnerUpkeep, unsettled, withoutDisputed } = await import(
  '../src/review/settle.ts'
);
const { claimKey } = await import('../src/compile/change.ts');

type StoredItem = import('../src/review/settle.ts').StoredItem;

const LINES = [
  '당직 근무자는 매일 상황을 보고한다.',
  '보고는 오전 9시까지 마친다.',
  '휴일에는 대리자가 보고를 맡는다.',
  '보고 내용은 3년 동안 보관한다.',
];
const body = (lines: string[]) => `## 보고\n${lines.map((l, i) => `- ${l} [@seg_${i + 1}]`).join('\n')}`;
const item = (claim: string, o: Partial<StoredItem> = {}): StoredItem => ({
  claim,
  claim_key: claimKey(claim),
  removed: false,
  issue: 'unsupported',
  outcome: 'held',
  resolved: false,
  why: '근거에 없는 내용',
  ...o,
});

describe('which problems of a review are left unsettled', () => {
  it('those held or left to a person, not those a fix settled, a minor remark, or a sentence the change took out', () => {
    const items = [
      item(LINES[0]!),
      item(LINES[1]!, { outcome: 'ask_person' }),
      item(LINES[2]!, { outcome: 'by_evidence', resolved: true }),
      item(LINES[3]!, { outcome: null }),
      item('지워진 문장이다.', { removed: true, issue: 'removal_unjustified' }),
    ];
    expect(unsettled(items).map((i) => i.claim)).toEqual([LINES[0], LINES[1]]);
  });

  it('a remark called minor holds a cautious review but takes no sentence out; a question left to a person does', () => {
    const items = [
      item(LINES[0]!, { severity: 'major' }),
      item(LINES[1]!, { severity: 'minor' }),
      item(LINES[1]!, { severity: 'minor', why: '둘째 근거는 보태는 것이 없음' }),
      item(LINES[2]!, { severity: 'minor', outcome: 'ask_person' }),
      item(LINES[3]!, { severity: 'minor', outcome: 'narrowed', resolved: true }),
    ];
    expect(unsettled(items).map((i) => i.claim)).toEqual([LINES[0], LINES[2]]);
    // That a sentence could say more takes it out for nobody.
    const more = { severity: 'minor', outcome: 'ask_person', issue: 'missing_condition' } as const;
    expect(unsettled([item(LINES[0]!, more)])).toEqual([]);
    expect(unsettled([item(LINES[0]!, { ...more, severity: 'major' })])).toHaveLength(1);
    // Counted by sentence, once however many rounds remarked on it; not one a major problem already takes out.
    expect(minorRemarks(items)).toBe(1);
    expect(minorRemarks([...items, item(LINES[1]!, { severity: 'major' })])).toBe(0);
    const r = withoutDisputed({ summary: '', body: body(LINES) }, items);
    expect(r.taken.map((t) => t.claim)).toEqual([LINES[0], LINES[2]]);
    expect(r.text.body).toContain(LINES[1]);
  });
});

describe('the text without what was disputed', () => {
  it('takes each disputed claim out once and keeps every other line as it was', () => {
    const text = { summary: '당직 보고의 절차다. [@seg_1]', body: body(LINES) };
    const r = withoutDisputed(text, [item(LINES[1]!), item(LINES[1]!, { outcome: 'ask_person' })]);
    expect(r.taken).toEqual([{ claim: LINES[1], issue: 'unsupported', outcome: 'held', why: '근거에 없는 내용' }]);
    expect(r.text.body).toBe(body(LINES).replace(`- ${LINES[1]} [@seg_2]\n`, ''));
    expect(r.text.summary).toBe(text.summary);
  });

  it('leaves no heading over nothing, and makes a lead again when the lead itself went', () => {
    const text = {
      summary: `${LINES[0]} [@seg_1]`,
      body: `## 보고\n- ${LINES[1]} [@seg_2]\n\n## 보관\n- ${LINES[3]} [@seg_4]`,
    };
    const r = withoutDisputed(text, [item(LINES[0]!), item(LINES[3]!)]);
    expect(r.text.body).toBe(`## 보고\n- ${LINES[1]} [@seg_2]`);
    expect(r.text.summary).toContain(LINES[1]);
    expect(r.taken).toHaveLength(2);
  });

  it('counts nothing for a claim a later round already replaced, and changes nothing without a dispute', () => {
    const text = { summary: '', body: body(LINES) };
    expect(withoutDisputed(text, [item('글에 없는 문장이다.')])).toEqual({ text, taken: [] });
    expect(withoutDisputed(text, [item(LINES[0]!, { outcome: 'narrowed', resolved: true })]).text).toEqual(text);
  });
});

describe('whether what is left is a page', () => {
  it('needs a few statements that cite a passage', () => {
    expect(standsAsPage({ summary: '', body: body(LINES.slice(0, PAGE_MIN_CLAIMS)) })).toBe(true);
    expect(standsAsPage({ summary: '', body: body(LINES.slice(0, PAGE_MIN_CLAIMS - 1)) })).toBe(false);
    expect(standsAsPage({ summary: '', body: '' })).toBe(false);
    // Lines without a citation are not statements a reader can check.
    expect(standsAsPage({ summary: '', body: `## 보고\n${LINES.map((l) => `- ${l}`).join('\n')}` })).toBe(false);
  });
});

describe('a draft set aside for saying less than the page it would replace', () => {
  const page = { summary: '', body: body(LINES) };
  const less = { summary: '', body: body(LINES.slice(0, 3)) };
  it('only upkeep is set aside: a pass the sources or a person asked for is owed', () => {
    expect(thinnerUpkeep(page, less, [{ type: 'patrol', duty: 'refresh' }, { type: 'claims_held' }])).toBe(true);
    expect(thinnerUpkeep(page, less, [])).toBe(true);
    expect(
      thinnerUpkeep(page, less, [
        { type: 'patrol', duty: 'refresh' },
        { type: 'modified', from: 'seg_1' },
      ]),
    ).toBe(false);
    expect(thinnerUpkeep(page, less, [{ type: 'ordered' }])).toBe(false);
  });
  it('a draft that says as much, or a new page, is never set aside', () => {
    expect(thinnerUpkeep(page, page, [{ type: 'patrol', duty: 'refresh' }])).toBe(false);
    expect(thinnerUpkeep(null, less, [{ type: 'patrol', duty: 'refresh' }])).toBe(false);
  });
});
