import { describe, expect, it } from 'vitest';
import { fromEditor, toEditor } from '../src/api/edit.ts';
import { applyEdits, markAmendments, type SourceChange } from '../src/compile/amend.ts';
import { attribute, keysOf, lineKey, locate, standing, standingStale } from '../src/compile/human.ts';

const base = {
  why: 'revision' as const,
  document_id: 'doc_1',
  version_id: 'ver_2',
  date: '2026-02-04',
  rule_no: '제3135호',
};
const modified: SourceChange = {
  ...base,
  kind: 'modified',
  from: { id: 'old6', label: '제6조', text: '' },
  to: { id: 'new6', label: '제6조', text: '' },
};
const removed: SourceChange = { ...base, kind: 'removed', from: { id: 'old9', label: '제9조', text: '' } };

describe('lineKey', () => {
  it('is the wording: not the list number, the citations or the amendment mark', () => {
    const k = lineKey('- 당직자는 08시에 교대한다.[@a]');
    expect(lineKey('1. 당직자는 08시에 교대한다.{{개정:am_1}}[@b][@c]')).toBe(k);
    expect(lineKey('당직자는  08시에 교대한다.')).toBe(k);
    expect(lineKey('당직자는 09시에 교대한다.[@a]')).not.toBe(k);
  });
  it('is empty for lines nobody wrote', () => {
    for (const l of ['', '   ', '| --- | --- |', '{{원문:seg_1}}', '- {{삭제:am_2}}', '[@a][@b]'])
      expect(lineKey(l)).toBe('');
  });
});

describe('attribute', () => {
  const was = {
    body: '## 교대\n\n당직자는 08시에 교대한다.[@a]\n- 인계는 문서로 한다.[@a]',
    summary: '당직 교대를 다룬다.[@a]',
    meta: null,
  };
  it('records the lines whose wording is new, in the name of who saved', () => {
    const h = attribute(
      was,
      {
        body: '## 교대\n\n당직자는 09시에 교대한다.[@a]\n- 인계는 문서로 한다.[@a]\n- 열쇠를 함께 넘긴다.',
        summary: was.summary,
      },
      '홍길동',
      4,
    )!;
    expect(h.lines.map((l) => [l.by, l.seq])).toEqual([
      ['홍길동', 4],
      ['홍길동', 4],
    ]);
    expect(h.lines[0]!.h).toBe(lineKey('당직자는 09시에 교대한다.'));
    expect(h.summary).toBeUndefined();
  });
  it('keeps earlier records while their line stands, and lets go of them when it goes', () => {
    const first = attribute(was, { body: `${was.body}\n- 열쇠를 함께 넘긴다.`, summary: was.summary }, '홍길동', 4)!;
    const then = { body: `${was.body}\n- 열쇠를 함께 넘긴다.`, summary: was.summary, meta: { human: first } };
    const second = attribute(
      then,
      { body: `${then.body}\n- 일지에 서명한다.`, summary: '당직 교대 절차.[@a]' },
      '이몽룡',
      5,
    )!;
    expect(second.lines.map((l) => l.by)).toEqual(['홍길동', '이몽룡']);
    expect(second.summary).toEqual({ by: '이몽룡', seq: 5 });
    const third = attribute(
      { ...then, body: `${then.body}\n- 일지에 서명한다.`, meta: { human: second } },
      { body: was.body, summary: then.summary },
      '성춘향',
      6,
    );
    expect(third?.lines ?? []).toEqual([]);
  });
  it("a change of citation alone or of position makes no line anyone's", () => {
    expect(
      attribute(
        was,
        { body: '- 인계는 문서로 한다.[@b]\n\n## 교대\n\n당직자는 08시에 교대한다.', summary: was.summary },
        '홍길동',
        4,
      ),
    ).toBeUndefined();
  });
});

describe('standing, locate', () => {
  const human = {
    lines: [
      { h: lineKey('열쇠를 함께 넘긴다.'), by: '홍길동', seq: 4 },
      { h: lineKey('없어진 줄이다.'), by: '홍길동', seq: 4 },
    ],
  };
  const body = '## 교대\n\n당직자는 08시에 교대한다.[@a]\n- 열쇠를 함께 넘긴다.';
  it('keeps only what is still in the text', () => {
    expect(standing({ human }, body)?.lines).toHaveLength(1);
    expect(standing({ human }, '다 지웠다.')).toBeUndefined();
    expect(keysOf(body).size).toBe(3);
  });
  it('says where each line stands and whether its source changed under it', () => {
    const stale = [{ h: human.lines[0]!.h, label: '제6조', kind: 'modified' as const, at: '' }];
    expect(locate(standing({ human }, body), stale, body)).toEqual([{ line: 3, by: '홍길동', seq: 4, stale: true }]);
    expect(standingStale(stale, undefined)).toEqual([]);
  });
});

describe('applyEdits with lines people wrote', () => {
  const prior = [
    '## 절차',
    '',
    '각 구청장은 매년 9월 30일까지 보고한다.[@old6]',
    '- 보고는 문서로 한다.[@old6]',
    '- 현장에서는 구두 보고가 먼저다.',
    '',
    '이관은 기록관으로 한다.[@old9]',
  ];
  const mine = new Set([lineKey(prior[2]!), lineKey(prior[4]!), lineKey(prior[6]!)]);
  const locked = (l: string) => mine.has(lineKey(l));
  const resolve = (t: string) => t.replace(/\[S6\]/g, '[@new6]');
  const edits = [
    { action: 'replace', line: 3, text: '각 구청장은 매년 10월 31일까지 보고한다. [S6]' },
    { action: 'replace', line: 4, text: '- 보고는 전자문서로 한다. [S6]' },
    { action: 'delete', line: 5 },
    { action: 'delete', line: 7 },
  ];
  const r = applyEdits(prior, edits, [modified, removed], resolve, new Set(), locked);
  it('keeps their words whatever the editor proposes', () => {
    expect(r.lines[2]).toBe('각 구청장은 매년 9월 30일까지 보고한다.[@new6]');
    expect(r.lines[4]).toBe('- 현장에서는 구두 보고가 먼저다.');
    expect(r.stats.locked).toBe(3);
  });
  it('still amends the lines the writer wrote', () => {
    expect(r.lines[3]).toBe('- 보고는 전자문서로 한다. [@new6]');
  });
  it('keeps a line whose only source was repealed, without the citation', () => {
    expect(r.lines[6]).toBe('이관은 기록관으로 한다.');
    expect(r.amendments).toHaveLength(0);
  });
  it('puts no amendment mark on a line that reads as before', () => {
    const marked = markAmendments(prior, r.lines, [modified, removed], r.hints);
    expect(marked.lines[2]).toBe(r.lines[2]);
    expect(marked.lines[3]).toContain('{{개정:');
  });
});

describe('editor notation', () => {
  const ids = ['seg_a', 'seg_b', 'seg_c'];
  const numberOf = (id: string) => (ids.indexOf(id) >= 0 ? ids.indexOf(id) + 1 : undefined);
  const idOf = (n: number) => ids[n - 1];
  const stored = [
    '당직자는 08시에 교대한다.{{개정:am_1}}[@seg_a][@seg_b]',
    '- 별표 [2]에 따른다.[@seg_c]',
    '- [[2024]]년 기준이며 [1](https://example.org)을 본다.',
    '',
    '{{원문:seg_b}}',
    '| 구분 | 시각 [@seg_a] |',
  ].join('\n');
  it('shows citations as numbers and escapes numbers that were plain text', () => {
    const shown = toEditor(stored, numberOf);
    expect(shown).toContain('교대한다.{{개정:am_1}}[1][2]');
    expect(shown).toContain('별표 \\[2]에 따른다.[3]');
    expect(shown).toContain('[[2024]]년 기준이며 [1](https://example.org)');
    expect(shown).toContain('{{원문:2}}');
  });
  it('round-trips without loss', () => {
    const back = fromEditor(toEditor(stored, numberOf), idOf);
    expect(back.unknown).toEqual([]);
    expect(back.text).toBe(stored);
  });
  it('reports numbers that are not in the source list', () => {
    const r = fromEditor('새 문장이다.[2][9] 그리고 {{원문:7}} 또 [1, 8]', idOf);
    expect(r.unknown.sort()).toEqual(['7', '8', '9']);
    expect(r.text).toContain('새 문장이다.[@seg_b]');
  });
});
