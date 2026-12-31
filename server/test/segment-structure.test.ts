/**
 * Cutting a document into passages by the structure the parser found and the grammar of the
 * text, whatever kind of document it is (segment/segmenter.ts): tables with what explains them,
 * articles inside a report, footnotes apart, figures that are no headings, labels from pages and
 * printed headings. No model and no database.
 */
import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '../src/parse/markdown.ts';
import type { Line, ParsedFile } from '../src/parse/types.ts';
import { segmentFile, wrapGlue } from '../src/segment/segmenter.ts';

const file = (lines: Line[], format = 'pdf'): ParsedFile => ({ format, lines, warnings: [] }) as unknown as ParsedFile;
const prose = (n: number, page = 1): Line[] =>
  Array.from({ length: n }, (_, i) => ({
    text: `${i + 1}분기 실적은 메모리 가격 상승과 출하 증가에 힘입어 시장 기대를 크게 웃돌았으며 하반기에도 이어질 것으로 본다.`,
    page,
  }));

describe('code', () => {
  const read = async (md: string) => segmentFile(await parseMarkdown(new TextEncoder().encode(md))).segments;

  it('keeps its lines, its empty lines and how far each is set in, and names no part by them', async () => {
    const code = ['```yaml', '# 1. 등대', 'lamp:', '  port: 80', '', '  1. oil:', '    - olive', '```'].join('\n');
    const [part, ...more] = await read(`# 켜기\n\n이렇게   쓴다.\n\n${code}\n\n끝.`);
    expect(more).toEqual([]);
    expect(part!.label).toBe('켜기');
    expect(part!.text).toBe(`켜기\n이렇게 쓴다.\n${code}\n끝.`);
  });

  it('is the same passage whatever its language is called, and however it was set out before', async () => {
    const [named] = await read('# 켜기\n\n```yaml\nlamp:\n  port: 8080\n```');
    const [bare] = await read('# 켜기\n\n```\nlamp: port: 8080\n```');
    expect(named!.norm_hash).toBe(bare!.norm_hash);
  });

  it('is code in every passage it is cut into, and cut between its parts', async () => {
    const parts = Array.from({ length: 160 }, (_, i) =>
      [`lamp_${i + 1}:`, '  oil: olive from the southern slope', '  wick: cotton, woven twice', ''].join('\n'),
    );
    const cut = await read(`# 켜기\n\n\`\`\`yaml\n${parts.join('\n')}\n\`\`\``);
    expect(cut.length).toBeGreaterThan(1);
    for (const s of cut) {
      const lines = s.text.split('\n');
      const from = lines.indexOf('```yaml');
      expect(lines[from + 1]).toMatch(/^lamp_\d+:$/);
      expect(lines.at(-1)).toBe('```');
    }
    expect(cut.flatMap((s) => s.text.match(/^lamp_\d+:$/gm) ?? [])).toHaveLength(160);
  });
});

describe('tables', () => {
  it('keeps a table with its caption, its units and its notes, apart from the prose around it', () => {
    const lines: Line[] = [
      ...prose(3),
      { text: '표 1. 분기별 실적 전망', page: 1 },
      { text: '(단위: 백만원)', page: 1 },
      { text: '| 구분 | 1Q26 | 2Q26 | 3Q26 |', table: true, page: 1 },
      { text: '| 매출액 | 39,880 | 43,210 | 44,600 |', table: true, page: 1 },
      { text: '| 영업이익 | 3,412 | 4,105 | 4,480 |', table: true, page: 1 },
      { text: '주: 2Q26부터 추정치', page: 1 },
      { text: '자료: 회사 자료, 증권사 추정', page: 1 },
      ...prose(2),
    ];
    const seg = segmentFile(file(lines), { maxTokens: 120 });
    const holder = seg.segments.filter((s) => s.text.includes('| 매출액 |'));
    expect(holder).toHaveLength(1);
    for (const part of [
      '표 1. 분기별 실적 전망',
      '(단위: 백만원)',
      '| 구분 |',
      '| 영업이익 |',
      '주: 2Q26부터 추정치',
      '자료: 회사 자료',
    ])
      expect(holder[0]!.text).toContain(part);
  });
});

describe('a table too long for one passage', () => {
  it('is cut between rows, and every piece opens with the whole head: the row of groups and the row under it', () => {
    const group = '| 위법·부당 유형별 지적사항 | 처분 양정기준 | 처분 양정기준 | 처분 양정기준 | 처분 양정기준 |';
    const columns = '| 위법·부당 유형별 지적사항 | 징계 | 경고 | 주의 | 개선 |';
    const marks = Array.from(
      { length: 60 },
      (_, i) => `| ㅇ 지적사항 ${i + 1} | ${['◉ | | |', '| ◉ | |', '| | ◉ |', '| | | ◉'][i % 4]} |`,
    );
    const lines: Line[] = [
      { text: '별지 처분 양정기준', page: 1 },
      ...[group, columns, ...marks].map((text) => ({ text, table: true, page: 1 })),
    ];
    const pieces = segmentFile(file(lines), { maxTokens: 200 }).segments.filter((s) => s.text.includes('◉'));
    expect(pieces.length).toBeGreaterThan(2);
    for (const p of pieces) {
      const rows = p.text.split('\n').filter((l) => l.startsWith('| '));
      expect(rows.slice(0, 2)).toEqual([group, columns]);
      // The head stands once in a piece.
      expect(rows.filter((r) => r === columns)).toHaveLength(1);
    }
    for (const m of marks) expect(pieces.filter((p) => p.text.split('\n').includes(m))).toHaveLength(1);
  });

  it('never cuts a head in two, nor leaves one at the foot of the piece before its rows', () => {
    const group = '| 유형 | 처분 양정기준 | 처분 양정기준 |';
    const columns = '| 유형 | 경고 | 주의 |';
    const marks = Array.from({ length: 30 }, (_, i) => `| ㅇ 지적사항 ${i + 1} | ${i % 2 ? '◉ |' : '| ◉'} |`);
    // Prose of every length before the table, so that the size limit falls on each row of the head in turn.
    for (let before = 1; before <= 12; before++) {
      const lines: Line[] = [
        ...Array.from({ length: before }, (_, i) => ({
          text: `${i + 1}. 감사 결과 처분은 다음 기준에 따라 정한다는 것을 밝혀 둔다.`,
          page: 1,
        })),
        ...[group, columns, ...marks].map((text) => ({ text, table: true, page: 1 })),
      ];
      const pieces = segmentFile(file(lines), { maxTokens: 110 }).segments;
      for (const p of pieces) {
        const all = p.text.split('\n');
        const rows = all.filter((l) => l.startsWith('| '));
        if (rows.length === 0) continue;
        expect(rows.slice(0, 2)).toEqual([group, columns]);
        // A head is followed by a row it is the head of.
        expect(all[all.length - 1]).not.toBe(columns);
        expect(all[all.length - 1]).not.toBe(group);
      }
      for (const m of marks) expect(pieces.filter((p) => p.text.split('\n').includes(m))).toHaveLength(1);
    }
  });

  it('carries one row where the first row names the columns itself', () => {
    const head = '| 구분 | 2024 | 2025 | 2026E |';
    const rows = Array.from({ length: 60 }, (_, i) => `| 항목 ${i + 1} | ${100 + i} | ${200 + i} | ${300 + i} |`);
    const lines: Line[] = [
      { text: '재무상태표', page: 1 },
      ...[head, ...rows].map((text) => ({ text, table: true, page: 1 })),
    ];
    const pieces = segmentFile(file(lines), { maxTokens: 200 }).segments.filter((s) => s.text.includes('| 항목'));
    expect(pieces.length).toBeGreaterThan(2);
    for (const p of pieces) expect(p.text.split('\n').filter((l) => l.startsWith('| '))[0]).toBe(head);
    for (const p of pieces.slice(1)) expect(p.text.split('\n').filter((l) => l.startsWith('| '))[1]).not.toBe(rows[0]);
  });
});

describe('articles inside another kind of document', () => {
  it('applies the statute grammar from the regulation attached to a report, and only there', () => {
    const lines: Line[] = [
      { text: '1. 추진 배경', page: 1 },
      ...prose(5),
      { text: '2. 개선 방향', page: 1 },
      ...prose(5),
      { text: '붙임 1', page: 2 },
      { text: '시험지부 보안점검 규정', page: 2 },
      { text: '제1조(목적) 이 규정은 시험지부의 보안점검 절차를 정함을 목적으로 한다.', page: 2 },
      { text: '제2조(정의) 이 규정에서 사용하는 용어의 뜻은 다음과 같다.', page: 2 },
      { text: '제3조(점검) 지부장은 분기마다 1회 보안점검을 실시한다.', page: 2 },
    ];
    const seg = segmentFile(file(lines));
    expect(seg.statuteFrom).not.toBeNull();
    const before = seg.segments.slice(0, seg.statuteFrom!);
    const after = seg.segments.slice(seg.statuteFrom!);
    expect(before.map((s) => s.label)).toEqual(['1. 추진 배경', '2. 개선 방향']);
    expect(after.filter((s) => s.kind === 'article').map((s) => s.label)).toEqual([
      '제1조(목적)',
      '제2조(정의)',
      '제3조(점검)',
    ]);
    // A regulation from its first line is cut by the statute grammar throughout.
    const regulation = segmentFile(
      file(lines.slice(lines.findIndex((l) => l.text === '시험지부 보안점검 규정')), 'txt'),
    );
    expect(regulation.statuteFrom).toBe(0);
  });

  it('does not take a document that only mentions articles for a regulation', () => {
    const lines: Line[] = [
      ...prose(3),
      { text: '제3조(점검)에 따라 실시한 결과는 다음과 같다.', page: 1 },
      ...prose(3),
    ];
    expect(segmentFile(file(lines)).statuteFrom).toBeNull();
  });
});

describe('labels', () => {
  it('never takes a line of figures for a heading', () => {
    const lines: Line[] = [
      { text: '7.9 100', page: 3 },
      ...prose(2, 3),
      { text: '91.9 88.4 102.2', page: 3 },
      { text: '1.5 2.0 2.5 3.0', page: 3 },
      ...prose(2, 3),
    ];
    const seg = segmentFile(file(lines));
    for (const s of seg.segments) {
      expect(s.label).not.toMatch(/^[\d.\s]+$/);
      expect(s.path.join(' ')).not.toMatch(/\d\.\d \d/);
    }
  });

  it('names an untitled passage by its pages, and by a heading printed larger above it', () => {
    const lines: Line[] = [
      { text: '수주 사이클의 Re-rating은 이제 시작', page: 3, scale: 1.8 },
      ...prose(4, 3),
      ...prose(3, 4),
    ];
    const seg = segmentFile(file(lines));
    expect(seg.segments[0]!.label).toBe('수주 사이클의 Re-rating은 이제 시작 (3–4쪽)');
    expect(seg.segments[0]!.page_start).toBe(3);
    // Without a printed heading: the pages alone.
    const plain = segmentFile(file(prose(4, 7)));
    expect(plain.segments[0]!.label).toBe('7쪽');
  });

  it('takes no sentence and no axis with a caption for a printed heading, and joins a heading printed over two lines', () => {
    const sentence = segmentFile(file([{ text: '매수를 추천한다.', page: 2, scale: 1.8 }, ...prose(4, 2)]));
    expect(sentence.segments[0]!.label).toBe('2쪽');
    for (const text of [
      '2.5 P/B 2.2배 목표주가 40 60 3.0',
      '2.0 미드텀 평균 P/B 2.1배 52,000원',
      '1.5 미드텀 평균, 2026년 하방 25 2.0',
      '26.0 동부구, 47% 40.3만 대',
      '0.9 -1SD',
      '3.00 Total $ 2.9조',
    ]) {
      expect(segmentFile(file([{ text, page: 5, scale: 1.6 }, ...prose(4, 5)])).segments[0]!.label, text).toBe('5쪽');
    }
    // On a chart, a value and its label look like a numbered subsection; text does not follow them.
    const chart = segmentFile(
      file([
        ...prose(3, 6),
        { text: '35.6 서부구, 6%', page: 6 },
        { text: '12.1', page: 6 },
        { text: '2.7 서부 운영사', page: 6 },
        { text: '8.8 9.1', page: 6 },
      ]),
    );
    for (const seg of chart.segments) expect(seg.label).not.toMatch(/서부구|운영사/);
    // A numbered subsection followed by its text is a heading.
    expect(segmentFile(file([{ text: '2.1 추진 배경', page: 5 }, ...prose(4, 5)])).segments[0]!.label).toBe(
      '2.1 추진 배경',
    );
    // A numbered heading with a figure in its words is still one.
    expect(
      segmentFile(file([{ text: '3. 2026년 매출 2.5% 증가 요인', page: 5 }, ...prose(4, 5)])).segments[0]!.label,
    ).toBe('3. 2026년 매출 2.5% 증가 요인');
    const twoLines = segmentFile(
      file([
        { text: '이 리포트를', page: 1, scale: 1.6 },
        { text: '읽어야 하는 이유', page: 1, scale: 1.8 },
        ...prose(4, 1),
      ]),
    );
    expect(twoLines.segments[0]!.label).toBe('이 리포트를 읽어야 하는 이유 (1쪽)');
  });

  it('keeps the rows of a table printed without rules apart, and names a table by the title over it', () => {
    const rows: Line[] = [
      { text: '포괄손익계산서', page: 5, scale: 1.3 },
      { text: '(억원) 2024 2025 2026F', page: 5, full: true },
      { text: '매출액 1,462 1,503 1,720', page: 5, full: true },
      { text: '영업이익 129 152 248', page: 5, full: true },
      { text: '영업이익률(%) 8.8 10.1 14.4', page: 5 },
    ];
    const statement = segmentFile(file(rows)).segments[0]!;
    expect(statement.label).toBe('포괄손익계산서 (5쪽)');
    expect(statement.text.split('\n')).toEqual([
      '포괄손익계산서',
      '(억원) 2024 2025 2026F',
      '매출액 1,462 1,503 1,720',
      '영업이익 129 152 248',
      '영업이익률(%) 8.8 10.1 14.4',
    ]);
    // A caption at the top names the passage, past the source note of the table before it.
    const captioned = segmentFile(
      file([{ text: '자료: 회사 자료', page: 2 }, { text: '표 1. 분기별 실적 추이 및 전망', page: 2 }, ...prose(4, 2)]),
    );
    expect(captioned.segments[0]!.label).toBe('표 1. 분기별 실적 추이 및 전망 (2쪽)');
  });

  it('names the parts under a banner printed over each by the title on their page', () => {
    // Each company's note opens with a banner ("COMPANY" / [logo] / "UPDATE"), the analyst's box, then the company and the note's title.
    const note = (page: number, company: string, title: string): Line[] => [
      { text: 'COMPANY', page, scale: 2 },
      ...(page === 9
        ? [{ text: '', page, figure: { hash: 'f'.repeat(64), mime: 'image/png', width: 40, height: 12 } }]
        : []),
      { text: 'UPDATE', page, scale: 2 },
      { text: '목표주가 48,000원 현재주가 36,250원 시가총액 4,350억원 주식수 12,000,000주', page, scale: 0.8 },
      { text: '투자의견 BUY BUY 2026E EPS 2,175 2,367 -8.1% 2027E EPS 2,984 3,146', page, scale: 0.8 },
      ...prose(14, page).map((l) => ({ ...l, scale: 0.8 })),
      { text: company, page, scale: 2.4 },
      { text: title, page, scale: 1.4 },
      ...prose(4, page),
    ];
    const segs = segmentFile(
      file([
        ...note(3, '한빛타이어 (900210)', '1Q26 Review: 견조한 실적'),
        ...note(6, '누리부품 (900230)', '도크 냉각 설계의 핵심'),
        ...note(9, '세온전자 (900250)', 'NDR take-aways'),
      ]),
    ).segments;
    const labels = segs.map((s) => s.label);
    expect(labels.some((l) => /UPDATE/.test(l))).toBe(false);
    for (const [page, company] of [
      [3, '한빛타이어 (900210)'],
      [6, '누리부품 (900230)'],
      [9, '세온전자 (900250)'],
    ] as const) {
      expect(segs.find((s) => s.page_start === page && s.kind !== 'figure')!.label).toContain(company);
    }
    // Printed once, a banner still names what it is over.
    const once = segmentFile(file(note(3, '한빛타이어 (900210)', '1Q26 Review: 견조한 실적'))).segments;
    expect(once[0]!.label).toMatch(/^COMPANY UPDATE/);
  });

  it('names a passage by the heading it starts under, not one printed further down it', () => {
    const lines: Line[] = [
      { text: '메모리 업황 점검', page: 1, scale: 1.6 },
      ...prose(24, 1),
      { text: '투자의견과 목표주가', page: 2, scale: 1.6 },
      ...prose(3, 2),
    ];
    const segs = segmentFile(file(lines)).segments;
    expect(segs.length).toBeGreaterThan(1);
    expect(segs[0]!.label).toMatch(/^메모리 업황 점검 \(/);
    const later = segs.find((s) => s.text.includes('투자의견과 목표주가'))!;
    expect(later.label).toBe(
      later.text.startsWith('투자의견과 목표주가')
        ? '투자의견과 목표주가 (2쪽)'
        : `메모리 업황 점검 (${later.page_start === later.page_end ? `${later.page_start}쪽` : `${later.page_start}–${later.page_end}쪽`})`,
    );
  });

  it('keeps footnotes together, apart from the text they annotate', () => {
    const lines: Line[] = [
      { text: '# 개요', heading: 1 },
      { text: '메모리 가격은 2분기에 다시 올랐다.[^1] 수요는 서버에서 나왔다.[^2]' },
      { text: '[^1]: 시장조사기관 집계, 2026년 6월.' },
      { text: '[^2]: 회사 발표.' },
    ];
    const seg = segmentFile(file(lines, 'md'));
    const notes = seg.segments.find((s) => s.key === 'notes');
    expect(notes?.label).toBe('각주');
    expect(notes?.text).toContain('[^1]: 시장조사기관 집계');
    expect(notes?.text).toContain('[^2]: 회사 발표.');
    expect(seg.segments.find((s) => s.key !== 'notes')!.text).not.toContain('[^1]:');
  });
});

describe('lists', () => {
  it('takes "다." at the start of a line for the end of a wrapped word, unless it follows "가." and "나."', () => {
    const lines: Line[] = [
      { text: '회사는 올해 영업이익 전망을 시장 예상보다 낮게 조정했', page: 1, full: true },
      { text: '다. 이에 따라 목표주가도 함께 내렸으며 투자의견은 유지했다.', page: 1 },
      { text: '조정의 근거는 다음과 같다.', page: 1 },
      { text: '가. 메모리 가격 상승세가 둔화될 것으로 본다.', page: 1 },
      { text: '나. 출하 증가율이 낮아질 것으로 본다.', page: 1 },
      { text: '다. 비용 부담이 커질 것으로 본다.', page: 1 },
    ];
    expect(
      segmentFile(file(lines))
        .segments.map((s) => s.text)
        .join('\n')
        .split('\n'),
    ).toEqual([
      '회사는 올해 영업이익 전망을 시장 예상보다 낮게 조정했다. 이에 따라 목표주가도 함께 내렸으며 투자의견은 유지했다.',
      '조정의 근거는 다음과 같다.',
      '가. 메모리 가격 상승세가 둔화될 것으로 본다.',
      '나. 출하 증가율이 낮아질 것으로 본다.',
      '다. 비용 부담이 커질 것으로 본다.',
    ]);
  });
});

describe('wrapped lines', () => {
  it('does not run a line set as runs far apart into the line under it', () => {
    const lines: Line[] = [
      // A section banner reaching the margin only because its two runs are set at either side.
      { text: 'COMPANY UPDATE  가람전자', page: 1, full: true },
      { text: '포괄손익계산서  재무상태표', page: 1, full: true },
      {
        text: '도킹 스테이션에서 커패시터 업체의 역할은 순간 전력 부족을 막아 주는 완충 장치이며 그 수요는 계속 늘어날 것으로',
        page: 1,
        full: true,
        trailingSpace: true,
      },
      { text: '본다.', page: 1 },
    ];
    expect(
      segmentFile(file(lines))
        .segments.map((s) => s.text)
        .join('\n')
        .split('\n'),
    ).toEqual([
      'COMPANY UPDATE 가람전자',
      '포괄손익계산서 재무상태표',
      '도킹 스테이션에서 커패시터 업체의 역할은 순간 전력 부족을 막아 주는 완충 장치이며 그 수요는 계속 늘어날 것으로 본다.',
    ]);
  });

  it('does not run a line into the words a picture drew in a box under it', () => {
    const lines: Line[] = [
      // A heading whose edit link reaches the margin, and the banner under it kept as its words (ingest/figures.ts).
      { text: '4.2. 해안 경비', page: 2, full: true },
      { text: '연안 관측 지부 [ 펼치기 · 접기 ]', page: 2, apart: true },
      { text: '| 직책 | 이름 |', page: 2, table: true },
    ];
    const text = segmentFile(file(lines))
      .segments.map((s) => s.text)
      .join('\n')
      .split('\n');
    expect(text).toContain('연안 관측 지부 [ 펼치기 · 접기 ]');
    expect(text.some((t) => t.includes('해안 경비 연안'))).toBe(false);
  });
});

describe('slides', () => {
  it('keeps each slide whole in a deck', () => {
    const lines: Line[] = [
      { text: '슬라이드 1', heading: 2, page: 1 },
      { text: 'Micro mobility 재편', page: 1 },
      { text: '추진 전략', heading: 2, page: 2 },
      { text: '1. 도킹 플랫폼', page: 2 },
      { text: '현장 적용을 넓힌다', page: 2 },
      { text: '2. 데이터', page: 2 },
      { text: '주행 기록을 모은다', page: 2 },
    ];
    const seg = segmentFile(file(lines, 'pptx'));
    expect(seg.segments.map((s) => s.label)).toEqual(['슬라이드 1', '추진 전략']);
    expect(seg.segments[1]!.text).toContain('2. 데이터');
  });
});

describe('lines of a wrapped paragraph joined again', () => {
  it('goes on without a space after a Latin word broken at its hyphen', () => {
    expect(`taxonomy of high-${wrapGlue('taxonomy of high-', 'level outcomes')}level outcomes`).toBe(
      'taxonomy of high-level outcomes',
    );
    expect(wrapGlue('the zero trust', 'architecture')).toBe(' ');
    expect(wrapGlue('Section 3 -', 'the scope')).toBe(' ');
  });
});

describe('a book of rulings', () => {
  // A ruling's reasons quote the articles they rest on, in no order: no regulation starts there.
  const ruling = (n: number, title: string, quoted: number[]): Line[] => [
    { text: `${n}.${title}`, page: n, scale: 1.6, room: 1 },
    { text: '해당하는지 여부', page: n, scale: 1.6, room: 30 },
    { text: '【질의요지】', page: n },
    ...prose(2, n),
    ...quoted.map((q) => ({
      text: `제${q}조(휴가) ① 이 조는 질의에서 인용한 조문의 내용이며 답변의 근거가 된다.`,
      page: n,
    })),
    ...prose(2, n),
  ];
  const lines: Line[] = [
    { text: '서 문', page: 1, scale: 1.6, room: 20 },
    ...prose(3, 1),
    { text: '목 차', page: 2 },
    { text: '제 1 장 인 사 …………………… 1', page: 2 },
    { text: '1.가람시 공무원의 연가 사용이 휴직 기간에 포함되는지', page: 2 },
    { text: '여부 ……………………………… 3', page: 2 },
    { text: '2.당직 근무 후 휴무일이 연가에 해당하는지 여부 ……… 7', page: 2 },
    { text: '3.신규자 교육 기간이 근속에 포함되는지 여부 ………… 9', page: 2 },
    { text: '제 1 장 인 사', page: 3, scale: 1.6, room: 20 },
    ...ruling(1, '가람시 공무원의 연가 사용이 휴직 기간에 포함되는지', [20, 46]),
    ...ruling(2, '당직 근무 후 휴무일이 연가에 해당하는지', [6, 31]),
    ...ruling(3, '신규자 교육 기간이 근속에 포함되는지', [12]),
  ];
  const seg = segmentFile(file(lines));
  const labels = [...new Set(seg.segments.map((s) => s.label.replace(/\s*\(.*\)$/, '')))];

  it('takes its contents out, entries that wrapped and leaders printed as ellipses included', () => {
    expect(labels.some((l) => l.includes('…'))).toBe(false);
    expect(seg.segments.some((s) => s.text.includes('…'))).toBe(false);
    // The chapter, which has no text of its own, stands over the first of its rulings.
    const first = seg.segments.find((s) => s.path.includes('제 1 장 인 사'));
    expect(first?.label).toMatch(/^1\.가람시/);
    expect(first?.text).toMatch(/^제 1 장 인 사\n1\.가람시/);
  });

  it('cuts it by its rulings, each named whole, though its reasons quote articles', () => {
    expect(seg.statuteFrom).toBeNull();
    expect(labels).toEqual([
      '서 문',
      '1.가람시 공무원의 연가 사용이 휴직 기간에 포함되는지 해당하는지 여부',
      '2.당직 근무 후 휴무일이 연가에 해당하는지 해당하는지 여부',
      '3.신규자 교육 기간이 근속에 포함되는지 해당하는지 여부',
    ]);
  });

  it('keeps a regulation whose articles run in order a regulation, its contents taken out', () => {
    const regulation: Line[] = [
      { text: '시험지부 보안점검 규정', page: 1 },
      { text: '목 차', page: 1 },
      { text: '제 1 장 총칙', page: 1 },
      { text: '제1조 (목적) ································ 1', page: 1 },
      { text: '제2조 (정의) ································ 1', page: 1 },
      { text: '제 2 장 점검', page: 1 },
      { text: '제3조 (점검) ································ 2', page: 1 },
      { text: '부 칙 ······································· 3', page: 1 },
      { text: '제1장 총칙', page: 2 },
      { text: '제1조(목적) 이 규정은 시험지부의 보안점검 절차를 정함을 목적으로 한다.', page: 2 },
      { text: '제2조(정의) 이 규정에서 사용하는 용어의 뜻은 다음과 같다.', page: 2 },
      { text: '제2장 점검', page: 2 },
      { text: '제3조(점검) 지부장은 분기마다 1회 보안점검을 실시한다.', page: 2 },
      { text: '부 칙<제1호, 2026. 1. 2.>', page: 3 },
      { text: '이 규정은 발령한 날부터 시행한다.', page: 3 },
    ];
    const cut = segmentFile(file(regulation));
    expect(cut.segments.filter((s) => s.kind === 'article').map((s) => s.label)).toEqual([
      '제1조(목적)',
      '제2조(정의)',
      '제3조(점검)',
    ]);
    expect(cut.segments.some((s) => s.text.includes('·····'))).toBe(false);
  });
});

describe('a line break', () => {
  it('is read by what the document writes where no line breaks it', () => {
    const lines: Line[] = [
      ...prose(1),
      // The two halves written as one word elsewhere, and the two words written one after the other elsewhere.
      { text: '이 조항에서 해당 승진연도의 전년도 12월에 정년퇴직일이 도래하는 조종사를 정한다.', page: 1 },
      { text: '교통부 내 조직으로 둘 수 있는지 검토한다는 의견이 있다.', page: 1 },
      { text: '연도가 바뀌기 전 12월에 정년퇴직', page: 1, full: true },
      { text: '일이 도래하는 조종사의 경우를 본다. 이를 교통부 내 조직으로', page: 1, full: true },
      { text: '둘 수 있는지가 쟁점이다.', page: 1 },
    ];
    const text = segmentFile(file(lines))
      .segments.map((s) => s.text)
      .join('\n');
    expect(text).toContain('12월에 정년퇴직일이 도래하는 조종사의 경우를 본다. 이를 교통부 내 조직으로 둘 수 있는지가');
  });

  it('carries a date over to its day, and opens no item there', () => {
    const lines: Line[] = [
      ...prose(1),
      { text: '이는 이중처벌금지의 원칙에 저촉되는 것이 아니다(대법원 2001. 7.', page: 1, full: true },
      { text: '28. 선고 2000다1234 판결)', page: 1 },
      ...prose(1),
    ];
    const seg = segmentFile(file(lines));
    expect(seg.segments.map((s) => s.label).some((l) => l.startsWith('28.'))).toBe(false);
    expect(seg.segments.map((s) => s.text).join('\n')).toContain('(대법원 2001. 7. 28. 선고 2000다1234 판결)');
  });

  it('joins a numbered heading wrapped where its line ran out, and no row of a box under a heading', () => {
    const lines: Line[] = [
      { text: '1.가람시 공공기관 해당 여부와 그에 따른', page: 1, scale: 1.6, room: 1.2 },
      { text: '적용 범위', page: 1, scale: 1.6, room: 30 },
      ...prose(2),
      // A box of labels and values printed larger, each line short of the margin.
      { text: '2.주요 지표', page: 2, scale: 1.3, room: 20 },
      { text: '시가총액 786,111십억원', page: 2, scale: 1.2, room: 4.6 },
      { text: '발행주식수 712,702천주', page: 2, scale: 1.2, room: 4.6 },
      ...prose(2, 2),
    ];
    const seg = segmentFile(file(lines));
    expect(seg.segments[0]!.label).toBe('1.가람시 공공기관 해당 여부와 그에 따른 적용 범위');
    const box = seg.segments.map((s) => s.text).join('\n');
    expect(box).toContain('2.주요 지표\n');
    expect(box).toContain('시가총액 786,111십억원\n발행주식수 712,702천주');
  });
});

describe('the depth of numbered headings', () => {
  const body = (page: number) => prose(2, page);

  it('puts a run that starts again at 1 within the item above, and the next item beside that item', () => {
    const lines: Line[] = [
      { text: '제 2 장 인 사', page: 1, scale: 1.6, room: 20 },
      { text: '14. 가람시 공무원의 연가가 휴직 기간에 포함되는지 여부', page: 1, scale: 1.6, room: 20 },
      ...body(1),
      { text: '1. 문제의 제기', page: 2 },
      ...body(2),
      { text: '2. 검토', page: 2 },
      ...body(2),
      { text: '15. 당직 근무 후 휴무일이 연가에 해당하는지 여부', page: 3, scale: 1.6, room: 20 },
      ...body(3),
    ];
    const seg = segmentFile(file(lines));
    const at = (label: string) => seg.segments.find((s) => s.label === label)!;
    expect(at('1. 문제의 제기').path).toEqual([
      '제 2 장 인 사',
      '14. 가람시 공무원의 연가가 휴직 기간에 포함되는지 여부',
    ]);
    expect(at('2. 검토').path).toEqual(['제 2 장 인 사', '14. 가람시 공무원의 연가가 휴직 기간에 포함되는지 여부']);
    expect(at('15. 당직 근무 후 휴무일이 연가에 해당하는지 여부').path).toEqual(['제 2 장 인 사']);
  });

  it('does not put the text under the last of a list of headings with nothing between them', () => {
    const lines: Line[] = [
      { text: '8. 기타', page: 1 },
      { text: '9. 관련 문서', page: 1 },
      { text: '1. 개요', page: 1 },
      ...body(1),
      { text: '2. 연혁', page: 1 },
      ...body(1),
    ];
    const seg = segmentFile(file(lines));
    expect(seg.segments.find((s) => s.label === '1. 개요')!.path).toEqual([]);
    expect(seg.segments.find((s) => s.label === '2. 연혁')!.path).toEqual([]);
  });

  it('takes a long heading printed larger, wrapped over lines, for one heading', () => {
    const lines: Line[] = [
      ...body(1),
      {
        text: '15. 사내도서관 책임자가 명예퇴직 후, 임명권자의 임명 없이 직장에',
        page: 2,
        scale: 1.6,
        room: 0.1,
        full: true,
      },
      { text: '계약직으로 채용되어 책임자 업무수행이 가능한지', page: 2, scale: 1.6, room: 9 },
      { text: '【질의요지】', page: 2 },
      ...body(2),
    ];
    const seg = segmentFile(file(lines));
    expect(seg.segments.map((s) => s.label)).toContain(
      '15. 사내도서관 책임자가 명예퇴직 후, 임명권자의 임명 없이 직장에 계약직으로 채용되어 책임자 업무수행이 가능한지',
    );
  });
});

describe('text that runs over a page', () => {
  it('goes on past the notes printed at the foot of the page, and the notes follow the paragraph', () => {
    const lines: Line[] = [
      ...prose(1, 21),
      {
        text: '판례는 직위해제 후 징계를 하는 것은 일사부재리 원칙에 반하지 않는다는 입장인바,16) 1차',
        page: 21,
        full: true,
      },
      { text: '16) 직위해제처분은 징계처분과 같은 성질의 처분이라고 볼 수 없다.', page: 21, scale: 0.7, full: true },
      { text: '로 직위해제한 후 동일한 사유로 징계처분을 하는 것은 가능할 것임.', page: 22 },
      { text: '다만 기소 시 퇴출과 관련해서는 신중한 접근을 요함.', page: 22 },
    ];
    const text = segmentFile(file(lines))
      .segments.map((s) => s.text)
      .join('\n');
    expect(text).toContain('입장인바,16) 1차로 직위해제한 후 동일한 사유로 징계처분을 하는 것은 가능할 것임.');
    expect(text.indexOf('16) 직위해제처분은')).toBeGreaterThan(text.indexOf('가능할 것임.'));
  });

  it('leaves the notes where they are under a paragraph that ended, before a heading on the next page', () => {
    const lines: Line[] = [
      ...prose(1, 1),
      { text: '이 논문은 중소기업의 공동 연구개발 전략을 다룬다.', page: 1, full: true },
      { text: '1) 교신저자, 경영학박사', page: 1, scale: 0.7 },
      { text: 'Ⅰ. 서론', page: 2, scale: 1.4, room: 20 },
      ...prose(2, 2),
    ];
    const text = segmentFile(file(lines))
      .segments.map((s) => s.text)
      .join('\n');
    expect(text.indexOf('1) 교신저자')).toBeLessThan(text.indexOf('Ⅰ. 서론'));
  });

  it('goes on past a chart that takes the page between, where the sentence was cut inside a word', () => {
    const figure = { hash: 'f'.repeat(64), mime: 'image/png', width: 400, height: 300, caption: '그림 2. 출하 추이' };
    const lines: Line[] = [
      { text: '시장 참여자 다수는 하반기에도 수요가 전망한다 는 보고서를 냈다.', page: 5 },
      {
        text: '하반기 출하는 서버 수요 회복에 힘입어 늘어나고 재고도 정상 범위로 내려올 것으로 전',
        page: 5,
        full: true,
      },
      { text: '', page: 6, figure },
      { text: '망한다.', page: 7 },
      ...prose(1, 7),
    ];
    const text = segmentFile(file(lines))
      .segments.map((s) => s.text)
      .join('\n');
    expect(text).toContain('정상 범위로 내려올 것으로 전망한다.');
  });

  it("does not run a chart's title above it into the text below it", () => {
    const figure = { hash: 'e'.repeat(64), mime: 'image/png', width: 400, height: 300 };
    const lines: Line[] = [
      ...prose(1, 5),
      { text: '가람전자: 조립 공정에서 사람과 함께 작업하는 협동로봇', page: 5, full: true },
      { text: '', page: 5, figure },
      { text: '둘째, 두 회사는 로봇 훈련에 필요한 데이터센터 사업을 하고 있다.', page: 5 },
    ];
    const text = segmentFile(file(lines))
      .segments.map((s) => s.text)
      .join('\n');
    expect(text).not.toContain('협동로봇둘째');
  });

  it('reads a table that runs over a page once, without the head printed again over its rest', () => {
    const lines: Line[] = [
      ...prose(1, 3),
      { text: '| 부서명 | 비공개 대상 정보 | 비공개 사유 |', table: true, page: 3 },
      { text: '| 기획조정실 | 예산 편성 중인 자료 | 의사결정 과정 |', table: true, page: 3 },
      { text: '| 부서명 | 비공개 대상 정보 | 비공개 사유 |', table: true, page: 4 },
      { text: '| 감사관실 | 감사 진행 중인 사안 | 공정한 업무 수행 |', table: true, page: 4 },
      ...prose(1, 4),
    ];
    const text = segmentFile(file(lines))
      .segments.map((s) => s.text)
      .join('\n');
    expect(text.match(/\| 부서명 \|/g)).toHaveLength(1);
    expect(text).toContain('| 감사관실 | 감사 진행 중인 사안 | 공정한 업무 수행 |');
  });
});

describe('a list of a regulation’s articles before its text', () => {
  const says = (n: number) =>
    `제${n}조(${['목적', '정의', '적용 범위', '책무', '운영'][(n - 1) % 5]}) 이 조는 가람시 도서관의 자리 배정과 대출 기한 가운데 ${n}번째로 정한 사항을 정한다.`;
  const names = (n: number) => /^제\d+조\([^)]*\)/.exec(says(n))![0];
  const text = (lines: string[]): Line[] => lines.map((t) => ({ text: t }));

  it('is taken out though nothing marks it as contents, and every article keeps what it says', () => {
    const lines = text([
      '가람시 도서관 운영 규칙',
      '제1장 총칙 <개정 2010. 3. 17.>',
      ...[1, 2, 3].map(names),
      '제2장 운영',
      ...[4, 5].map(names),
      '부칙',
      '제1장 총칙 <개정 2010. 3. 17.>',
      ...[1, 2, 3].map(says),
      '제2장 운영',
      ...[4, 5].map(says),
      '부칙',
      '이 규칙은 공포한 날부터 시행한다.',
    ]);
    const articles = segmentFile(file(lines, 'hwp')).segments.filter((s) => s.kind === 'article');
    expect(articles.map((s) => s.key)).toEqual(['제1조', '제2조', '제3조', '제4조', '제5조']);
    for (const [i, s] of articles.entries()) expect(s.text).toBe(says(i + 1));
  });

  it('leaves the name of an article that is printed nowhere else', () => {
    const lines = text([
      '가람시 도서관 운영 규칙',
      ...[1, 2, 3, 4].map(names),
      '제9조(준용)',
      ...[1, 2, 3, 4].map(says),
    ]);
    const { segments } = segmentFile(file(lines, 'hwp'));
    expect(segments.map((s) => s.text).join('\n')).toContain('제9조(준용)');
    expect(segments.find((s) => s.key === '제2조')!.text).toBe(says(2));
  });

  it('is not seen in a run of deleted articles, each with a number of its own', () => {
    const lines = text([
      '가람시 도서관 운영 규칙',
      ...[1, 2].map(says),
      '제3조 <삭제>',
      '제4조 삭제 <2011. 5. 24.>',
      '제5조 <삭제>',
      ...[6, 7].map(says),
    ]);
    const { segments } = segmentFile(file(lines, 'hwp'));
    expect(segments.filter((s) => s.kind === 'article').map((s) => s.key)).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((n) => `제${n}조`),
    );
    expect(segments.find((s) => s.key === '제2조')!.text).toBe(says(2));
    expect(segments.find((s) => s.key === '제3조')!.material).toBe(false);
  });
});

describe('an index of what other volumes hold', () => {
  const dots = '·'.repeat(40);
  const subjects = ['열람실', '서가', '사물함', '자전거 거치대', '강당', '회의실', '매점', '주차장', '게시판', '옥상'];
  const entries = subjects.flatMap((s, i) => [
    `${s}의 이용 시간을 바꿀 수 있는지 여부 ${dots} ${i + 1}-${10 + i}`,
    `${s}의 관리를 다른 부서에 맡길 때 거쳐야 하는 절차와 그 절차를 거치지`,
    `않은 때의 효력 ${dots} ${i + 2}-${40 + i}`,
  ]);
  const lines = [
    '차 례',
    `제1장 이용 ${dots} 1`,
    `1. 외부인의 열람실 출입 ${dots} 1`,
    `2. 분실물의 보관 기간 ${dots} 2`,
    '제1장 이용',
    '1. 외부인의 열람실 출입',
    '외부인도 신분증을 맡기면 정해진 시간에 열람실에 드나들 수 있으며, 그 시간은 관장이 정하여 알린다.',
    '2. 분실물의 보관 기간',
    '분실물은 석 달 동안 보관하고, 찾아가는 사람이 없으면 관할 관서에 넘긴다. 귀중품은 바로 넘긴다.',
    ...prose(12).map((l) => l.text),
    '도서관 해석집 총목차',
    '1. 시설',
    ...entries.slice(0, 15),
    '2. 관리',
    ...entries.slice(15),
  ].map((text): Line => ({ text, page: 1 }));
  const { segments } = segmentFile(file(lines));

  it('stays, an entry to a line with where it is, under its own title', () => {
    const index = segments.filter((s) => s.path[0] === '도서관 해석집 총목차');
    const all = index.map((s) => s.text).join('\n');
    for (const [i, s] of subjects.entries()) {
      expect(all).toContain(`${s}의 이용 시간을 바꿀 수 있는지 여부 · ${i + 1}-${10 + i}`);
      expect(all).toContain(`절차를 거치지 않은 때의 효력 · ${i + 2}-${40 + i}`);
    }
    expect(all).not.toContain('····');
  });

  it('is searched, and nothing is to be written from it', () => {
    const [entry] = segments.filter((s) => s.text.includes('사물함의 이용 시간'));
    expect(entry!.material).toBe(false);
  });

  it('is told from the book’s own contents, which go', () => {
    expect(segments.filter((s) => s.text.includes('분실물의 보관 기간'))).toHaveLength(1);
    expect(segments.map((s) => s.text).join('\n')).not.toMatch(/출입\s*·/);
  });
});

describe('an addendum that amends appendices', () => {
  const lines = [
    '가람시 견인 훈령',
    '제1조(목적) 이 훈령은 주차 위반 차량의 견인에 필요한 사항을 정한다.',
    '제2조(견인료) 견인료는 별표 1과 같이 한다.',
    '제3조(보관) 견인한 차량은 보관소에 두고, 찾아갈 때에 확인서를 받는다.',
    '부칙 <제12호, 2001. 3. 5.>',
    '제1조(시행일) 이 훈령은 공포한 날부터 시행한다.',
    '[별표 1]의 견인료란을 다음과 같이 한다.',
    '별표 2를 삭제한다.',
    '[별표 1] 견인료(제2조 관련)',
    '1. 승용차 4만 원',
    '2. 화물차 6만 원',
  ].map((text): Line => ({ text, page: 1 }));
  const { segments } = segmentFile(file(lines));

  it('keeps the amendment with the addendum and the number with the appendix in force', () => {
    const annexes = segments.filter((s) => s.kind === 'appendix');
    expect(annexes.map((s) => s.key)).toEqual(['별표 1']);
    expect(annexes[0]!.text).toContain('화물차 6만 원');
    const addendum = segments.find((s) => s.key.startsWith('부칙'))!;
    expect(addendum.text).toContain('견인료란을 다음과 같이 한다');
    expect(addendum.text).toContain('별표 2를 삭제한다');
  });
});

describe('a rule of two articles only', () => {
  const kinds = (texts: string[]) =>
    segmentFile(file(texts.map((text) => ({ text, page: 1 })))).segments.map((s) => [s.kind, s.label]);
  const first = '제1조(목적) 이 규칙은 자전거 보관소를 쓰는 데 필요한 사항을 정한다.';
  const second = '제2조(보관 기간) 자전거는 한 달까지 보관하며, 그 뒤에는 주인에게 알린다.';

  it('is cut at its articles like any other, under its title and its dates', () => {
    const articles = [
      ['article', '제1조(목적)'],
      ['article', '제2조(보관 기간)'],
    ];
    expect(kinds(['자전거 보관소 규칙', '[시행 2031. 3. 5.]', first, second]).filter(([k]) => k === 'article')).toEqual(
      articles,
    );
    expect(kinds([first, second]).filter(([k]) => k === 'article')).toEqual(articles);
  });

  it('is no text that quotes two articles, or opens with a paragraph of its own', () => {
    const none = (texts: string[]) => expect(kinds(texts).filter(([k]) => k === 'article')).toEqual([]);
    none([`보관소는 지난해부터 운영하고 있으며 이용이 늘어 다음 두 조문을 고치기로 하였다.`, first, second]);
    none(['검토 의견', '제1조(목적)에 따라 보관소를 둔다.', '제2조(보관 기간)에 따라 한 달 뒤에 알린다.']);
    none(['검토 의견', '제4조(보관료) 보관료는 받지 않는다.', '제7조(폐기) 주인이 없으면 폐기한다.']);
  });
});

describe('a list of contents followed by the text it lists', () => {
  it('ends before the chapter the text opens with, though both are printed the same', () => {
    const body = [
      '제1장 총칙',
      '제1조(목적)',
      '이 규정은 별빛도서관의 자료 대출과 반납에 필요한 사항을 정함을 목적으로 한다.',
      '제2조(정의)',
      '이 규정에서 사용하는 용어의 뜻은 다음과 같다.',
      '제2장 대출',
      '제3조(기간)',
      '대출 기간은 14일로 한다. 다만 연장할 수 있다.',
    ];
    const contents = body.filter((t) => /^제\d/.test(t));
    const lines = ['별빛도서관 자료 규정', '목 차', ...contents, ...body].map((text) => ({ text }));
    const [first] = segmentFile(file(lines, 'txt')).segments.filter((s) => s.kind === 'article');
    expect(first).toMatchObject({ label: '제1조(목적)' });
    expect(first!.path.join(' ')).toContain('제1장 총칙');
  });
});

describe('an article whose head takes two lines', () => {
  const law = [
    '별빛도서관 자료 규정',
    '제1조(목적)',
    '이 규정은 자료의 대출과 반납에 필요한 사항을 정함을 목적으로 한다.',
    '제2조',
    '삭제 <2021. 5. 24.>',
    '제3조의2',
    '(기간)',
    '대출 기간은 14일로 한다. 다만, 연장에 관하여는 다음 조에 따르며 그 다음은',
    '제4조',
    '를 따른다.',
    '제5조(반납)',
    '자료는 기간 안에 반납한다.',
  ];

  it('is an article of its own, deleted or not; a number that ends a sentence is none', () => {
    const cut = segmentFile(
      file(
        law.map((text) => ({ text })),
        'md',
      ),
    ).segments.filter((s) => s.kind === 'article');
    expect(cut.map((s) => s.label)).toEqual(['제1조(목적)', '제2조', '제3조의2(기간)', '제5조(반납)']);
    expect(cut[1]).toMatchObject({ key: '제2조', text: '제2조 삭제 <2021. 5. 24.>', material: false });
    expect(cut[2]!.text).toContain('14일');
  });
});

describe('what a guide prints that is no heading, and what is one', () => {
  const said = (...texts: Array<string | Line>): Line[] => texts.map((t) => (typeof t === 'string' ? { text: t } : t));
  const TEXT =
    'The keeper lights the lamp an hour before the sun sets, writes the hour in the book, and rings the bell once.';
  const paths = (lines: Line[], maxTokens?: number) =>
    segmentFile(file(lines), maxTokens ? { maxTokens } : {}).segments.map((s) =>
      [...s.path, s.label ?? ''].join(' > '),
    );
  const named = (lines: Line[], what: string) => paths(lines).some((p) => p.includes(what));

  it('takes an item of a list that goes on for an item, and a line that closes a bracket above for text', () => {
    const list = said(
      TEXT,
      '1. The lamp is lit and,',
      TEXT,
      '2. The bell is rung, or',
      TEXT,
      '3. The book is written up (see',
      '4. Schedule of watches).',
      TEXT,
    );
    for (const w of ['The lamp is lit', 'The bell is rung', 'Schedule of watches']) expect(named(list, w)).toBe(false);
    // One that names what is under it is its heading.
    expect(named(said(TEXT, '1. Lighting the lamp', ...prose(3), '2. Ringing the bell', ...prose(3)), 'Lighting')).toBe(
      true,
    );
  });

  it('knows a section as statutes in English head it, with the dot at its end', () => {
    const act = said('SEC. 104. LAMPS ON THE PIER.', TEXT, 'SEC. 105. BELLS.', TEXT, '§ 7.31 Who keeps the log', TEXT);
    for (const w of ['SEC. 104. LAMPS ON THE PIER.', 'SEC. 105. BELLS.', '§ 7.31 Who keeps the log'])
      expect(named(act, w)).toBe(true);
  });

  it('ends such a heading at its dot, though its line is full and the text begins right under it', () => {
    const full = (text: string): Line => ({ text, full: true });
    const act = said(
      full('§ 7.32 Who may light'),
      full('the lamp on the pier.'),
      full('(a) The keeper of the harbour lights the lamp at dusk, and'),
      '(b) in fog a second keeper stands by.',
      full('§ 7.33 The bell.'),
      full('The bell is rung in fog, every two minutes, by'),
      'whoever keeps the watch.',
      TEXT,
    );
    expect(named(act, '§ 7.32 Who may light the lamp on the pier.')).toBe(true);
    expect(named(act, '§ 7.33 The bell.')).toBe(true);
    // A note with an address is no heading.
    expect(named(said(TEXT, '2. https://harbour.example/lamps', TEXT), 'harbour.example')).toBe(false);
  });

  it('takes a section that a sentence cites for no heading, and one repealed for one', () => {
    const at = (text: string) =>
      paths([{ text: 'The board shall decide all questions of law. 5 H. C.', full: true }, { text }, ...prose(3)]);
    expect(at('§706 (emphasis added). Pp. 26–29.').join()).not.toContain('706');
    expect(at('§ 31 (repealed)').join()).toContain('§ 31 (repealed)');
  });

  it('puts the notes under a stroke after the sentence they stand in, whatever their size, and drops the stroke', () => {
    const lines: Line[] = [
      { text: 'The keeper of the lamps would not always find them lit, but envisioned', page: 1, full: true },
      { text: '——————', page: 1 },
      { text: '*Together with No. 22, Buoys, Inc. v. Department of Lamps, on review from', page: 1, full: true },
      { text: 'the First Harbour.', page: 1 },
      { text: 'that the last word on the lamps would be the word of the harbour board.', page: 2 },
    ];
    const [one] = segmentFile({ format: 'pdf', lines, warnings: [] } as unknown as ParsedFile).segments;
    expect(one!.text).toContain('envisioned that the last word');
    expect(one!.text).toContain('\n*Together with No. 22');
    expect(one!.text).not.toContain('———');
  });

  it('puts "3.3.2" under "3.3" though a heading without a number stands between them', () => {
    const marked = (text: string, heading?: number): Line => ({ text, ...(heading ? { heading } : {}) });
    const lines = said(marked('3.3 등대의 유리', 2), ...prose(3), marked('주의할 점', 3), ...prose(3));
    const more = said('3.3.2 유리 갈기', ...prose(3));
    const at = paths([...lines, ...more], 200).filter((p) => p.includes('3.3.2'));
    expect(at.length).toBeGreaterThan(0);
    expect(at.every((p) => p.startsWith('3.3 등대의 유리'))).toBe(true);
    expect(at.some((p) => p.includes('주의할 점'))).toBe(false);
  });

  it('does not cut a part for the sake of a few words at its end', () => {
    const long = Array.from({ length: 9 }, () => ({ text: TEXT }));
    const short = segmentFile(file([...long, { text: 'It is kept by the door.' }]), { maxTokens: 230 }).segments;
    expect(short.at(-1)!.text.length).toBeGreaterThan(200);
  });

  it('keeps a space between names set in rows, which no line broke in two', () => {
    expect(wrapGlue('가온별 한누리 나래솔', '다솜결 해미르 도담이')).toBe(' ');
    expect(wrapGlue('등대지기는 저녁마다 유리의 소금', '기를 닦고 나서 불을 켠다')).toBe('');
  });

  it('finds the headings a PDF prints where its contents name its chapters only', () => {
    const page = (text: string, n: number, more: Partial<Line> = {}): Line => ({ text, page: n, ...more });
    const body = (n: number) => prose(3, n);
    const lines: Line[] = [
      page('차례', 1),
      page('등대 켜기 ········ 2', 1),
      page('장부 적기 ········ 4', 1),
      page('배 부르기 ········ 6', 1),
      page('등대 켜기', 2, { printed: 1 }),
      ...body(2),
      page('유리를 닦는 날', 3, { printed: 2 }),
      ...body(3),
      page('장부 적기', 4, { printed: 1 }),
      ...body(4),
      page('배 부르기', 6, { printed: 1 }),
      ...body(6),
    ];
    const all = paths(lines);
    expect(all.some((p) => p.startsWith('등대 켜기') && p.includes('유리를 닦는 날'))).toBe(true);
    expect(all.some((p) => p.startsWith('장부 적기') && !p.includes('유리'))).toBe(true);
  });
});
