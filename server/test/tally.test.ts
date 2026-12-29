/** What a long register comes to, as a passage of its own (tables/tally.ts, segment/segmenter.ts). */
import { describe, expect, it } from 'vitest';
import { parseCsv, type SheetLimits } from '../src/parse/sheet.ts';
import { segmentFile } from '../src/segment/segmenter.ts';
import { isTallyText } from '../src/tables/tally.ts';

const LIMITS: SheetLimits = { rows: 120, tail: 10, columns: 100, cells: 200_000, found: 1000 };
const cut = (head: string[], rows: string[][], limits = LIMITS) =>
  segmentFile(parseCsv(new Uint8Array(Buffer.from([head, ...rows].map((r) => r.join(',')).join('\n'))), 'csv', limits))
    .segments;
const tallyIn = (head: string[], rows: string[][]) => cut(head, rows).find((s) => s.kind === 'tally')?.text ?? '';

const BRANCHES = ['가람관', '나래관', '다온관'];
const loans = (n: number) =>
  Array.from({ length: n }, (_, i) => [
    `L-${String(i + 1).padStart(4, '0')}`,
    `2025-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`,
    BRANCHES[i % 3]!,
    String((i % 10) + 1),
  ]);

describe('the tally of a register', () => {
  const text = tallyIn(['대출 번호', '대출일', '분관', '대출 권수'], loans(300));

  it('counts every row, whichever passage it stands in', () => {
    expect(isTallyText(text)).toBe(true);
    expect(text).toContain('300행');
    expect(text).toContain('열 4개: 대출 번호, 대출일, 분관, 대출 권수');
    expect(text).toContain('- 대출 번호: 서로 다른 값 300개');
  });

  it('adds up the amounts, for all and for each kind', () => {
    // 30 times 1 to 10.
    expect(text).toContain('- 대출 권수: 합계 1,650 · 평균 5.5 · 최소 1 · 최대 10');
    expect(text).toMatch(/\| 가람관 \| 100 \| 33\.3% \| 5\d\d \| 5\.\d+ \|/);
  });

  it('tells the days it runs over, and how many rows each month has', () => {
    expect(text).toContain('2025-01-01 ~ 2025-12-27');
    expect(text).toContain('1월 25, 2월 25');
  });

  it('stands before the rows, which are found and no page is owed', () => {
    const segments = cut(['대출 번호', '대출일', '분관', '대출 권수'], loans(300));
    const at = segments.findIndex((s) => s.kind === 'tally');
    const rows = segments.filter((s) => s.kind === 'rows');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(segments[at]!.material).toBe(true);
    expect(rows.length).toBeGreaterThan(3);
    expect(rows.every((s) => !s.material)).toBe(true);
    expect(segments.filter((s) => s.text.includes('| L-0001 |')).length).toBeGreaterThan(0);
  });
});

describe('what is counted of a column', () => {
  it('counts the entries of each building and adds up no building numbers', () => {
    const rows = Array.from({ length: 200 }, (_, i) => [
      `접수 ${i + 1}`,
      `${101 + (i % 4)}동`,
      `${(i % 3) + 1}`,
      `${201 + (i % 5)}`,
    ]);
    const text = tallyIn(['접수', '동', '인원', '방'], rows);
    const line = (name: string) => text.split('\n').find((l) => l.startsWith(`- ${name}:`)) ?? '';
    for (const which of ['동', '방']) expect(line(which)).not.toMatch(/합계|평균|최대/);
    expect(text).toMatch(/\| 101동 \| 50 \| 25\.0% \|/);
    expect(line('인원')).toMatch(/합계/);
  });

  it('adds up no rate, no price and no number that says which', () => {
    const rows = Array.from({ length: 200 }, (_, i) => [
      `${7000 + i * 3}`,
      `${1000 + (i % 7) * 100}`,
      `${60 + (i % 40)}%`,
      `${(i % 5) + 1}`,
    ]);
    const text = tallyIn(['사업 번호', '단가', '이수율', '수량'], rows);
    const line = (name: string) => text.split('\n').find((l) => l.startsWith(`- ${name}`)) ?? '';
    expect(line('사업 번호')).not.toMatch(/합계|평균/);
    expect(line('단가')).toMatch(/평균/);
    expect(line('단가')).not.toMatch(/합계/);
    expect(line('이수율')).not.toMatch(/합계/);
    expect(line('수량')).toMatch(/합계 600/);
  });

  it('tells the values that differ in nothing but a space, and the empty cells', () => {
    const rows = Array.from({ length: 400 }, (_, i) => [
      `항목${i}`,
      ['진행 중', '진행중', '완료'][i % 3]!,
      i % 4 ? '3' : '',
    ]);
    const text = tallyIn(['이름', '상태', '횟수'], rows);
    expect(text).toMatch(/표기만 다른 값: 진행 중 \/ 진행중/);
    expect(text).toMatch(/빈칸 100/);
  });
});

describe('what gets no tally', () => {
  it('is a short table, which is written out as it is', () => {
    expect(tallyIn(['대출 번호', '대출일', '분관', '대출 권수'], loans(12))).toBe('');
  });

  it('is a table of sentences: its rows have something to say', () => {
    const rows = Array.from({ length: 150 }, (_, i) => [
      `${i + 1}`,
      `이용자가 열람실 ${i + 1}번 자리의 조명이 어둡고 소음이 심하다고 하여 담당자가 다음 날 점검하고 등을 바꾸기로 하였다`,
    ]);
    const segments = cut(['번호', '내용'], rows);
    expect(segments.some((s) => s.kind === 'tally')).toBe(false);
    expect(segments.some((s) => s.material)).toBe(true);
  });
});
