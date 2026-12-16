/**
 * Pages published before the writer's notes on its own work were caught (markup.ts,
 * dropProcessTalk) still show them to readers: a passage's caution copied out, passages named by
 * their labels, "(위키 정리: …의 내용을 종합함)". This pass reads the current pages that may carry
 * one and, where the same rule changes the text, stores the page again in the system's name: a
 * revision in its history like any other ('repair'), with the same sources and standing.
 *
 * A person's words are theirs. A page a person saved last is left alone, and on the others every
 * line a person wrote (human.ts) and every locked section (section-locks.ts) is kept as it is; a
 * page locked against the agents is not touched.
 *
 * The patrol runs the pass once for each version of the rule (TIDY_VERSION): a rule that catches
 * more is a new number.
 */
import { words } from '../content/index.ts';
import { sql } from '../db.ts';
import { indexArticle } from '../search/indexer.ts';
import { readState, writeState } from '../tasks/state.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { lineKey, standing } from './human.ts';
import { recountInlinks } from './links.ts';
import { dropProcessTalk, extractLinks } from './markup.ts';
import { keepLocked } from './section-locks.ts';
import { withoutEmptyHeadings } from './shape.ts';
import { storeRevision } from './write/publish.ts';
import type { Topic } from './write/types.ts';

export const TIDY_VERSION = 1;
const TIDY_STATE = 'tidy';

/** What may be a note, for the database to narrow the pages down; dropProcessTalk decides. */
const MAYBE = String.raw`주의\s*[:：]\s*(이\s*)?조각|caution\s*[:：]\s*(this|the)\s+passage|S[0-9]{1,3}\s*(번\s*)?(조각|passage)|(조각|passages?)\s+S[0-9]|\([^()\n]*(정리|종합|summar|synthes|combin)[^()\n]*\)`;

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

interface Row {
  id: string;
  topic_id: string;
  kind: Topic['kind'];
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

/** Store one page again without the notes. False when nothing changed or the page moved on meanwhile. */
async function tidyPage(r: Row): Promise<boolean> {
  const human = standing(r.meta as never, r.body);
  const summary = human?.summary ? r.summary : tidied(r.summary);
  const cleaned = tidied(r.body, new Set((human?.lines ?? []).map((l) => l.h)));
  const body = cleaned === r.body ? r.body : await keepLocked(r.id, r.body, cleaned);
  if (body === r.body && summary === r.summary) return false;

  // Only words went: the links are those the page had, less any that only the notes made.
  const names = (text: string) => new Set(extractLinks(text).map((l) => normName(l.target)));
  const after = names(`${summary}\n${body}`);
  const gone = [...names(`${r.summary}\n${r.body}`)].filter((n) => !after.has(n));
  const had = await sql<{ target_text: string; target_norm: string; to_topic_id: string | null }[]>`
    select target_text, target_norm, to_topic_id from links where from_article_id = ${r.id}`;
  const aliases = (
    await sql<{ name: string }[]>`select name from article_names where article_id = ${r.id} and kind = 'alias'`
  ).map((n) => n.name);

  const stored = await storeRevision({
    topic: { id: r.topic_id, kind: r.kind, name: r.topic_name },
    variant: { variant_key: r.variant_key, required_audiences: r.required_audiences, level: r.level },
    title: r.title,
    summary,
    body,
    meta: r.meta ?? {},
    evidenceIds: r.evidence_segment_ids,
    documentIds: r.evidence_document_ids,
    inputHash: r.input_hash,
    changeKind: 'repair',
    note: words.note.tidied,
    author: { type: 'system', id: null, name: null },
    model: r.model,
    stats: r.stats ?? {},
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
    log.warn('indexing a page after tidying it failed', { article: r.id, error: errorMessage(e) }),
  );
  return true;
}

/** Every current page that carries a writer's note, stored again without it. Returns how many were. */
export async function tidyPages(): Promise<number> {
  const rows = await sql<Row[]>`
    select a.id, a.topic_id, t.kind, t.name as topic_name, a.variant_key, r.id as revision_id, r.title, r.summary,
           r.body, r.meta, r.stats, r.evidence_segment_ids, r.evidence_document_ids, r.input_hash, r.model,
           a.required_audiences, a.level
    from articles a
    join topics t on t.id = a.topic_id
    join revisions r on r.id = a.current_revision_id
    where a.status <> 'retired' and r.author_type <> 'user' and a.ai_mode is distinct from 'locked'
      and (r.body ~* ${MAYBE} or r.summary ~* ${MAYBE})
    order by a.id`;
  let stored = 0;
  for (const r of rows) {
    try {
      if (await tidyPage(r)) stored++;
    } catch (e) {
      log.warn('tidying a page failed', { article: r.id, error: errorMessage(e) });
    }
  }
  return stored;
}

/** The patrol's duty: the whole pass, once for each version of the rule. Undefined when it has already run. */
export async function tidyRound(): Promise<number | undefined> {
  if ((await readState<number>(TIDY_STATE)) === TIDY_VERSION) return undefined;
  const stored = await tidyPages();
  await writeState(TIDY_STATE, TIDY_VERSION);
  if (stored) log.info('pages tidied of writer notes', { pages: stored });
  return stored;
}
