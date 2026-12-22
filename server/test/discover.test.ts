/**
 * Discovery and the editorial decision (compile/discover.ts, compile/editorial.ts,
 * compile/discovery-params.ts, compile/document-facts.ts).
 *
 * The rules are pure functions and always run: how candidates are formed, how a reply is read,
 * what the code does whatever the model says, and what each parameter changes. A round is then
 * run against a database of its own (helpers/testdb.ts) with a model and a nearness of the test's
 * own making, so what is stored, never asked twice, asked again when the evidence changes, kept
 * inside the collections allowed and never written when the model holds is counted, not assumed.
 * It is skipped when no PostgreSQL answers.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubSearch } from './e2e/stubs.ts';
import { assertThrowaway, createTestDatabase, NO_DATABASE_URL } from './helpers/testdb.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** The model: answers each editorial request with what the test put in `replies`, and counts calls. */
const replies: unknown[] = [];
const asked: string[] = [];
const model: Server = createServer((req, res) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    const body = JSON.parse(raw) as { messages: Array<{ role: string; content: string }>; max_tokens?: number };
    // What a round's questions begin with, read ahead of them (llm/ahead.ts), is no question.
    const ahead = body.max_tokens === 1;
    if (!ahead) asked.push(body.messages.find((m) => m.role === 'user')?.content ?? '');
    const content = ahead ? '.' : JSON.stringify(replies.shift() ?? { editorial: [] });
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 10 },
      }),
    );
  });
});
await new Promise<void>((done) => model.listen(0, '127.0.0.1', () => done()));
const search = await startStubSearch();

const db = await createTestDatabase();
for (const name of Object.keys(process.env))
  if (/^(LLM_|EMBEDDING_|RERANK_|VISION_|OIDC_|WATCH_DIR$|KIWI_SERVICE_TOKEN$)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  DATABASE_URL: db?.url ?? NO_DATABASE_URL,
  LLM_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
  LLM_MODEL: 'stub-model',
  OPENSEARCH_URL: search.url,
  LOG_LEVEL: 'error',
});

const { atBreadth, candidateKey, coveredAlready, mergeCandidates, neighboursOf, pickPassages, spread } = await import(
  '../src/compile/discover.ts'
);
const { EDITORIAL_VERSION, Reply, answeredBefore, check, fingerprintOf, pageKindOf, raisedWords, readReply } =
  await import('../src/compile/editorial.ts');
const { DEFAULT_PARAMS, cleanParams } = await import('../src/compile/discovery-params.ts');
const { groupPairs, voicesOf } = await import('../src/compile/document-facts.ts');
type Candidate = import('../src/compile/discover.ts').Candidate;
type Proposal = import('../src/compile/editorial.ts').Proposal;
type CheckContext = import('../src/compile/editorial.ts').CheckContext;

afterAll(async () => {
  await new Promise<void>((done) => model.close(() => done()));
  await search.close();
});

const passage = (segment_id: string, document_id: string) => ({
  segment_id,
  document_id,
  label: segment_id,
  text: `text of ${segment_id}`,
  tokens: 60,
});

describe('candidates', () => {
  it('spreads seeds over a list, first and last included', () => {
    expect(spread([1, 2, 3, 4, 5, 6, 7, 8, 9], 3)).toEqual([1, 5, 9]);
    expect(spread([1, 2], 5)).toEqual([1, 2]);
    expect(spread([1, 2, 3], 1)).toEqual([1]);
  });

  it('makes a neighbour of a document only when several passages of the seed are close to it', () => {
    const bridges = [
      { from: 's1', to: 'a1', document_id: 'A', cosine: 0.8 },
      { from: 's2', to: 'a2', document_id: 'A', cosine: 0.75 },
      // The same seed passage twice counts once.
      { from: 's1', to: 'b1', document_id: 'B', cosine: 0.9 },
      { from: 's1', to: 'b2', document_id: 'B', cosine: 0.85 },
    ];
    const n = neighboursOf(bridges, 2, 5);
    expect(n.map((x) => x.document_id)).toEqual(['A']);
    expect(n[0]!.bridges).toBe(2);
    expect(
      neighboursOf(bridges, 1, 5)
        .map((x) => x.document_id)
        .sort(),
    ).toEqual(['A', 'B']);
  });

  it('ties nothing together through a passage close to almost every document (a preamble, a standard table)', () => {
    const generic = ['A', 'B', 'C', 'D'].map((d) => ({ from: 's1', to: `${d}1`, document_id: d, cosine: 0.9 }));
    const specific = [
      { from: 's2', to: 'A2', document_id: 'A', cosine: 0.8 },
      { from: 's3', to: 'A3', document_id: 'A', cosine: 0.78 },
      { from: 's2', to: 'B2', document_id: 'B', cosine: 0.75 },
    ];
    // With s1 counted, A and B would both be neighbours; without it only A is close enough by two passages.
    expect(neighboursOf([...generic, ...specific], 2, 5, 99).map((n) => n.document_id)).toEqual(['A', 'B']);
    expect(neighboursOf([...generic, ...specific], 2, 5, 4).map((n) => n.document_id)).toEqual(['A']);
  });

  it('takes every neighbour’s best pair before anyone’s second, within the limits', () => {
    const n = neighboursOf(
      [
        { from: 's1', to: 'a1', document_id: 'A', cosine: 0.9 },
        { from: 's2', to: 'a2', document_id: 'A', cosine: 0.8 },
        { from: 's3', to: 'b1', document_id: 'B', cosine: 0.85 },
        { from: 's4', to: 'b2', document_id: 'B', cosine: 0.84 },
      ],
      2,
      5,
    );
    const seedDoc = () => 'S';
    expect(pickPassages(n, 12, 3, seedDoc)).toEqual(['s1', 'a1', 's3', 'b1', 's2', 'a2', 'b2']);
    // No document more than its share: the seed gives two passages here, each other document one.
    expect(pickPassages(n, 12, 1, seedDoc)).toEqual(['s1', 'a1', 'b1']);
    expect(pickPassages(n, 3, 3, seedDoc)).toHaveLength(3);
  });

  it('is the same candidate whatever order its documents were found in, and another for another search', () => {
    expect(candidateKey(['b', 'a'])).toBe(candidateKey(['a', 'b', 'a']));
    expect(candidateKey(['a', 'b'], 'hbm')).not.toBe(candidateKey(['a', 'b']));
  });

  it('joins candidates on the same documents, keeping every reason and passage once', () => {
    const one: Candidate = {
      key: 'k',
      raised: [{ start: 'new_material', document_id: 'a' }],
      documents: ['a', 'b'],
      passages: [passage('s1', 'a')],
      pages: [],
    };
    const two: Candidate = {
      key: 'k',
      raised: [{ start: 'sample', document_id: 'b' }],
      documents: ['a', 'b'],
      passages: [passage('s1', 'a'), passage('s2', 'b')],
      pages: [],
    };
    const [merged, ...rest] = mergeCandidates([one, two, { ...two, key: 'other' }]);
    expect(rest).toHaveLength(1);
    expect(merged!.raised.map((r) => r.start)).toEqual(['new_material', 'sample']);
    expect(merged!.passages.map((p) => p.segment_id)).toEqual(['s1', 's2']);
  });

  it('asks nothing about a candidate whose every passage one page already rests on', () => {
    const page = {
      topic_id: 't',
      kind: 'concept',
      page_kind: null,
      title: 'T',
      lead: '',
      documents: 2,
      shared: 2,
      written: true,
    };
    expect(coveredAlready({ passages: [passage('s1', 'a'), passage('s2', 'b')], pages: [page] })).toBe(true);
    expect(
      coveredAlready({ passages: [passage('s1', 'a'), passage('s2', 'b'), passage('s3', 'b')], pages: [page] }),
    ).toBe(false);
  });

  it('looks at no seed at breadth 0 and at least one at any other breadth', () => {
    expect(atBreadth(4, 0)).toBe(0);
    expect(atBreadth(4, 0.1)).toBe(1);
    expect(atBreadth(4, 2)).toBe(8);
  });

  it('gives the model the words of a search, and keeps them out of what is stored', () => {
    const c: Candidate = {
      key: 'k',
      raised: [{ start: 'search_gap', searches: 4, searchers: 3 }],
      documents: ['a', 'b'],
      passages: [],
      pages: [],
      query: '반도체 전망',
    };
    expect(raisedWords(c)).toContain('반도체 전망');
    expect(JSON.stringify(c.raised)).not.toContain('반도체');
  });
});

describe('the check of pages across sources', () => {
  it('finds an author named in full, without spaces, or by the first two letters of a longer name', async () => {
    const { names } = await import('../src/eval/suite/discovery-views.ts');
    expect(names('NF증권은 2026년 1월 보고서에서', ['NF 증권'])).toBe(true);
    expect(names('서린은 목표주가를 올렸다', ['서린투자리서치'])).toBe(true);
    expect(names('목표주가는 48,000원이다', ['서린투자리서치', 'SIR'])).toBe(false);
  });
});

describe('the parameters', () => {
  it('brings every value into range, keeps whole numbers whole and falls back for what is missing or broken', () => {
    const p = cleanParams({ closeness: 2, minSources: 1, candidates: 3.6, assertiveness: 'x', breadth: null });
    expect(p.closeness).toBe(0.98);
    // A page never rests on fewer than two independent sources, whatever is set.
    expect(p.minSources).toBe(2);
    expect(p.candidates).toBe(4);
    expect(p.assertiveness).toBe(DEFAULT_PARAMS.assertiveness);
    expect(p.breadth).toBe(DEFAULT_PARAMS.breadth);
    expect(cleanParams({ batch: 2 }, { ...DEFAULT_PARAMS, candidates: 20 }).candidates).toBe(20);
  });
});

describe('sources', () => {
  it('counts copies and editions of one document as one source', () => {
    expect(
      groupPairs(
        ['a', 'b', 'c', 'd'],
        [
          { a: 'a', b: 'c' },
          { a: 'c', b: 'd' },
        ],
      ),
    ).toEqual([['a', 'c', 'd'], ['b']]);
    expect(groupPairs(['a', 'b'], [{ a: 'a', b: 'zz' }])).toEqual([['a'], ['b']]);
  });

  it('names who speaks in a profiled document: issuer, authors, and whose opinions it holds', () => {
    expect(
      voicesOf({
        issuer: { value: 'Firm X' },
        authors: { value: ['A. Analyst', 'Firm X'] },
        stance: [
          { kind: 'opinions', whose: 'Firm X research' },
          { kind: 'rules', whose: 'Org Z' },
        ],
      }),
    ).toEqual(['Firm X', 'A. Analyst', 'Firm X research']);
  });
});

describe('the editorial decision', () => {
  const numbering = [{ documents: ['dA', 'dB'], passages: ['s1', 's2', 's3'], pages: ['t1', 't2'] }];

  it('maps the numbers of a reply back to what they stood for, and drops numbers that stood for nothing', () => {
    const [p] = readReply(
      [
        {
          candidate: 1,
          action: 'new_page',
          kind: 'Outlook over time',
          title: '  HBM   outlook ',
          subject: 's',
          segments: [1, 3, 9],
          pages: [2, 7],
          reader: true,
          enough: true,
          covered: null,
          confidence: 1.4,
          reason: ' r ',
        },
      ],
      numbering,
    );
    expect(p).toMatchObject({
      action: 'new_page',
      pageKind: 'outlook_over_time',
      title: 'HBM outlook',
      segments: ['s1', 's3'],
      pages: ['t2'],
      confidence: 1,
      reason: 'r',
    });
  });

  it('reads an extension that names its page only as the one covering the subject, and one number for a list', () => {
    const reply = Reply.parse({
      editorial: [
        {
          candidate: 1,
          action: 'extend',
          segments: 2,
          pages: [],
          covered: 1,
          reader: true,
          enough: true,
          confidence: 0.8,
          reason: '',
        },
      ],
    });
    const [p] = readReply(reply.editorial, numbering);
    expect(p).toMatchObject({ action: 'extend', pages: ['t1'], segments: ['s2'] });
  });

  it('holds a candidate the reply left out', () => {
    expect(readReply([], numbering)[0]).toMatchObject({ action: 'hold', segments: [] });
    expect(pageKindOf('')).toBeNull();
  });

  const c = { passages: [passage('s1', 'dA'), passage('s2', 'dB'), passage('s3', 'dB'), passage('s4', 'dC')] };
  const proposal = (over: Partial<Proposal>): Proposal => ({
    action: 'new_page',
    pageKind: 'outlook_over_time',
    title: 'HBM outlook by broker',
    subject: 'what each broker expected of HBM, and when',
    segments: ['s1', 's2'],
    pages: [],
    reader: true,
    enough: true,
    covered: null,
    confidence: 0.8,
    reason: '',
    ...over,
  });
  const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
    pageEvidence: new Map(),
    groups: [['dA'], ['dB']],
    dates: new Map([
      ['dA', '2026-01-30'],
      ['dB', null],
      ['dC', '2026-05-11'],
    ]),
    titleTaken: false,
    ...over,
  });

  it('writes a new page from two independent sources the model wanted and found enough', () => {
    expect(check(proposal({}), c, DEFAULT_PARAMS, ctx())).toMatchObject({
      action: 'new_page',
      status: 'applied',
      documents: ['dA', 'dB'],
      independent: 2,
    });
  });

  it('writes nothing when the model holds or says no reader would look for it, whatever else it says', () => {
    // Unrelated material put together: the model says so, and nothing is written.
    expect(check(proposal({ action: 'hold' }), c, DEFAULT_PARAMS, ctx()).status).toBe('held');
    expect(check(proposal({ reader: false }), c, DEFAULT_PARAMS, ctx())).toMatchObject({
      status: 'refused',
      refusal: 'not_wanted',
    });
    expect(check(proposal({ enough: false }), c, DEFAULT_PARAMS, ctx())).toMatchObject({
      status: 'refused',
      refusal: 'not_wanted',
    });
    expect(check(proposal({ covered: 't1' }), c, DEFAULT_PARAMS, ctx())).toMatchObject({
      status: 'refused',
      refusal: 'covered',
    });
  });

  it('needs independent sources: copies of one document are one', () => {
    expect(check(proposal({}), c, DEFAULT_PARAMS, ctx({ groups: [['dA', 'dB']] }))).toMatchObject({
      status: 'refused',
      refusal: 'thin',
      independent: 1,
    });
    // More asked for by the setting: two are no longer enough.
    expect(check(proposal({}), c, { ...DEFAULT_PARAMS, minSources: 3 }, ctx())).toMatchObject({
      status: 'refused',
      refusal: 'thin',
    });
  });

  it('holds what the model is less sure of than the assertiveness asks', () => {
    expect(check(proposal({ confidence: 0.5 }), c, DEFAULT_PARAMS, ctx())).toMatchObject({
      status: 'held',
      refusal: 'below_assertiveness',
    });
    expect(check(proposal({ confidence: 0.5 }), c, { ...DEFAULT_PARAMS, assertiveness: 0.4 }, ctx()).status).toBe(
      'applied',
    );
  });

  it('never takes a title another page has, and never joins two subjects because they share a name', () => {
    const v = check(proposal({}), c, DEFAULT_PARAMS, ctx({ titleTaken: true }));
    expect(v).toMatchObject({ status: 'refused', refusal: 'title_taken', action: 'new_page' });
  });

  it('extends a page across documents that already draws on most of the sources, as far as the setting prefers', () => {
    const near = new Map([['t1', { kind: 'synthesis', documents: ['dA', 'dB'], segments: ['s1'] }]]);
    expect(check(proposal({}), c, DEFAULT_PARAMS, ctx({ pageEvidence: near }))).toMatchObject({
      action: 'extend',
      status: 'applied',
      targets: ['t1'],
      segments: ['s2'],
      converted: true,
    });
    expect(
      check(
        proposal({}),
        c,
        { ...DEFAULT_PARAMS, extendOverlap: 1 },
        ctx({ pageEvidence: new Map([['t1', { kind: 'synthesis', documents: ['dA'], segments: [] }]]) }),
      ).action,
    ).toBe('new_page');
    // A page of one document is not where several sources go, nor is a concept page where views over time go.
    expect(
      check(
        proposal({}),
        c,
        DEFAULT_PARAMS,
        ctx({ pageEvidence: new Map([['t1', { kind: 'section', documents: ['dA', 'dB'], segments: [] }]]) }),
      ).action,
    ).toBe('new_page');
    expect(
      check(
        proposal({}),
        c,
        DEFAULT_PARAMS,
        ctx({ pageEvidence: new Map([['t1', { kind: 'concept', documents: ['dA', 'dB'], segments: [] }]]) }),
      ).action,
    ).toBe('new_page');
  });

  it('extends only a page across documents that was shown, and only with passages it does not rest on yet', () => {
    const shown = new Map([
      ['t1', { kind: 'concept', documents: ['dA'], segments: ['s1'] }],
      ['t2', { kind: 'doc', documents: ['dA'], segments: [] }],
    ]);
    expect(
      check(proposal({ action: 'extend', pages: ['t1'] }), c, DEFAULT_PARAMS, ctx({ pageEvidence: shown })),
    ).toMatchObject({
      status: 'applied',
      targets: ['t1'],
      segments: ['s2'],
      documents: ['dB'],
    });
    expect(
      check(proposal({ action: 'extend', pages: ['t2'] }), c, DEFAULT_PARAMS, ctx({ pageEvidence: shown })),
    ).toMatchObject({ refusal: 'not_extendable' });
    expect(
      check(
        proposal({ action: 'extend', pages: ['t1'], segments: ['s1'] }),
        c,
        DEFAULT_PARAMS,
        ctx({ pageEvidence: shown }),
      ),
    ).toMatchObject({ refusal: 'nothing_new' });
    expect(
      check(proposal({ action: 'extend', pages: [] }), c, DEFAULT_PARAMS, ctx({ pageEvidence: shown })),
    ).toMatchObject({ refusal: 'no_pages' });
  });

  it('adds later material by date only from sources whose date is known', () => {
    const shown = new Map([['t1', { kind: 'synthesis', documents: ['dA'], segments: ['s1'] }]]);
    expect(
      check(
        proposal({ action: 'dated_section', pages: ['t1'], segments: ['s2', 's4'] }),
        c,
        DEFAULT_PARAMS,
        ctx({ pageEvidence: shown }),
      ),
    ).toMatchObject({
      action: 'dated_section',
      status: 'applied',
      segments: ['s4'],
      documents: ['dC'],
    });
    expect(
      check(
        proposal({ action: 'dated_section', pages: ['t1'], segments: ['s2', 's3'] }),
        c,
        DEFAULT_PARAMS,
        ctx({ pageEvidence: shown }),
      ),
    ).toMatchObject({
      status: 'refused',
      refusal: 'undated',
    });
  });

  it('proposes joining two concept pages, the one fewer sources speak of into the other, and does nothing itself', () => {
    const shown = new Map([
      ['t1', { kind: 'concept', documents: ['dA'], segments: [] }],
      ['t2', { kind: 'concept', documents: ['dA', 'dB'], segments: [] }],
      ['t3', { kind: 'synthesis', documents: ['dA', 'dB'], segments: [] }],
    ]);
    expect(
      check(proposal({ action: 'merge', pages: ['t2', 't1'] }), c, DEFAULT_PARAMS, ctx({ pageEvidence: shown })),
    ).toMatchObject({ status: 'proposed', targets: ['t1', 't2'], segments: [] });
    expect(
      check(proposal({ action: 'merge', pages: ['t1', 't3'] }), c, DEFAULT_PARAMS, ctx({ pageEvidence: shown })),
    ).toMatchObject({ status: 'refused', refusal: 'not_mergeable' });
    expect(
      check(proposal({ action: 'merge', pages: ['t1'] }), c, DEFAULT_PARAMS, ctx({ pageEvidence: shown })),
    ).toMatchObject({ refusal: 'not_mergeable' });
  });

  it('links only pages that were shown, two at the least', () => {
    const shown = new Map([['t1', { kind: 'concept', documents: ['dA'], segments: [] }]]);
    expect(
      check(proposal({ action: 'link', pages: ['t1', 'tX'] }), c, DEFAULT_PARAMS, ctx({ pageEvidence: shown })),
    ).toMatchObject({ refusal: 'no_pages' });
  });

  it('is asked again only when what it is asked about changes', () => {
    const base = {
      key: 'k',
      passages: [passage('s1', 'a'), passage('s2', 'b')],
      pages: [
        {
          topic_id: 't1',
          kind: 'concept',
          page_kind: null,
          title: '',
          lead: '',
          documents: 1,
          shared: 0,
          written: true,
        },
      ],
    };
    const same = fingerprintOf(base, 'm');
    expect(fingerprintOf({ ...base, passages: [...base.passages].reverse() }, 'm')).toBe(same);
    expect(fingerprintOf({ ...base, passages: [passage('s1', 'a'), passage('s2b', 'b')] }, 'm')).not.toBe(same);
    expect(fingerprintOf({ ...base, pages: [] }, 'm')).not.toBe(same);
    expect(fingerprintOf(base, 'other')).not.toBe(same);
  });

  it('counts a candidate on the same sources, in the same editions, with no page written since, as answered', () => {
    const page = (topic_id: string) => ({
      topic_id,
      kind: 'concept',
      page_kind: null,
      title: '',
      lead: '',
      documents: 1,
      shared: 0,
      written: true,
    });
    const decided = new Date('2026-06-01');
    const earlier = {
      documents: ['dA', 'dB'],
      versions: ['vA', 'vB'],
      pages: ['t1'],
      model: 'm',
      instructions: EDITORIAL_VERSION,
      created_at: decided,
    };
    const now = {
      editions: new Map([
        ['dA', 'vA'],
        ['dB', 'vB'],
      ]),
      pagesWritten: new Map([
        ['t1', new Date('2026-01-01')],
        ['t2', new Date('2026-02-01')],
        ['t3', new Date('2026-07-01')],
      ]),
    };
    const c = { documents: ['dB', 'dA'], pages: [page('t1')] };
    expect(answeredBefore(earlier, c, now, 'm')).toBe(true);
    expect(answeredBefore(earlier, { ...c, pages: [] }, now, 'm')).toBe(true);
    // Another page that was there then, nearest now through other passages: the same evidence.
    expect(answeredBefore(earlier, { ...c, pages: [page('t1'), page('t2')] }, now, 'm')).toBe(true);
    // A page written since, a new edition, other sources: another question.
    expect(answeredBefore(earlier, { ...c, pages: [page('t3')] }, now, 'm')).toBe(false);
    expect(answeredBefore(earlier, { ...c, pages: [page('t9')] }, now, 'm')).toBe(false);
    expect(
      answeredBefore(
        earlier,
        c,
        {
          ...now,
          editions: new Map([
            ['dA', 'vA'],
            ['dB', 'vB2'],
          ]),
        },
        'm',
      ),
    ).toBe(false);
    expect(answeredBefore(earlier, { ...c, documents: ['dA', 'dB', 'dC'] }, now, 'm')).toBe(false);
    expect(answeredBefore(earlier, { ...c, documents: ['dA'] }, now, 'm')).toBe(false);
    // Another model or other instructions may answer otherwise.
    expect(answeredBefore(earlier, c, now, 'other')).toBe(false);
    expect(answeredBefore({ ...earlier, instructions: null }, c, now, 'm')).toBe(false);
  });
});

// ───────────────────────── a round against a database ─────────────────────────

describe.skipIf(!db)('a round of discovery', () => {
  type Sql = typeof import('../src/db.ts').sql;
  let sql: Sql;
  let editorial: typeof import('../src/compile/editorial.ts');
  let settings: typeof import('../src/settings.ts');

  /**
   * Five documents: two analyst reports on one company (rA, rB), a third report that is a copy of
   * rA (rA2), a regulation (g) and a report in a collection the agents may not explore (x). Each
   * has three passages; the nearness says which passages are close, as embeddings would.
   */
  const DOCS = [
    {
      id: 'rA',
      col: 'col_reports',
      title: 'Company X update (Firm A)',
      type: 'report',
      issuer: 'Firm A',
      date: '2026-01-30',
    },
    {
      id: 'rB',
      col: 'col_reports',
      title: 'Company X outlook (Firm B)',
      type: 'report',
      issuer: 'Firm B',
      date: '2026-05-11',
    },
    {
      id: 'rA2',
      col: 'col_reports',
      title: 'Company X update (Firm A), reprint',
      type: 'report',
      issuer: 'Firm A',
      date: '2026-01-30',
    },
    { id: 'g', col: 'col_rules', title: 'Records regulation', type: 'regulation', issuer: 'Org Z', date: '2025-03-01' },
    {
      id: 'x',
      col: 'col_closed',
      title: 'Company X note (Firm C)',
      type: 'report',
      issuer: 'Firm C',
      date: '2026-06-01',
    },
  ];
  /** Passages close to each other (cosine), both ways. */
  let close: Array<[string, string, number]> = [];

  /** A passage's "vector" is its place in this list, so that `nearest` knows which passage asks. */
  const named: string[] = [];
  const nearness = {
    vectorsOf: async (ids: string[]) => new Map(ids.map((id) => [id, [named.push(id) - 1]])),
    nearest: async (vectors: number[][], opts: { exclude: string[]; only: string[] | null; k: number }) =>
      vectors.map((v) => {
        const from = named[v[0]!]!;
        return close
          .flatMap(([a, b, cos]) => (a === from ? [[b, cos] as const] : b === from ? [[a, cos] as const] : []))
          .map(([to, cosine]) => ({ segment_id: to, document_id: to.split('_')[0]!, cosine }))
          .filter((h) => !opts.exclude.includes(h.document_id) && (!opts.only || opts.only.includes(h.document_id)))
          .slice(0, opts.k);
      }),
  };

  const decision = (candidate: number, over: Record<string, unknown>) => ({
    candidate,
    action: 'new_page',
    kind: 'outlook_over_time',
    title: 'Company X outlook by firm',
    subject: 'what each firm expected of Company X, and when',
    segments: [1, 2, 3, 4],
    pages: [],
    reader: true,
    enough: true,
    covered: null,
    confidence: 0.9,
    reason: 'two firms on one company over time',
    ...over,
  });

  beforeAll(async () => {
    const dbModule = await import('../src/db.ts');
    sql = dbModule.sql;
    await assertThrowaway(sql);
    await dbModule.migrate();
    editorial = await import('../src/compile/editorial.ts');
    settings = await import('../src/settings.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_all', 'all', 'Everyone', '{all}') on conflict do nothing`;
    for (const col of ['col_reports', 'col_rules', 'col_closed'])
      await sql`insert into collections (id, name, audience_id) values (${col}, ${col}, 'aud_all')`;
    for (const d of DOCS) {
      await sql`insert into documents (id, collection_id, title, title_norm, doc_type, issuer, audience_id) values (${d.id}, ${d.col}, ${d.title}, ${d.title.toLowerCase()}, ${d.type}, ${d.issuer}, 'aud_all')`;
      await sql`insert into document_versions (id, document_id, collection_id, filename, format, sha256, bytes, storage_key, status, issued_date)
                values (${`v_${d.id}`}, ${d.id}, ${d.col}, ${`${d.id}.pdf`}, 'pdf', ${d.id}, 1, ${`k_${d.id}`}, 'linked', ${d.date})`;
      await sql`update documents set current_version_id = ${`v_${d.id}`} where id = ${d.id}`;
      for (const n of [1, 2, 3]) {
        const id = `${d.id}_${n}`;
        // A reprint has the same passages as what it reprints.
        const norm = d.id === 'rA2' ? `rA_${n}` : id;
        await sql`insert into segments (id, document_id, kind, label, text, norm_hash, tokens, material, created_version_id)
                  values (${id}, ${d.id}, 'paragraph', ${`p${n}`}, ${`passage ${n} of ${d.title}. `.repeat(12)}, ${norm}, 80, true, ${`v_${d.id}`})`;
        await sql`insert into version_segments (version_id, segment_id, ordinal, key, label) values (${`v_${d.id}`}, ${id}, ${n}, ${`p${n}`}, ${`p${n}`})`;
      }
    }
  });
  afterAll(async () => {
    await sql?.end({ timeout: 2 });
    await db?.drop();
  });
  beforeEach(async () => {
    await sql`delete from editorial_decisions`;
    await sql`delete from discovery_rounds`;
    await sql`delete from discovery_seeds`;
    await sql`delete from topic_relations`;
    await sql`delete from topic_evidence`;
    await sql`update articles set current_revision_id = null`;
    await sql`delete from revisions`;
    await sql`delete from articles`;
    await sql`delete from topics`;
    await sql`delete from tasks`;
    await sql`delete from job_state`;
    replies.length = 0;
    asked.length = 0;
    // A test may give a document a new edition; every test starts from the first ones.
    await sql`update documents set current_version_id = 'v_' || id`;
    await settings.setSetting('ai.explore', ['col_reports', 'col_rules'], null);
    close = [
      ['rA_1', 'rB_1', 0.86],
      ['rA_2', 'rB_2', 0.8],
      ['rA_1', 'x_1', 0.9],
      ['rA_2', 'x_2', 0.9],
      // The regulation shares a word with one report passage, and only one: no neighbour.
      ['rA_3', 'g_1', 0.74],
    ];
  });

  const round = (over: Record<string, unknown> = {}) =>
    editorial.discoveryRound({
      near: nearness,
      queue: false,
      starts: ['new_material'],
      params: { closeness: 0.72, candidates: 8, batch: 4 },
      ...over,
    });

  it('raises a candidate of the related reports only, inside the collections allowed, and records why', async () => {
    replies.push({ editorial: [decision(1, {})] });
    const r = await round();
    expect(r.candidates).toBeGreaterThanOrEqual(1);
    expect(asked).toHaveLength(1);
    // The closed collection's report and the regulation are never shown to the model.
    expect(asked[0]).toContain('Company X update (Firm A)');
    expect(asked[0]).toContain('Company X outlook (Firm B)');
    expect(asked[0]).not.toContain('Firm C');
    expect(asked[0]).not.toContain('Records regulation');
    const [d] = await sql<
      { raised: Array<{ start: string }>; documents: string[]; versions: string[]; status: string; round_id: string }[]
    >`select raised, documents, versions, status, round_id from editorial_decisions`;
    expect(d!.raised[0]!.start).toBe('new_material');
    expect([...d!.documents].sort()).toEqual(['rA', 'rB']);
    expect([...d!.versions].sort()).toEqual(['v_rA', 'v_rB']);
    const [rd] = await sql<
      { seed: string; params: { closeness: number } }[]
    >`select seed, params from discovery_rounds where id = ${d!.round_id}`;
    expect(rd!.params.closeness).toBe(0.72);
    expect(rd!.seed).toBeTruthy();
  });

  it('looks only among the sources of the agent’s scope, and never beyond the wiki’s own', async () => {
    // An agent that looks after the regulations alone raises nothing from the reports.
    await round({ within: { collections: ['col_rules'], languages: null } });
    expect(asked).toHaveLength(0);
    // A scope that takes in a collection closed to exploring does not open it.
    await sql`delete from discovery_seeds`;
    await sql`delete from job_state`;
    replies.push({ editorial: [decision(1, {})] });
    await round({ within: { collections: ['col_reports', 'col_closed'], languages: null } });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('Company X outlook (Firm B)');
    expect(asked[0]).not.toContain('Firm C');
  });

  it('makes a page across documents from what the model decided, with its evidence and reason', async () => {
    replies.push({ editorial: [decision(1, {})] });
    const r = await round();
    const made = r.decisions.find((d) => d.action === 'new_page' && d.status === 'applied');
    expect(made?.topicId).toBeTruthy();
    expect(r.toWrite).toEqual([made!.topicId]);
    const [t] = await sql<
      { kind: string; page_kind: string; dirty: boolean; dirty_reasons: Array<{ type: string; decision_id: string }> }[]
    >`select kind, page_kind, dirty, dirty_reasons from topics where id = ${made!.topicId}`;
    expect(t).toMatchObject({ kind: 'synthesis', page_kind: 'outlook_over_time' });
    // Written by the caller: not left for a worker that may not know this kind of page.
    expect(t!.dirty).toBe(false);
    expect(t!.dirty_reasons.every((x) => x.type === 'editorial' && x.decision_id === made!.id)).toBe(true);
    const ev = await sql<
      { document_id: string; origin: string }[]
    >`select document_id, origin from topic_evidence where topic_id = ${made!.topicId}`;
    expect(new Set(ev.map((e) => e.document_id))).toEqual(new Set(['rA', 'rB']));
    expect(ev.every((e) => e.origin === 'editorial')).toBe(true);
  });

  it('writes nothing when the model holds, and never asks the same question twice', async () => {
    replies.push({ editorial: [decision(1, { action: 'hold', reason: 'unrelated' })] });
    await round();
    expect(await sql`select 1 from topics`).toHaveLength(0);
    expect((await sql<{ status: string }[]>`select status from editorial_decisions`).map((d) => d.status)).toEqual([
      'held',
    ]);
    // Seeds looked at are not looked at again for a while; look again regardless, by forgetting them.
    await sql`delete from discovery_seeds`;
    await sql`delete from job_state`;
    const again = await round();
    expect(asked).toHaveLength(1);
    expect(again.asked).toBe(0);
  });

  it('does not ask again about the same sources in the same editions through other passages of them', async () => {
    replies.push({ editorial: [decision(1, { action: 'hold' })] });
    await round();
    // Other passages of the same two reports are nearest now, as when a search or a disagreement lands on them.
    close = [
      ['rA_3', 'rB_3', 0.86],
      ['rA_2', 'rB_1', 0.8],
    ];
    await sql`delete from discovery_seeds`;
    await sql`delete from job_state`;
    const again = await round();
    expect(again.candidates).toBeGreaterThanOrEqual(1);
    expect(again.asked).toBe(0);
    expect(asked).toHaveLength(1);
  });

  it('asks again about a held candidate when its evidence changes', async () => {
    replies.push({ editorial: [decision(1, { action: 'hold' })] });
    await round();
    // A new edition of rB: its passages are other passages, so the question is another question.
    await sql`insert into document_versions (id, document_id, collection_id, filename, format, sha256, bytes, storage_key, status)
              values ('v_rB2', 'rB', 'col_reports', 'rB2.pdf', 'pdf', 'rB2', 1, 'k_rB2', 'linked')`;
    for (const n of [1, 2, 3]) {
      await sql`insert into segments (id, document_id, kind, label, text, norm_hash, tokens, material, created_version_id)
                values (${`rB_${n}b`}, 'rB', 'paragraph', ${`p${n}`}, ${`new passage ${n}. `.repeat(12)}, ${`rB_${n}b`}, 80, true, 'v_rB2')`;
      await sql`insert into version_segments (version_id, segment_id, ordinal, key, label) values ('v_rB2', ${`rB_${n}b`}, ${n}, ${`p${n}`}, ${`p${n}`})`;
    }
    await sql`update documents set current_version_id = 'v_rB2' where id = 'rB'`;
    close = [
      ['rA_1', 'rB_1b', 0.86],
      ['rA_2', 'rB_2b', 0.8],
    ];
    await sql`delete from discovery_seeds`;
    await sql`delete from job_state`;
    replies.push({ editorial: [decision(1, { action: 'hold' })] });
    const r = await round();
    expect(r.asked).toBe(1);
    expect(asked).toHaveLength(2);
  });

  it('counts a reprint as no second source', async () => {
    close = [
      ['rA_1', 'rA2_1', 0.97],
      ['rA_2', 'rA2_2', 0.96],
    ];
    replies.push({ editorial: [decision(1, { title: 'Company X update across copies' })] });
    const r = await round();
    expect(r.decisions[0]).toMatchObject({ status: 'refused', refusal: 'thin', independent: 1 });
    expect(await sql`select 1 from topics`).toHaveLength(0);
  });

  it('counts two sources a person kept apart as two, however much text they share', async () => {
    const { independentCount } = await import('../src/compile/document-facts.ts');
    expect(await independentCount(['rA', 'rA2'])).toBe(1);
    await sql`insert into document_relations (id, from_document_id, to_document_id, kind, status, decided_by) values ('rel_apart', 'rA2', 'rA', 'same_subject', 'confirmed', 'person')`;
    try {
      expect(await independentCount(['rA', 'rA2'])).toBe(2);
    } finally {
      await sql`delete from document_relations where id = 'rel_apart'`;
    }
  });

  it('links pages without writing them, and proposes a merge without doing it', async () => {
    for (const [id, name] of [
      ['top_a', 'Company X'],
      ['top_b', 'CoX'],
    ] as const) {
      await sql`insert into topics (id, kind, name, name_norm, descriptor, dirty) values (${id}, 'concept', ${name}, ${name.toLowerCase()}, '', false)`;
      await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${id}, 'rA_1', 'rA', 'outline'), (${id}, 'rB_1', 'rB', 'outline')`;
      // Only pages that have been written are shown beside a candidate.
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values (${`art_${id}`}, ${id}, 'aud_all', ${['aud_all']}, 0, ${name}, ${name.toLowerCase()}, '')`;
      await sql`insert into revisions (id, article_id, seq, title, body, required_audiences, input_hash, change_kind, author) values (${`rev_${id}`}, ${`art_${id}`}, 1, ${name}, '', ${['aud_all']}, 'h', 'create', 'test')`;
      await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${`art_${id}`}`;
    }
    replies.push({ editorial: [decision(1, { action: 'link', pages: [1, 2] })] });
    await round();
    expect(await sql`select topic_id, related_id from topic_relations where relation = 'see_also' order by 1`).toEqual([
      { topic_id: 'top_a', related_id: 'top_b' },
      { topic_id: 'top_b', related_id: 'top_a' },
    ]);
    expect(
      (await sql<{ dirty: boolean }[]>`select dirty from topics where id in ('top_a', 'top_b')`).every((t) => !t.dirty),
    ).toBe(true);

    await sql`delete from editorial_decisions`;
    await sql`delete from discovery_seeds`;
    await sql`delete from job_state`;
    replies.push({ editorial: [decision(1, { action: 'merge', pages: [1, 2] })] });
    const r = await round();
    expect(r.decisions[0]).toMatchObject({ action: 'merge', status: 'proposed' });
    expect(
      (await sql<{ status: string }[]>`select status from topics where id in ('top_a', 'top_b')`).map((t) => t.status),
    ).toEqual(['active', 'active']);
    // Dismissed by a person: nothing changes, and it is not answered twice.
    expect(await editorial.decideMerge(r.decisions[0]!.id, false, 'usr_1')).toBe('dismissed');
    expect(await editorial.decideMerge(r.decisions[0]!.id, true, 'usr_1')).toBe('decided');
  });

  it('shows the editors each page as the readers of every candidate document may read it, and names a page only for them', async () => {
    const { nearPages } = await import('../src/compile/discover.ts');
    const { readingWhatWasDecided } = await import('../src/compile/synthesis.ts');
    await sql`insert into audiences (id, key, name, principals) values ('aud_secret', 'secret', 'Secret', '{group:x}') on conflict do nothing`;
    const variant = async (
      topic: string,
      key: string,
      audiences: string[],
      level: number,
      title: string,
      lead: string,
    ) => {
      const id = `art_${topic}_${key}`;
      await sql`insert into articles (id, topic_id, variant_key, required_audiences, level, title, title_norm, summary) values (${id}, ${topic}, ${key}, ${audiences}, ${level}, ${title}, ${title.toLowerCase()}, ${lead})`;
      await sql`insert into revisions (id, article_id, seq, title, body, required_audiences, input_hash, change_kind, author) values (${`rev_${id}`}, ${id}, 1, ${title}, '', ${audiences}, 'h', 'create', 'test')`;
      await sql`update articles set current_revision_id = ${`rev_${id}`} where id = ${id}`;
    };
    for (const id of ['top_c', 'top_s']) {
      await sql`insert into topics (id, kind, name, name_norm, descriptor, dirty) values (${id}, 'concept', ${id}, ${id}, '', false)`;
      await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values (${id}, 'rA_1', 'rA', 'outline'), (${id}, 'rB_1', 'rB', 'outline')`;
    }
    await variant('top_c', 'aud_all', ['aud_all'], 0, 'Company X', 'What everyone may read.');
    await variant(
      'top_c',
      'secret',
      ['aud_secret'],
      1,
      'Company X and its contract with the agency',
      'What only the group may read.',
    );
    await variant('top_s', 'secret', ['aud_secret'], 1, 'Project Y', 'Only the group knows of it.');
    const shown = async () =>
      Object.fromEntries((await nearPages(['rA_1'], ['rA', 'rB'])).map((p) => [p.topic_id, `${p.title} | ${p.lead}`]));
    try {
      // Both documents open: the open variant, and nothing of a page only the group may read.
      expect(await shown()).toEqual({ top_c: 'Company X | What everyone may read.' });
      // One of them the group's only: whoever reads both is in the group, and is shown its variants.
      await sql`update documents set audience_id = 'aud_secret', level = 1 where id = 'rB'`;
      expect(await shown()).toEqual({
        top_c: 'Company X and its contract with the agency | What only the group may read.',
        top_s: 'Project Y | Only the group knows of it.',
      });
      await sql`update documents set audience_id = 'aud_all', level = 0 where id = 'rB'`;

      // A page decided on and not written yet is an existing page to the editors, by the title and subject it was
      // given: left out, the same subject was decided on again while its draft waited.
      await sql`insert into topics (id, kind, name, name_norm, descriptor, page_kind, dirty) values ('top_w', 'synthesis', 'X and Y compared', 'x and y compared', 'What X and Y each say of Z.', 'comparison', false)`;
      await sql`insert into topic_evidence (topic_id, segment_id, document_id, origin) values ('top_w', 'rA_1', 'rA', 'editorial'), ('top_w', 'rB_1', 'rB', 'editorial')`;
      const waiting = async (documents: string[]) =>
        (await nearPages(['rA_1'], documents)).find((p) => p.topic_id === 'top_w');
      expect(await waiting(['rA', 'rB'])).toMatchObject({
        title: 'X and Y compared',
        lead: 'What X and Y each say of Z.',
        written: false,
        documents: 2,
      });
      expect((await nearPages(['rA_1'], ['rA', 'rB'])).find((p) => p.topic_id === 'top_c')?.written).toBe(true);
      // Its name tells that its sources exist: not shown where it rests on one the candidate's readers may not read.
      await sql`update documents set audience_id = 'aud_secret', level = 1 where id = 'rB'`;
      expect(await waiting(['rA'])).toBeUndefined();
      expect(await waiting(['rA', 'rB'])).toBeDefined();
      await sql`update documents set audience_id = 'aud_all', level = 0 where id = 'rB'`;
      await sql`delete from topics where id = 'top_w'`;

      // A page the editors proposed from both documents is written for readers of both, not for others.
      replies.push({ editorial: [decision(1, {})] });
      const made = (await round()).decisions.find((d) => d.action === 'new_page' && d.status === 'applied');
      const variants = [
        { variant_key: 'aud_all', required_audiences: ['aud_all'], level: 0 },
        { variant_key: 'secret', required_audiences: ['aud_secret'], level: 1 },
      ];
      expect((await readingWhatWasDecided(made!.topicId!, variants)).map((v) => v.variant_key)).toEqual([
        'aud_all',
        'secret',
      ]);
      await sql`update documents set audience_id = 'aud_secret', level = 1 where id = 'rB'`;
      expect((await readingWhatWasDecided(made!.topicId!, variants)).map((v) => v.variant_key)).toEqual(['secret']);
    } finally {
      await sql`update documents set audience_id = 'aud_all', level = 0 where id = 'rB'`;
    }
  });

  it('shows an administrator why, naming no source they may not read and no words anyone searched for', async () => {
    const { Hono } = await import('hono');
    const { editorialAdmin } = await import('../src/api/editorial.ts');
    const { translator } = await import('../src/i18n/index.ts');
    replies.push({ editorial: [decision(1, { action: 'hold', reason: 'Firm B says the target is 90,000' })] });
    await round();
    await sql`insert into audiences (id, key, name, principals) values ('aud_secret', 'secret', 'Secret', '{group:x}') on conflict do nothing`;
    await sql`update documents set audience_id = 'aud_secret' where id = 'rB'`;
    const admin = {
      userId: 'usr_admin',
      login: 'admin',
      name: 'Admin',
      isAdmin: true,
      clearance: 0,
      principals: ['all'],
      audiences: ['aud_all'],
    };
    const app = new Hono<import('../src/api/context.ts').Env>();
    app.use('*', async (c, next) => {
      c.set('viewer', admin);
      c.set('t', translator('en'));
      c.set('locale', 'en');
      return next();
    });
    app.route('/', editorialAdmin);
    try {
      const body = (await (await app.request('/')).json()) as {
        counts: Record<string, number>;
        items: Array<Record<string, unknown>>;
      };
      expect(body.counts.held).toBe(1);
      const [item] = body.items;
      expect(item).toMatchObject({
        status: 'held',
        restricted: true,
        reason: null,
        title: null,
        restricted_sources: 1,
        outcome: 'Held by the editors. It is looked at again when its sources change.',
      });
      expect(item!.sources).toEqual([{ id: 'rA', title: 'Company X update (Firm A)' }]);
      expect(JSON.stringify(item)).not.toContain('Firm B');
      expect((item!.why as string[])[0]).toMatch(/^New or changed source: /);
      // Everything readable: the reasons are shown.
      await sql`update documents set audience_id = 'aud_all' where id = 'rB'`;
      const open = (await (await app.request('/')).json()) as { items: Array<Record<string, unknown>> };
      expect(open.items[0]).toMatchObject({
        restricted: false,
        reason: 'Firm B says the target is 90,000',
        brief: 'Firm B says the target is 90,000',
        restricted_sources: 0,
      });
      // The numbers the model was shown (D1, S3) are said as the names they stood for, and one sentence says why.
      const [held] = await sql<{ documents: string[] }[]>`select documents from editorial_decisions`;
      const later = DOCS.find((x) => x.id === held!.documents[1])!.title;
      await sql`update editorial_decisions set reason = 'Two firms (D1, D2) disagree on the target. D2 is later. S3 is left out. Therefore it is held.'`;
      const named = (await (await app.request('/')).json()) as { items: Array<Record<string, unknown>> };
      expect(named.items[0]).toMatchObject({
        reason: `Two firms disagree on the target. ‘${later}’ is later. Therefore it is held.`,
        brief: `‘${later}’ is later.`,
      });
      // A hold names no page of its own: where it started stands for it.
      const origin = named.items[0]!.origin as { source: { id: string; title: string } };
      expect(DOCS.find((x) => x.id === origin.source.id)?.title).toBe(origin.source.title);
      // Not an administrator: nothing.
      const member = new Hono<import('../src/api/context.ts').Env>();
      member.use('*', async (c, next) => {
        c.set('viewer', { ...admin, isAdmin: false });
        c.set('t', translator('en'));
        return next();
      });
      member.route('/', editorialAdmin);
      expect((await member.request('/')).status).toBe(403);
    } finally {
      await sql`update documents set audience_id = 'aud_all' where id = 'rB'`;
    }
  });

  it('fails a page across sources that puts a view in no one’s mouth or two views together', async () => {
    const { checkViews } = await import('../src/eval/suite/discovery-views.ts');
    const world = (body: string) =>
      ({
        pages: new Map([
          [
            'a1',
            {
              id: 'a1',
              topic_id: 't1',
              kind: 'synthesis',
              topic_document_id: null,
              title: 'Company X outlook',
              title_norm: '',
              status: 'published',
              required_audiences: ['aud_all'],
              level: 0,
              ai_mode: null,
              current_revision_id: 'r1',
            },
          ],
        ]),
        history: new Map([
          [
            'a1',
            [
              {
                id: 'r1',
                article_id: 'a1',
                seq: 1,
                summary: '',
                body,
                meta: {},
                evidence_document_ids: ['rA', 'rB'],
                input_hash: null,
                change_kind: 'create',
                author_type: 'agent',
                created_at: new Date(),
                cites: [],
              },
            ],
          ],
        ]),
        segments: new Map([
          [
            'seg_fa',
            {
              id: 'seg_fa',
              document_id: 'rA',
              kind: 'paragraph',
              label: 'p',
              text: 'We set a target price of 150,000 for Company X.',
            },
          ],
          [
            'seg_fb',
            {
              id: 'seg_fb',
              document_id: 'rB',
              kind: 'paragraph',
              label: 'p',
              text: 'Our target price for Company X is 170,000.',
            },
          ],
        ]),
      }) as never;
    const status = async (body: string) =>
      Object.fromEntries((await checkViews(world(body))).map((r) => [r.id, `${r.status} ${r.summary}`]));
    expect(
      await status(
        '## Targets\n\nFirm A (2026-01-30) set a target price of 150,000.[@seg_fa]\n\nFirm B (2026-05-11) set 170,000.[@seg_fb]',
      ),
    ).toMatchObject({
      'discovery.views_attributed': 'pass 2/2 figures from views name who gave them',
      'discovery.no_merged_figures': 'pass 0 figure(s) found in none of the views they cite',
    });
    expect(await status('## Targets\n\nThe target price is 170,000.[@seg_fb]')).toMatchObject({
      'discovery.views_attributed': 'fail 0/1 figures from views name who gave them',
    });
    expect(
      await status('## Targets\n\nFirm A and Firm B put the target near 160,000.[@seg_fa][@seg_fb]'),
    ).toMatchObject({
      'discovery.no_merged_figures': 'fail 1 figure(s) found in none of the views they cite',
    });
  });

  it('removes a document’s decisions with the document', async () => {
    replies.push({ editorial: [decision(1, { action: 'hold' })] });
    await round();
    expect(await sql`select 1 from editorial_decisions where documents @> array['rB']`).toHaveLength(1);
    const { removeDocument } = await import('../src/ingest/remove.ts');
    await removeDocument('rB', 'test');
    expect(await sql`select 1 from editorial_decisions`).toHaveLength(0);
  });
});
