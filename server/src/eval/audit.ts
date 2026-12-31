/**
 * The page audit: what is wrong with the published pages, found without asking a model.
 *
 * A wiki of ten thousand documents cannot be read through to see whether it is written well.
 * Every check here is something a reader would trip over and a program can see: a lead that
 * repeats the body, a statement with no source, a citation to a passage the page was not
 * written from, a table that will not render, the same page twice. `cli audit` runs them over
 * the published pages and prints how many pages each one finds, so that a change to a prompt
 * or to the pipeline can be judged by what it did to the whole wiki and not to three pages.
 *
 * Reading only: the audit changes nothing, and it looks at every page whoever may read it,
 * which is why it is a command for the operator of the server and not a page of the console.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { isRuleRow, isTableRow, rowCells } from '../compile/amend.ts';
import { withoutDetail } from '../compile/detail.ts';
import { type HumanMeta, lineKey } from '../compile/human.ts';
import {
  citationAsWord,
  citedIds,
  extractLinks,
  MARK,
  markIds,
  REPEAT_MIN_CHARS,
  sections,
  units,
} from '../compile/markup.ts';
import { sentenceCount, shapeOf } from '../compile/shape.ts';
import { leadRepeatsBody } from '../compile/write/lead.ts';
import { exempt } from '../compile/write/lines.ts';
import { isQuoteHeading, PACKS } from '../content/index.ts';
import { sql } from '../db.ts';
import { isFigureText } from '../segment/segmenter.ts';
import { aside } from '../util/code.ts';
import { normName } from '../util/text.ts';
import { formatQueueAudit, runQueueAudit } from './audit-queue.ts';

/** Every check, with what a finding means. The order is the order of the report. */
export const CHECKS = {
  'lead.missing': 'the page has no lead',
  'lead.long': 'the lead runs past the few sentences it is asked to be',
  'lead.repeats': 'a sentence of the lead stands word for word in the body',
  'lead.uncited': 'the lead names no source',
  'line.uncited': 'a statement names no source',
  'line.dropped': 'statements were taken out when the page was written, for naming no source or a figure no source has',
  'check.skipped': 'the page was published without the verifier having read it',
  'line.repeated': 'the same statement stands twice in the page',
  'cite.as_word':
    'a citation stands where a word of the sentence should be ("[3] says …"): without the mark the sentence has no subject',
  'cite.outside': 'a citation points at a passage the page was not written from',
  'cite.gone': 'a citation points at a passage that no longer exists',
  'section.empty': 'a heading with nothing under it',
  'section.thin': 'a heading over a single sentence',
  'alias.taken': 'another name of the page is the title of another page its readers can open',
  'heading.jump': 'heading levels skip, or the body holds a top-level heading',
  'heading.repeated': 'two sections of the page have the same heading',
  'table.broken': 'a table that will not render as one',
  'page.long': 'the page is longer than one sitting',
  'page.empty': 'the page states nothing',
  'link.pending': 'a link to a page that does not exist (it turns live if the page is written)',
  'link.self': 'a link that only leads back to the page it is on',
  'embed.inline': 'a source is embedded inside a sentence instead of on a line of its own',
  'figure.unshown': 'the text points at a picture the page does not show',
  'table.unshown': 'the text points at a numbered table and the page shows none',
  'mark.orphan': 'an amendment mark with no record of what was amended',
  'markup.raw': 'markup meant for the model is left in the page',
  'title.shared': 'another page has the same title',
  'page.duplicate': 'another page says the same thing word for word',
  'page.near': 'another page says nearly the same thing',
} as const;
export type Check = keyof typeof CHECKS;

export interface Finding {
  check: Check;
  /** The line, heading or other page the finding is about, for a person looking into it. */
  detail: string;
}

/** A published page as the audit reads it. */
export interface AuditPage {
  id: string;
  topicId: string;
  /** The kind of topic: section, doc, concept, changes. */
  kind: string;
  title: string;
  summary: string;
  body: string;
  /** The passages the page was written from. */
  evidence: string[];
  /** Ids of the amendments recorded with the page. */
  amendments: string[];
  /** What people wrote into the page: their lines need no citation. */
  human?: HumanMeta | undefined;
  /** What the pipeline recorded when it wrote the page. */
  stats?: { dropped_uncited?: number; dropped_numbers?: number; verify?: { failed?: boolean } } | undefined;
}

/** What the audit knows beyond the page itself. */
export interface AuditWorld {
  /** What a passage is, or undefined when it does not exist. */
  segment: (id: string) => 'text' | 'figure' | undefined;
  /** The published pages that answer to a name. */
  pagesNamed: (nameNorm: string) => string[];
}

/**
 * A lead is asked to be two or three sentences (the writer's instructions). One more is let
 * through: a count of sentence ends is not exact, and four sentences still read as a lead.
 */
export const LEAD_MAX_SENTENCES = 4;
/**
 * About five screens of text. The 99th percentile of section pages in the corpus this was
 * tuned on was 10,600 characters; a page past this is several topics the outline did not split.
 */
export const PAGE_MAX_CHARS = 12_000;
/** Characters to a shingle, shingles kept per page, and how alike two pages are called near-duplicates. */
const SHINGLE_CHARS = 8;
const SKETCH_SIZE = 64;
export const NEAR_DUPLICATE = 0.7;
/** How many of a sketch's smallest hashes two pages must share one of to be compared at all. */
const SKETCH_BAND = 8;

const CITE = /\[@[a-z0-9_]+\]/g;
const EMBED = /\{\{원문:([a-z0-9_]+)\}\}/g;
const LIST_MARKER = /^\s*(?:[-*+]|\d{1,2}[.)])\s+/;
/** What the model is shown and must not leave behind: local source numbers, its answer's tags, a code fence. */
const RAW: Array<[RegExp, string]> = [
  [/\[@?S\d+\]/, 'a local source number'],
  [
    new RegExp(
      `\\{\\{(?:${Object.values(PACKS)
        .map((p) => p.words.embed)
        .join('|')})\\s*[:：]\\s*S?\\d+\\s*\\}\\}`,
      'i',
    ),
    'a local source embed',
  ],
  [/<\/?(?:title|summary|body|aliases|questions|categories)>/i, 'a tag of the model’s answer'],
  // One with its end shows code (util/code.ts); one without shows the rest of the page as code.
  [/^\s*(?:```|~~~)/m, 'a code fence left open'],
];

/** The words of a line: no citations, marks, list marker, emphasis or spacing. */
const wordsOf = (line: string): string =>
  line.replace(MARK, '').replace(CITE, '').replace(LIST_MARKER, '').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();

/** How many sentences a text holds: the writing step's own count (compile/shape.ts), so that both judge alike. */
export { sentenceCount };

const isTableLine = (line: string) => line.trim().startsWith('|');

/** The tables of a body that a renderer would not show as tables, each with what is wrong. */
function brokenTables(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    if (!isTableLine(lines[i]!)) {
      i++;
      continue;
    }
    const run: string[] = [];
    while (i < lines.length && isTableLine(lines[i]!)) run.push(lines[i++]!);
    const rows = run.map((l) => rowCells(l));
    const head = run[0]!.trim().slice(0, 60);
    if (run.length < 2 || !isRuleRow(rows[1] ?? null)) out.push(`no rule under the header: ${head}`);
    else if (run.length === 2) out.push(`a header and no rows: ${head}`);
    else if (run.some((l) => !isTableRow(l))) out.push(`a row is not closed: ${head}`);
    else if (rows.some((r) => r?.length !== rows[0]!.length)) out.push(`rows of different widths: ${head}`);
  }
  return out;
}

/** Headings that skip a level, or sit at the level of the page title. */
function headingJumps(lines: string[]): string[] {
  const out: string[] = [];
  let level = 1;
  for (const l of lines) {
    const m = /^(#{1,6})\s+(.*)$/.exec(l);
    if (!m) continue;
    const now = m[1]!.length;
    if (now === 1 || now > level + 1) out.push(`${m[1]} ${m[2]!.trim()}`);
    level = now;
  }
  return out;
}

/** Statements that stand twice: the same words on two lines, or a table cell said again in prose. */
function repeats(body: string): string[] {
  const prose: string[] = [];
  const cells: string[] = [];
  for (const u of units(body)) {
    if (isTableLine(u.text)) cells.push(...(rowCells(u.text) ?? []).map(wordsOf));
    else prose.push(wordsOf(u.text));
  }
  const out = new Set<string>();
  const seen = new Set<string>();
  for (const s of [...prose, ...cells]) {
    if (s.length < REPEAT_MIN_CHARS) continue;
    if (seen.has(s)) out.add(s);
    seen.add(s);
  }
  for (const c of cells) if (c.length >= REPEAT_MIN_CHARS && prose.some((p) => p !== c && p.includes(c))) out.add(c);
  return [...out];
}

/** Everything the checks find on one page, looking at that page alone. */
export function auditPage(p: AuditPage, world: AuditWorld): Finding[] {
  const found: Finding[] = [];
  const add = (check: Check, detail = '') => found.push({ check, detail: detail.slice(0, 160) });
  const lines = p.body.split('\n');
  const quoteAt = lines.findIndex(isQuoteHeading);
  // The sources quoted under a page are put there by the pipeline, not written: they are not judged as
  // writing. Nor are the lines leading to the detail (compile/detail.ts); their links are checked below.
  const written = withoutDetail((quoteAt < 0 ? lines : lines.slice(0, quoteAt)).join('\n'));
  const human = new Set((p.human?.lines ?? []).map((l) => l.h));

  if (!wordsOf(p.summary)) add('lead.missing');
  else {
    const n = sentenceCount(p.summary);
    if (n > LEAD_MAX_SENTENCES) add('lead.long', `${n} sentences`);
    if (leadRepeatsBody(p.summary, written)) add('lead.repeats', wordsOf(p.summary));
    if (!p.human?.summary && citedIds(p.summary).length === 0) add('lead.uncited', wordsOf(p.summary));
  }

  const all = units(written);
  const writtenLines = written.split('\n');
  for (const u of all) {
    if (u.cites.length > 0 || human.has(lineKey(u.text))) continue;
    // What the writing step lets stand without one: a table header, a lead-in, a label, a pointer to another page.
    if (exempt(u.text, writtenLines[u.line + 1])) continue;
    add('line.uncited', wordsOf(u.text));
  }
  const dropped = (p.stats?.dropped_uncited ?? 0) + (p.stats?.dropped_numbers ?? 0);
  if (dropped > 0) add('line.dropped', `${dropped} lines`);
  if (p.stats?.verify?.failed) add('check.skipped');
  for (const r of repeats(written)) add('line.repeated', r);
  for (const line of [p.summary, ...writtenLines])
    if (!human.has(lineKey(line)) && citationAsWord(line)) add('cite.as_word', wordsOf(line));

  const evidence = new Set(p.evidence);
  const embedded = new Set([...p.body.matchAll(EMBED)].map((m) => m[1]!));
  for (const id of citedIds(`${p.summary}\n${p.body}`)) {
    const kind = world.segment(id);
    if (!kind) add('cite.gone', id);
    else if (!evidence.has(id)) add('cite.outside', id);
    else if (kind === 'figure' && !embedded.has(id)) add('figure.unshown', `cited and not shown: ${id}`);
  }

  const headings = new Map<string, number>();
  for (const s of sections(written)) {
    if (!s.heading) continue;
    headings.set(s.heading, (headings.get(s.heading) ?? 0) + 1);
    const said = units(s.text);
    const shows = EMBED.test(s.text);
    EMBED.lastIndex = 0;
    if (said.length === 0 && !shows) add('section.empty', s.heading);
  }
  // A heading over a single sentence: what the writing step folds away (compile/shape.ts), judged the same way.
  for (const h of shapeOf(written).thinHeadings) add('section.thin', h);
  for (const [heading, n] of headings) if (n > 1) add('heading.repeated', heading);
  for (const h of headingJumps(writtenLines)) add('heading.jump', h);
  for (const t of brokenTables(lines)) add('table.broken', t);

  if (p.body.length > PAGE_MAX_CHARS) add('page.long', `${p.body.length} characters`);
  if (all.length === 0 && embedded.size === 0) add('page.empty');

  for (const l of new Map(extractLinks(`${p.summary}\n${p.body}`).map((x) => [normName(x.target), x])).values()) {
    const pages = world.pagesNamed(normName(l.target));
    if (pages.length === 0) add('link.pending', l.target);
    else if (pages.every((id) => id === p.id)) add('link.self', l.target);
  }
  for (const line of writtenLines) {
    if (EMBED.test(line) && wordsOf(line.replace(EMBED, '')) !== '') add('embed.inline', wordsOf(line));
    EMBED.lastIndex = 0;
  }

  const text = wordsOf(written.replace(EMBED, ''));
  const showsFigure = [...embedded].some((id) => world.segment(id) === 'figure');
  const showsTable = writtenLines.some(isTableLine) || embedded.size > 0;
  for (const pack of Object.values(PACKS)) {
    const figure = showsFigure ? null : pack.words.refs.figure.exec(text);
    if (figure) add('figure.unshown', `mentioned and not shown: ${figure[0].trim()}`);
    const table = showsTable ? null : pack.words.refs.table.exec(text);
    if (table) add('table.unshown', table[0].trim());
  }

  const recorded = new Set(p.amendments);
  for (const id of markIds(p.body)) if (!recorded.has(id)) add('mark.orphan', id);
  const said = aside(`${p.summary}\n${written}`, 'blocks').text;
  for (const [pattern, what] of RAW) if (pattern.test(said)) add('markup.raw', what);
  return found;
}

/** FNV-1a over a string: fast, and even enough to pick the smallest hashes of a page by. */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** The words of a whole page, for comparing it with others: no markup, no spacing. */
const essence = (p: Pick<AuditPage, 'body'>): string => {
  const lines = p.body.split('\n');
  const quoteAt = lines.findIndex(isQuoteHeading);
  return wordsOf((quoteAt < 0 ? lines : lines.slice(0, quoteAt)).filter((l) => !/^#{1,6}\s/.test(l)).join(' ')).replace(
    /[\s|]+/g,
    '',
  );
};

/** The smallest hashes of a page's shingles, ascending: two pages alike in words are alike in these. */
export function sketch(text: string): number[] {
  const hashes = new Set<number>();
  for (let i = 0; i + SHINGLE_CHARS <= text.length; i++) hashes.add(hash32(text.slice(i, i + SHINGLE_CHARS)));
  return [...hashes].sort((a, b) => a - b).slice(0, SKETCH_SIZE);
}

/** How much of two pages' shingles they share (Jaccard), estimated from their sketches. */
export function resemblance(a: number[], b: number[]): number {
  const both = new Set(b);
  const union = [...new Set([...a, ...b])].sort((x, y) => x - y).slice(0, SKETCH_SIZE);
  if (union.length === 0) return 0;
  const inA = new Set(a);
  return union.filter((h) => inA.has(h) && both.has(h)).length / union.length;
}

export interface PageFindings {
  id: string;
  title: string;
  kind: string;
  findings: Finding[];
  /** Headings with something under them, and how many of those stand over a single sentence. */
  sections?: number;
  thin?: number;
}

/**
 * What only shows when pages are held against each other: a title two topics share, a page
 * that is another page again. Variants of one topic are the same page for different readers
 * and are not compared.
 */
export function auditAcross(
  pages: Array<Pick<AuditPage, 'id' | 'topicId' | 'title' | 'body'>>,
): Map<string, Finding[]> {
  const out = new Map<string, Finding[]>();
  const add = (id: string, check: Check, detail: string) =>
    out.set(id, [...(out.get(id) ?? []), { check, detail: detail.slice(0, 160) }]);
  const pair = (a: number, b: number, check: Check) => {
    add(pages[a]!.id, check, pages[b]!.title);
    add(pages[b]!.id, check, pages[a]!.title);
  };

  const byTitle = new Map<string, number[]>();
  for (const [i, p] of pages.entries()) {
    const title = normName(p.title);
    byTitle.set(title, [...(byTitle.get(title) ?? []), i]);
  }
  for (const same of byTitle.values()) {
    for (const [k, a] of same.entries())
      for (const b of same.slice(k + 1)) if (pages[a]!.topicId !== pages[b]!.topicId) pair(a, b, 'title.shared');
  }

  const texts = pages.map(essence);
  const sketches = texts.map((t) => (t.length >= SHINGLE_CHARS * 4 ? sketch(t) : []));
  const buckets = new Map<number, number[]>();
  sketches.forEach((s, i) => {
    for (const h of s.slice(0, SKETCH_BAND)) buckets.set(h, [...(buckets.get(h) ?? []), i]);
  });
  const compared = new Set<string>();
  for (const bucket of buckets.values()) {
    for (const [k, a] of bucket.entries()) {
      for (const b of bucket.slice(k + 1)) {
        if (pages[a]!.topicId === pages[b]!.topicId || compared.has(`${a}:${b}`)) continue;
        compared.add(`${a}:${b}`);
        if (texts[a] === texts[b]) pair(a, b, 'page.duplicate');
        else if (resemblance(sketches[a]!, sketches[b]!) >= NEAR_DUPLICATE) pair(a, b, 'page.near');
      }
    }
  }
  return out;
}

export interface AuditReport {
  generated_at: string;
  pages: number;
  by_kind: Record<string, number>;
  /** Per check: how many pages have it, and how many findings in all. */
  checks: Record<Check, { pages: number; findings: number; by_kind: Record<string, number> }>;
  /** Pages with nothing found. */
  clean: number;
  examples: Record<Check, Array<{ id: string; title: string; detail: string }>>;
  /** Headings over a single sentence as a share of all headings with something under them, against the most the wiki should have. */
  sections: { total: number; thin: number; share: number; limit: number };
}

/**
 * The share of headings over a single sentence above which the wiki reads like a statute retyped
 * under titles. The writing step folds such headings away on every page it writes, so what is
 * left is pages written before it did, and pages people edited.
 */
export const THIN_SHARE_LIMIT = 0.05;

/** Count what was found, with a few pages to look at under each check. */
export function summarize(all: PageFindings[], examples: number): AuditReport {
  const fresh = <T>(make: () => T) =>
    Object.fromEntries(Object.keys(CHECKS).map((c) => [c, make()])) as Record<Check, T>;
  const report: AuditReport = {
    generated_at: new Date().toISOString(),
    pages: all.length,
    by_kind: {},
    checks: fresh(() => ({ pages: 0, findings: 0, by_kind: {} })),
    clean: 0,
    examples: fresh(() => []),
    sections: { total: 0, thin: 0, share: 0, limit: THIN_SHARE_LIMIT },
  };
  for (const p of all) {
    report.sections.total += p.sections ?? 0;
    report.sections.thin += p.thin ?? 0;
    report.by_kind[p.kind] = (report.by_kind[p.kind] ?? 0) + 1;
    if (p.findings.length === 0) report.clean++;
    const seen = new Set<Check>();
    for (const f of p.findings) {
      const c = report.checks[f.check];
      c.findings++;
      if (seen.has(f.check)) continue;
      seen.add(f.check);
      c.pages++;
      c.by_kind[p.kind] = (c.by_kind[p.kind] ?? 0) + 1;
      if (report.examples[f.check].length < examples)
        report.examples[f.check].push({ id: p.id, title: p.title, detail: f.detail });
    }
  }
  report.sections.share = report.sections.total ? report.sections.thin / report.sections.total : 0;
  return report;
}

export function formatAudit(r: AuditReport, base?: AuditReport): string {
  const kinds = Object.entries(r.by_kind).sort((a, b) => b[1] - a[1]);
  const out = [
    `${r.pages} pages audited (${kinds.map(([k, n]) => `${n} ${k}`).join(', ')}); ${r.clean} with nothing found`,
  ];
  if (r.sections) {
    const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
    const over = r.sections.share > r.sections.limit;
    out.push(
      `headings over a single sentence: ${r.sections.thin} of ${r.sections.total} (${pct(r.sections.share)}; at most ${pct(r.sections.limit)})${over ? '  OVER' : ''}`,
    );
  }
  out.push('');
  const width = Math.max(...Object.keys(CHECKS).map((c) => c.length));
  out.push(
    `${'check'.padEnd(width)}  ${'pages'.padStart(6)}  ${'found'.padStart(6)}${base ? `  ${'was'.padStart(6)}` : ''}  meaning`,
  );
  for (const [check, meaning] of Object.entries(CHECKS) as Array<[Check, string]>) {
    const c = r.checks[check];
    const was = base ? `  ${String(base.checks[check]?.pages ?? '–').padStart(6)}` : '';
    out.push(
      `${check.padEnd(width)}  ${String(c.pages).padStart(6)}  ${String(c.findings).padStart(6)}${was}  ${meaning}`,
    );
  }
  const shown = (Object.keys(CHECKS) as Check[]).filter((c) => r.examples[c].length > 0);
  if (shown.length) out.push('', 'examples');
  for (const check of shown) {
    out.push(`  ${check}`);
    for (const e of r.examples[check]) out.push(`    ${e.id}  ${e.title}${e.detail ? `  —  ${e.detail}` : ''}`);
  }
  return out.join('\n');
}

/** How many pages are read from the database at a time: a page and its meta are a few kilobytes. */
const BATCH = 500;

/** Audit every published page of the wiki. */
export async function runAudit(examples = 3): Promise<{ report: AuditReport; pages: PageFindings[] }> {
  interface Row {
    id: string;
    topic_id: string;
    kind: string;
    title: string;
    summary: string;
    body: string;
    evidence_segment_ids: string[];
    meta: { amendments?: Array<{ id: string }>; human?: HumanMeta };
    stats: AuditPage['stats'];
  }
  const pages: PageFindings[] = [];
  const across: Array<Pick<AuditPage, 'id' | 'topicId' | 'title' | 'body'>> = [];
  let after = '';
  for (;;) {
    const rows = await sql<Row[]>`
      select a.id, a.topic_id, t.kind, r.title, r.summary, r.body, r.evidence_segment_ids, r.meta, r.stats
      from articles a join topics t on t.id = a.topic_id join revisions r on r.id = a.current_revision_id
      where a.status = 'published' and a.id > ${after} order by a.id limit ${BATCH}`;
    if (rows.length === 0) break;
    after = rows[rows.length - 1]!.id;
    const cited = [...new Set(rows.flatMap((r) => citedIds(`${r.summary}\n${r.body}`)))];
    const segments = new Map(
      (
        await sql<
          { id: string; head: string }[]
        >`select id, left(text, 16) as head from segments where id = any(${cited})`
      ).map((s) => [s.id, isFigureText(s.head) ? ('figure' as const) : ('text' as const)]),
    );
    const names = [
      ...new Set(rows.flatMap((r) => extractLinks(`${r.summary}\n${r.body}`).map((l) => normName(l.target)))),
    ];
    const named = new Map<string, string[]>();
    for (const n of await sql<{ norm: string; id: string }[]>`
      select distinct an.norm, a.id from article_names an join articles a on a.id = an.article_id
      where an.norm = any(${names}) and a.status = 'published' and a.current_revision_id is not null`) {
      named.set(n.norm, [...(named.get(n.norm) ?? []), n.id]);
    }
    const world: AuditWorld = { segment: (id) => segments.get(id), pagesNamed: (norm) => named.get(norm) ?? [] };
    // Names a page answers to as another name (not the concept names a section page carries by design)
    // that are the title of another live page every reader of this one can open.
    const taken = new Map<string, string[]>();
    for (const t of await sql<{ id: string; name: string; other: string }[]>`
      select a.id, an.name, min(o.id) as other from articles a
      join article_names an on an.article_id = a.id and an.kind = 'alias'
      join articles o on o.title_norm = an.norm and o.topic_id <> a.topic_id and o.status = 'published' and o.current_revision_id is not null
        and o.required_audiences <@ a.required_audiences and o.level <= a.level
      where a.id = any(${rows.map((r) => r.id)}) group by a.id, an.name`) {
      taken.set(t.id, [...(taken.get(t.id) ?? []), `${t.name} (${t.other})`]);
    }
    for (const r of rows) {
      const page: AuditPage = {
        id: r.id,
        topicId: r.topic_id,
        kind: r.kind,
        title: r.title,
        summary: r.summary,
        body: r.body,
        evidence: r.evidence_segment_ids,
        amendments: (r.meta.amendments ?? []).map((a) => a.id),
        human: r.meta.human,
        stats: r.stats,
      };
      const findings = auditPage(page, world);
      for (const t of taken.get(r.id) ?? []) findings.push({ check: 'alias.taken', detail: t });
      const lines = r.body.split('\n');
      const quoteAt = lines.findIndex(isQuoteHeading);
      const shape = shapeOf((quoteAt < 0 ? lines : lines.slice(0, quoteAt)).join('\n'));
      pages.push({ id: r.id, title: r.title, kind: r.kind, findings, sections: shape.sections, thin: shape.thin });
      across.push({ id: r.id, topicId: r.topic_id, title: r.title, body: r.body });
    }
  }
  const between = auditAcross(across);
  for (const p of pages) p.findings.push(...(between.get(p.id) ?? []));
  return { report: summarize(pages, examples), pages };
}

/** The command line: `cli audit [--examples n] [--out file] [--pages file] [--baseline file]`. Returns the exit code. */
export async function auditCommand(args: string[]): Promise<number> {
  const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const examples = Number(value('--examples') ?? 3);
  if (!Number.isInteger(examples) || examples < 0) throw new Error('--examples needs a whole number');
  const { report, pages } = await runAudit(examples);
  const baseline = value('--baseline');
  const base = baseline ? (JSON.parse(await readFile(baseline, 'utf8')) as AuditReport) : undefined;
  console.log(formatAudit(report, base));
  // What the scheduler promises: nothing starves, and pages across documents are not rewritten without end.
  const queue = await runQueueAudit(examples);
  console.log(formatQueueAudit(queue));
  const out = value('--out');
  if (out) await writeFile(out, `${JSON.stringify({ ...report, queue }, null, 2)}\n`);
  // Every finding of every page, for looking into one check in full.
  const full = value('--pages');
  if (full)
    await writeFile(
      full,
      `${pages
        .filter((p) => p.findings.length)
        .map((p) => JSON.stringify(p))
        .join('\n')}\n`,
    );
  if (!base) return 0;
  const worse: string[] = (Object.keys(CHECKS) as Check[]).filter(
    (c) => report.checks[c].pages > (base.checks[c]?.pages ?? 0),
  );
  if (base.sections && report.sections.share > Math.max(base.sections.share, report.sections.limit))
    worse.push('thin-section share');
  if (worse.length === 0) {
    console.log(`\nno check finds more pages than in ${baseline}`);
    return 0;
  }
  console.log(`\nmore pages than in ${baseline}: ${worse.join(', ')}`);
  return 1;
}
