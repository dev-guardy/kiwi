/**
 * What the rules a page is finished by now would take out of the pages published before them. The writer's notes on
 * its own work (markup.ts, dropProcessTalk): a passage's caution copied out, passages named by their labels, "(위키
 * 정리: …의 내용을 종합함)". And what a page says twice: a list made of the paragraph above it (shape.ts,
 * withoutRepeatedLines), and a passage shown whole under lines that say all of it (write/carried.ts,
 * withoutSaidQuotes). And what a page speaks of and does not have: the head of a table over none of its rows, a line that
 * announces a list with none after it, put right from the passage the line cites (whole.ts). And the year of a book given
 * for that of a case in it (own-year.ts). And, of a blog post, the sentence that only tells what the post will do
 * (social/sentences.ts, withoutSignposts) and the last section that says the post again (social/ending.ts). This pass reads the current pages and, where the same rules change the text,
 * stores the page again in the system's name: a revision in its history like any other ('repair'), with the same sources and
 * standing. No model is called.
 *
 * A person's words are theirs. A page a person saved last is left alone, and on the others every
 * line a person wrote (human.ts) and every locked section (section-locks.ts) is kept as it is; a
 * page locked against the agents is not touched.
 *
 * The patrol runs the pass over every page once for each version of the rule (TIDY_VERSION; a rule
 * that catches more is a new number), and each round over the pages published since the last: a
 * review by another agent changes sentences one at a time after the page was finished, and one it put
 * right could bring along the sentence that already stood after it.
 */
import { words } from '../content/index.ts';
import { sql } from '../db.ts';
import { indexArticle } from '../search/indexer.ts';
import { plainEnd } from '../social/ending.ts';
import { minutesOf, plainOf } from '../social/ground.ts';
import { withoutSignposts } from '../social/sentences.ts';
import { readState, writeState } from '../tasks/state.ts';
import { aside } from '../util/code.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { lineKey, standing } from './human.ts';
import { leadOnce } from './lead-once.ts';
import { recountInlinks } from './links.ts';
import { citedIds, dropProcessTalk, extractLinks } from './markup.ts';
import { passageYears, withOwnYears } from './own-year.ts';
import { keepLocked } from './section-locks.ts';
import { withoutEmptyHeadings, withoutLoneItems, withoutRepeatedLines } from './shape.ts';
import { withoutSaidQuotes } from './write/carried.ts';
import { madeWhole, storeRevision } from './write/publish.ts';
import type { Topic } from './write/types.ts';

export const TIDY_VERSION = 14;
const TIDY_STATE = 'tidy';
/** Pages read at a time. */
const BATCH = 100;

/**
 * The text without the writer's notes. A line in `theirs` (keys of the lines a person wrote) is
 * kept as it is; a line with nothing left goes, and a heading left over nothing with it.
 */
export function tidied(text: string, theirs: ReadonlySet<string> = new Set()): string {
  const lines = text.split('\n').flatMap((line) => {
    if (theirs.has(lineKey(line))) return [line];
    const kept = dropProcessTalk(line).text;
    return kept || !line.trim() ? [kept] : [];
  });
  const out = lines.join('\n');
  return out === text ? text : withoutEmptyHeadings(out.replace(/\n{3,}/g, '\n\n'));
}

/** A page as it stands, with what storing it again needs. */
export interface PageRow {
  id: string;
  topic_id: string;
  kind: Topic['kind'] | 'post';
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
}

/** The text without what it says twice. */
async function saidOnce(body: string, summary: string): Promise<string> {
  const text = withoutLoneItems(withoutRepeatedLines(body).body);
  const shown = [...text.matchAll(/\{\{원문:([a-z0-9_]+)\}\}/g)].map((m) => m[1]!);
  if (!shown.length) return text;
  const passages = await sql<{ id: string; text: string }[]>`select id, text from segments where id = any(${shown})`;
  const byId = new Map(passages.map((p) => [p.id, p.text]));
  return withoutSaidQuotes(text, summary, (id) => byId.get(id));
}

/** A post's page with the minutes it takes to read as it is stored now. */
const timed = (r: PageRow, body: string): PageRow =>
  r.kind === 'post' && r.meta?.post
    ? { ...r, meta: { ...r.meta, post: { ...r.meta.post, minutes: minutesOf(plainOf(body)) } } }
    : r;

/** Store one page again without the notes. False when nothing changed or the page moved on meanwhile. */
async function tidyPage(r: PageRow): Promise<boolean> {
  const human = standing(r.meta as never, r.body);
  // A line of a program says nothing twice and is no note of the writer's: code stands aside.
  const code = aside(r.body, 'blocks');
  const theirs = new Set((human?.lines ?? []).map((l) => l.h));
  const years = await passageYears([...new Set(citedIds(`${r.summary}\n${r.body}`))]);
  const dated = {
    summary: human?.summary ? r.summary : withOwnYears(r.summary, years),
    body: withOwnYears(code.text, years, theirs),
  };
  const lead = human?.summary ? r.summary : tidied(dated.summary);
  const noted = tidied(dated.body, theirs);
  // What is said twice is left on a page people wrote in: which copy to keep is theirs to say.
  const summary = human ? lead : leadOnce(lead);
  const once = human || r.kind === 'changes' ? noted : await saidOnce(noted, summary);
  const cleaned = r.kind === 'post' ? withoutSignposts(plainEnd(once)) : once;
  const whole = await madeWhole({
    body: cleaned,
    meta: r.meta ?? {},
    topic: { id: r.topic_id },
    variant: { variant_key: r.variant_key },
  });
  const body = whole === code.text ? r.body : await keepLocked(r.id, r.body, code.back(whole));
  if (body === r.body && summary === r.summary) return false;
  const note =
    whole !== cleaned
      ? words.note.madeWhole
      : dated.body !== code.text || dated.summary !== r.summary
        ? words.note.ownYears
        : once !== noted && noted === code.text && lead === r.summary
          ? words.note.saidOnce
          : words.note.tidied;
  return storeAgain(timed(r, body), { title: r.title, summary, body, note, stats: r.stats ?? {} });
}

/**
 * Store a page again in the system's name with some of its words changed or gone, its sources and standing as they
 * were. False when the page moved on meanwhile.
 */
export async function storeAgain(
  r: PageRow,
  next: { title: string; summary: string; body: string; note: string; stats: Record<string, unknown> },
): Promise<boolean> {
  const { title, summary, body } = next;
  // No link is new: those the page had, less any that only the words taken out made.
  const names = (text: string) => new Set(extractLinks(text).map((l) => normName(l.target)));
  const after = names(`${summary}\n${body}`);
  const gone = [...names(`${r.summary}\n${r.body}`)].filter((n) => !after.has(n));
  const had = await sql<{ target_text: string; target_norm: string; to_topic_id: string | null }[]>`
    select target_text, target_norm, to_topic_id from links where from_article_id = ${r.id} and not named`;
  const aliases = (
    await sql<{ name: string }[]>`select name from article_names where article_id = ${r.id} and kind = 'alias'`
  ).map((n) => n.name);

  const stored = await storeRevision({
    topic: { id: r.topic_id, kind: r.kind, name: r.topic_name },
    variant: { variant_key: r.variant_key, required_audiences: r.required_audiences, level: r.level },
    title,
    summary,
    body,
    meta: r.meta ?? {},
    evidenceIds: r.evidence_segment_ids,
    documentIds: r.evidence_document_ids,
    inputHash: r.input_hash,
    changeKind: 'repair',
    note: next.note,
    author: { type: 'system', id: null, name: null },
    model: r.model,
    stats: next.stats,
    links: had
      .filter((l) => !gone.includes(l.target_norm))
      .map((l) => ({ target: l.target_text, topicId: l.to_topic_id })),
    aliases,
    ifCurrent: r.revision_id,
  });
  if (!stored) return false;
  const lost = had.filter((l) => gone.includes(l.target_norm)).map((l) => l.to_topic_id);
  if (lost.length) await recountInlinks(lost.filter((id): id is string => !!id));
  // The revision stands without the index; a page the index missed is found by the next reindex.
  await indexArticle(r.id).catch((e) =>
    log.warn('indexing a page stored again failed', { article: r.id, error: errorMessage(e) }),
  );
  return true;
}

/** Current pages as they stand, in the order of their ids: those `where` holds for (aliases: a, t, r). */
export const pageRows = (where: ReturnType<typeof sql>, limit = 1): Promise<PageRow[]> => sql<PageRow[]>`
  select a.id, a.topic_id, t.kind, t.name as topic_name, a.variant_key, r.id as revision_id, r.title, r.summary,
         r.body, r.meta, r.stats, r.evidence_segment_ids, r.evidence_document_ids, r.input_hash, r.model,
         a.required_audiences, a.level
  from articles a
  join topics t on t.id = a.topic_id
  join revisions r on r.id = a.current_revision_id
  where a.status <> 'retired' and ${where}
  order by a.id
  limit ${limit}`;

/** Every current page the rules change, or those published after `since`, stored again as they leave it. Returns how many were. */
export async function tidyPages(since?: Date): Promise<number> {
  let stored = 0;
  let after = '';
  for (;;) {
    const rows = await pageRows(
      sql`r.author_type <> 'user' and a.ai_mode is distinct from 'locked' and a.id > ${after}
        and (${since ?? null}::timestamptz is null or r.created_at > ${since ?? null}::timestamptz)`,
      BATCH,
    );
    for (const r of rows) {
      try {
        if (await tidyPage(r)) stored++;
      } catch (e) {
        log.warn('tidying a page failed', { article: r.id, error: errorMessage(e) });
      }
    }
    if (rows.length < BATCH) return stored;
    after = rows[rows.length - 1]!.id;
  }
}

/** By which version of the rules the pages were put in order last, and when that round began. */
interface TidyState {
  version: number;
  at: string;
}

/** The patrol's duty: every page once for each version of the rule, then the pages published since the last round. */
export async function tidyRound(): Promise<number> {
  const last = await readState<TidyState | number>(TIDY_STATE);
  const done = typeof last === 'object' && last?.version === TIDY_VERSION ? last : undefined;
  const at = new Date().toISOString();
  const stored = await tidyPages(done && new Date(done.at));
  await writeState(TIDY_STATE, { version: TIDY_VERSION, at } satisfies TidyState);
  if (stored) log.info('pages tidied', { pages: stored });
  return stored;
}
