/**
 * The way from a summary to the detail.
 *
 * A document's overview and a page about a concept say in a few lines what the pages of the
 * document say at length; that is what they are for. What they leave out must still be one click
 * away. We know where it is without asking a model: every section page rests on passages of the
 * document (topic_evidence), and every line of the summary cites the passages it was written
 * from. A section of the summary that cites a passage leads to the section pages resting on it.
 *
 * The way is a line at the end of the section: "자세히: [[…]] · [[…]]" in the page's language.
 * It is written here, after the writer and the checks, from the evidence alone: a model never
 * writes it and it is never checked as a claim. Each pass takes the old lines away and writes
 * them again, so they follow the pages that exist now.
 *
 * Who can read the summary must be able to open where it leads: a target is offered only when
 * every reader of this variant may read it (its audiences are among the variant's, its level is
 * not above it). A page some of them could not open is not linked at all.
 *
 * A summary is often written before the pages it should lead to: a document's overview goes
 * first and its section pages follow. So the patrol also brings the lines up to date on their
 * own (detailRound) when a section page they could lead to was published or changed since.
 */

import { isDetailLine, isQuoteHeading, words } from '../content/index.ts';
import { sql } from '../db.ts';
import { indexArticle } from '../search/indexer.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { standing } from './human.ts';
import { recountInlinks } from './links.ts';
import { citedIds, extractLinks } from './markup.ts';
import { keepLocked } from './section-locks.ts';
import { withoutEmptyHeadings } from './shape.ts';
import { storeRevision } from './write/publish.ts';

export interface DetailTarget {
  topicId: string;
  /** The page's title: what the link points at. */
  title: string;
  /** What the link says. */
  display: string;
  /** The passages the page rests on. */
  segments: string[];
}

export interface DetailLink {
  target: string;
  display: string;
  topicId: string;
}

/** Most links under one section: past three the line is a list nobody reads. */
export const DETAIL_PER_SECTION = 3;

/** The body without the lines this module wrote. */
export function withoutDetail(body: string): string {
  if (!body.split('\n').some(isDetailLine)) return body;
  return body
    .split('\n')
    .filter((l) => !isDetailLine(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface Block {
  /** First line (the heading, or 0 for the opening) and one past the last. */
  start: number;
  end: number;
  cites: Set<string>;
}

/** The opening and each main section ("## ") of the written part; the sources quoted under the page are not written. */
function blocksOf(lines: string[]): Block[] {
  const quoteAt = lines.findIndex(isQuoteHeading);
  const stop = quoteAt < 0 ? lines.length : quoteAt;
  const starts = [0, ...lines.slice(0, stop).flatMap((l, i) => (i > 0 && /^##\s/.test(l) ? [i] : []))];
  if (/^##\s/.test(lines[0] ?? '') && starts[1] !== 0) starts[0] = 0;
  return [...new Set(starts)].map((start, k, all) => {
    const end = all[k + 1] ?? stop;
    return { start, end, cites: new Set(citedIds(lines.slice(start, end).join('\n'))) };
  });
}

/**
 * Write the detail lines into a body. Each target goes under the one section that cites most of
 * its passages (the earlier one on a tie), at most DETAIL_PER_SECTION under a section, the most
 * shared first; a section headed with the target's own name, as an overview heads the section on
 * each of its document's pages, comes first wherever it cites one of them (two pages resting on
 * one passage each go under their own heading). A page the body already links to is reachable
 * already and is not repeated.
 */
export function placeDetail(
  body: string,
  targets: DetailTarget[],
  label: string,
): { body: string; links: DetailLink[] } {
  const clean = withoutDetail(body);
  const lines = clean.split('\n');
  const blocks = blocksOf(lines);
  const linked = new Set(extractLinks(clean).map((l) => normName(l.target)));
  const under = new Map<number, Array<{ t: DetailTarget; n: number }>>();
  const headings = blocks.map((b) => normName(/^##\s+(.+)$/.exec(lines[b.start] ?? '')?.[1] ?? ''));
  for (const t of targets) {
    if (linked.has(normName(t.title))) continue;
    const names = new Set([normName(t.display), normName(t.title)]);
    let best = -1;
    let most = 0;
    let shared = 0;
    blocks.forEach((b, i) => {
      const n = t.segments.filter((s) => b.cites.has(s)).length;
      const score = n > 0 && names.has(headings[i]!) ? n + t.segments.length : n;
      if (score > most) {
        most = score;
        shared = n;
        best = i;
      }
    });
    if (best < 0) continue;
    under.set(best, [...(under.get(best) ?? []), { t, n: shared }]);
  }
  if (under.size === 0) return { body: clean, links: [] };
  const links: DetailLink[] = [];
  // From the last block up, so that the line numbers of the blocks above stay true.
  for (const i of [...under.keys()].sort((a, b) => b - a)) {
    const chosen = under
      .get(i)!
      .sort((a, b) => b.n - a.n || a.t.title.localeCompare(b.t.title))
      .slice(0, DETAIL_PER_SECTION)
      .map((x) => x.t);
    const b = blocks[i]!;
    let last = b.end - 1;
    while (last > b.start && !lines[last]!.trim()) last--;
    const line = `${label}: ${chosen.map((t) => (t.display === t.title ? `[[${t.title}]]` : `[[${t.title}|${t.display}]]`)).join(' · ')}`;
    lines.splice(last + 1, 0, '', line);
    links.unshift(...chosen.map((t) => ({ target: t.title, display: t.display, topicId: t.topicId })));
  }
  return {
    body: lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    links,
  };
}

/**
 * The section pages a summary page may lead to: of the given documents, resting on a passage the
 * page cites, with a page every reader of the variant may open.
 */
export async function detailTargets(
  self: { id: string; kind: string },
  documentIds: string[],
  cited: string[],
  readers: { required_audiences: string[]; level: number },
): Promise<DetailTarget[]> {
  if (cited.length === 0 || documentIds.length === 0) return [];
  const rows = await sql<{ topic_id: string; name: string; document_id: string; title: string; segments: string[] }[]>`
    select t.id as topic_id, t.name, t.document_id, min(a.title) as title, array_agg(distinct te.segment_id) as segments
    from topic_evidence te
    join topics t on t.id = te.topic_id and t.kind = 'section' and t.status = 'active'
    join articles a on a.topic_id = t.id and a.status <> 'retired' and a.current_revision_id is not null
      and a.required_audiences <@ ${readers.required_audiences}::text[] and a.level <= ${readers.level}
    -- A page that only looks a passage up from elsewhere in its document (a definition it uses) is not where its detail is.
    where te.segment_id = any(${cited}) and te.document_id = any(${documentIds}) and te.origin <> 'context' and t.id <> ${self.id}
    group by t.id, t.name, t.document_id`;
  // Within one document the section's own name says enough; across documents the title says which.
  const oneDocument = new Set(rows.map((r) => r.document_id)).size <= 1;
  return rows.map((r) => ({
    topicId: r.topic_id,
    title: r.title,
    display: oneDocument ? r.name : r.title,
    segments: r.segments,
  }));
}

/** Summary pages one patrol round brings up to date at most. */
export const DETAIL_PER_ROUND = 200;

/**
 * Write the detail lines again on the summary pages (overviews and concept pages, not edited by
 * people) whose documents had a section page published or changed since the summary was written
 * or last looked at. Lines that would come out different make a new revision of the page, in
 * the system's name and without a model: the history says what a reader saw and when, and a
 * line that leads somewhere new is a change a reader sees. The revision keeps everything else of
 * the one before it (text, evidence, inputs), so the writer still knows the page is up to date.
 * Every summary looked at is marked (meta.detail_at), so it is not looked at again until another
 * section page changes. Returns how many pages got different lines.
 */
export async function detailRound(limit = DETAIL_PER_ROUND): Promise<{ looked: number; changed: number }> {
  const rows = await sql<SummaryRow[]>`
    select a.id, a.topic_id, t.kind, t.name as topic_name, a.variant_key, r.id as revision_id, r.title, r.summary, r.body, r.meta, r.stats,
           r.evidence_segment_ids, r.evidence_document_ids, r.input_hash, r.model, a.required_audiences, a.level, x.docs
    from articles a
    join topics t on t.id = a.topic_id and t.kind in ('doc', 'concept') and t.status = 'active'
    join revisions r on r.id = a.current_revision_id
    cross join lateral (select case when t.kind = 'doc' then array[t.document_id] else coalesce(r.evidence_document_ids, '{}') end as docs) x
    -- The writer's text, or the writer's text with lines this module wrote: never a person's.
    where a.status = 'published' and r.author_type <> 'user'
      -- A page locked against the agents is left exactly as it is, these lines included (compile/proposals.ts).
      and a.ai_mode is distinct from 'locked'
      and exists (
        select 1 from topics st join articles sa on sa.topic_id = st.id
        where st.kind = 'section' and st.document_id = any(x.docs)
          and sa.updated_at > greatest(r.created_at, coalesce((r.meta->>'detail_at')::timestamptz, r.created_at)))
    order by a.updated_at desc
    limit ${limit}`;
  let changed = 0;
  for (const r of rows) {
    const mark = { detail_at: new Date().toISOString() };
    const looked = () =>
      sql`update revisions set meta = coalesce(meta, '{}'::jsonb) || ${sql.json(mark)} where id = ${r.revision_id}`;
    if (standing(r.meta as never, r.body)) {
      await looked();
      continue;
    }
    const cited = [...new Set([...citedIds(r.body), ...citedIds(r.summary)])];
    const targets = await detailTargets({ id: r.topic_id, kind: r.kind }, r.docs, cited, r);
    const placed = placeDetail(r.body, targets, words.more);
    if (placed.body === r.body) {
      await looked();
      continue;
    }
    if (await relinked(r, placed, mark)) changed++;
  }
  if (changed) log.info('patrol: detail lines brought up to date', { looked: rows.length, changed });
  return { looked: rows.length, changed };
}

interface SummaryRow {
  id: string;
  topic_id: string;
  kind: 'doc' | 'concept';
  topic_name: string;
  variant_key: string;
  revision_id: string;
  title: string;
  summary: string;
  body: string;
  meta: Record<string, unknown> | null;
  stats: Record<string, unknown> | null;
  evidence_segment_ids: string[];
  evidence_document_ids: string[];
  input_hash: string;
  model: string | null;
  required_audiences: string[];
  level: number;
  docs: string[];
}

/**
 * Store the page again with its new detail lines. Its links are those it had, less the ones only
 * the old lines made, plus the new ones; the pages they lead to or no longer lead to are
 * recounted. False when the page moved on while this was worked out (the writer published).
 */
async function relinked(
  r: SummaryRow,
  placed: { body: string; links: DetailLink[] },
  mark: { detail_at: string },
): Promise<boolean> {
  // The links of the old lines go, unless the page links there in its own words too; the new ones come.
  const own = new Set(extractLinks(`${r.summary}\n${withoutDetail(r.body)}`).map((l) => normName(l.target)));
  const before = extractLinks(r.body.split('\n').filter(isDetailLine).join('\n'));
  const gone = new Set(before.map((l) => normName(l.target)).filter((n) => !own.has(n)));
  const had = await sql<{ target_text: string; target_norm: string; to_topic_id: string | null }[]>`
    select target_text, target_norm, to_topic_id from links where from_article_id = ${r.id} and not named`;
  const kept = had.filter((l) => !gone.has(l.target_norm));
  const aliases = (
    await sql<{ name: string }[]>`select name from article_names where article_id = ${r.id} and kind = 'alias'`
  ).map((n) => n.name);

  const was = new Set(before.map((l) => normName(l.target)));
  const now = new Set(placed.links.map((l) => normName(l.target)));
  const added = placed.links.filter((l) => !was.has(normName(l.target))).map((l) => l.display);
  const removed = before.filter((l) => !now.has(normName(l.target))).map((l) => l.display);

  // A section a person locked keeps its words, the lines leading to other pages in it included (section-locks.ts).
  // A heading whose only line led to its detail, and no longer does, goes with the line.
  const body = await keepLocked(r.id, r.body, withoutEmptyHeadings(placed.body));
  if (body === r.body) return true;
  const stored = await storeRevision({
    topic: { id: r.topic_id, kind: r.kind, name: r.topic_name },
    variant: { variant_key: r.variant_key, required_audiences: r.required_audiences, level: r.level },
    title: r.title,
    summary: r.summary,
    body,
    meta: { ...(r.meta ?? {}), ...mark },
    evidenceIds: r.evidence_segment_ids,
    documentIds: r.evidence_document_ids,
    inputHash: r.input_hash,
    changeKind: 'links',
    note: words.note.links(added, removed),
    author: { type: 'system', id: null, name: null },
    model: r.model,
    stats: { ...(r.stats ?? {}), detail_links: placed.links.length },
    links: [
      ...kept.map((l) => ({ target: l.target_text, topicId: l.to_topic_id })),
      ...placed.links.map((l) => ({ target: l.target, topicId: l.topicId })),
    ],
    aliases,
    ifCurrent: r.revision_id,
  });
  if (!stored) return false;
  // The pages it led to and those it leads to now: each has one page more or fewer linking to it.
  await recountInlinks(
    [...had.map((l) => l.to_topic_id), ...placed.links.map((l) => l.topicId)].filter((x): x is string => !!x),
  );
  // The revision stands without the index; a page the index missed is found by the next reindex.
  await indexArticle(r.id).catch((e) =>
    log.warn('indexing a page after its detail lines failed', { article: r.id, error: errorMessage(e) }),
  );
  return true;
}
