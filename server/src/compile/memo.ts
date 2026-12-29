/**
 * Reading a document whole before any page of it is written.
 *
 * A page about one subject of a document is written from the passages the planner gave that
 * subject. In a long document those passages lean on others: the terms are defined at the front,
 * an exception to a rule stands twenty clauses later, the figures a report's first page states
 * are in a table near the end, a slide says "see the annex". Cut into pieces, none of that is
 * visible from any one piece. So before the pages are written a model reads the whole version
 * once and writes a memo, every item of which names the segments it rests on:
 *
 *   about     what the document is, what it is for, who made it and when (where it says so)
 *   scope     whom or what it applies to or covers, and what it leaves out
 *   terms     the terms it defines, each with the segment that defines it
 *   parts     how it is laid out: runs of segments and what each run does
 *   findings  its main rules, decisions, conclusions or messages
 *   figures   its key figures and tables, and what they show
 *   dates     when it was made, issued, in force, amended; the date its data are as of
 *   depends   for a segment that cannot be understood alone, the segments it relies on
 *
 * What the memo is used for is in context.ts. It is never cited: the pages still rest on segments.
 *
 * A document longer than one window is read window by window, in order. Each window is shown
 * the outline of the whole document (every segment's number, name and first words) and the terms
 * the windows before it found defined, so that a passage late in the document can be tied to a
 * definition at the front or to a table at the back. The windows are then put together by code.
 *
 * A new version of a document reads again only the windows whose segments changed: each window
 * of the earlier version is kept with what it yielded, the new version's segments are put back
 * into the windows their predecessors were in, and a window whose segments are exactly the ones
 * it had is not read again.
 */
import { z } from 'zod';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson, TruncatedError } from '../llm/client.ts';
import { figureForReader } from '../segment/segmenter.ts';
import { errorMessage, log } from '../util/log.ts';
import { estimateTokens, normName } from '../util/text.ts';
import { ASIDE_VERSION, confirmAside, listsWorks, unlessMost } from './aside.ts';
import { asideSegments } from './page-rule.ts';
import { markCoverageStale } from './stale.ts';

/** The instructions a memo is read under. A memo read under other instructions is read again whole. */
export const MEMO_VERSION = '2026-12-08.2';

export type DependencyKind = 'definition' | 'exception' | 'condition' | 'reference' | 'support';
export const DEPENDENCY_KINDS: readonly DependencyKind[] = [
  'definition',
  'exception',
  'condition',
  'reference',
  'support',
];

export interface MemoItem {
  text: string;
  segments: string[];
}

export interface Dependency {
  /** The segment that cannot be understood alone. */
  segment: string;
  /** The segment it relies on. */
  on: string;
  kind: DependencyKind;
  note: string;
}

export interface Memo {
  about: MemoItem[];
  scope: MemoItem[];
  terms: Array<{ term: string; segment: string }>;
  parts: Array<{ segments: string[]; role: string }>;
  findings: MemoItem[];
  figures: MemoItem[];
  dates: MemoItem[];
  depends: Dependency[];
  /**
   * Passages about the document rather than its subject: a cover, contents, notices and
   * disclaimers, authors and contacts, copyright, the record of the document's own enactments.
   * They never make a page of their own (plan.ts), and an overview reads them last.
   */
  aside: MemoItem[];
}

export const emptyMemo = (): Memo => ({
  about: [],
  scope: [],
  terms: [],
  parts: [],
  findings: [],
  figures: [],
  dates: [],
  depends: [],
  aside: [],
});

/** The passages the memo says something of: what the document is, covers, finds or shows, its dates, its terms, and either side of a reliance. Not the layout, which names every part. */
export function namedByMemo(memo: Memo | undefined): Set<string> {
  if (!memo) return new Set();
  const items = [...memo.about, ...memo.scope, ...memo.findings, ...memo.figures, ...memo.dates].flatMap(
    (i) => i.segments,
  );
  return new Set([...items, ...memo.terms.map((t) => t.segment), ...memo.depends.flatMap((d) => [d.segment, d.on])]);
}

/** A memo without what was noted from these passages alone. */
export function memoWithout(memo: Memo, segmentIds: ReadonlySet<string>): Memo {
  const others = <T extends { segments: string[] }>(items: T[]) =>
    items.filter((i) => !i.segments.length || i.segments.some((s) => !segmentIds.has(s)));
  return {
    ...memo,
    about: others(memo.about),
    scope: others(memo.scope),
    parts: others(memo.parts),
    findings: others(memo.findings),
    figures: others(memo.figures),
    dates: others(memo.dates),
  };
}

/** One segment of the version as the memo reads it. */
export interface MemoSegment {
  id: string;
  ordinal: number;
  kind: string;
  label: string;
  text: string;
  tokens: number;
  /** The segment of the earlier version this one replaces, if any. */
  prev: string | null;
}

/** A window as it was read: its segments in order, and what it yielded. */
export interface MemoWindow {
  segments: string[];
  memo: Memo;
}

/**
 * Of the model's input, the share a window of passages may take, and the most the outline of the
 * whole document may take. The rest is the instructions and the terms found so far. A window is
 * a little smaller than the planner's (plan.ts), which does not carry the outline.
 */
const WINDOW_SHARE = 0.5;
const OUTLINE_SHARE = 0.2;
/** A segment's text shown in a window is cut here, as the planner cuts it. */
const SHOWN_CHARS = 6000;
/** How far into a segment its line in the outline reads, tried longest first until the outline fits. */
const OUTLINE_HEADS = [160, 90, 40, 0];
/** The longest reply a window may need. */
const REPLY_TOKENS = 8000;

// ───────────────────────── the outline and the windows ─────────────────────────

/** The number a segment is shown under: the same as the planner's, so the two can be read side by side. */
export const numberOf = (s: Pick<MemoSegment, 'ordinal'>): number => s.ordinal + 1;

/** The first words of a segment, without its name repeated and without line breaks. */
function headOf(s: MemoSegment, chars: number): string {
  if (chars === 0) return '';
  let text = figureForReader(s.text).replace(/\s+/g, ' ').trim();
  if (text.startsWith(s.label)) text = text.slice(s.label.length).trim();
  return text.length > chars ? `${text.slice(0, chars)}…` : text;
}

/** Every segment by number, name and first words, as short as it must be to fit `budget` tokens. */
export function outlineOf(segs: MemoSegment[], budget: number): string {
  let out = '';
  for (const chars of OUTLINE_HEADS) {
    out = segs.map((s) => prompts.memo.outlineLine(numberOf(s), s.label, headOf(s, chars))).join('\n');
    if (estimateTokens(out) <= budget) break;
  }
  return out;
}

/** Consecutive segments into windows of at most `budget` tokens (a segment larger than that is a window of its own). */
export function cutWindows(segs: MemoSegment[], budget: number): MemoSegment[][] {
  const out: MemoSegment[][] = [];
  let cur: MemoSegment[] = [];
  let tokens = 0;
  for (const s of segs) {
    if (cur.length && tokens + s.tokens > budget) {
      out.push(cur);
      cur = [];
      tokens = 0;
    }
    cur.push(s);
    tokens += s.tokens;
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * The windows of a new version, laid where the windows of the earlier one were: each segment goes
 * to the window its predecessor was in, a new segment to the window of the segment before it. A
 * run that grew past the budget is cut again. `reuse` is, for each window, the earlier window with
 * exactly the same segments, if there is one: that window need not be read again.
 */
export function windowsAfter(
  segs: MemoSegment[],
  earlier: MemoWindow[],
  budget: number,
): Array<{ segs: MemoSegment[]; reuse?: MemoWindow }> {
  const windowOf = new Map<string, number>();
  for (const [i, w] of earlier.entries()) for (const id of w.segments) windowOf.set(id, i);
  const runs: Array<{ at: number; segs: MemoSegment[] }> = [];
  let at = -1;
  for (const s of segs) {
    const was = windowOf.get(s.id) ?? (s.prev ? windowOf.get(s.prev) : undefined);
    const here = was ?? Math.max(at, 0);
    if (runs.length === 0 || here !== at) runs.push({ at: here, segs: [] });
    runs[runs.length - 1]!.segs.push(s);
    at = here;
  }
  const out: Array<{ segs: MemoSegment[]; reuse?: MemoWindow }> = [];
  for (const run of runs) {
    const old = earlier[run.at];
    const same = !!old && old.segments.length === run.segs.length && run.segs.every((s, i) => s.id === old.segments[i]);
    if (same) out.push({ segs: run.segs, reuse: old });
    else for (const part of cutWindows(run.segs, budget)) out.push({ segs: part });
  }
  return out;
}

// ───────────────────────── what one window yields ─────────────────────────

/** A segment number as a model writes it: 12, "12" or "S12". */
const SegmentNumber = z.preprocess(
  (x) => (typeof x === 'string' ? Number(x.replace(/\D/g, '')) : x),
  z.number().int().positive(),
);

/** A list the model may make too long, leave out or fill with malformed entries: the entries that parse, the first `max` of them. */
function listOf<T>(item: z.ZodType<T>, max: number) {
  return z
    .array(z.unknown())
    .catch([])
    .transform((xs) =>
      xs
        .flatMap((x) => {
          const r = item.safeParse(x);
          return r.success ? [r.data] : [];
        })
        .slice(0, max),
    );
}

const Numbers = listOf(SegmentNumber, 40);
const Item = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .transform((t) => t.slice(0, 400)),
  segments: Numbers,
});

export const WindowReply = z.object({
  about: listOf(Item, 8),
  scope: listOf(Item, 8),
  terms: listOf(z.object({ term: z.string().trim().min(1).max(80), segment: SegmentNumber }), 80),
  parts: listOf(
    z.object({
      segments: Numbers,
      role: z
        .string()
        .trim()
        .min(1)
        .transform((t) => t.slice(0, 300)),
    }),
    60,
  ),
  findings: listOf(Item, 16),
  figures: listOf(Item, 16),
  dates: listOf(Item, 8),
  depends: listOf(
    z.object({
      segment: SegmentNumber,
      on: Numbers,
      kind: z.string().catch('reference'),
      note: z
        .string()
        .catch('')
        .transform((t) => t.slice(0, 200)),
    }),
    400,
  ),
  aside: listOf(Item, 16),
});
export type WindowReply = z.infer<typeof WindowReply>;

/**
 * A window's reply as segment ids. A number that names no segment of the version is dropped,
 * and so is an item left with none. A dependency must touch the window (the segment, or what it
 * relies on, is one of the window's): about the rest the window has read nothing.
 */
export function fromReply(reply: WindowReply, idOf: (n: number) => string | undefined, inWindow: Set<string>): Memo {
  const ids = (ns: number[]) => [...new Set(ns.map(idOf).filter((x): x is string => !!x))];
  const items = (list: WindowReply['about']) =>
    list.flatMap((i) => {
      const segments = ids(i.segments);
      return segments.length ? [{ text: i.text, segments }] : [];
    });
  const depends: Dependency[] = [];
  for (const d of reply.depends) {
    const segment = idOf(d.segment);
    if (!segment) continue;
    const kind = (DEPENDENCY_KINDS as readonly string[]).includes(d.kind) ? (d.kind as DependencyKind) : 'reference';
    for (const on of ids(d.on).slice(0, 4)) {
      if (on === segment || !(inWindow.has(segment) || inWindow.has(on))) continue;
      depends.push({ segment, on, kind, note: d.note });
    }
  }
  return {
    about: items(reply.about),
    scope: items(reply.scope),
    terms: reply.terms.flatMap((t) => {
      const segment = idOf(t.segment);
      return segment ? [{ term: t.term, segment }] : [];
    }),
    parts: reply.parts.flatMap((p) => {
      const segments = ids(p.segments);
      return segments.length ? [{ segments, role: p.role }] : [];
    }),
    findings: items(reply.findings),
    figures: items(reply.figures),
    dates: items(reply.dates),
    depends,
    aside: items(reply.aside),
  };
}

/**
 * A window read for an earlier version, made to speak of this one: a segment that was replaced is
 * named by its successor, and what speaks only of segments that are gone is dropped.
 */
export function carryForward(memo: Memo, current: Set<string>, successor: Map<string, string>): Memo {
  const to = (id: string): string | undefined => (current.has(id) ? id : successor.get(id));
  const ids = (list: string[]) => [...new Set(list.map(to).filter((x): x is string => !!x))];
  const items = (list: MemoItem[]) =>
    list.flatMap((i) => (ids(i.segments).length ? [{ text: i.text, segments: ids(i.segments) }] : []));
  return {
    about: items(memo.about),
    scope: items(memo.scope),
    terms: memo.terms.flatMap((t) => (to(t.segment) ? [{ term: t.term, segment: to(t.segment)! }] : [])),
    parts: memo.parts.flatMap((p) => (ids(p.segments).length ? [{ segments: ids(p.segments), role: p.role }] : [])),
    findings: items(memo.findings),
    figures: items(memo.figures),
    dates: items(memo.dates),
    aside: items(memo.aside ?? []),
    depends: memo.depends.flatMap((d) => {
      const segment = to(d.segment);
      const on = to(d.on);
      return segment && on && segment !== on ? [{ ...d, segment, on }] : [];
    }),
  };
}

/**
 * The memo of the whole document, put together from its windows in reading order. Lists are
 * joined; a statement or a term said twice is kept once (the first time it was said), and a
 * dependency named twice is kept once with the first kind given.
 */
export function joinWindows(windows: Memo[]): Memo {
  const out = emptyMemo();
  const said = new Set<string>();
  /** True the first time a key is given. */
  const once = (key: string) => {
    if (said.has(key)) return false;
    said.add(key);
    return true;
  };
  for (const w of windows) {
    for (const field of ['about', 'scope', 'findings', 'figures', 'dates'] as const) {
      for (const i of w[field]) if (once(`${field}:${normName(i.text)}`)) out[field].push(i);
    }
    // What is aside is listed by passage: two windows may each name a notice of their own in the same words.
    out.aside.push(...(w.aside ?? []));
    for (const t of w.terms) if (once(`term:${normName(t.term)}`)) out.terms.push(t);
    out.parts.push(...w.parts);
    for (const d of w.depends) if (once(`dep:${d.segment}>${d.on}`)) out.depends.push(d);
  }
  return out;
}

// ───────────────────────── reading ─────────────────────────

/** A window shown in full: each segment by number and name, then its text. */
function renderWindow(segs: MemoSegment[]): string {
  return segs
    .map((s) => {
      const shown = figureForReader(s.text);
      const text =
        shown.length > SHOWN_CHARS ? `${shown.slice(0, SHOWN_CHARS)}\n${prompts.outline.cut(s.tokens)}` : shown;
      return `${prompts.outline.piece(numberOf(s), s.label, s.tokens)}\n${text}`;
    })
    .join('\n\n');
}

/**
 * Read one window. A reply cut at the token limit is a window that yields more than one reply
 * holds: it is read again as two halves, at most twice over.
 */
async function readWindow(
  title: string,
  part: number,
  parts: number,
  outline: string,
  terms: string,
  segs: MemoSegment[],
  idOf: (n: number) => string | undefined,
  taskId: string | undefined,
  depth = 0,
): Promise<Memo> {
  try {
    const reply = await chatJson(
      {
        purpose: 'compile.memo',
        taskId,
        system: prompts.memo.system,
        user: prompts.memo.user(title, part, parts, outline, terms, renderWindow(segs)),
        maxTokens: REPLY_TOKENS,
        temperature: 0.1,
      },
      WindowReply,
    );
    return fromReply(reply, idOf, new Set(segs.map((s) => s.id)));
  } catch (e) {
    if (!(e instanceof TruncatedError) || segs.length < 2 || depth >= 2) throw e;
    const half = Math.ceil(segs.length / 2);
    const a = await readWindow(title, part, parts, outline, terms, segs.slice(0, half), idOf, taskId, depth + 1);
    const b = await readWindow(title, part, parts, outline, terms, segs.slice(half), idOf, taskId, depth + 1);
    return joinWindows([a, b]);
  }
}

export interface StoredMemo {
  versionId: string;
  documentId: string;
  recipe: string;
  status: 'done' | 'failed';
  /**
   * With `aside` as far as it was confirmed (aside.ts): empty until then, since a passage taken for one is written on no
   * page. What an earlier check confirmed stands until this one has been made.
   */
  memo: Memo;
  windows: MemoWindow[];
  stats: Record<string, unknown>;
  /** What the reading marked as about the document itself, when that has not been confirmed yet. */
  unconfirmed?: MemoItem[];
}

/** Whether a memo's marks of what is about the document itself were confirmed, and under the current instructions. */
const asideChecked = (stats: Record<string, unknown> | null | undefined): 'now' | 'before' | undefined =>
  stats?.aside_checked === ASIDE_VERSION ? 'now' : stats?.aside_checked ? 'before' : undefined;

/** The memo kept for a version, if it was read (or tried) under the current instructions. */
export async function storedMemo(versionId: string): Promise<StoredMemo | undefined> {
  const [row] = await sql<
    {
      version_id: string;
      document_id: string;
      recipe: string;
      status: 'done' | 'failed';
      memo: Memo;
      windows: MemoWindow[];
      stats: Record<string, unknown>;
    }[]
  >`
    select version_id, document_id, recipe, status, memo, windows, stats from document_memos where version_id = ${versionId}`;
  if (!row || row.recipe !== MEMO_VERSION) return undefined;
  const memo = { ...emptyMemo(), ...row.memo };
  const base = {
    versionId: row.version_id,
    documentId: row.document_id,
    recipe: row.recipe,
    status: row.status,
    windows: row.windows,
    stats: row.stats,
  };
  const checked = asideChecked(row.stats);
  if (checked === 'now') return { ...base, memo };
  return { ...base, memo: checked ? memo : { ...memo, aside: [] }, unconfirmed: memo.aside };
}

/**
 * The passages of these documents' current editions that are about the document itself, as confirmed: by
 * document. A memo not confirmed yet says nothing here.
 */
export async function confirmedAside(documentIds: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (documentIds.length === 0) return out;
  const rows = await sql<{ document_id: string; id: string }[]>`
    select d.id as document_id, passage_now(jsonb_array_elements_text(x->'segments')) as id
    from documents d join document_memos m on m.version_id = d.current_version_id, jsonb_array_elements(coalesce(m.memo->'aside', '[]'::jsonb)) x
    where d.id = any(${documentIds}) and m.status = 'done' and m.recipe = ${MEMO_VERSION} and m.stats->>'aside_checked' is not null`;
  for (const r of rows) out.set(r.document_id, (out.get(r.document_id) ?? new Set()).add(r.id));
  return out;
}

/**
 * The marks of a memo, confirmed (aside.ts): only the passages every line of which is about the document itself
 * stay. `checked` is false when the check could not be made; nothing is confirmed then and it is owed again.
 */
async function confirmMarks(
  title: string,
  memo: Memo,
  segs: MemoSegment[],
  taskId?: string,
): Promise<{ aside: MemoItem[]; claimed: number; confirmed: number; checked: boolean }> {
  const byId = new Map(segs.map((s) => [s.id, s]));
  // The lists of works it cites are known by their form, whether the reading marked them or not.
  const works = segs.filter((s) => listsWorks(s.text)).map((s) => s.id);
  const claimed = [...new Set(memo.aside.flatMap((i) => i.segments))].filter(
    (id) => byId.has(id) && !works.includes(id),
  );
  if (claimed.length + works.length === 0) return { aside: [], claimed: 0, confirmed: 0, checked: true };
  const { confirmed: called, checked } = claimed.length
    ? await confirmAside(
        title,
        claimed.map((id) => ({ id, label: byId.get(id)!.label, text: byId.get(id)!.text })),
        taskId,
      )
    : { confirmed: new Set<string>(), checked: true };
  const confirmed = unlessMost(new Set([...called, ...works]), segs);
  const aside = memo.aside
    .map((i) => ({ ...i, segments: i.segments.filter((id) => confirmed.has(id)) }))
    .filter((i) => i.segments.length > 0);
  const marked = new Set(aside.flatMap((i) => i.segments));
  const unmarked = works.filter((id) => confirmed.has(id) && !marked.has(id));
  if (unmarked.length) aside.push({ text: prompts.aside.works, segments: unmarked });
  return { aside, claimed: claimed.length, confirmed: confirmed.size, checked };
}

/**
 * The memo of a document's current version, when there is one that was read to the end, with every passage
 * named as it stands now. A file read again is cut into passages anew, and a memo written before names them by
 * the ids of that reading: followed to where each passage went (passage_now, ingest/successors.ts), or what the
 * memo says of the document's identity, scope and parts would point at nothing.
 */
export async function currentMemo(documentId: string): Promise<Memo | undefined> {
  const [doc] = await sql<
    { version_id: string | null }[]
  >`select current_version_id as version_id from documents where id = ${documentId}`;
  if (!doc?.version_id) return undefined;
  const stored = await storedMemo(doc.version_id);
  return stored?.status === 'done' ? standingNow(stored.memo) : undefined;
}

async function standingNow(memo: Memo): Promise<Memo> {
  const items = [...memo.about, ...memo.scope, ...memo.findings, ...memo.figures, ...memo.dates, ...memo.aside];
  const ids = [
    ...new Set([
      ...items.flatMap((i) => i.segments),
      ...memo.parts.flatMap((p) => p.segments),
      ...memo.terms.map((t) => t.segment),
      ...memo.depends.flatMap((d) => [d.segment, d.on]),
    ]),
  ];
  if (ids.length === 0) return memo;
  const moved = new Map(
    (await sql<{ id: string; now: string }[]>`select id, passage_now(id) as now from unnest(${ids}::text[]) as t(id)`)
      .filter((r) => r.now !== r.id)
      .map((r) => [r.id, r.now]),
  );
  if (moved.size === 0) return memo;
  const at = (id: string) => moved.get(id) ?? id;
  const each = (list: string[]) => [...new Set(list.map(at))];
  const item = (i: MemoItem): MemoItem => ({ ...i, segments: each(i.segments) });
  return {
    about: memo.about.map(item),
    scope: memo.scope.map(item),
    terms: memo.terms.map((t) => ({ ...t, segment: at(t.segment) })),
    parts: memo.parts.map((p) => ({ ...p, segments: each(p.segments) })),
    findings: memo.findings.map(item),
    figures: memo.figures.map(item),
    dates: memo.dates.map(item),
    depends: memo.depends.map((d) => ({ ...d, segment: at(d.segment), on: at(d.on) })),
    aside: memo.aside.map(item),
  };
}

/** What a version says, for the reading: a long sheet's entries (segment/segmenter.ts, recordPassages) are looked up, not read. */
async function versionSegments(versionId: string): Promise<MemoSegment[]> {
  return sql<MemoSegment[]>`
    select s.id, vs.ordinal, s.kind, vs.label, s.text, s.tokens, vs.prev_segment_id as prev
    from version_segments vs join segments s on s.id = vs.segment_id
    where vs.version_id = ${versionId} and s.kind <> 'rows' order by vs.ordinal`;
}

/**
 * Read a version whole and keep what was read (see the top of this file). Every segment is read,
 * those the planner judged to have nothing to write from included: a cover or a closing slide
 * often holds the only date and the only author a deck has.
 */
export async function readDocument(documentId: string, versionId: string, taskId?: string): Promise<StoredMemo> {
  const [doc] = await sql<{ title: string; page_count: number | null; version_seq: number | null }[]>`
    select d.title, v.page_count, v.version_seq from documents d join document_versions v on v.id = ${versionId} where d.id = ${documentId}`;
  if (!doc) throw new Error(`no document ${documentId} with version ${versionId}`);
  const segs = await versionSegments(versionId);
  const byNumber = new Map(segs.map((s) => [numberOf(s), s.id]));
  const idOf = (n: number) => byNumber.get(n);
  const current = new Set(segs.map((s) => s.id));
  const successor = new Map(segs.filter((s) => s.prev && s.prev !== s.id).map((s) => [s.prev!, s.id]));

  // The earlier version read under the same instructions, if any: its windows may be kept.
  const [earlierRow] = await sql<{ windows: MemoWindow[] }[]>`
    select m.windows from document_memos m join document_versions v on v.id = m.version_id
    where m.document_id = ${documentId} and m.version_id <> ${versionId} and m.status = 'done' and m.recipe = ${MEMO_VERSION}
      and v.version_seq < ${doc.version_seq ?? 0}
    order by v.version_seq desc limit 1`;

  const context = config.llm.contextTokens;
  const outline = outlineOf(segs, Math.floor(context * OUTLINE_SHARE));
  const budget = Math.max(Math.floor(context * WINDOW_SHARE) - estimateTokens(outline), Math.floor(context * 0.25));
  const plan = earlierRow
    ? windowsAfter(segs, earlierRow.windows, budget)
    : cutWindows(segs, budget).map((w) => ({ segs: w, reuse: undefined }));

  const windows: MemoWindow[] = [];
  let read = 0;
  let readTokens = 0;
  for (const [i, w] of plan.entries()) {
    let memo: Memo;
    if (w.reuse) memo = carryForward(w.reuse.memo, current, successor);
    else {
      // What the windows before this one found defined, for passages that use those terms.
      const known = joinWindows(windows.map((x) => x.memo)).terms;
      const labelOf = new Map(segs.map((s) => [s.id, `[${numberOf(s)}] ${s.label}`]));
      const terms = known.length
        ? prompts.memo.terms(known.map((t) => `- ${t.term}: ${labelOf.get(t.segment) ?? ''}`).join('\n'))
        : '';
      memo = await readWindow(doc.title, i + 1, plan.length, outline, terms, w.segs, idOf, taskId);
      read++;
      readTokens += w.segs.reduce((n, s) => n + s.tokens, 0);
    }
    windows.push({ segments: w.segs.map((s) => s.id), memo });
  }
  const memo = joinWindows(windows.map((w) => w.memo));
  // What the reading marked as about the document itself stands only where a second look at the passage alone bears it out.
  const marks = await confirmMarks(doc.title, memo, segs, taskId);
  memo.aside = marks.aside;
  const stats = {
    segments: segs.length,
    pages: doc.page_count,
    windows: plan.length,
    read,
    reused: plan.length - read,
    read_tokens: readTokens,
    dependencies: memo.depends.length,
    terms: memo.terms.length,
    aside: { claimed: marks.claimed, confirmed: marks.confirmed },
    ...(marks.checked ? { aside_checked: ASIDE_VERSION } : {}),
  };
  await sql`
    insert into document_memos (version_id, document_id, recipe, status, error, memo, windows, stats)
    values (${versionId}, ${documentId}, ${MEMO_VERSION}, 'done', null, ${sql.json(memo as never)}, ${sql.json(windows as never)}, ${sql.json(stats)})
    on conflict (version_id) do update set recipe = excluded.recipe, status = 'done', error = null, memo = excluded.memo,
      windows = excluded.windows, stats = excluded.stats, created_at = now()`;
  return { versionId, documentId, recipe: MEMO_VERSION, status: 'done', memo, windows, stats };
}

/**
 * A memo read before its marks were confirmed, or whose check failed: the marks are confirmed now and kept, with those
 * the document's plan made (page-rule.ts, asideSegments). No part of the document is read again. Until the check
 * succeeds the memo marks what an earlier one confirmed, if there was one. A passage that is content after all is owed
 * by a page from then on, and the document is measured again (coverage.ts).
 */
async function confirmStored(documentId: string, kept: StoredMemo, taskId?: string): Promise<Memo> {
  const [doc] = await sql<{ title: string }[]>`select title from documents where id = ${documentId}`;
  const segs = await versionSegments(kept.versionId);
  const claims = kept.unconfirmed ?? [];
  const planned = (await asideSegments(documentId)).filter((id) => !claims.some((c) => c.segments.includes(id)));
  const stood = new Set([...kept.memo.aside.flatMap((i) => i.segments), ...planned]);
  const marks = await confirmMarks(
    doc?.title ?? '',
    { ...kept.memo, aside: [...claims, ...(planned.length ? [{ text: '', segments: planned }] : [])] },
    segs,
    taskId,
  );
  if (!marks.checked) {
    // Tried: the patrol takes it up again a day later (context.ts), as it does a reading that failed.
    await sql`update document_memos set created_at = now() where version_id = ${kept.versionId}`;
    return kept.memo;
  }
  const memo = { ...kept.memo, aside: marks.aside };
  const stats = {
    ...kept.stats,
    aside: { claimed: marks.claimed, confirmed: marks.confirmed },
    aside_checked: ASIDE_VERSION,
  };
  // The claims as they were read stay with the windows; the memo keeps what was confirmed.
  await sql`update document_memos set memo = ${sql.json(memo as never)}, stats = ${sql.json(stats as never)} where version_id = ${kept.versionId}`;
  const stands = new Set(marks.aside.flatMap((i) => i.segments));
  if ([...stood].some((id) => !stands.has(id))) await markCoverageStale([documentId]);
  return memo;
}

/**
 * Passages a plan found to be about the document itself, confirmed as the memo's own marks are (plan.ts): kept with the
 * memo, which is where they are looked up. Without a memo the plan's decision says so (page-rule.ts, asideSegments).
 */
export async function keepAside(versionId: string, segments: string[]): Promise<void> {
  if (!segments.length) return;
  await sql`
    update document_memos set memo = jsonb_set(memo, '{aside}', coalesce(memo->'aside', '[]'::jsonb) || ${sql.json([{ text: '', segments }])})
    where version_id = ${versionId} and status = 'done' and stats->>'aside_checked' = ${ASIDE_VERSION}`;
}

/**
 * The memo of a version: the one kept, or one read now. Undefined when no model is configured or
 * the reading failed; a failure is kept, so the version is not read again and again (the patrol
 * tries again a day later, context.ts), and the pages are written as they were before memos.
 */
export async function ensureMemo(documentId: string, versionId: string, taskId?: string): Promise<Memo | undefined> {
  if (!config.llm.model) return undefined;
  const kept = await storedMemo(versionId);
  if (kept?.status === 'done' && kept.unconfirmed) return confirmStored(documentId, kept, taskId);
  if (kept) return kept.status === 'done' ? kept.memo : undefined;
  try {
    return (await readDocument(documentId, versionId, taskId)).memo;
  } catch (e) {
    log.warn('document memo not read', { documentId, versionId, error: errorMessage(e) });
    await sql`
      insert into document_memos (version_id, document_id, recipe, status, error)
      values (${versionId}, ${documentId}, ${MEMO_VERSION}, 'failed', ${errorMessage(e).slice(0, 500)})
      on conflict (version_id) do update set recipe = excluded.recipe, status = 'failed', error = excluded.error, created_at = now()`;
    return undefined;
  }
}
