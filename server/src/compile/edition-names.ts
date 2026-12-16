/**
 * The names of the pages of what each edition of a source changed (`changes` topics).
 *
 * Such a page is named after its edition: the date and number the edition states, or its place
 * among the editions when it states neither ("2026-12-07 제11호 개정", "2번째 판 개정"). A name never
 * says how the edition stands among the others ("latest"), which stops being true with the next
 * one, and no two such pages of one source share a name: the later of two is told apart by its
 * place among the editions.
 *
 * Pages named otherwise before this rule are renamed in place (`settleEditionNames`): when their
 * name is another such page's of the same source, or says nothing of their edition. A rename
 * writes no revision and leaves the page's date of change as it was; the old name stays one the
 * page answers to, so links and addresses that used it still lead there.
 */
import { words } from '../content/index.ts';
import { sql } from '../db.ts';
import { indexArticle } from '../search/indexer.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { relink } from './links.ts';
import { renameTopic } from './rename.ts';

export interface Edition {
  /** The edition's date as it states it: issued, else effective. */
  date: string | null;
  ruleNo: string | null;
  seq: number;
}

/** What an edition is called: its date and number, else its place among the editions. */
export const editionLabel = (e: Edition): string =>
  [e.date, e.ruleNo].filter(Boolean).join(' ') || words.edition.nth(e.seq);

/** The name of an edition's page of changes, none of `taken` (the names of the source's other such pages, normalised). */
export function editionName(e: Edition, taken: Set<string>): string {
  const name = words.edition.changes(editionLabel(e));
  return taken.has(normName(name)) ? words.edition.changes(`${editionLabel(e)}, ${words.edition.nth(e.seq)}`) : name;
}

/** A name that says something of its edition: its date, its number or its place among the editions. */
const namesEdition = (name: string, e: Edition): boolean =>
  [e.date, e.ruleNo, words.edition.nth(e.seq)].some((x) => !!x && normName(name).includes(normName(x)));

/** The editions of a source, by version id. */
export async function editionsOf(documentId: string): Promise<Map<string, Edition>> {
  const rows = await sql<{ id: string; date: string | null; rule_no: string | null; seq: number }[]>`
    select id, coalesce(issued_date, effective_date)::text as date, meta->'header'->>'rule_no' as rule_no, version_seq as seq
    from document_versions where document_id = ${documentId}`;
  return new Map(rows.map((r) => [r.id, { date: r.date, ruleNo: r.rule_no, seq: r.seq }]));
}

/**
 * Rename in place the pages of changes of these sources (all, when none are given) whose name is
 * another's of the same source or says nothing of their edition. Returns what was renamed.
 */
export async function settleEditionNames(
  documentIds?: string[],
): Promise<Array<{ topicId: string; from: string; to: string }>> {
  const topics = await sql<{ id: string; document_id: string; version_id: string; name: string }[]>`
    select id, document_id, version_id, name from topics
    where kind = 'changes' and status = 'active' and version_id is not null ${documentIds ? sql`and document_id = any(${documentIds})` : sql``}
    order by document_id, created_at, id`;
  const renamed: Array<{ topicId: string; from: string; to: string; articles: string[] }> = [];
  for (const documentId of new Set(topics.map((t) => t.document_id))) {
    const editions = await editionsOf(documentId);
    // Latest first: of two pages under one name, the earlier keeps it.
    const own = topics
      .filter((t) => t.document_id === documentId)
      .sort((a, b) => (editions.get(b.version_id)?.seq ?? 0) - (editions.get(a.version_id)?.seq ?? 0));
    const count = new Map<string, number>();
    for (const t of own) count.set(normName(t.name), (count.get(normName(t.name)) ?? 0) + 1);
    const taken = new Set(own.map((t) => normName(t.name)));
    for (const t of own) {
      const e = editions.get(t.version_id);
      const was = normName(t.name);
      const shared = count.get(was)! > 1;
      if (!e || (!shared && namesEdition(t.name, e))) continue;
      // A name no other page has is this page's to keep, if it is still what its edition would be called.
      if (!shared) taken.delete(was);
      count.set(was, count.get(was)! - 1);
      const name = editionName(e, taken);
      taken.add(normName(name));
      if (name === t.name) continue;
      const articles = await renameTopic(t.id, t.name, name);
      renamed.push({ topicId: t.id, from: t.name, to: name, articles });
    }
  }
  if (renamed.length) {
    try {
      await relink({ articleIds: renamed.flatMap((r) => r.articles) });
      for (const id of renamed.flatMap((r) => r.articles)) await indexArticle(id, { refresh: false });
    } catch (e) {
      // The names stand; links and the index catch up when the pages are next written.
      log.warn('renamed pages of changes not relinked', { error: errorMessage(e) });
    }
  }
  return renamed.map(({ articles: _, ...r }) => r);
}
