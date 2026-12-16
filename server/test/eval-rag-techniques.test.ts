/**
 * The other ways of doing retrieval-augmented generation that KiWi is compared with (eval/rag/techniques.ts,
 * baseline.ts), what another system's contexts are read as (external.ts), and a question file brought up to
 * documents read again (relocate.ts). No model, no index and no database: what a model would write is stood in for.
 */
import { describe, expect, it } from 'vitest';
import { chunksNamed, documentAround, languageOf, summaryTree } from '../src/eval/rag/baseline.ts';
import { chunkSpans } from '../src/eval/rag/chunks.ts';
import type { SourceText } from '../src/eval/rag/corpus.ts';
import { externalItems, readExternal } from '../src/eval/rag/external.ts';
import { relocate } from '../src/eval/rag/relocate.ts';
import { bestOther, covers, evidenceTable, pairsOf } from '../src/eval/rag/report.ts';
import {
  childSpans,
  clustersOf,
  joinedSpans,
  kmeans,
  semanticSpans,
  sentenceSpans,
  windowOf,
} from '../src/eval/rag/techniques.ts';
import { ARMS, type Arm, isExternal, isOther, type QuestionFile, USUAL_ARMS } from '../src/eval/rag/types.ts';
import { namedFilters } from '../src/search/queries.ts';
import { estimateTokens } from '../src/util/text.ts';

const of = (text: string, spans: Array<{ start: number; end: number }>) => spans.map((s) => text.slice(s.start, s.end));

describe('sentences', () => {
  it('are cut where a sentence ends, never at the stop of a number or a date', () => {
    const text =
      '점검은 매월 1회 실시한다. 다만, 동절기에는 2026. 1. 5.부터 월 2회로 한다. 결과는 당직반장이 서명하여 보고한다!';
    expect(of(text, sentenceSpans(text))).toEqual([
      '점검은 매월 1회 실시한다. 다만, 동절기에는 2026. 1. 5.부터 월 2회로 한다.',
      '결과는 당직반장이 서명하여 보고한다!',
    ]);
  });

  it('take a table a row at a time, and a line too short to stand alone with what follows it', () => {
    const text = [
      '포괄손익계산서',
      '| 구분 (억원) | 2025E | 2026E | 2027E |',
      '| 영업이익 | 152 | 248 | 296 |',
      '자료: 회사 자료, 증권사 추정치를 바탕으로 작성',
    ].join('\n');
    expect(of(text, sentenceSpans(text))).toEqual([
      '포괄손익계산서\n| 구분 (억원) | 2025E | 2026E | 2027E |',
      '| 영업이익 | 152 | 248 | 296 |',
      '자료: 회사 자료, 증권사 추정치를 바탕으로 작성',
    ]);
  });

  it('join nothing across an empty line, and cover a text without its spacing', () => {
    const text = '제1장 총칙\n\n제1조(목적) 이 내규는 창고 운영에 필요한 사항을 정함을 목적으로 한다.\n\n   끝';
    const got = sentenceSpans(text);
    expect(of(text, got)).toEqual([
      '제1장 총칙',
      '제1조(목적) 이 내규는 창고 운영에 필요한 사항을 정함을 목적으로 한다.',
      '끝',
    ]);
    expect(sentenceSpans('')).toEqual([]);
  });
});

describe('semantic chunks', () => {
  // Sentences about two subjects, as vectors that point one of two ways with a little of their own.
  const about = (subject: 0 | 1, i: number) => [subject === 0 ? 1 : 0, subject === 1 ? 1 : 0, 0.02 * (i % 3)];
  const sentence = (subject: string, i: number) =>
    `${subject}에 관한 ${i + 1}번째 문장은 그 주제의 한 가지 사실을 길지 않게 적는다.`;

  it('are cut where consecutive sentences stop being about the same thing', () => {
    const subjects = [...Array.from({ length: 20 }, () => 0 as const), ...Array.from({ length: 20 }, () => 1 as const)];
    const lines = subjects.map((s, i) => sentence(s === 0 ? '창고 점검' : '휴가 승인', i));
    const text = lines.join('\n');
    const sentences = sentenceSpans(text);
    expect(sentences).toHaveLength(40);
    const chunks = of(text, semanticSpans(text, sentences, subjects.map(about), { most: 5000, least: 10 }));
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toBe(lines.slice(0, 20).join('\n'));
    expect(chunks[1]).toBe(lines.slice(20).join('\n'));
  });

  it('are cut again where they are longer than the size, and joined to a neighbour where they are too short', () => {
    const subjects = Array.from({ length: 60 }, (_, i) => (i < 57 ? 0 : 1) as 0 | 1);
    const lines = subjects.map((s, i) => sentence(s === 0 ? '창고 점검' : '휴가 승인', i));
    const text = lines.join('\n');
    const sentences = sentenceSpans(text);
    const most = Math.round(estimateTokens(text) / 4);
    const spans = semanticSpans(text, sentences, subjects.map(about), { most, least: Math.round(most / 4) });
    const chunks = of(text, spans);
    // Every sentence once, in order; none over the size; the three sentences of the other subject not left as a crumb.
    expect(chunks.join('\n')).toBe(text);
    expect(chunks.every((c) => estimateTokens(c) <= most)).toBe(true);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(chunks.every((c) => estimateTokens(c) >= Math.round(most / 4))).toBe(true);
  });

  it('need a vector for every sentence, and make nothing of no sentences', () => {
    expect(semanticSpans('', [], [], { most: 100, least: 10 })).toEqual([]);
    expect(() => semanticSpans('가나다', [{ start: 0, end: 3 }], [], { most: 100, least: 10 })).toThrow(
      /1 sentences and 0 vectors/,
    );
  });
});

describe('small chunks and the larger one each is part of', () => {
  it('lie inside their parent and together hold all of it that is not spacing', () => {
    const text = Array.from(
      { length: 80 },
      (_, i) => `제${i + 1}조(항목 ${i + 1}) 이 조는 창고 운영의 ${i + 1}번째 사항을 정하며 그 내용은 다음과 같다.`,
    ).join('\n');
    const parents = chunkSpans(text, 300, 0);
    const children = childSpans(text, parents, 75);
    expect(children.length).toBeGreaterThan(parents.length * 2);
    for (const c of children) {
      const p = parents[c.parent]!;
      expect(c.start).toBeGreaterThanOrEqual(p.start);
      expect(c.end).toBeLessThanOrEqual(p.end);
    }
    for (const [i, p] of parents.entries()) {
      expect(
        of(
          text,
          children.filter((c) => c.parent === i),
        ).join('\n'),
      ).toBe(text.slice(p.start, p.end));
    }
  });
});

describe('a sentence with those around it', () => {
  const text = Array.from(
    { length: 12 },
    (_, i) => `${i + 1}번째 문장은 앞뒤 문장과 함께 읽혀야 뜻이 통한다는 것을 보이려고 쓴 것이다.`,
  ).join('\n');
  const sentences = sentenceSpans(text);

  it('is read from three before it to three after it, as far as the text goes', () => {
    expect(windowOf(sentences, 5)).toEqual({ start: sentences[2]!.start, end: sentences[8]!.end });
    expect(windowOf(sentences, 0)).toEqual({ start: sentences[0]!.start, end: sentences[3]!.end });
    expect(windowOf(sentences, 11)).toEqual({ start: sentences[8]!.start, end: sentences[11]!.end });
  });

  it('is one stretch with the windows it overlaps, at the place of the first of them, and only within one text', () => {
    const w = (i: number, doc = 'a') => ({ ...windowOf(sentences, i, 1), doc });
    const joined = joinedSpans([w(8), w(1), w(2), w(9, 'b'), w(6)], (s) => s.doc);
    // 8 with 6 (they touch at 7), then 1 with 2; the other text's window stands alone.
    expect(joined.map((s) => [s.doc, text.slice(s.start, s.end).split('\n').length])).toEqual([
      ['a', 5],
      ['a', 4],
      ['b', 3],
    ]);
    expect(joined[0]).toMatchObject({ start: sentences[5]!.start, end: sentences[9]!.end });
  });
});

describe('clusters', () => {
  const near = (way: number[], i: number) => way.map((x, d) => x + 0.01 * ((i + d) % 4));
  const vectors = [
    ...Array.from({ length: 9 }, (_, i) => near([1, 0, 0], i)),
    ...Array.from({ length: 7 }, (_, i) => near([0, 1, 0], i)),
    ...Array.from({ length: 5 }, (_, i) => near([0, 0, 1], i)),
  ];

  it('hold the vectors that point the same way, the same for the same seed', () => {
    const got = kmeans(vectors, 3, 'seed');
    expect(
      clustersOf(got)
        .map((c) => c.length)
        .sort((a, b) => b - a),
    ).toEqual([9, 7, 5]);
    expect(new Set(got.slice(0, 9)).size).toBe(1);
    expect(new Set(got.slice(9, 16)).size).toBe(1);
    expect(kmeans(vectors, 3, 'seed')).toEqual(got);
  });

  it('are never more than the vectors, and none of nothing', () => {
    expect(new Set(kmeans(vectors.slice(0, 2), 5, 's')).size).toBeLessThanOrEqual(2);
    expect(kmeans([], 3, 's')).toEqual([]);
    expect(clustersOf([1, 0, 1, 2])).toEqual([[0, 2], [1], [3]]);
  });
});

describe('summaries above the chunks of a document', () => {
  const write = async (members: string[]) => `요약(${members.length}): ${members.map((m) => m.slice(0, 4)).join(',')}`;
  // The vector of a text: which third of the document it is from, by the digit it opens with.
  const embed = async (texts: string[]) =>
    texts.map((t, i) => [Math.cos(i), Math.sin(i), /^\d/.test(t) ? Number(t[0]) / 10 : 0.5]);

  it('sum up clusters of chunks, then clusters of summaries, until one stands for the document', async () => {
    const texts = Array.from({ length: 30 }, (_, i) => `${Math.floor(i / 10)}부 ${i + 1}번째 청크`);
    const vectors = texts.map((_, i) => [
      Math.floor(i / 10) === 0 ? 1 : 0,
      Math.floor(i / 10) === 1 ? 1 : 0,
      Math.floor(i / 10) === 2 ? 1 : 0,
      0.01 * (i % 5),
    ]);
    const nodes = await summaryTree(texts, vectors, 'doc', write, embed);
    const levels = [...new Set(nodes.map((n) => n.level))];
    expect(levels.length).toBeGreaterThanOrEqual(2);
    // The first level sums up every chunk once; the last is one summary of all thirty.
    expect(nodes.filter((n) => n.level === 1).reduce((n, x) => n + x.sums, 0)).toBe(30);
    const top = nodes.filter((n) => n.level === levels[levels.length - 1]);
    expect(top).toHaveLength(1);
    expect(top[0]!.sums).toBe(30);
  });

  it('are one for a short document, and none for a document of one chunk', async () => {
    const three = await summaryTree(
      ['가', '나', '다'],
      [
        [1, 0],
        [0, 1],
        [1, 1],
      ],
      'doc',
      write,
      embed,
    );
    expect(three).toEqual([{ level: 1, text: '요약(3): 가,나,다', sums: 3 }]);
    expect(await summaryTree(['홀로'], [[1, 0]], 'doc', write, embed)).toEqual([]);
  });
});

describe('a document shown to situate one chunk of it', () => {
  it('is whole where it fits; otherwise its opening and what stands around the chunk, marked where lines are left out', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `제${i + 1}조 이 조는 ${i + 1}번째 사항을 정한다.`);
    const text = lines.join('\n');
    const at = text.indexOf('제300조');
    const chunk = { start: at, end: at + lines[299]!.length };
    expect(documentAround(text, chunk, 100000, 100000)).toBe(text);
    const shown = documentAround(text, chunk, 200, 600);
    expect(shown.startsWith('제1조')).toBe(true);
    expect(shown).toContain('\n…\n');
    expect(shown).toContain(lines[299]);
    expect(shown.endsWith('\n…')).toBe(true);
    expect(estimateTokens(shown)).toBeLessThan(900);
    // A chunk in the opening itself: the opening is not said twice.
    const early = documentAround(text, { start: 0, end: lines[0]!.length }, 200, 600);
    expect(early.match(/제1조 /g)).toHaveLength(1);
  });
});

describe('the language a model is asked to write in', () => {
  it('is the language of the text by its letters, however many foreign terms it uses, and unsaid for Latin letters', () => {
    expect(languageOf('NF증권이 2026년 1월 28일자 보고서에서 추정한 GR로보틱스의 영업이익은 얼마인가요?')).toBe(
      'Korean',
    );
    expect(
      languageOf('Dock capex guidance는 RoveDock station capacity와 함께 2026E EPS revision의 핵심 변수로 본다.'),
    ).toBe('Korean');
    expect(languageOf('東京本社の点検は毎月一回おこなう。')).toBe('Japanese');
    expect(languageOf('What does the depot keep in store?')).toBeUndefined();
    // An English text that names one Korean company is not Korean.
    expect(
      languageOf(
        `${'The quarterly outlook for scooter operators improved again this month. '.repeat(8)}(퀼론모빌리티)`,
      ),
    ).toBeUndefined();
    expect(languageOf('')).toBeUndefined();
  });
});

describe('what another system found', () => {
  it('is read as pieces of context for each question: with titles, bare, or as one block', () => {
    const got = externalItems('ext:graph', {
      q_1: [{ title: '보고서 가', text: '첫 조각' }, '둘째 조각', { text: '  ' }],
      q_2: '한 덩어리로 넘긴 문맥',
    });
    expect(got.get('q_1')).toEqual([
      { ref: 'ext:graph:q_1:1', title: '보고서 가', where: '', text: '첫 조각', segment_ids: [] },
      { ref: 'ext:graph:q_1:2', title: '', where: '', text: '둘째 조각', segment_ids: [] },
    ]);
    expect(got.get('q_2')).toEqual([
      { ref: 'ext:graph:q_2:1', title: '', where: '', text: '한 덩어리로 넘긴 문맥', segment_ids: [] },
    ]);
    expect(() => externalItems('ext:graph', { q_1: 3 })).toThrow();
  });

  it('holds the place of an answer when it has the words, having nothing else to be checked by', () => {
    const place = {
      document_id: 'd',
      version_id: 'v',
      start: 10,
      end: 24,
      quote: '창고는 매월 1회 점검한다.',
      segment_ids: ['seg_a'],
    };
    const [item] = externalItems('ext:graph', { q: ['관계: 창고 — 점검. 원문: 창고는 매월  1회 점검한다.'] }).get('q')!;
    expect(covers(item!, place)).toBe(true);
    expect(covers({ ...item!, text: '창고는 분기마다 점검한다.' }, place)).toBe(false);
  });

  it('is named on the command line as name=file, and is an arm of its own beside the others', async () => {
    await expect(readExternal('graph')).rejects.toThrow(/name=file\.json/);
    await expect(readExternal('my graph=x.json')).rejects.toThrow(/name=file\.json/);
    expect(isExternal('ext:graph')).toBe(true);
    expect(isExternal('ext:')).toBe(false);
    expect(isOther('ext:graph')).toBe(true);
    expect(isOther('rag-raptor')).toBe(true);
    expect(isOther('wiki-sources')).toBe(false);
    // A run names its arms unless it asks for all: the usual six are among the built-in ones.
    expect(USUAL_ARMS.every((a) => (ARMS as readonly string[]).includes(a))).toBe(true);
  });
});

describe('KiWi beside every other way', () => {
  const arms: Arm[] = ['rag-dense', 'rag-hybrid', 'rag-contextual', 'ext:graph', 'wiki-sources', 'wiki', 'gold'];

  it('is compared with each of them, plain RAG done well first', () => {
    expect(pairsOf(arms).map((p) => p.join(' vs '))).toEqual([
      'wiki vs rag-hybrid',
      'wiki vs rag-dense',
      'wiki vs rag-contextual',
      'wiki vs ext:graph',
      'wiki vs wiki-sources',
      'rag-hybrid vs rag-dense',
    ]);
    expect(pairsOf(['wiki', 'gold'])).toEqual([]);
  });

  it('is set, kind by kind, against whichever of them did best', () => {
    const e = (mean: number) => ({ n: 10, mean, low: mean, high: mean });
    expect(
      bestOther(
        {
          'rag-dense': e(0.4),
          'rag-hybrid': e(0.7),
          'rag-contextual': e(0.8),
          'ext:graph': e(0.75),
          wiki: e(0.9),
          gold: e(0.95),
        },
        arms,
      ),
    ).toEqual({ arm: 'rag-contextual', mean: 0.8 });
    expect(bestOther({ wiki: e(0.9) }, arms)).toBeUndefined();
  });

  it("is shown without answers or a judge as the share of questions whose answer's place each arm had", () => {
    const rows = [
      { kind: 'fact' as const, arm: 'rag-hybrid' as Arm, evidence: true, tokens: 2900 },
      { kind: 'fact' as const, arm: 'rag-hybrid' as Arm, evidence: false, tokens: 3000 },
      { kind: 'table' as const, arm: 'rag-hybrid' as Arm, evidence: false, tokens: 2800 },
      { kind: 'fact' as const, arm: 'wiki' as Arm, evidence: true, tokens: 2500 },
      { kind: 'fact' as const, arm: 'wiki' as Arm, evidence: true, tokens: 2700 },
      { kind: 'table' as const, arm: 'wiki' as Arm, evidence: true, tokens: 2600 },
    ];
    const lines = evidenceTable(rows, ['rag-hybrid', 'wiki']).split('\n');
    expect(lines[2]).toBe('| all | 3 | 33.3% | 100.0% |');
    expect(lines[3]).toBe('| fact | 2 | 50.0% | 100.0% |');
    expect(lines[4]).toBe('| table | 1 | 0.0% | 100.0% |');
    expect(lines[5]).toBe('| context tokens |  | 2900 | 2600 |');
  });
});

describe('a question file brought up to documents read again', () => {
  const edition = (text: string, parts: Array<[string, number, number]>): SourceText => ({
    id: 'doc_1',
    version_id: 'ver_1',
    current: true,
    seq: 1,
    title: '감사 훈령',
    filename: '감사 훈령.hwp',
    issuer: null,
    issued: '2026-01-02',
    doc_type: 'regulation',
    text,
    parts: parts.map(([segment_id, start, end]) => ({
      segment_id,
      kind: 'text',
      start,
      end,
      page_start: null,
      page_end: null,
    })),
  });
  const row = '| ㅇ 인권교육 미실시 | | ◉ | |';
  const before = `별지\n| 유형 | 처분 |\n${row}\n끝`;
  const file = (start: number): QuestionFile => ({
    made_at: '2026-12-01T00:00:00Z',
    seed: 's',
    viewer: 'guest',
    model: 'm',
    corpus: { documents: 1, editions: 1, characters: before.length, hash: 'old' },
    candidates: { written: 2, kept: 2, dropped: {} },
    questions: [
      {
        id: 'q_1',
        kind: 'table',
        question: '처분은?',
        answer: '주의',
        gold: [
          {
            document_id: 'doc_1',
            version_id: 'ver_1',
            start,
            end: start + row.length,
            quote: row,
            segment_ids: ['seg_old'],
          },
        ],
      },
      { id: 'q_2', kind: 'none', question: '없는 것은?', answer: '', gold: [] },
    ],
  });

  it("finds each answer's place again by its words, and the passages that hold it now", () => {
    // Read again, the table has gained a row of its head and was cut into other passages.
    const after = `별지\n| 유형 | 처분 |\n| 유형 | 경고 | 주의 | 개선 |\n${row}\n끝`;
    const at = after.indexOf(row);
    const got = relocate(file(before.indexOf(row)), [
      edition(after, [
        ['seg_new_1', 0, 30],
        ['seg_new_2', 30, after.length],
      ]),
    ]);
    expect(got.moved).toBe(1);
    expect(got.lost).toEqual([]);
    expect(got.file.questions[0]!.gold[0]).toMatchObject({
      start: at,
      end: at + row.length,
      segment_ids: ['seg_new_2'],
    });
    expect(got.file.questions[1]!.gold).toEqual([]);
    expect(got.file.corpus.hash).not.toBe('old');
    expect(got.file.corpus.characters).toBe(after.length);
  });

  it('finds a row that stands twice where it stood, and says which words are gone', () => {
    const twice = `${row}\n${'가'.repeat(9000)}\n${row}\n끝`;
    const second = twice.lastIndexOf(row);
    const kept = relocate(file(second + 3), [
      edition(twice, [
        ['seg_a', 0, 100],
        ['seg_b', 100, twice.length],
      ]),
    ]);
    expect(kept.file.questions[0]!.gold[0]).toMatchObject({ start: second, segment_ids: ['seg_b'] });
    const gone = relocate(file(5), [edition('별지\n표가 없어졌다.', [['seg_a', 0, 12]])]);
    expect(gone.lost).toEqual([{ question_id: 'q_1', version_id: 'ver_1', quote: row }]);
    expect(gone.file.questions[0]!.gold[0]!.segment_ids).toEqual(['seg_old']);
  });
});

describe('the documents a question names, as conditions on the chunks', () => {
  it('are everything the question says of them first, then the same without the date, then the title alone, over what a chunk carries of its document', () => {
    const got = chunksNamed({ issuer: 'TechCrunch', date: '2023-10-07', title: 'Flexport' });
    expect(got).toHaveLength(3);
    expect(got[0]).toEqual([
      { multi_match: { query: 'TechCrunch', fields: ['issuer', 'title'], operator: 'and' } },
      { match: { title: { query: 'Flexport', minimum_should_match: '2<70%' } } },
      {
        range: { issued: { gte: '2023-10-07', lte: '2023-10-07', format: 'strict_date_optional_time||yyyy-MM||yyyy' } },
      },
    ]);
    expect(got[1]).toEqual((got[0] as unknown[]).slice(0, 2));
    expect(got[2]).toEqual((got[0] as unknown[]).slice(1, 2));
    expect(chunksNamed({ date: '2023-10' })).toEqual([
      [{ range: { issued: { gte: '2023-10', lte: '2023-10', format: 'strict_date_optional_time||yyyy-MM||yyyy' } } }],
    ]);
    expect(chunksNamed({ date: 'last autumn' })).toEqual([]);
    expect(chunksNamed(undefined)).toEqual([]);
  });
});

describe('the source a question names, as conditions for the engine', () => {
  it('is everything the question says of it first, then the same without its date, then what it is called alone', () => {
    const got = namedFilters({ issuer: '동해증권', date: '2026-01-28', title: '반도체 전망' });
    expect(got).toHaveLength(3);
    expect(got[0]).toEqual([
      { multi_match: { query: '동해증권', fields: ['issuers', 'title'], operator: 'and' } },
      { match: { title: { query: '반도체 전망', minimum_should_match: '2<70%' } } },
      { range: { as_of: { gte: '2026-01-28', lt: '2026-01-29', format: 'strict_date_optional_time||yyyy-MM||yyyy' } } },
    ]);
    expect(got[1]).toEqual((got[0] as unknown[]).slice(0, 2));
    // A story held under its title and nobody's name is still found by its title when the question names its author.
    expect(got[2]).toEqual((got[0] as unknown[]).slice(1, 2));
    expect(namedFilters({ issuer: 'John Pastier', title: 'Diamonds in the Rough' })).toEqual([
      [
        { multi_match: { query: 'John Pastier', fields: ['issuers', 'title'], operator: 'and' } },
        { match: { title: { query: 'Diamonds in the Rough', minimum_should_match: '2<70%' } } },
      ],
      [{ match: { title: { query: 'Diamonds in the Rough', minimum_should_match: '2<70%' } } }],
    ]);
    expect(namedFilters({ title: '반도체 전망' })).toHaveLength(1);
  });

  it('is its date alone where the question says nothing else, a month or a year as the whole of it, and nothing where it says nothing usable', () => {
    expect(namedFilters({ date: '2026-05' })).toEqual([
      [{ range: { as_of: { gte: '2026-05', lt: '2026-06-01', format: 'strict_date_optional_time||yyyy-MM||yyyy' } } }],
    ]);
    expect(namedFilters({ issuer: '동해증권' })).toEqual([
      [{ multi_match: { query: '동해증권', fields: ['issuers', 'title'], operator: 'and' } }],
    ]);
    expect(namedFilters({ date: '작년' })).toEqual([]);
    expect(namedFilters({ issuer: '가'.repeat(200) })).toEqual([]);
    expect(namedFilters(undefined)).toEqual([]);
  });
});
