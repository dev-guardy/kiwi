import { describe, expect, it } from 'vitest';
import { rowsAsked } from '../src/tables/asked.ts';

const marks = `【별표】 등대 점검 처분 기준
| 지적 사항 | 처분 기준 | 처분 기준 | 처분 기준 | 처분 기준 |
| 지적 사항 | 징계 | 경고 | 주의 | 개선 |
| 1. 등대 관리 | | | | |
| - 등대 점검일지 허위 작성 | ◉ | | | |
| - 점검 수당 환수업무 해태 | | ◉ | | |
| - 점검표 서명 누락 | | | ◉ | |
| - 예비 전구 미비치 | | | | ◉ |`;

const years = `| 구분 | 2021 | 2022 | 2023 | 2024 | 2025 |
| 매출액(억원) | 120 | 135 | 151 | 149 | 170 |
| 매출총이익(억원) | 40 | 44 | 52 | 47 | 61 |
| 영업이익(억원) | 12 | 9 | 18 | 11 | 21 |
| 직원 수(명) | 80 | 82 | 90 | 88 | 95 |`;

const of = (text: string, q: string) => rowsAsked({ label: '표', text }, q);

describe('the row of a table a question names', () => {
  it('tells which column its mark stands under', () => {
    expect(of(marks, '점검 수당 환수 업무를 게을리하면 어떤 처분을 받나요?')).toEqual([
      '- 점검 수당 환수업무 해태 — 처분 기준 경고: ◉',
    ]);
  });

  it('tells each value with its column, and not of a row whose name is a part of the one asked about', () => {
    expect(of(years, '가람상사 2023년 매출총이익은 얼마야?')).toEqual([
      '매출총이익(억원) — 2021: 40 · 2022: 44 · 2023: 52 · 2024: 47 · 2025: 61',
    ]);
  });

  it('tells it of a table that is one part of a longer one', () => {
    expect(rowsAsked({ label: '【별표】 (2/7)', text: marks }, '점검표 서명 누락은 무슨 처분?')).toHaveLength(1);
  });

  it('tells nothing where no row is named, or nearly all are', () => {
    expect(of(marks, '등대 이용 시간이 어떻게 되나요?')).toEqual([]);
    expect(of(years, '매출액, 매출총이익, 영업이익, 직원 수를 모두 알려줘')).toEqual([]);
  });

  it('tells nothing of a table with few columns, or of one without a head', () => {
    expect(of('| 등대 | 높이 |\n| 가람등대 | 31 |\n| 별빛등대 | 27 |', '가람등대 높이는?')).toEqual([]);
    expect(of('| 1 | 2 | 3 | 4 |\n| 가람등대 | 5 | 6 | 7 |', '가람등대는?')).toEqual([]);
  });

  it('tells the columns the question names first of a row too long to tell', () => {
    const wide = [
      ['등대', ...Array.from({ length: 24 }, (_, i) => `${i + 1}번 항목`)],
      ['가람등대', ...Array.from({ length: 24 }, (_, i) => String(100 + i))],
      ['별빛등대', ...Array.from({ length: 24 }, (_, i) => String(200 + i))],
    ]
      .map((r) => `| ${r.join(' | ')} |`)
      .join('\n');
    const [line] = of(wide, '별빛등대의 23번 항목은?');
    expect(line).toContain('23번 항목: 222');
    expect(line!.split(' · ')).toHaveLength(16);
  });
});
