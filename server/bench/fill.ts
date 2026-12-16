/**
 * Fills an empty database and an empty set of search indices with a wiki of the size asked
 * for, without a model: rows are written straight into the tables and the indices, in the
 * shape the pipeline would have left them in.
 *
 * What is modelled, per 10,000 documents (the proportions are those of a real corpus of
 * regulations, manuals and reports run through the pipeline):
 *   - about 720,000 clauses, a fifth of the documents in two or more editions;
 *   - about 150,000 pages: one overview per document, a page per group of clauses, a page
 *     per amending edition, and concepts written from several documents, some of them in
 *     two variants for readers with different rights;
 *   - a history of 1 to 30 revisions per page, a hundredth of the pages edited by people;
 *   - three years of change feed, task history, model calls, searches and daily use.
 *
 * Reading rights are mixed on purpose: open collections, members-only ones, and ones for a
 * single group, at three levels, so that the same request can be measured as a guest, as a
 * person with some groups, and as someone who reads everything.
 */
import { once } from 'node:events';
import type { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import type postgres from 'postgres';
import { clickWeight, lift } from '../src/popularity.ts';
import { chosungKey, jamoKey, syllableKey } from '../src/util/hangul.ts';
import { normName } from '../src/util/text.ts';
import { compound, DOC_TYPES, NOUNS, ORGS, Rng, sentence, TERMS } from './vocab.ts';

export interface FillOptions {
  docs: number;
  seed: number;
  /** One passage in this many carries a vector. All of them would be the real thing; see the README for why not here. */
  vectorEvery: number;
  dims: number;
  index: { pages: string; passages: string; suggest: string };
  searchUrl: string;
}

const DAY = 86_400_000;
const YEARS = 3;
const MODEL = 'bench/model';

/* ───────────────────────── COPY ───────────────────────── */

class Json {
  constructor(readonly text: string) {}
}
const json = (value: unknown) => new Json(JSON.stringify(value));

const escapeCopy = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
const pgArray = (list: readonly string[]) =>
  `{${list.map((s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;

function encode(v: unknown): string {
  if (v === null || v === undefined) return '\\N';
  if (typeof v === 'string') return escapeCopy(v);
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 't' : 'f';
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Json) return escapeCopy(v.text);
  if (Array.isArray(v)) return escapeCopy(pgArray(v as string[]));
  throw new Error(`cannot write ${typeof v} to COPY`);
}

/** One table being filled through COPY. Rows are gathered and sent a quarter of a megabyte at a time. */
class Copier {
  private parts: string[] = [];
  private size = 0;
  rows = 0;
  constructor(private readonly stream: Writable) {}
  async row(values: unknown[]): Promise<void> {
    const line = `${values.map(encode).join('\t')}\n`;
    this.parts.push(line);
    this.size += line.length;
    this.rows++;
    if (this.size > 1 << 18) await this.flush();
  }
  private async flush(): Promise<void> {
    if (this.parts.length === 0) return;
    const chunk = this.parts.join('');
    this.parts = [];
    this.size = 0;
    if (!this.stream.write(chunk)) await once(this.stream, 'drain');
  }
  async end(): Promise<void> {
    await this.flush();
    this.stream.end();
    await finished(this.stream);
  }
}

const TABLES = {
  users: ['id', 'login', 'name', 'password_hash', 'clearance', 'is_admin', 'created_at'],
  groups: ['id', 'key', 'name'],
  group_members: ['group_id', 'user_id'],
  sessions: ['id', 'user_id', 'created_at', 'expires_at'],
  audiences: ['id', 'key', 'name', 'principals'],
  collections: ['id', 'name', 'description', 'audience_id', 'level', 'authority', 'created_at'],
  documents: [
    'id',
    'collection_id',
    'title',
    'title_norm',
    'doc_type',
    'issuer',
    'rule_no',
    'authority',
    'audience_id',
    'level',
    'current_version_id',
    'meta',
    'created_at',
    'updated_at',
  ],
  document_versions: [
    'id',
    'document_id',
    'collection_id',
    'filename',
    'format',
    'bytes',
    'sha256',
    'storage_key',
    'status',
    'error',
    'title',
    'meta',
    'issued_date',
    'revision_kind',
    'version_seq',
    'page_count',
    'segment_count',
    'token_count',
    'uploaded_by',
    'created_at',
    'parsed_at',
    'linked_at',
    'first_linked_at',
  ],
  segments: [
    'id',
    'document_id',
    'norm_hash',
    'kind',
    'label',
    'path',
    'text',
    'tokens',
    'material',
    'created_version_id',
    'created_at',
  ],
  version_segments: [
    'version_id',
    'ordinal',
    'segment_id',
    'key',
    'label',
    'path',
    'page_start',
    'prev_segment_id',
    'change',
    'similarity',
  ],
  version_removed: ['version_id', 'segment_id'],
  topics: [
    'id',
    'kind',
    'document_id',
    'version_id',
    'name',
    'name_norm',
    'descriptor',
    'status',
    'dirty',
    'created_at',
    'updated_at',
  ],
  topic_names: ['topic_id', 'name', 'norm', 'document_id'],
  topic_evidence: ['topic_id', 'segment_id', 'document_id', 'origin', 'created_at'],
  topic_relations: ['topic_id', 'related_id', 'relation'],
  articles: [
    'id',
    'topic_id',
    'variant_key',
    'required_audiences',
    'level',
    'title',
    'title_norm',
    'summary',
    'current_revision_id',
    'status',
    'quality',
    'created_at',
    'updated_at',
  ],
  article_names: ['article_id', 'name', 'norm', 'kind'],
  revisions: [
    'id',
    'article_id',
    'seq',
    'title',
    'summary',
    'body',
    'meta',
    'evidence_segment_ids',
    'evidence_document_ids',
    'required_audiences',
    'level',
    'input_hash',
    'change_kind',
    'note',
    'author',
    'model',
    'stats',
    'created_at',
    'author_type',
    'author_id',
    'author_name',
  ],
  citations: ['revision_id', 'segment_id', 'uses'],
  links: ['from_article_id', 'target_norm', 'target_text', 'to_topic_id'],
  pins: ['id', 'topic_id', 'kind', 'body', 'author', 'created_at'],
  tasks: [
    'kind',
    'key',
    'payload',
    'priority',
    'status',
    'attempts',
    'run_after',
    'locked_by',
    'locked_at',
    'last_error',
    'result',
    'created_at',
    'started_at',
    'finished_at',
    'agent_id',
    'ordered_by',
    'ordered_at',
    'turn',
  ],
  llm_calls: ['purpose', 'model', 'prompt_tokens', 'completion_tokens', 'cost_usd', 'latency_ms', 'ok', 'created_at'],
  events: ['at', 'kind', 'actor', 'subject_type', 'subject_id', 'title', 'data', 'required_audiences', 'level'],
  search_log: ['at', 'user_id', 'q', 'q_norm', 'vertical', 'n_results', 'top_score', 'took_ms', 'via'],
  click_log: ['at', 'search_id', 'user_id', 'target', 'position'],
  usage_daily: ['subject_type', 'subject_id', 'kind', 'day', 'n'],
  popularity: ['subject_type', 'subject_id', 'weight', 'touched'],
  query_clicks: ['q_norm', 'subject_type', 'subject_id', 'weight', 'touched'],
  agents: ['id', 'seat', 'name', 'look', 'enabled', 'state', 'since'],
  agent_events: [
    'at',
    'agent_id',
    'verb',
    'subject_type',
    'subject_id',
    'subject_title',
    'required_audiences',
    'level',
    'facts',
  ],
  settings: ['key', 'value'],
  demand_terms: ['q_norm', 'q', 'searches', 'outcome', 'decided_at'],
} as const;
type Table = keyof typeof TABLES;

/* ───────────────────────── search index ───────────────────────── */

/** Sends index operations in bodies of a few megabytes, two at a time, and makes the generator wait when it is ahead. */
class Indexer {
  private lines: string[] = [];
  private size = 0;
  private inFlight = new Set<Promise<void>>();
  private failed: unknown;
  docs = 0;
  constructor(private readonly url: string) {}
  async add(index: string, id: string, doc: Record<string, unknown>): Promise<void> {
    const line = `{"index":{"_index":"${index}","_id":${JSON.stringify(id)}}}\n${JSON.stringify(doc)}\n`;
    this.lines.push(line);
    this.size += line.length;
    this.docs++;
    if (this.size > 4 << 20) await this.send();
  }
  private async send(): Promise<void> {
    if (this.failed) throw this.failed;
    if (this.lines.length === 0) return;
    const body = this.lines.join('');
    this.lines = [];
    this.size = 0;
    while (this.inFlight.size >= 2) await Promise.race(this.inFlight);
    const request = (async () => {
      const res = await fetch(`${this.url}/_bulk`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-ndjson' },
        body,
      });
      const out = (await res.json()) as {
        errors?: boolean;
        items?: Array<Record<string, { status: number; error?: unknown }>>;
      };
      if (!res.ok || out.errors) {
        const bad = out.items?.map((it) => Object.values(it)[0]!).find((r) => r.status >= 300);
        throw new Error(`bulk indexing failed: ${res.status} ${JSON.stringify(bad?.error ?? out).slice(0, 400)}`);
      }
    })().catch((e) => {
      this.failed = e;
    });
    this.inFlight.add(request);
    void request.finally(() => this.inFlight.delete(request));
  }
  async end(): Promise<void> {
    await this.send();
    await Promise.all(this.inFlight);
    if (this.failed) throw this.failed;
  }
}

/* ───────────────────────── the wiki ───────────────────────── */

interface Seg {
  id: string;
  label: string;
  key: string;
  path: string[];
  kind: string;
  text: string;
}
interface ConceptUse {
  doc: string;
  audience: string;
  level: number;
  segs: string[];
  at: number;
}
interface Concept {
  topic: string;
  name: string;
  uses: ConceptUse[];
}
/** A page that exists, kept for what is generated after the documents: usage, pins, the queue. */
interface PageRef {
  id: string;
  topic: string;
  title: string;
  required: string[];
  level: number;
}

const iso = (ms: number) => new Date(ms).toISOString();
const day = (ms: number) => iso(ms).slice(0, 10);
const hex = (rng: Rng, n: number) => Array.from({ length: n }, () => '0123456789abcdef'[rng.int(16)]).join('');

function unitVector(rng: Rng, dims: number): number[] {
  const v = new Array<number>(dims);
  let norm = 0;
  for (let i = 0; i < dims; i++) {
    const x = rng.next() * 2 - 1;
    v[i] = x;
    norm += x * x;
  }
  const k = 1 / Math.sqrt(norm);
  for (let i = 0; i < dims; i++) v[i] = Math.round(v[i]! * k * 1e4) / 1e4;
  return v;
}

/** How many revisions a page has had: most were written once, a few have a long history. */
function revisionCount(rng: Rng): number {
  const r = rng.next();
  if (r < 0.55) return 1;
  if (r < 0.9) return rng.between(2, 4);
  if (r < 0.98) return rng.between(5, 12);
  return rng.between(13, 30);
}

export async function fill(
  db: postgres.Sql,
  opts: FillOptions,
  say: (line: string) => void,
): Promise<Record<string, number>> {
  const rng = new Rng(opts.seed);
  const now = Date.now();
  const start = now - YEARS * 365 * DAY;
  const copiers = {} as Record<Table, Copier>;
  for (const table of Object.keys(TABLES) as Table[]) {
    copiers[table] = new Copier(await db.unsafe(`copy ${table} (${TABLES[table].join(', ')}) from stdin`).writable());
  }
  const put = (table: Table, values: unknown[]) => copiers[table].row(values);
  const index = new Indexer(opts.searchUrl);
  let passages = 0;
  const passage = async (id: string, doc: Record<string, unknown>) => {
    if (passages++ % opts.vectorEvery === 0) doc.embedding = unitVector(rng, opts.dims);
    await index.add(opts.index.passages, id, doc);
  };

  /* ---- people and who may read ---- */
  const groups = Array.from({ length: 60 }, (_, i) => ({
    id: rng.id('grp'),
    name: `${ORGS[i % ORGS.length]} ${i < ORGS.length ? '소속' : '협업'} 그룹`,
  }));
  for (const [i, g] of groups.entries()) await put('groups', [g.id, `bench-group-${i}`, g.name]);
  const audiences: Array<{ id: string; principals: string[]; name: string }> = [
    { id: 'aud_all', principals: ['all'], name: '전체 사용자' },
    { id: rng.id('aud'), principals: ['members'], name: '로그인한 사용자' },
    ...groups
      .slice(0, 30)
      .map((g) => ({ id: rng.id('aud'), principals: [`group:${g.id}`], name: `${g.name} 열람 대상` })),
    ...Array.from({ length: 8 }, (_, i) => ({
      id: rng.id('aud'),
      principals: [`group:${groups[30 + i]!.id}`, `group:${groups[38 + i]!.id}`],
      name: `협업 ${i + 1} 열람 대상`,
    })),
  ];
  for (const a of audiences) await put('audiences', [a.id, hex(rng, 24), a.name, a.principals]);
  const collections = Array.from({ length: 36 }, (_, i) => {
    // Fourteen open collections, six for members, sixteen for one group or a pair of groups.
    const audience =
      i < 14 ? audiences[0]! : i < 20 ? audiences[1]! : audiences[2 + (((i - 20) * 2) % (audiences.length - 2))]!;
    const level = i % 9 === 8 ? 2 : i % 5 === 4 ? 1 : 0;
    return {
      id: rng.id('col'),
      name: `${ORGS[i % ORGS.length]} ${['규정집', '업무자료', '보고서', '교육자료'][i % 4]} ${Math.floor(i / ORGS.length) + 1}`,
      audience: audience.id,
      level,
      authority: 40 + (i % 5) * 10,
    };
  });
  for (const c of collections)
    await put('collections', [c.id, c.name, '', c.audience, c.level, c.authority, iso(start)]);

  // Three people the measurements sign in as, then everyone else. Passwords are unusable: sessions are made directly.
  const users: string[] = [];
  const person = async (login: string, name: string, clearance: number, admin: boolean, memberOf: string[]) => {
    const id = rng.id('usr');
    await put('users', [id, login, name, 'scrypt$bench$bench', clearance, admin, iso(start)]);
    for (const g of memberOf) await put('group_members', [g, id]);
    users.push(id);
    return id;
  };
  const admin = await person(
    'bench-admin',
    '관리자',
    2,
    true,
    groups.map((g) => g.id),
  );
  const partial = await person(
    'bench-partial',
    '일부 열람자',
    1,
    false,
    groups.slice(0, 3).map((g) => g.id),
  );
  for (let i = 0; i < 2000; i++) {
    const memberOf = new Set<string>();
    for (let k = rng.int(5); k > 0; k--) memberOf.add(groups[rng.zipf(groups.length)]!.id);
    await person(`bench-user-${i}`, `사용자 ${i}`, rng.chance(0.6) ? 0 : rng.chance(0.75) ? 1 : 2, false, [
      ...memberOf,
    ]);
  }
  for (let seat = 1; seat <= 32; seat++)
    await put('agents', [
      `agt_${String(seat).padStart(2, '0')}`,
      seat,
      `Agent ${seat}`,
      json({
        skin: (seat * 3) % 5,
        hair: (seat * 5 + 1) % 7,
        hairColor: (seat * 2 + 3) % 6,
        top: (seat * 7 + 2) % 10,
        extra: (seat * 11) % 6,
      }),
      seat <= 8,
      'idle',
      iso(now),
    ]);
  await put('settings', ['agents.count', json(8)]);

  /* ---- concepts: names that documents will turn out to share ---- */
  const conceptCount = opts.docs * 3;
  const concepts: Concept[] = [];
  const conceptNames = new Set<string>();
  while (concepts.length < conceptCount) {
    let name = compound(rng);
    if (conceptNames.has(normName(name))) name = `${name} ${rng.pick(NOUNS)}`;
    if (conceptNames.has(normName(name))) continue;
    conceptNames.add(normName(name));
    concepts.push({ topic: rng.id('top'), name, uses: [] });
  }
  /** A concept is written from a handful of documents however many mention it; the rest are found by search. */
  const CONCEPT_SOURCES = 12;

  /* ---- things written after the documents, kept small until then ---- */
  type EventRow = [
    at: number,
    kind: string,
    subjectType: string,
    subjectId: string,
    title: string,
    data: Json,
    required: string[],
    level: number,
    actor: string,
  ];
  const events: EventRow[] = [];
  type TaskRow = [at: number, kind: string, key: string, priority: number];
  const tasks: TaskRow[] = [];
  const pages: PageRef[] = [];
  const documents: Array<{ id: string; required: string[]; level: number }> = [];
  const titles = new Set<string>();
  const counts: Record<string, number> = {};

  /** Write one page with its whole history; returns the id. */
  const writePage = async (p: {
    topic: string;
    kind: string;
    title: string;
    required: string[];
    level: number;
    at: number;
    cite: Seg[];
    docIds: string[];
    authority: number;
    link: Concept[];
    aliases: string[];
    context?: string;
  }): Promise<string> => {
    const id = rng.id('art');
    const n = revisionCount(rng);
    const sections = rng.between(2, 5);
    // The current text, as lines; earlier revisions are shorter cuts of it.
    const lines: Array<{ raw: string; plain: string; heading?: string }> = [];
    const cited = new Map<string, number>();
    const linked = new Map<string, Concept>();
    const about = p.title.split(/[\s/]+/).slice(-3);
    for (let s = 0; s < sections; s++) {
      const heading = s === 0 ? '개요' : compound(rng);
      lines.push({ raw: `## ${heading}`, plain: '', heading });
      for (let k = rng.between(3, 8); k > 0; k--) {
        const text = sentence(rng, about);
        const seg = rng.pick(p.cite);
        cited.set(seg.id, (cited.get(seg.id) ?? 0) + 1);
        let raw = `${rng.chance(0.2) ? '- ' : ''}${text}[@${seg.id}]`;
        let plain = text;
        if (p.link.length && rng.chance(0.15)) {
          const c = rng.pick(p.link);
          linked.set(normName(c.name), c);
          raw = `[[${c.name}]] 참조. ${raw}`;
          plain = `${c.name} 참조. ${plain}`;
        }
        lines.push({ raw, plain });
      }
    }
    const summary = `${sentence(rng, about)} ${sentence(rng, about)}`;
    const status = rng.chance(0.005) ? 'needs_review' : rng.chance(0.003) ? 'retired' : 'published';
    const evidence = [...new Set(p.cite.map((s) => s.id))];
    let at = p.at;
    let current = '';
    const human = rng.chance(0.012);
    for (let seq = 1; seq <= n; seq++) {
      const rev = rng.id('rev');
      const last = seq === n;
      const shown = last ? lines : lines.slice(0, Math.max(4, Math.floor(lines.length * (0.6 + (0.4 * seq) / n))));
      const byPerson = last && human;
      const who = byPerson ? rng.pick(users) : null;
      const meta: Record<string, unknown> = {
        aliases: p.aliases,
        questions: [`${about[0] ?? p.title}의 기준은 무엇인가요?`],
        categories: [rng.pick(NOUNS)],
        amendments: [],
      };
      if (byPerson) meta.human = { lines: [{ h: hex(rng, 12), by: who, seq }], summary: null };
      if (last && p.kind === 'concept' && p.cite.length > 1 && rng.chance(0.01)) {
        meta.conflicts = {
          checked_at: iso(at),
          items: [
            {
              topic: about[0] ?? p.title,
              a: { segment_id: p.cite[0]!.id, quote: p.cite[0]!.text.slice(0, 80) },
              b: { segment_id: p.cite[1]!.id, quote: p.cite[1]!.text.slice(0, 80) },
            },
          ],
        };
      }
      const kind = seq === 1 ? 'create' : byPerson ? 'manual' : rng.chance(0.2) ? 'source_revision' : 'update';
      await put('revisions', [
        rev,
        id,
        seq,
        p.title,
        summary,
        shown.map((l) => l.raw).join('\n\n'),
        json(meta),
        evidence,
        p.docIds,
        p.required,
        p.level,
        hex(rng, 20),
        kind,
        seq === 1 ? '' : kind === 'manual' ? '오타 수정' : kind === 'source_revision' ? '원문 개정 반영' : '다시 작성',
        byPerson ? `user:${who}` : 'agent:writer',
        byPerson ? null : MODEL,
        json({ units: shown.length, evidence: evidence.length }),
        iso(at),
        byPerson ? 'user' : 'agent',
        who,
        byPerson ? '사용자' : `Agent ${rng.between(1, 8)}`,
      ]);
      for (const [seg, uses] of cited) await put('citations', [rev, seg, uses]);
      events.push([
        at,
        seq === 1 ? 'article.created' : 'article.updated',
        'article',
        id,
        p.title,
        json({
          seq,
          note: seq === 1 ? '' : '다시 작성',
          topic_kind: p.kind,
          change_kind: kind,
          revision_id: rev,
          document_ids: p.docIds,
          author_type: byPerson ? 'user' : 'agent',
        }),
        p.required,
        p.level,
        byPerson ? `user:${who}` : 'agent:writer',
      ]);
      tasks.push([at, 'write', p.topic, 50]);
      current = rev;
      if (!last) at = Math.min(now - 60_000, at + rng.between(1, 200) * DAY + rng.int(DAY));
    }
    const title_norm = normName(p.title);
    await put('articles', [
      id,
      p.topic,
      `${p.required.join('+')}@${p.level}`,
      p.required,
      p.level,
      p.title,
      title_norm,
      summary,
      current,
      status,
      json({ model: MODEL }),
      iso(p.at),
      iso(at),
    ]);
    const names = new Map<string, [string, string]>([[title_norm, [p.title, 'title']]]);
    for (const alias of p.aliases) if (!names.has(normName(alias))) names.set(normName(alias), [alias, 'alias']);
    for (const [norm, [name, kind]] of names) await put('article_names', [id, name, norm, kind]);
    for (const [norm, c] of linked) await put('links', [id, norm, c.name, c.topic]);
    counts.revisions = (counts.revisions ?? 0) + n;
    if (status === 'retired') return id;
    pages.push({ id, topic: p.topic, title: p.title, required: p.required, level: p.level });

    // The same page as the search engine holds it.
    const guard = { required_audiences: p.required, required_count: p.required.length, level: p.level };
    const plain = lines
      .filter((l) => !l.heading)
      .map((l) => l.plain)
      .join('\n');
    const inlinks = 0;
    await index.add(opts.index.pages, id, {
      article_id: id,
      topic_id: p.topic,
      kind: p.kind,
      title: p.title,
      title_exact: title_norm,
      aliases: p.aliases,
      aliases_exact: p.aliases.map(normName),
      questions: [`${about[0] ?? p.title}의 기준은 무엇인가요?`],
      headings: lines.flatMap((l) => (l.heading ? [l.heading] : [])),
      lead: summary,
      body: plain,
      categories: [rng.pick(NOUNS)],
      document_ids: p.docIds,
      authority: p.authority,
      inlinks,
      updated_at: iso(at),
      ...guard,
    });
    let section = -1;
    let buffer: string[] = [];
    let heading = '';
    const flush = async () => {
      if (section >= 0 && buffer.length) {
        await passage(`sec:${id}:${section}`, {
          type: 'section',
          parent: id,
          article_id: id,
          anchor: `h-${heading.replace(/\s+/g, '-')}`,
          title: p.title,
          heading,
          text: buffer.join('\n'),
          kind: p.kind,
          authority: p.authority,
          updated_at: iso(at),
          ...guard,
        });
      }
      buffer = [];
    };
    for (const l of lines) {
      if (l.heading) {
        await flush();
        section++;
        heading = l.heading;
      } else buffer.push(l.plain);
    }
    await flush();
    for (const [norm, [name, kind]] of names) {
      await index.add(opts.index.suggest, `sug:${id}:${norm}`, {
        text: name,
        display: name,
        target: id,
        kind,
        article_kind: p.kind,
        ...(p.context ? { context: p.context } : {}),
        key_syll: syllableKey(name),
        key_jamo: jamoKey(name),
        key_chosung: chosungKey(name),
        weight: (kind === 'title' ? 1 : 0.8) * (1 + Math.log2(inlinks + 2) / 4),
        ...guard,
      });
    }
    return id;
  };

  /* ---- documents ---- */
  for (let d = 0; d < opts.docs; d++) {
    const col = collections[rng.zipf(collections.length)]!;
    const type = rng.pick(DOC_TYPES);
    const subject = compound(rng);
    let title = `${rng.pick(ORGS)} ${subject} ${type.word}`;
    for (let k = 2; titles.has(title); k++) title = `${title.replace(/ \(\d+\)$/, '')} (${k})`;
    titles.add(title);
    const id = rng.id('doc');
    const born = start + Math.floor(((d + rng.next()) / opts.docs) * (YEARS * 365 - 30) * DAY);
    const required = [col.audience];
    const about = subject.split(' ');
    // The concepts this document talks about: a few that half the corpus shares, mostly rare ones.
    const mentioned = new Map<string, Concept>();
    for (let k = rng.between(6, 18); k > 0; k--) {
      const c = concepts[rng.zipf(concepts.length)]!;
      mentioned.set(c.topic, c);
    }
    const mentions = [...mentioned.values()];

    const versionCount = rng.chance(0.78) ? 1 : rng.chance(0.7) ? 2 : rng.chance(0.75) ? 3 : rng.between(4, 6);
    const segmentCount = rng.between(15, 90) + (rng.chance(0.15) ? rng.between(60, 200) : 0);
    let chapter = 1;
    let clause = 0;
    let appendix = 0;
    const newSegment = async (version: string, at: number): Promise<Seg> => {
      const roll = rng.next();
      const heading = compound(rng);
      let seg: Seg;
      if (roll < 0.06)
        seg = {
          id: rng.id('seg'),
          kind: 'appendix',
          key: `별표 ${++appendix}`,
          label: `별표 ${appendix} ${heading}`,
          path: [],
          text: '',
        };
      else {
        if (rng.chance(0.08)) chapter++;
        seg = {
          id: rng.id('seg'),
          kind: 'article',
          key: `제${++clause}조`,
          label: `제${clause}조(${heading})`,
          path: [`제${chapter}장`],
          text: '',
        };
      }
      const names = rng.chance(0.3) && mentions.length ? [rng.pick(mentions).name, ...about] : about;
      seg.text = `${seg.label} ${Array.from({ length: rng.between(2, 5) }, () => sentence(rng, names)).join(' ')}`;
      await put('segments', [
        seg.id,
        id,
        hex(rng, 24),
        seg.kind,
        seg.label,
        seg.path,
        seg.text,
        Math.ceil(seg.text.length / 1.7),
        true,
        version,
        iso(at),
      ]);
      return seg;
    };

    let current: Seg[] = [];
    let currentVersion = '';
    let at = born;
    const changes: Array<{ version: string; at: number; ruleNo: string }> = [];
    for (let v = 1; v <= versionCount; v++) {
      const version = rng.id('ver');
      const ruleNo = `제${rng.between(100, 3999)}호`;
      const next: Array<{ seg: Seg; change: string; prev: string | null; similarity: number | null }> = [];
      if (v === 1)
        for (let i = 0; i < segmentCount; i++)
          next.push({ seg: await newSegment(version, at), change: 'added', prev: null, similarity: null });
      else {
        for (const seg of current) {
          const roll = rng.next();
          if (roll < 0.03) await put('version_removed', [version, seg.id]);
          else if (roll < 0.12) {
            const changed: Seg = { ...seg, id: rng.id('seg'), text: `${seg.text} ${sentence(rng, about)}` };
            await put('segments', [
              changed.id,
              id,
              hex(rng, 24),
              changed.kind,
              changed.label,
              changed.path,
              changed.text,
              Math.ceil(changed.text.length / 1.7),
              true,
              version,
              iso(at),
            ]);
            next.push({ seg: changed, change: 'modified', prev: seg.id, similarity: 0.6 + rng.next() * 0.35 });
          } else next.push({ seg, change: 'same', prev: null, similarity: null });
        }
        for (let k = rng.int(4); k > 0; k--)
          next.push({ seg: await newSegment(version, at), change: 'added', prev: null, similarity: null });
        changes.push({ version, at, ruleNo });
      }
      for (const [ordinal, s] of next.entries())
        await put('version_segments', [
          version,
          ordinal,
          s.seg.id,
          s.seg.key,
          s.seg.label,
          s.seg.path,
          1 + Math.floor(ordinal / 3),
          s.prev,
          s.change,
          s.similarity,
        ]);
      current = next.map((s) => s.seg);
      currentVersion = version;
      await put('document_versions', [
        version,
        id,
        col.id,
        `${title.replace(/\s+/g, '-')}__${day(at)}.${rng.chance(0.6) ? 'hwp' : 'pdf'}`,
        rng.chance(0.6) ? 'hwp' : 'pdf',
        rng.between(40_000, 4_000_000),
        hex(rng, 64),
        `bench/${version}`,
        'linked',
        null,
        title,
        json({ mode: 'regulation', header: { title, issuer: title.split(' ')[0], rule_no: ruleNo } }),
        day(at),
        v === 1 ? '제정' : '일부개정',
        v,
        Math.ceil(next.length / 3),
        next.length,
        next.reduce((n, s) => n + Math.ceil(s.seg.text.length / 1.7), 0),
        admin,
        iso(at),
        iso(at + 60_000),
        iso(at + 120_000),
        iso(at + 120_000),
      ]);
      for (const kind of ['parse', 'link', 'plan', 'index_document'])
        tasks.push([at + 60_000, kind, kind === 'parse' || kind === 'link' ? version : id, 20]);
      events.push([
        at,
        v === 1 ? 'document.added' : 'document.revised',
        'document',
        id,
        title,
        json({ version_id: version, version_seq: v }),
        required,
        col.level,
        'system',
      ]);
      if (v < versionCount) at = Math.min(now - DAY, at + rng.between(30, 400) * DAY);
    }
    // One upload in thirty never became a document: the file could not be read.
    if (rng.chance(0.03)) {
      await put('document_versions', [
        rng.id('ver'),
        null,
        col.id,
        `${title.replace(/\s+/g, '-')}-scan.pdf`,
        'pdf',
        rng.between(40_000, 4_000_000),
        hex(rng, 64),
        'bench/unread',
        'failed',
        '읽을 수 있는 글자가 없습니다',
        null,
        json({}),
        null,
        null,
        null,
        null,
        null,
        null,
        admin,
        iso(at),
        null,
        null,
        null,
      ]);
    }
    await put('documents', [
      id,
      col.id,
      title,
      normName(title),
      type.type,
      title.split(' ')[0],
      changes.at(-1)?.ruleNo ?? `제${rng.between(100, 3999)}호`,
      type.authority,
      col.audience,
      col.level,
      currentVersion,
      json({ rule_type: type.word }),
      iso(born),
      iso(at),
    ]);
    documents.push({ id, required, level: col.level });
    for (const seg of current) {
      await passage(`seg:${seg.id}`, {
        type: 'segment',
        parent: id,
        document_id: id,
        segment_id: seg.id,
        anchor: seg.id,
        title,
        heading: seg.label,
        path: seg.path,
        text: seg.text,
        kind: seg.kind,
        authority: type.authority,
        updated_at: day(at),
        required_audiences: required,
        required_count: 1,
        level: col.level,
      });
    }
    counts.segments = (counts.segments ?? 0) + current.length;

    // Where this document talks about each concept: a clause or two, kept for the concept's own page.
    for (const c of mentions) {
      const segs = [rng.pick(current).id];
      if (rng.chance(0.4)) segs.push(rng.pick(current).id);
      c.uses.push({ doc: id, audience: col.audience, level: col.level, segs: [...new Set(segs)], at: born });
      await put('topic_names', [c.topic, c.name, normName(c.name), id]);
    }

    // The pages of the document: its overview, one per group of clauses, one per amending edition.
    const written = born + 10 * 60_000;
    const overview = rng.id('top');
    await put('topics', [
      overview,
      'doc',
      id,
      null,
      title,
      normName(title),
      '',
      'active',
      false,
      iso(written),
      iso(written),
    ]);
    for (const seg of current.slice(0, 5)) await put('topic_evidence', [overview, seg.id, id, 'outline', iso(written)]);
    await writePage({
      topic: overview,
      kind: 'doc',
      title,
      required,
      level: col.level,
      at: written,
      cite: current.slice(0, 8),
      docIds: [id],
      authority: type.authority,
      link: mentions,
      aliases: [],
    });
    const sectionNames = new Set<string>();
    for (let from = 0; from < current.length; ) {
      const chunk = current.slice(from, from + rng.between(4, 10));
      from += chunk.length;
      let name = compound(rng);
      for (let k = 2; sectionNames.has(name); k++) name = `${name.replace(/ \(\d+\)$/, '')} (${k})`;
      sectionNames.add(name);
      const topic = rng.id('top');
      await put('topics', [
        topic,
        'section',
        id,
        null,
        name,
        normName(name),
        '',
        'active',
        rng.chance(0.002),
        iso(written),
        iso(written),
      ]);
      await put('topic_relations', [topic, overview, 'parent']);
      for (const seg of chunk) await put('topic_evidence', [topic, seg.id, id, 'outline', iso(written)]);
      await writePage({
        topic,
        kind: 'section',
        title: `${title}/${name}`,
        required,
        level: col.level,
        at: written + rng.int(3_600_000),
        cite: chunk,
        docIds: [id],
        authority: type.authority,
        link: mentions,
        aliases: [name],
        context: title,
      });
    }
    for (const change of changes) {
      const topic = rng.id('top');
      const name = `${day(change.at)} ${change.ruleNo} 개정`;
      await put('topics', [
        topic,
        'changes',
        id,
        change.version,
        name,
        normName(name),
        '',
        'active',
        false,
        iso(change.at),
        iso(change.at),
      ]);
      await writePage({
        topic,
        kind: 'changes',
        title: `${title}/${name}`,
        required,
        level: col.level,
        at: change.at + 600_000,
        cite: current.slice(0, 6),
        docIds: [id],
        authority: type.authority,
        link: [],
        aliases: [name],
        context: title,
      });
    }
    if ((d + 1) % 500 === 0) say(`documents ${d + 1}/${opts.docs}, pages ${pages.length}`);
  }

  /* ---- concepts, now that it is known which documents share them ---- */
  const segmentText = (use: ConceptUse, name: string): Seg[] =>
    use.segs.map((sid) => ({ id: sid, label: '', key: '', path: [], kind: 'article', text: `${name} 관련 조항` }));
  let conceptPages = 0;
  for (const c of concepts) {
    if (c.uses.length === 0) continue;
    const at = c.uses[Math.min(1, c.uses.length - 1)]!.at + 3_600_000;
    await put('topics', [
      c.topic,
      'concept',
      null,
      null,
      c.name,
      normName(c.name),
      `${c.name}의 정의와 기준`,
      'active',
      rng.chance(0.002),
      iso(at),
      iso(at),
    ]);
    for (const use of c.uses)
      for (const seg of use.segs)
        await put('topic_evidence', [c.topic, seg, use.doc, use === c.uses[0] ? 'outline' : 'retrieval', iso(use.at)]);
    // Mentioned by one document only: no page of its own yet.
    if (c.uses.length < 2) continue;
    const sources = c.uses.slice(0, CONCEPT_SOURCES);
    const variant = async (uses: ConceptUse[]) => {
      const required = [...new Set(uses.map((u) => u.audience))].sort();
      await writePage({
        topic: c.topic,
        kind: 'concept',
        title: c.name,
        required,
        level: uses.reduce((m, u) => Math.max(m, u.level), 0),
        at,
        cite: uses.flatMap((u) => segmentText(u, c.name)),
        docIds: uses.map((u) => u.doc),
        authority: 60,
        link: [],
        aliases: rng.chance(0.4) ? [`${c.name} 제도`] : [],
      });
      conceptPages++;
    };
    await variant(sources);
    // Readers who may not see every source get the page written from the ones they may: here, the open ones.
    const open = sources.filter((u) => u.audience === 'aud_all' && u.level === 0);
    if (open.length > 0 && open.length < sources.length) await variant(open);
  }
  say(`concept pages ${conceptPages}`);

  /* ---- the change feed, the queue's history and the model's ledger, in the order they happened ---- */
  events.sort((a, b) => a[0] - b[0]);
  for (const e of events) await put('events', [iso(e[0]), e[1], e[8], e[2], e[3], e[4], e[5], e[6], e[7]]);
  // The patrol has run every ten minutes for as long as the wiki has existed.
  for (let at = start; at < now; at += 600_000) tasks.push([at, 'patrol', 'round', 200]);
  tasks.sort((a, b) => a[0] - b[0]);
  const writeResult = json({
    kind: 'section',
    variants: [
      {
        seq: 1,
        mode: 'write',
        model: MODEL,
        units: 24,
        verify: { fix: 1, cite: 0, drop: 0, failed: false, checked: 24 },
        coverage: 1,
        evidence: 6,
        verify_notes: [{ why: sentence(rng, []).repeat(3), line: sentence(rng, []).repeat(2), verdict: 'fix' }],
      },
    ],
  });
  for (const [at, kind, key, priority] of tasks) {
    const failed = kind === 'write' && rng.chance(0.001);
    await put('tasks', [
      kind,
      key,
      json(kind === 'write' ? { topicId: key } : {}),
      priority,
      failed ? 'failed' : 'done',
      failed ? 3 : 1,
      iso(at),
      null,
      null,
      failed ? 'model call failed: 502' : null,
      kind === 'write' ? writeResult : kind === 'patrol' ? json({ refresh: 4, requeued: 0 }) : null,
      iso(at),
      iso(at + 1000),
      iso(at + 20_000),
      null,
      null,
      null,
      0,
    ]);
    if (kind === 'write')
      for (const purpose of ['compile.write', 'compile.verify'])
        await put('llm_calls', [
          purpose,
          MODEL,
          rng.between(800, 9000),
          rng.between(200, 2500),
          0.0004,
          rng.between(2000, 30_000),
          !failed,
          iso(at + 10_000),
        ]);
    else if (kind === 'plan')
      for (let k = 0; k < 6; k++)
        await put('llm_calls', [
          'compile.outline',
          MODEL,
          rng.between(3000, 9000),
          rng.between(400, 1200),
          0.0005,
          rng.between(3000, 9000),
          true,
          iso(at + 5000),
        ]);
  }
  // What is waiting right now: a backlog of pages to write again, a few of them ordered, a few running.
  const topicsWithPages = [...new Set(pages.map((p) => p.topic))];
  const waiting = new Set<string>();
  while (waiting.size < Math.min(3000, topicsWithPages.length)) waiting.add(rng.pick(topicsWithPages));
  for (const [i, topic] of [...waiting].entries()) {
    const running = i < 6;
    const ordered = i >= 6 && i < 26;
    await put('tasks', [
      'write',
      topic,
      json({ topicId: topic }),
      ordered ? 0 : rng.pick([45, 50, 60, 95]),
      running ? 'running' : 'queued',
      running ? 1 : 0,
      iso(i % 15 === 14 ? now + DAY : now - rng.int(3_600_000)),
      running ? `bench-worker:${i}` : null,
      running ? iso(now - 30_000) : null,
      null,
      null,
      iso(now - rng.int(3_600_000)),
      running ? iso(now - 30_000) : null,
      null,
      ordered ? `agt_${String(1 + (i % 8)).padStart(2, '0')}` : null,
      ordered ? admin : null,
      ordered ? iso(now - 60_000) : null,
      i,
    ]);
  }

  /* ---- how the wiki is used ---- */
  // Popularity does not follow the order pages were written in.
  const popular = pages.map((_, i) => i);
  for (let i = popular.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [popular[i], popular[j]] = [popular[j]!, popular[i]!];
  }
  // Readers are people, counted once a day each; the decayed sums are what popularity.ts would hold for them.
  const readWeight = new Map<string, number>();
  const reader = async (type: 'article' | 'document', id: string, date: string, at: number, n: number) => {
    await put('usage_daily', [type, id, 'reader', date, n]);
    const key = `${type}\t${id}`;
    readWeight.set(key, (readWeight.get(key) ?? 0) + n * lift(at));
  };
  for (let back = 59; back >= 0; back--) {
    const date = day(now - back * DAY);
    const seen = new Map<number, number>();
    for (let k = Math.min(20_000, pages.length * 2); k > 0; k--) {
      const i = popular[rng.zipf(popular.length)]!;
      seen.set(i, (seen.get(i) ?? 0) + 1);
    }
    for (const [i, n] of seen) {
      await put('usage_daily', ['article', pages[i]!.id, 'view', date, n]);
      await reader('article', pages[i]!.id, date, now - back * DAY, Math.ceil(n * 0.6));
      if (rng.chance(0.1)) await put('usage_daily', ['article', pages[i]!.id, 'click', date, 1]);
      if (rng.chance(0.04))
        await put('usage_daily', ['article', pages[i]!.id, rng.chance(0.5) ? 'answer' : 'agent', date, 1]);
    }
    const opened = new Set<number>();
    for (let k = Math.min(3000, documents.length); k > 0; k--) opened.add(rng.zipf(documents.length));
    for (const i of opened) {
      const n = rng.between(1, 9);
      await put('usage_daily', ['document', documents[i]!.id, 'view', date, n]);
      await reader('document', documents[i]!.id, date, now - back * DAY, Math.ceil(n * 0.6));
    }
  }
  for (const [key, weight] of readWeight) {
    const [type, id] = key.split('\t') as [string, string];
    await put('popularity', [type, id, weight, day(now)]);
  }
  const searches = opts.docs * 40;
  // What people opened after which search, as popularity.ts sums it.
  const clickWeights = new Map<string, number>();
  for (let i = 0; i < searches; i++) {
    const q = rng.chance(0.5) ? NOUNS[rng.zipf(NOUNS.length)]! : rng.chance(0.2) ? rng.pick(TERMS) : compound(rng);
    await put('search_log', [
      iso(now - Math.floor(((searches - i) / searches) * 180 * DAY)),
      rng.chance(0.7) ? rng.pick(users) : null,
      q,
      normName(q),
      'all',
      rng.int(40),
      rng.next(),
      rng.between(15, 400),
      rng.chance(0.85) ? 'web' : 'agent',
    ]);
    if (rng.chance(0.4)) {
      const at = now - Math.floor(((searches - i) / searches) * 180 * DAY);
      const opened = rng.pick(pages).id;
      const position = 1 + rng.int(10);
      await put('click_log', [iso(at), i + 1, null, `article:${opened}`, position]);
      const key = `${normName(q)}\t${opened}`;
      clickWeights.set(key, (clickWeights.get(key) ?? 0) + clickWeight(position) * lift(at));
    }
  }
  for (const [key, weight] of clickWeights) {
    const [norm, id] = key.split('\t') as [string, string];
    await put('query_clicks', [norm, 'article', id, weight, day(now)]);
  }
  for (let i = 0; i < 4000; i++) {
    const p = rng.pick(pages);
    await put('agent_events', [
      iso(now - (4000 - i) * 300_000),
      `agt_${String(1 + (i % 8)).padStart(2, '0')}`,
      'wrote',
      'article',
      p.id,
      p.title,
      p.required,
      p.level,
      json([
        ['evidence', 6],
        ['revision', 2],
      ]),
    ]);
  }
  for (let i = 0; i < 3000; i++)
    await put('sessions', [hex(rng, 64), rng.pick(users), iso(now - rng.int(10 * DAY)), iso(now + 4 * DAY)]);
  for (let i = 0; i < Math.min(3000, pages.length); i++)
    await put('pins', [
      rng.id('pin'),
      rng.pick(pages).topic,
      rng.chance(0.8) ? 'note' : 'instruction',
      sentence(rng, []),
      `user:${rng.pick(users)}`,
      iso(now - rng.int(400 * DAY)),
    ]);
  const terms = new Map<string, string>();
  while (terms.size < 2000) {
    const q = `${compound(rng)} ${rng.pick(TERMS)}`;
    terms.set(normName(q), q);
  }
  for (const [norm, q] of terms)
    await put('demand_terms', [
      norm,
      q,
      rng.between(3, 60),
      rng.pick(['created', 'attached', 'thin', 'exists']),
      iso(now - rng.int(300 * DAY)),
    ]);
  // The two sessions the measurements use; their tokens are the logins.
  const { createHash } = await import('node:crypto');
  for (const [login, user] of [
    ['bench-admin', admin],
    ['bench-partial', partial],
  ] as const) {
    await put('sessions', [createHash('sha256').update(login).digest('hex'), user, iso(now), iso(now + 30 * DAY)]);
  }

  for (const table of Object.keys(copiers) as Table[]) {
    await copiers[table].end();
    counts[table] = copiers[table].rows;
  }
  await index.end();
  counts.indexed = index.docs;
  counts.passages = passages;
  return counts;
}
