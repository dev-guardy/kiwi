/**
 * A long passage in parts (search/parts.ts), the index entries made of them (search/indexer.ts), and
 * telling a passage that repeats what is given from one that adds to it (search/said.ts). No model and
 * no database.
 */
import { describe, expect, it } from 'vitest';
import { entriesOf, plainParts, withQuotesShown } from '../src/search/indexer.ts';
import { alsoGiven, PART_CHARS, partLimit, partShown, partsOf, twoParts } from '../src/search/parts.ts';
import { passagesGiven } from '../src/search/ranking.ts';
import type { Ranked } from '../src/search/results.ts';
import { Said } from '../src/search/said.ts';
import { headRows } from '../src/util/table.ts';

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => `| 항목 ${i + 1} | ${100 + i} | ${200 + i} | ${300 + i} |`);
const head = '| 12월 31일 기준 (십억원) | 2024 | 2025 | 2026E |';
const statement = ['포괄손익계산서', head, ...rows(240), '자료: 회사 자료'].join('\n');

describe('the parts of a passage', () => {
  it('holds code between its fences in each part it is cut into, and takes none of it for a table or a list', () => {
    const lines = Array.from({ length: 80 }, (_, i) => `  - lamp: ${i + 1}\n    run: oil ${i + 1} | tee log-${i + 1}`);
    const parts = partsOf(['켜는 순서는 다음과 같다.', '```yaml', 'steps:', ...lines, '```'].join('\n'));
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.text.match(/^```/gm)).toHaveLength(2);
      expect(p.text.split('\n').at(-1)).toBe('```');
    }
    expect(parts[1]!.text.split('\n')[0]).toBe('```yaml');
  });

  it('is the passage itself when it is short', () => {
    const text = '제3조(점검) 시설 점검은 매월 1회 실시한다.\n다만, 동절기에는 2회로 한다.';
    expect(partsOf(text)).toEqual([{ k: 1, n: 1, text }]);
  });

  it('are runs of whole lines of about the same size, which together hold every line once', () => {
    const lines = Array.from(
      { length: 90 },
      (_, i) => `${i + 1}. 이 줄은 본문의 한 문장이며 길이는 서로 비슷하다는 것만 중요하다.`,
    );
    const parts = partsOf(lines.join('\n'));
    expect(parts.length).toBe(Math.ceil(lines.join('\n').length / partLimit(lines.join('\n'))));
    expect(parts.map((p) => p.k)).toEqual(parts.map((_, i) => i + 1));
    expect(parts.every((p) => p.n === parts.length)).toBe(true);
    expect(parts.flatMap((p) => p.text.split('\n'))).toEqual(lines);
    const sizes = parts.map((p) => p.text.length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(partLimit(lines.join('\n')) * 1.1);
    expect(Math.min(...sizes)).toBeGreaterThan(Math.max(...sizes) * 0.8);
  });

  it('are two halves for a passage a little over the limit, not a full part and a crumb', () => {
    const lines = Array.from({ length: 26 }, (_, i) => `${i + 1}. ${'가'.repeat(44)}`);
    const text = lines.join('\n');
    expect(text.length).toBeGreaterThan(PART_CHARS);
    const parts = partsOf(text);
    expect(parts.length).toBe(2);
    expect(Math.abs(parts[0]!.text.length - parts[1]!.text.length)).toBeLessThan(120);
  });

  it('open with the head row of the table they begin in', () => {
    const parts = partsOf(statement);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts[0]!.text.startsWith(`포괄손익계산서\n${head}`)).toBe(true);
    for (const p of parts.slice(1)) expect(p.text.split('\n')[0]).toBe(head);
    // Every row stands in exactly one part.
    for (const r of rows(240))
      expect(parts.filter((p) => p.text.includes(`${r}\n`) || p.text.endsWith(r)).length).toBe(1);
    // What follows the table belongs to the last part, and takes no head row with it.
    expect(parts[parts.length - 1]!.text.endsWith('자료: 회사 자료')).toBe(true);
  });

  it('open with both rows of a head whose first row names groups of columns', () => {
    const group = '| 지적사항 | 처분 양정기준 | 처분 양정기준 | 처분 양정기준 | 처분 양정기준 |';
    const columns = '| 지적사항 | 징계 | 경고 | 주의 | 개선 |';
    const marks = Array.from(
      { length: 160 },
      (_, i) => `| ㅇ 지적사항 ${i + 1} | ${['◉ | | |', '| ◉ | |', '| | ◉ |', '| | | ◉'][i % 4]} |`,
    );
    const parts = partsOf(['별지 처분 양정기준', group, columns, ...marks].join('\n'));
    expect(parts.length).toBeGreaterThan(2);
    // Without the second row a mark stands under a column nobody named.
    for (const p of parts.slice(1)) expect(p.text.split('\n').slice(0, 2)).toEqual([group, columns]);
    for (const m of marks) expect(parts.filter((p) => p.text.split('\n').includes(m)).length).toBe(1);
  });

  it('take a head to be one row unless that row holds a cell over several columns, and three rows at most', () => {
    expect(headRows(['| 구분 | 2025E | 2026E |', '| 매출액 | 1,503 | 1,720 |', '| 영업이익 | 170 | 270 |'])).toBe(1);
    expect(
      headRows([
        '| 구분 | 상반기 | 상반기 | 하반기 | 하반기 |',
        '| 구분 | 계획 | 실적 | 계획 | 실적 |',
        '| 훈련 | 4 | 4 | 5 | 3 |',
      ]),
    ).toBe(2);
    // A title over the whole table, then groups, then the columns; a fourth row is never head.
    expect(
      headRows(['| 표 | 표 | 표 |', '| 가 | 나 | 나 |', '| 가 | 다 | 다 |', '| 라 | 마 | 마 |', '| 1 | 2 | 3 |']),
    ).toBe(3);
    // Empty cells side by side are no cell over several columns.
    expect(headRows(['| | 적극행정 면책 신청안내 | |', '| | | |'])).toBe(1);
    expect(headRows(['| 구분 | 금액 |'])).toBe(1);
    expect(headRows([])).toBe(0);
  });

  it('give a table of their own no row of the table before it', () => {
    const two = [
      '| 구분 | 금액 |',
      ...Array.from({ length: 70 }, (_, i) => `| 수입 ${i + 1} | ${i} |`),
      '',
      '둘째 표',
      '| 항목 | 비율 |',
      ...Array.from({ length: 70 }, (_, i) => `| 지출 ${i + 1} | ${i}% |`),
    ].join('\n');
    const parts = partsOf(two);
    const second = parts.find((p) => p.text.includes('| 지출 60 |'))!;
    expect(second.text.split('\n')[0]).toBe('| 항목 | 비율 |');
    expect(second.text).not.toContain('| 구분 | 금액 |');
  });

  it('are as long in another script as the same amount of Korean: a paragraph of English of the usual size is one part', () => {
    const korean = '시설 점검은 매월 1회 실시하며 결과는 당직반장이 서명하여 다음 날까지 보고한다. '.repeat(30).trim();
    const english = 'The board said on Friday that it had removed its chief executive after a review of his conduct. '
      .repeat(22)
      .trim();
    const figures = Array.from(
      { length: 60 },
      (_, i) => `| Item ${i + 1} | ${100 + i} | ${200 + i} | ${300 + i} |`,
    ).join('\n');
    // Korean prose is measured as before; English takes about twice the characters, a table of figures somewhat fewer.
    expect(partLimit(korean)).toBe(PART_CHARS);
    expect(partLimit(english)).toBeGreaterThan(PART_CHARS * 2);
    expect(partLimit(figures)).toBeGreaterThan(PART_CHARS * 2);
    expect(english.length).toBeGreaterThan(PART_CHARS * 1.7);
    expect(partsOf(english)).toHaveLength(1);
    expect(partsOf(korean).length).toBe(Math.ceil(korean.length / PART_CHARS));
    expect(partsOf(`${english} ${english}`).length).toBe(2);
  });

  it('cut a line longer than a part where a sentence ends', () => {
    const sentence = '이 문단은 줄바꿈 없이 이어지는 긴 글이며 문장마다 마침표로 끝난다. ';
    const parts = partsOf(sentence.repeat(60).trim());
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.text.length).toBeLessThanOrEqual(partLimit(sentence) * 1.1);
      expect(p.text.endsWith('끝난다.')).toBe(true);
      expect(p.text.startsWith('이 문단은')).toBe(true);
    }
  });

  it('never cut a long line at the full stop of a date or a number', () => {
    const dated = `이 훈령은 2026. 11. 2. 개정되어 2027. 1. 1. 시행한다는 문장이 길게 이어진다 ${'그리고 또 이어진다 '.repeat(8)}`;
    for (const p of partsOf(dated.repeat(14).trim())) {
      expect(p.text).not.toMatch(/\d\.$/);
      expect(p.text).not.toMatch(/^\d{1,2}\.\s/);
    }
  });

  it('are marked where the passage goes on before and after', () => {
    expect(partShown('가운데', { k: 2, n: 3 })).toBe('…\n가운데\n…');
    expect(partShown('처음', { k: 1, n: 3 })).toBe('처음\n…');
    expect(partShown('끝', { k: 3, n: 3 })).toBe('…\n끝');
    expect(partShown('전부', undefined)).toBe('전부');
    expect(partShown('전부', { k: 1, n: 1 })).toBe('전부');
  });
});

describe('two parts of one passage', () => {
  const parts = partsOf(statement);

  it('are given together when the cross-encoder found the second on the point and about as good as the best', () => {
    // Two halves of one statement of accounts read alike to it.
    expect(alsoGiven(0.9994, 0.9989)).toBe(true);
    expect(alsoGiven(0.93, 0.84)).toBe(true);
    // Not a part it found clearly worse, nor two parts that are both beside the point, nor one nobody judged.
    expect(alsoGiven(0.93, 0.7)).toBe(false);
    expect(alsoGiven(0.3, 0.28)).toBe(false);
    expect(alsoGiven(0.9, undefined)).toBe(false);
    expect(alsoGiven(undefined, 0.9)).toBe(false);
    // Scores on another scale are not compared by a distance on this one.
    expect(alsoGiven(7.4, 7.3)).toBe(false);
  });

  it("are one text in the passage's order: joined where one follows the other, the head row once", () => {
    const [second, third] = [parts[1]!, parts[2]!];
    // The better part may be the later one: the text is in the passage's order all the same.
    const two = twoParts(third, second, parts.length);
    expect(two.part).toEqual({ k: 3, n: parts.length, also: 2 });
    const lines = two.text.split('\n');
    expect(lines.filter((l) => l === head)).toHaveLength(1);
    expect(lines).toEqual([...second.text.split('\n'), ...third.text.split('\n').slice(1)]);
    // Marked where the passage goes on before and after the two.
    expect(partShown(two.text, two.part).startsWith('…\n')).toBe(true);
    expect(partShown(two.text, two.part).endsWith('\n…')).toBe(parts.length > 3);
  });

  it('are marked where lines between them are left out, and the later part keeps its head row there', () => {
    const [first, last] = [parts[0]!, parts[parts.length - 1]!];
    const two = twoParts(first, last, parts.length);
    expect(two.part).toEqual({ k: 1, n: parts.length, also: parts.length });
    expect(two.text).toBe(`${first.text}\n…\n${last.text}`);
    expect(partShown(two.text, two.part)).toBe(two.text);
  });

  it('are the passage itself when it has no more parts than the two', () => {
    const halves = partsOf(['재무상태표', head, ...rows(100)].join('\n'));
    expect(halves).toHaveLength(2);
    const two = twoParts(halves[1]!, halves[0]!, 2);
    expect(two.part).toBeUndefined();
    expect(two.text).toBe(['재무상태표', head, ...rows(100)].join('\n'));
  });
});

describe("a result's passages as they are given", () => {
  const parts = partsOf(statement);
  const entry = (k: number, relevance: number | undefined, more: Partial<Ranked> = {}): Ranked => ({
    anchor: 'seg_a',
    heading: '포괄손익계산서',
    snippet: '',
    segment_id: 'seg_a',
    text: parts[k - 1]!.text,
    part: { k, n: parts.length },
    rank: k,
    of: 'seg:seg_a',
    ...(relevance === undefined ? {} : { relevance }),
    ...more,
  });
  const other: Ranked = {
    anchor: 'seg_b',
    heading: '제3조',
    snippet: '',
    segment_id: 'seg_b',
    text: '제3조(점검) 시설 점검은 매월 1회 실시한다.',
    rank: 0,
    of: 'seg:seg_b',
    relevance: 0.9,
  };

  it('give a long passage once, by its best part, and with it a part the cross-encoder found about as good', () => {
    const got = passagesGiven([entry(1, 0.42), entry(2, 0.9994), entry(3, 0.9989), other], 3);
    expect(got.map((p) => p.segment_id)).toEqual(['seg_a', 'seg_b']);
    expect(got[0]!.part).toEqual({ k: 2, n: parts.length, also: 3 });
    expect(got[0]!.relevance).toBe(0.9994);
    expect(got[0]!.text.split('\n').filter((l) => l === head)).toHaveLength(1);
    // A part it found clearly worse is not given with the best.
    expect(passagesGiven([entry(1, 0.42), entry(2, 0.9994)], 3)[0]!.part).toEqual({ k: 2, n: parts.length });
  });

  it("give, of the parts it cannot tell apart, those the query's words match best", () => {
    // Three parts of one statement read alike to the cross-encoder; the row asked for stands in the first.
    const got = passagesGiven(
      [entry(1, 0.9996, { words: 14.2 }), entry(2, 0.9997, { words: 3.1 }), entry(3, 0.9997, { words: 6.4 })],
      3,
    );
    expect(got).toHaveLength(1);
    expect(got[0]!.part).toEqual({ k: 1, n: parts.length, also: 3 });
    // The passage stands where its best part was judged, whichever parts are given.
    expect(got[0]!.relevance).toBe(0.9997);
    expect(got[0]!.text.startsWith(parts[0]!.text)).toBe(true);
    // The words do not bring in a part the cross-encoder found beside the point.
    const beside = passagesGiven(
      [entry(1, 0.31, { words: 20 }), entry(2, 0.9997, { words: 3.1 }), entry(3, 0.9997, { words: 6.4 })],
      3,
    );
    expect(beside[0]!.part).toEqual({ k: 3, n: parts.length, also: 2 });
  });

  it("keep the retrievers' order where nobody judged the passages, and carry no working figure out", () => {
    const got = passagesGiven([entry(3, undefined), entry(1, undefined), other], 3);
    expect(got.map((p) => [p.segment_id, p.part?.k])).toEqual([
      ['seg_b', undefined],
      ['seg_a', 1],
    ]);
    for (const p of got) expect(Object.keys(p)).not.toEqual(expect.arrayContaining(['rank', 'of', 'words']));
  });
});

describe('index entries', () => {
  it('are one for a short passage, under its own id', () => {
    expect(entriesOf('seg:a', partsOf('짧은 구간.'))).toEqual([
      { id: 'seg:a', piece: { k: 1, n: 1, text: '짧은 구간.' } },
    ]);
  });

  it('are one for each part of a long passage, each saying which passage it is part of', () => {
    const entries = entriesOf('seg:a', partsOf(statement));
    expect(entries.length).toBeGreaterThan(2);
    expect(entries.map((e) => e.id)).toEqual(entries.map((_, i) => `seg:a~${i + 1}`));
    expect(entries.every((e) => e.part?.of === 'seg:a' && e.part.n === entries.length)).toBe(true);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });

  it('of a page section are cut while its table still has rows, and read as plain text', () => {
    const section = [
      '영업이익 전망은 다음과 같다.[@seg_aaaaaaaaaaaaaaaa]',
      '',
      '| 증권사 | 2026E | 2027E |',
      '| --- | --- | --- |',
      ...Array.from({ length: 220 }, (_, i) => `| 증권사 ${i + 1} | ${i} | ${i * 2} |[@seg_bbbbbbbbbbbbbbbb]`),
    ].join('\n');
    const parts = plainParts(section);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0]!.text.startsWith('영업이익 전망은 다음과 같다.')).toBe(true);
    for (const p of parts) expect(p.text).not.toMatch(/\[@|\|/);
    // Each later part opens with the table's head row, as words.
    for (const p of parts.slice(1)) expect(p.text.startsWith('증권사 · 2026E · 2027E')).toBe(true);
    expect(plainParts('짧은 절이다.[@seg_aaaaaaaaaaaaaaaa]')).toEqual([
      {
        k: 1,
        n: 1,
        text: '짧은 절이다.',
        cites: ['seg_aaaaaaaaaaaaaaaa'],
        marked: '짧은 절이다.[@seg_aaaaaaaaaaaaaaaa]',
      },
    ]);
    // A passage shown whole is cited where it stands, like any other; a section that cites nothing has no marked text.
    expect(plainParts('요지는 이렇다.[@seg_aaaaaaaaaaaaaaaa]\n\n{{원문:seg_bbbbbbbbbbbbbbbb}}')[0]).toMatchObject({
      marked: '요지는 이렇다.[@seg_aaaaaaaaaaaaaaaa]\n\n[@seg_bbbbbbbbbbbbbbbb]',
    });
    expect(plainParts('근거 없는 절이다.')[0]).not.toHaveProperty('marked');
    // Code is given as it was written; what is only searched has it without the marks around it.
    const shown = '`a | b`로 잇는다.[@seg_aaaaaaaaaaaaaaaa]\n\n```sh\n# 한 번만\nrun  |  tee [[log]]\n```';
    const [code] = plainParts(shown);
    expect(code!.marked).toBe(shown);
    expect(code!.text).toBe('a | b로 잇는다.\n\n# 한 번만\nrun  |  tee [[log]]');
    expect(plainParts('{{원문:seg_aaaaaaaaaaaaaaaa}}')).toEqual([]);
  });

  it('of a page section hold what the page shows word for word, where it stands, with its citation', () => {
    const body =
      '점유율은 이렇다.[@seg_aaaaaaaaaaaaaaaa]\n\n{{원문:seg_bbbbbbbbbbbbbbbb}}\n\n그 뒤의 줄이다.[@seg_aaaaaaaaaaaaaaaa]';
    const chart = '[그림]\n그림 속 글자:\n| 업체 | 점유율 |\n| 네이버 | 17.4% |\n| 쿠팡 | 13.6% |';
    const shown = withQuotesShown(body, new Map([['seg_bbbbbbbbbbbbbbbb', chart]]));
    const [part] = plainParts(shown);
    expect(part!.text).toContain('쿠팡 · 13.6%');
    expect(part!.cites).toEqual(['seg_aaaaaaaaaaaaaaaa', 'seg_bbbbbbbbbbbbbbbb']);
    expect(part!.marked).toContain('쿠팡 · 13.6%\n[@seg_bbbbbbbbbbbbbbbb]');
    // A passage whose text is not to be had keeps its mark, and is cited where it stands as before.
    expect(withQuotesShown(body, new Map())).toBe(body);
  });

  it('say the name of a passage once when the line above it names it and the passage begins with that name', () => {
    const body =
      '## 원문 그대로 보기\n\n**2.1 Bay**\n\n{{원문:seg_bbbbbbbbbbbbbbbb}}\n\n**부칙**\n\n{{원문:seg_cccccccccccccccc}}';
    const texts = new Map([
      ['seg_bbbbbbbbbbbbbbbb', '2.1 Bay\nA bay is one parking position of a dock.'],
      ['seg_cccccccccccccccc', '이 규정은 공포한 날부터 시행한다.'],
    ]);
    expect(withQuotesShown(body, texts)).toBe(
      [
        '## 원문 그대로 보기',
        '',
        '2.1 Bay\nA bay is one parking position of a dock.\n[@seg_bbbbbbbbbbbbbbbb]',
        '',
        '**부칙**',
        '',
        '이 규정은 공포한 날부터 시행한다.\n[@seg_cccccccccccccccc]',
      ].join('\n'),
    );
  });

  it('of a page section each carry the passages that part cites, not those of the whole section', () => {
    const line = (i: number) =>
      `${i}번째 조항은 창고 운영의 ${i}번째 사항을 정하며 담당자와 기한을 함께 적는다.[@seg_${String(i).padStart(16, '0')}]`;
    const section = Array.from({ length: 40 }, (_, i) => line(i + 1)).join('\n');
    const parts = plainParts(section);
    expect(parts.length).toBeGreaterThan(1);
    // Every citation is in exactly one part, with the line that carries it.
    const all = parts.flatMap((p) => p.cites);
    expect(all).toHaveLength(40);
    expect(new Set(all).size).toBe(40);
    for (const p of parts) {
      const numbers = [...p.text.matchAll(/(\d+)번째 조항/g)].map((m) => Number(m[1]));
      expect(p.cites).toEqual(numbers.map((n) => `seg_${String(n).padStart(16, '0')}`));
    }
    // A part that opens with the head row of its table cites what its own rows cite: the head row's passage belongs to the part that holds it.
    const table = [
      '| 항목 | 값 |[@seg_head000000000000]',
      '| --- | --- |',
      ...Array.from({ length: 90 }, (_, i) => `| 항목 ${i + 1} | ${i} |[@seg_${String(i + 1).padStart(16, '0')}]`),
    ].join('\n');
    const cut = plainParts(table);
    expect(cut[0]!.cites[0]).toBe('seg_head000000000000');
    for (const p of cut.slice(1)) expect(p.cites).not.toContain('seg_head000000000000');
  });

  it('of a page of amendments are its changes one by one, each with what it cites', () => {
    const changes = [
      '이 판에서 달라진 절차는 다음과 같다.',
      '- 제28조: ‘민원실장’을 ‘민원총괄부서의 장’으로 바꾸었다.[@seg_old0000000000028][@seg_new0000000000028]',
      '- 제30조: 반복 민원의 종결 기준을 3회에서 2회로 줄였다.[@seg_old0000000000030][@seg_new0000000000030]',
      '  다만 내용이 다른 민원은 새 민원으로 본다.[@seg_new0000000000030]',
      '- 제66조: 보안책임관을 지정하는 주체에 부서장을 더하였다.[@seg_new0000000000066]',
    ].join('\n');
    const parts = plainParts(changes, { byItem: true });
    expect(parts.map((p) => p.text.split(/[:.]/)[0])).toEqual([
      '이 판에서 달라진 절차는 다음과 같다',
      '- 제28조',
      '- 제30조',
      '- 제66조',
    ]);
    expect(parts[1]!.cites).toEqual(['seg_old0000000000028', 'seg_new0000000000028']);
    // What hangs under an item belongs to it.
    expect(parts[2]!.text).toContain('다만 내용이 다른 민원은 새 민원으로 본다.');
    expect(parts[2]!.cites).toEqual(['seg_old0000000000030', 'seg_new0000000000030']);
    expect(parts.every((p) => p.n === 4)).toBe(true);
    // Read as any other section where it is not a list, and one part where it is short.
    expect(plainParts('이 판에서는 표현만 다듬었다.[@seg_new0000000000001]', { byItem: true })).toEqual([
      {
        k: 1,
        n: 1,
        text: '이 판에서는 표현만 다듬었다.',
        cites: ['seg_new0000000000001'],
        marked: '이 판에서는 표현만 다듬었다.[@seg_new0000000000001]',
      },
    ]);
    expect(plainParts(changes)).toHaveLength(1);
  });
});

describe('what was said already', () => {
  const clause =
    '제12조(병가) ① 부서장은 소속 직원이 질병이나 부상으로 근무할 수 없는 경우 30일 이내의 병가를 허가할 수 있다. ② 제1항의 기간은 가람시 보건소의 확인을 거쳐 10일 이내로 연장할 수 있다.';

  it('is a passage copied with other spacing, punctuation or table rules', () => {
    const said = new Said();
    said.add(clause);
    expect(
      said.repeats(
        '제12조 (병가)\n① 부서장은 소속 직원이 질병이나 부상으로 근무할 수 없는 경우 30일 이내의 병가를 허가할 수 있다.\n② 제1항의 기간은 가람시 보건소의 확인을 거쳐 10일 이내로 연장할 수 있다.',
      ),
    ).toBe(true);
    const table = new Said();
    table.add('| 영업이익 | 12,872 | 17,054 | 26,975 |\n| 순이익 | 9,736 | 13,118 | 21,402 |');
    expect(table.repeats('영업이익 · 12,872 · 17,054 · 26,975 순이익 · 9,736 · 13,118 · 21,402')).toBe(true);
  });

  it('is not a passage that says it in other words, with another figure, or adds to it', () => {
    const said = new Said();
    said.add(clause);
    expect(
      said.repeats(
        '직원이 아파서 일할 수 없으면 부서장에게 병가를 신청하며, 기간은 30일까지이고 보건소 확인을 거치면 10일 더 늘릴 수 있다.',
      ),
    ).toBe(false);
    expect(
      said.repeats(
        `${clause} ③ 병가를 마친 직원은 지체 없이 원래 부서로 복귀하여야 하며, 진단서를 7일 이내에 제출하여야 한다. ④ 부서장은 제출된 서류를 확인하고 인사기록에 반영하여야 한다.`,
      ),
    ).toBe(false);
    const table = new Said();
    table.add('| 영업이익 | 12,872 | 17,054 | 26,975 | 31,204 |');
    expect(table.repeats('| 영업이익 | 12,872 | 17,054 | 25,938 | 29,817 |')).toBe(false);
    expect(new Said().repeats(clause)).toBe(false);
    expect(new Said().share('…')).toBe(0);
  });
});
