/**
 * Which page carries each block of a document.
 *
 * Everything a document says of its subject is carried over in full by one page: every line of it
 * is on that page (compile/write/carried.ts, findGaps). How much one page carries is set
 * (config.compile.pageCarryTokens): a page written from more says less of each passage. Measured
 * on 1,450 pages of 785 documents: a page told to carry its passages keeps 72 to 85% of their
 * length up to 12,000 tokens of them and 30% beyond, and the overviews, which were told to give
 * each part "a sentence or two", ran to 2,400 to 3,100 characters whatever they were written from,
 * 40% of a document of 1,500 tokens and 10% of one of 9,000. A document that had nothing but its
 * overview, as 778 of the 785 did, had most of what it says on no page.
 *
 * So a document that fits one page is its overview alone, which carries all of it; a longer one is
 * carried by section pages, and its overview introduces them and carries only what is left between
 * them. The planner (plan.ts) reads a document and lists the blocks it is made of, saying of each
 * whether it is worth a page and why. Its say is not the last word:
 *
 *   aside      every passage of it is about the document rather than its subject (a cover,
 *              notices and disclaimers, authors and contacts, the record of its own amendments):
 *              marked so by the memo reading the whole document or by the planner, and confirmed
 *              passage by passage (aside.ts). Never a page, and owed no more than a mention.
 *   untrusted  it rests on passages whose numbers were read poorly alone (trust.ts).
 *   overview   the planner left it to the overview, or it is pictures for the most part
 *              (charts, photos and diagrams as a vision model read them): a list of what pictures
 *              show is seldom a subject, and pictures belong on the pages of what they illustrate.
 *   short      it is shorter than config.compile.minPageTokens (MIN_PAGE_TOKENS, 250 tokens):
 *              a page of it would repeat a paragraph.
 *   whole      the whole document, without what is about itself, fits one page: its overview
 *              carries every block, whatever the planner wanted (264 of the 436 section pages
 *              of the development wiki came from 34 documents that short, repeating their overview).
 *   page       none of the above: a page of its own.
 *   needed     judged 'overview' or 'short', and made a page after all because the overview
 *              cannot carry everything left to it (neededPages): blocks of text first, the largest
 *              first, and blocks of pictures only after every block of text. A block the overview
 *              cannot carry is better on a page of its own than spread over its neighbours' pages,
 *              which are about something else (a slide deck's bond outlook had gone to the page on
 *              equities beside it).
 *
 * There is no number of pages to reach. Every decision is kept (plan_decisions), so that an
 * administrator and the evaluation can see why a block is or is not a page, and so that the
 * overview is told which blocks it carries.
 */
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { ASIDE_VERSION } from './aside.ts';
import { restsOnUntrusted } from './trust.ts';

/** Bumped when the rule changes: decisions made under another rule are told apart, and fold proposals are asked anew. */
export const PAGE_RULE_VERSION = '2026-12-12.1';

export type Why = 'page' | 'needed' | 'aside' | 'untrusted' | 'overview' | 'short' | 'whole';

export interface BlockPassage {
  id: string;
  tokens: number;
  figure: boolean;
}

/** A block as the planner saw it. */
export interface Block {
  title: string;
  summary: string;
  passages: BlockPassage[];
  /** The planner's own judgement: a page of its own. */
  page: boolean;
  /** The planner judged it to be about the document rather than its subject. */
  aside: boolean;
  /** What the planner said of it. */
  reason: string;
}

export interface Decision {
  block: Block;
  why: Why;
}

export const isPage = (why: Why): boolean => why === 'page' || why === 'needed';

/**
 * The first rule under which a block is judged aside only on confirmed passages. A decision of an earlier rule
 * that says 'aside' was the planner's word alone, and is not taken for one (asideSegments).
 */
export const ASIDE_CONFIRMED_SINCE = '2026-12-12.1';

/**
 * The share of a block's length that is pictures beyond which it is pictures for the most part.
 * Measured on the 436 section pages of the development wiki: the five at 0.8 or more were three
 * pages of one to three charts, a screenshot of a home page, and a report's figures gathered under
 * "서식 및 별표"; the next, at 0.69 and below, are pages of a subject that its slides or charts show.
 */
export const MOSTLY_PICTURES = 0.8;

export function mostlyPictures(passages: BlockPassage[]): boolean {
  const all = passages.reduce((n, p) => n + p.tokens, 0);
  return all > 0 && passages.reduce((n, p) => n + (p.figure ? p.tokens : 0), 0) >= MOSTLY_PICTURES * all;
}

/**
 * The rule for one block. `aside`: the passages confirmed to be about the document itself (aside.ts), whoever
 * marked them: the planner's own word that a block is aside is a claim like the memo's, and stands only when
 * every passage of the block was confirmed. `whole`: the document, without what is about itself, fits one page.
 */
export function judge(block: Block, ctx: { aside: Set<string>; untrusted: Set<string>; whole?: boolean }): Why {
  if (block.passages.length > 0 && block.passages.every((p) => ctx.aside.has(p.id))) return 'aside';
  if (restsOnUntrusted(block.passages, ctx.untrusted)) return 'untrusted';
  if (!block.page || mostlyPictures(block.passages)) return 'overview';
  if (block.passages.reduce((n, p) => n + p.tokens, 0) < config.compile.minPageTokens) return 'short';
  if (ctx.whole) return 'whole';
  return 'page';
}

/** Whether a document fits one page: its passages with something to say that are not about itself, against what one page carries. Pure. */
export function fitsOnePage(
  passages: Array<{ id: string; tokens: number }>,
  aside: Set<string>,
  carry: number,
): boolean {
  return passages.reduce((n, p) => n + (aside.has(p.id) ? 0 : p.tokens), 0) <= carry;
}

/**
 * When what is left to the overview is more than one page carries, by `excess` tokens, blocks judged
 * 'overview' or 'short' become pages after all, until the rest fits: what an overview holds beyond
 * that it can only summarise. Blocks of text go first, the largest first, then blocks of pictures.
 * `left` is what of a block would be left to the overview; what is aside is not counted, since the
 * overview owes it a mention at most. Changes the decisions in place and returns those changed.
 */
export function neededPages(decisions: Decision[], left: (d: Decision) => number, excess: number): Decision[] {
  let over = excess;
  const changed: Decision[] = [];
  const pictures = (d: Decision) => (mostlyPictures(d.block.passages) ? 1 : 0);
  const movable = decisions
    .filter((d) => (d.why === 'overview' || d.why === 'short') && left(d) > 0)
    .sort((a, b) => pictures(a) - pictures(b) || left(b) - left(a));
  for (const d of movable) {
    if (over <= 0) break;
    d.why = 'needed';
    over -= left(d);
    changed.push(d);
  }
  return changed;
}

/**
 * How much of the smaller of a page of an earlier plan and a block of a new one must lie within the other for
 * the block to keep the page: the page split in parts keeps its address with the largest of them, and pages
 * joined into one block keep the address of the one that shares most with it.
 */
export const KEPT_WITHIN = 0.5;

/** A block of a new plan, or a page of an earlier one, by its passages (and, for a page, its name, normalised). */
export interface Parted {
  key: string;
  passages: string[];
  name?: string;
}

/**
 * Which page of an earlier plan each block of a new plan of the same document keeps (plan.ts, planning again):
 * by block key, the page's key. A block named as a page is named keeps that page. Otherwise pairs are taken by
 * the length they share, most first, each block and each page once, where at least KEPT_WITHIN of the smaller
 * of the two lies within the other. A page no block keeps is not kept. Pure.
 */
export function keptPages(blocks: Parted[], pages: Parted[], tokens: (id: string) => number): Map<string, string> {
  const kept = new Map<string, string>();
  const taken = new Set<string>();
  const sum = (ids: Iterable<string>) => [...ids].reduce((n, id) => n + tokens(id), 0);
  for (const b of blocks) {
    const page = b.name ? pages.find((p) => p.name === b.name && !taken.has(p.key)) : undefined;
    if (!page) continue;
    kept.set(b.key, page.key);
    taken.add(page.key);
  }
  const pairs: Array<{ block: string; page: string; shared: number }> = [];
  for (const b of blocks) {
    if (kept.has(b.key)) continue;
    const mine = new Set(b.passages);
    const size = sum(mine);
    for (const p of pages) {
      if (taken.has(p.key)) continue;
      const shared = sum(p.passages.filter((id) => mine.has(id)));
      if (shared > 0 && shared >= KEPT_WITHIN * Math.min(size, sum(new Set(p.passages))))
        pairs.push({ block: b.key, page: p.key, shared });
    }
  }
  for (const x of pairs.sort(
    (a, b) => b.shared - a.shared || a.block.localeCompare(b.block) || a.page.localeCompare(b.page),
  )) {
    if (kept.has(x.block) || taken.has(x.page)) continue;
    kept.set(x.block, x.page);
    taken.add(x.page);
  }
  return kept;
}

/** Keep the decisions made for a version; `topics` maps a block's title to the page made of it. */
export async function recordDecisions(o: {
  documentId: string;
  versionId: string;
  taskId: string | null;
  decisions: Decision[];
  topics: Map<string, string>;
}): Promise<void> {
  for (const d of o.decisions) {
    const b = d.block;
    await sql`
      insert into plan_decisions (document_id, version_id, task_id, rule, title, summary, segments, tokens, page, why, reason, topic_id)
      values (${o.documentId}, ${o.versionId}, ${o.taskId === null ? null : Number(o.taskId) || null}, ${PAGE_RULE_VERSION}, ${b.title.slice(0, 200)}, ${b.summary.slice(0, 400)},
              ${b.passages.map((p) => p.id)}, ${b.passages.reduce((n, p) => n + p.tokens, 0)}, ${isPage(d.why)}, ${d.why}, ${b.reason.slice(0, 300)},
              ${o.topics.get(b.title) ?? null})`;
  }
}

/**
 * The blocks a document's overview carries, by their latest decision: their titles and the passages
 * of each still among `evidence`. The overview's writer gives each a part of its own under that
 * title and writes it out in full, so that a reader looking for one finds it, and a folded page's
 * old address lands on it.
 */
export async function heldBlocks(
  documentId: string,
  evidence: string[],
): Promise<Array<{ title: string; segments: string[] }>> {
  if (evidence.length === 0) return [];
  const rows = await sql<{ title: string; segments: string[] }[]>`
    select title, segments from (
      select distinct on (lower(title)) title, segments, page, why from plan_decisions
      where document_id = ${documentId} order by lower(title), created_at desc
    ) latest where not page and why <> 'aside'`;
  const shown = new Set(evidence);
  const order = new Map(evidence.map((id, i) => [id, i]));
  return rows
    .map((r) => ({ title: r.title, segments: r.segments.filter((id) => shown.has(id)) }))
    .filter((r) => r.segments.length > 0)
    .sort((a, b) => order.get(a.segments[0]!)! - order.get(b.segments[0]!)!);
}

/**
 * The passages of a document its plan judged to be about the document itself, by the latest decision on each
 * block: the overview holds them and owes them no more than a mention (compile/write/evidence.ts, docEvidence). Where
 * the document's memo has been confirmed under the current instructions it says so itself, these with its own (memo.ts).
 */
export async function asideSegments(documentId: string): Promise<string[]> {
  if (!documentId) return [];
  const rows = await sql<{ segments: string[] }[]>`
    select segments from (
      select distinct on (lower(title)) segments, why, rule from plan_decisions
      where document_id = ${documentId} order by lower(title), created_at desc
    ) latest where why = 'aside' and rule >= ${ASIDE_CONFIRMED_SINCE}
      and not exists (select 1 from documents d join document_memos m on m.version_id = d.current_version_id
                      where d.id = ${documentId} and m.status = 'done' and m.stats->>'aside_checked' = ${ASIDE_VERSION})`;
  return [...new Set(rows.flatMap((r) => r.segments))];
}
