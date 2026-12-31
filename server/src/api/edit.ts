import { Hono } from 'hono';
import { canSee, nameShown, type Viewer } from '../auth/acl.ts';
import type { Amendment } from '../compile/amend.ts';
import { liftUndone, rememberUndone } from '../compile/approve.ts';
import { attribute, type HumanMeta, type HumanRecord, locate, standing, standingStale } from '../compile/human.ts';
import { recountInlinks } from '../compile/links.ts';
import {
  citedIds,
  EMBED,
  extractLinks,
  localizeCitations,
  MARK,
  markIds,
  resolveCitations,
} from '../compile/markup.ts';
import { REJECT_CODES, type RejectCode, reasonText } from '../compile/proposals.ts';
import { followLocks, lockSection, unlockSection } from '../compile/section-locks.ts';
import { withoutUnshown, withUnshown } from '../compile/unshown.ts';
import { storeRevision } from '../compile/write/publish.ts';
import { LOCAL_EMBED, RAW_EMBED, words } from '../content/index.ts';
import { sql } from '../db.ts';
import { indexArticle } from '../search/indexer.ts';
import { mayEdit } from '../settings.ts';
import { outsideCode } from '../util/code.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { pageAi } from './ai-view.ts';
import { type Ctx, type Env, refuse } from './context.ts';
import { keptPassages, sayable, unshownIn } from './kept.ts';
import { segmentsByIds, shortTitle, shortTitles } from './views.ts';

/**
 * Editing a page by hand.
 *
 * Anyone who may read a page and is allowed to edit (settings: edit.by) may change its
 * text. Every save is a new revision in that person's name; nothing is edited in place
 * and nothing is deleted, so any revision can be read again and restored.
 *
 * What an edit cannot do is change who may read the page. A page's readers follow from
 * the sources it was written from; the editor sees those sources as a numbered list and
 * may cite only from that list, so the list, and with it the permission, stays as it was.
 *
 * In the editor a citation is a number, "[3]", and a source shown in place is
 * "{{원문:3}}". The numbers are those of the revision the editor opened and keep their
 * meaning for the whole edit, even when the page moves on meanwhile.
 */

export const edit = new Hono<Env>();

const MAX = { body: 200_000, summary: 4_000, note: 200 };

interface ArticleRow {
  id: string;
  topic_id: string;
  variant_key: string;
  title: string;
  status: string;
  required_audiences: string[];
  level: number;
  current_revision_id: string | null;
  kind: string;
  name: string;
}

interface RevisionRow {
  id: string;
  seq: number;
  title: string;
  summary: string;
  body: string;
  meta:
    | ({ aliases?: string[]; questions?: string[]; categories?: string[]; amendments?: Amendment[] } & HumanRecord &
        Record<string, unknown>)
    | null;
  evidence_segment_ids: string[];
  evidence_document_ids: string[];
  required_audiences: string[];
  level: number;
  input_hash: string;
  stats: Record<string, unknown>;
  author_type: string;
  author_name: string | null;
}

/** The page, as far as this viewer may know of it. */
async function articleFor(viewer: Viewer, id: string): Promise<ArticleRow | undefined> {
  const [a] = await sql<ArticleRow[]>`
    select a.id, a.topic_id, a.variant_key, a.title, a.status, a.required_audiences, a.level, a.current_revision_id, t.kind, t.name
    from articles a join topics t on t.id = a.topic_id where a.id = ${id}`;
  return a && a.status !== 'retired' && a.current_revision_id && canSee(viewer, a) ? a : undefined;
}

/**
 * A revision of the page by id or number; an older one may rest on sources this viewer cannot read, or name one that is
 * no longer shown. `opened`: the one an edit was begun on, which its writer has before them already.
 */
async function revisionFor(
  viewer: Viewer,
  articleId: string,
  by: { id: string } | { seq: number },
  opened = false,
): Promise<RevisionRow | undefined> {
  const [r] = await sql<RevisionRow[]>`
    select id, seq, title, summary, body, meta, evidence_segment_ids, evidence_document_ids, required_audiences, level, input_hash, stats, author_type, author_name
    from revisions r where article_id = ${articleId} and ${'id' in by ? sql`id = ${by.id}` : sql`seq = ${by.seq}`}
      and (${opened} or id = (select current_revision_id from articles where id = ${articleId}) or ${sayable('r')})`;
  return r && canSee(viewer, r) ? r : undefined;
}

/**
 * The numbered source list of an edit: the sources of the revision it started from, in
 * the order a reader meets them, then those the page has gained since. Later revisions
 * only ever add to the end, so a number written during the edit keeps its meaning.
 */
async function numbering(...revisions: RevisionRow[]): Promise<string[]> {
  // A set keeps the order in which ids were first added.
  const ids = new Set<string>();
  for (const r of revisions) {
    for (const id of [...citedIds(`${r.summary}\n${r.body}`), ...r.evidence_segment_ids]) ids.add(id);
  }
  // A source that is worked from and not shown (kept.ts) is not on the list. Nobody is told that there is one, and what
  // cites it is put back when the edit is saved.
  const kept = await keptPassages([...ids]);
  return [...ids].filter((id) => !kept.has(id));
}

/** What of a revision's text this editor is not shown. */
const unshownOf = (r: RevisionRow) => unshownIn([r.summary, r.body], r.meta?.amendments);

/** "[3]" or "[3, 5]" standing by itself, with the backslash that makes it plain text when there is one. */
const BRACKETED = /(\\)?(?<!\[)\[(\d+(?:\s*[,，]\s*\d+)*)\](?![(\]])/g;

/** Stored text → what the editor shows. */
export function toEditor(text: string, numberOf: (id: string) => number | undefined): string {
  // A bracketed number that was in the text all along is not a citation; escaped, so it is not read as one on the way back.
  // (Not the inside of [[2024]] and not the text of [1](https://…): those are a page link and a web link.)
  const literal = text.replace(BRACKETED, (whole, escaped: string | undefined, numbers: string) =>
    escaped ? whole : `\\[${numbers}]`,
  );
  // The marks are named in the language the pages are written in, as its models write them.
  return localizeCitations(literal, numberOf)
    .replace(/\[S(\d+)\]/g, '[$1]')
    .replace(LOCAL_EMBED, (_, n: string) => `{{${words.embed}:${n}}}`);
}

/** What the editor sent → stored text. `unknown` lists numbers that are not in the source list. */
export function fromEditor(text: string, idOf: (n: number) => string | undefined): { text: string; unknown: string[] } {
  const unknown = new Set<string>();
  /** A number as the stored token; one that is not in the source list is noted and dropped. */
  const check = (n: string) => {
    if (idOf(Number(n))) return `S${Number(n)}`;
    unknown.add(n);
    return '';
  };
  const marked = text
    .replace(BRACKETED, (_, escaped: string | undefined, numbers: string) => {
      if (escaped) return `\u0000${numbers}\u0001`;
      const ok = numbers
        .split(/\s*[,，]\s*/)
        .map(check)
        .filter(Boolean);
      return ok.length ? `[${ok.join(', ')}]` : '';
    })
    .replace(LOCAL_EMBED, (_, n: string) => (check(n) ? `{{${EMBED}:S${Number(n)}}}` : ''));
  const resolved = resolveCitations(marked, idOf, 'person').text.replace(/\u0000([^\u0001]*)\u0001/g, '[$1]');
  return { text: resolved, unknown: [...unknown] };
}

/** Line ends made uniform, no trailing blank lines, no more than one blank line in a row but in code. */
const tidyBody = (text: string) =>
  outsideCode(text.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, ''), (words) =>
    words.replace(/\n{3,}/g, '\n\n'),
  ).trim();

/** An address a person may link to. The page's own notations (cite:, am:, wiki:) are not written by hand. */
function badLink(text: string): boolean {
  const schemes = [
    ...text.matchAll(/\]\(\s*<?\s*([a-z][a-z0-9+.-]*):/gi),
    ...text.matchAll(/^\s*\[[^\]\n]+\]:\s*<?\s*([a-z][a-z0-9+.-]*):/gim),
    ...text.matchAll(/<([a-z][a-z0-9+.-]*):[^>\s]*>/gi),
  ].map((m) => m[1]!.toLowerCase());
  return schemes.some((s) => s !== 'http' && s !== 'https' && s !== 'mailto');
}

async function sourcesOf(ids: string[]) {
  const segs = new Map((await segmentsByIds(ids)).map((s) => [s.id, s]));
  return ids.flatMap((id, i) => {
    const s = segs.get(id);
    return s ? [{ n: i + 1, segment_id: id, label: s.label, document_title: s.doc_title, current: s.current }] : [];
  });
}

/** A revision as its editor sees it, numbered by `ids`. */
/** A page's text as the editor reads it; also the source view of any revision, for any reader (people named to those signed in: nameShown). */
async function editorView(viewer: Viewer, a: ArticleRow, r: RevisionRow, ids: string[]) {
  const numberOf = new Map(ids.map((id, i) => [id, i + 1]));
  const local = (t: string) => toEditor(t, (id) => numberOf.get(id));
  const unshown = await unshownOf(r);
  const body = withoutUnshown(r.body, unshown);
  return {
    id: a.id,
    title: a.title,
    short_title: (await shortTitles([a.id])).get(a.id) ?? shortTitle(a.title, a.kind),
    revision_id: r.id,
    seq: r.seq,
    is_current: r.id === a.current_revision_id,
    author_name: nameShown(viewer, r.author_name),
    author_type: r.author_type,
    summary: local(withoutUnshown(r.summary, unshown)),
    body: local(body),
    sources: await sourcesOf(ids),
    human: locate(standing(r.meta, body), r.meta?.human_stale, body).map(({ line, by, seq }) => ({
      line,
      by: nameShown(viewer, by),
      seq,
    })),
    needs_check: !!r.meta?.human_hold || standingStale(r.meta?.human_stale, standing(r.meta, r.body)).length > 0,
  };
}

/** The body of a request, and whether this viewer may edit at all. */
async function editor(c: Ctx): Promise<{ viewer: Viewer; body: Record<string, unknown> } | Response> {
  const viewer = c.get('viewer');
  if (viewer.guest || !viewer.userId) return refuse(c, 401, 'edit.signIn');
  if (!(await mayEdit(viewer))) return refuse(c, 403, 'edit.adminsOnly');
  const body: unknown = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse(c, 400, 'error.badRequest');
  return { viewer, body: body as Record<string, unknown> };
}

/** Topics the links of a text point to, by name. A name nobody answers to yet stays a plain target. */
async function linkTargets(text: string, selfId: string): Promise<Array<{ target: string; topicId: string | null }>> {
  const links = [...new Map(extractLinks(text).map((l) => [normName(l.target), l.target])).entries()].filter(
    ([norm]) => norm,
  );
  if (links.length === 0) return [];
  const rows = await sql<{ norm: string; topic_id: string }[]>`
    select distinct on (an.norm) an.norm, a.topic_id
    from article_names an join articles a on a.id = an.article_id
    where an.norm = any(${links.map(([norm]) => norm)}) and a.status <> 'retired' and a.id <> ${selfId}
    order by an.norm, case an.kind when 'title' then 0 when 'alias' then 1 when 'former' then 2 else 3 end, a.inlinks desc`;
  const topicOf = new Map(rows.map((r) => [r.norm, r.topic_id]));
  return links.map(([norm, target]) => ({ target, topicId: topicOf.get(norm) ?? null }));
}

/** Store a person's revision of the page and bring search and link counts up to date. Null when the page moved on. */
async function save(
  a: ArticleRow,
  over: RevisionRow,
  viewer: Viewer,
  next: {
    summary: string;
    body: string;
    changeKind: 'edit' | 'revert';
    note: string;
    human: HumanMeta | undefined;
    evidenceIds: string[];
    keepFlags: boolean;
  },
) {
  const live = new Set(markIds(next.body));
  const human = next.human;
  const stale = next.keepFlags ? standingStale(over.meta?.human_stale, human) : [];
  const { human: _h, human_stale: _s, human_hold: _o, ...rest } = over.meta ?? {};
  const meta = {
    ...rest,
    amendments: (over.meta?.amendments ?? []).filter((m) => live.has(m.id)),
    ...(human ? { human } : {}),
    ...(stale.length ? { human_stale: stale } : {}),
    ...(next.keepFlags && over.meta?.human_hold ? { human_hold: over.meta.human_hold } : {}),
  };
  const before = (
    await sql<{ to_topic_id: string | null }[]>`select to_topic_id from links where from_article_id = ${a.id}`
  ).map((l) => l.to_topic_id);
  const links = await linkTargets(next.body, a.id);
  const stored = await storeRevision({
    topic: { id: a.topic_id, kind: a.kind as never, name: a.name },
    variant: { variant_key: a.variant_key, required_audiences: a.required_audiences, level: a.level },
    title: a.title,
    summary: next.summary,
    body: next.body,
    meta,
    evidenceIds: next.evidenceIds,
    documentIds: over.evidence_document_ids,
    // The writer's inputs have not changed: a person's edit is no reason for it to write the page again.
    inputHash: over.input_hash,
    changeKind: next.changeKind,
    note: next.note,
    author: { type: 'user', id: viewer.userId, name: viewer.name },
    model: null,
    stats: over.stats,
    links,
    aliases: over.meta?.aliases ?? [],
    ifCurrent: over.id,
  });
  if (!stored) return null;
  await recountInlinks([...new Set([...before, ...links.map((l) => l.topicId)].filter((x): x is string => !!x))]);
  // The revision is saved whatever becomes of the index; search catches up on the next write or patrol.
  await indexArticle(a.id).catch((e) =>
    log.warn('indexing an edited page failed', { article: a.id, error: errorMessage(e) }),
  );
  log.info('page edited', { article: a.id, seq: stored.seq, kind: next.changeKind, by: viewer.login });
  return stored;
}

/** The text of a revision as an editor reads it. Open to every reader of the page: it is also the "source" view of the history. */
edit.get('/:id/source', async (c) => {
  const viewer = c.get('viewer');
  const a = await articleFor(viewer, c.req.param('id'));
  if (!a) return refuse(c, 404, 'error.notFound');
  // A revision by number (`seq`) or id (`rev`); the page's current one without either.
  const seq = Number(c.req.query('seq'));
  const rev = c.req.query('rev');
  const r = await revisionFor(
    viewer,
    a.id,
    rev ? { id: rev } : Number.isInteger(seq) && seq > 0 ? { seq } : { id: a.current_revision_id! },
  );
  if (!r) return refuse(c, 404, 'error.notFound');
  // `after`: the revisions an edit kept in the browser was opened on and merged with, oldest first
  // (web/src/drafts.ts). This one is numbered as their list continued, as a save would read it.
  const after: RevisionRow[] = [];
  for (const id of (c.req.query('after') ?? '').split(',').filter(Boolean).slice(0, 20)) {
    const x = await revisionFor(viewer, a.id, { id });
    if (!x) return refuse(c, 404, 'edit.noRevision');
    after.push(x);
  }
  return c.json(await editorView(viewer, a, r, await numbering(...after, r)));
});

/**
 * Save an edit.
 *
 *   base_revision_id   the revision the editor opened; its numbering is the one the text uses
 *   seen_revision_ids  (after a conflict) the newer revisions the editor was shown, oldest first; the last is saved over
 *   summary, body      the lead paragraph and the text, in editor form
 *   note               what was changed and why, for the history
 *   checked            the person looked at the sources that changed: clears "needs checking"
 */
edit.post('/:id/edit', async (c) => {
  const who = await editor(c);
  if (who instanceof Response) return who;
  const { viewer, body: b } = who;
  const a = await articleFor(viewer, c.req.param('id'));
  if (!a) return refuse(c, 404, 'error.notFound');
  if (typeof b.body !== 'string' || typeof b.base_revision_id !== 'string') return refuse(c, 400, 'error.badRequest');
  const note = typeof b.note === 'string' ? b.note.replace(/\s+/g, ' ').trim() : '';
  const sentSummary = typeof b.summary === 'string' ? b.summary : null;
  if (b.body.length > MAX.body)
    return refuse(c, 400, 'edit.tooLong', { label: 'field.body', max: MAX.body.toLocaleString(c.get('locale')) });
  if ((sentSummary?.length ?? 0) > MAX.summary)
    return refuse(c, 400, 'edit.tooLong', { label: 'field.lead', max: MAX.summary.toLocaleString(c.get('locale')) });
  if (note.length > MAX.note) return refuse(c, 400, 'edit.tooLong', { label: 'field.editSummary', max: MAX.note });

  const base = await revisionFor(viewer, a.id, { id: b.base_revision_id }, true);
  const current = await revisionFor(viewer, a.id, { id: a.current_revision_id! });
  if (!base || !current) return refuse(c, 404, 'error.notFound');
  // Newer revisions the editor was shown after a conflict, oldest first. Each added its sources to the end of the list.
  const seenIds = Array.isArray(b.seen_revision_ids)
    ? b.seen_revision_ids.filter((x): x is string => typeof x === 'string').slice(0, 20)
    : [];
  const seen: RevisionRow[] = [];
  for (const id of seenIds) {
    const r = await revisionFor(viewer, a.id, { id }, true);
    if (!r) return refuse(c, 400, 'error.badRequest');
    seen.push(r);
  }
  const ids = await numbering(base, ...seen);
  const conflict = async () => {
    const fresh = await articleFor(viewer, a.id);
    const now = fresh ? await revisionFor(viewer, a.id, { id: fresh.current_revision_id! }) : undefined;
    if (!fresh || !now) return refuse(c, 404, 'error.notFound');
    return refuse(
      c,
      409,
      'edit.conflict',
      {},
      { conflict: await editorView(viewer, fresh, now, await numbering(base, ...seen, now)) },
    );
  };
  // The page moved on since the editor opened it, and the editor has not been shown where it is now.
  if (current.id !== (seen.at(-1) ?? base).id) return conflict();

  const raw = `${sentSummary ?? ''}\n${b.body}`;
  if (/\[@[a-z0-9_]+\]/i.test(raw) || RAW_EMBED.test(raw)) return refuse(c, 400, 'edit.rawCitation');
  if (badLink(raw)) return refuse(c, 400, 'edit.badLink');
  const idOf = (n: number) => ids[n - 1];
  const text = fromEditor(tidyBody(b.body), idOf);
  const lead =
    sentSummary === null
      ? { text: current.summary, unknown: [] as string[] }
      : fromEditor(sentSummary.replace(/\s+/g, ' ').trim(), idOf);
  const unknown = [...new Set([...lead.unknown, ...text.unknown])];
  if (unknown.length)
    return refuse(c, 400, 'edit.unknownCitation', { numbers: unknown.join(', '), first: unknown[0]! });
  if (!text.text.replace(MARK, '').trim()) return refuse(c, 400, 'edit.empty');
  const knownMarks = new Set((current.meta?.amendments ?? []).map((m) => m.id));
  if (markIds(text.text).some((id) => !knownMarks.has(id)) || markIds(lead.text).length > 0)
    return refuse(c, 400, 'edit.unknownMark');
  // Written over the text without the marks of what this editor is not shown: those go back where they stood.
  const unshown = await unshownOf(current);
  if (sentSummary !== null) lead.text = withUnshown(current.summary, unshown, lead.text);
  // Saved exactly as stored where nothing but the spacing of line ends differs.
  const nextBody =
    text.text === tidyBody(withoutUnshown(current.body, unshown))
      ? current.body
      : withUnshown(current.body, unshown, text.text);

  const checked = b.checked === true && (!!current.meta?.human_hold || (current.meta?.human_stale?.length ?? 0) > 0);
  if (nextBody === current.body && lead.text === current.summary && !checked) return refuse(c, 400, 'edit.unchanged');

  // Every citation is a number from the list offered, and the list holds only sources of this page. One thing is left
  // to check: a source of the revision the edit started from that the page has since let go must still be of the
  // page's documents. With that, who may read the page is what it was.
  const cited = citedIds(`${lead.text}\n${nextBody}`);
  const extra = cited.filter((id) => !current.evidence_segment_ids.includes(id));
  if (extra.length) {
    const rows = await sql<
      { id: string; document_id: string }[]
    >`select id, document_id from segments where id = any(${extra})`;
    if (rows.length !== extra.length || rows.some((s) => !current.evidence_document_ids.includes(s.document_id)))
      return refuse(c, 409, 'edit.otherSources');
  }

  const seq = current.seq + 1;
  const human = attribute(
    { body: current.body, summary: current.summary, meta: current.meta },
    { body: nextBody, summary: lead.text },
    viewer.name,
    seq,
  );
  const stored = await save(a, current, viewer, {
    summary: lead.text,
    body: nextBody,
    changeKind: 'edit',
    note: note || (checked && nextBody === current.body && lead.text === current.summary ? words.note.checked : ''),
    human,
    evidenceIds: [...new Set([...current.evidence_segment_ids, ...extra])],
    keepFlags: !checked,
  });
  if (!stored) return conflict();
  // A locked section whose heading the person reworded keeps its lock (compile/section-locks.ts).
  await followLocks(a.id, current.body, nextBody).catch((e) =>
    log.warn('section locks not followed', { article: a.id, error: errorMessage(e) }),
  );
  return c.json({ ok: true, revision_id: stored.revisionId, seq: stored.seq });
});

/**
 * Restore an earlier revision: a new revision with that text.
 *
 *   seq     the revision to restore
 *   code    why, one of the usual reasons (compile/proposals.ts REJECT_CODES), optional
 *   reason  why, in the person's words; needed with 'other', and when what is undone is the agents' work
 *           and no reason was picked: the agents are told it, and do not make the same change again until
 *           a source it rests on has a new edition (compile/approve.ts rememberUndone)
 */
edit.post('/:id/revert', async (c) => {
  const who = await editor(c);
  if (who instanceof Response) return who;
  const { viewer, body: b } = who;
  const a = await articleFor(viewer, c.req.param('id'));
  if (!a) return refuse(c, 404, 'error.notFound');
  const seq = Number(b.seq);
  const reason = typeof b.reason === 'string' ? b.reason.replace(/\s+/g, ' ').trim() : '';
  const code = (REJECT_CODES as readonly unknown[]).includes(b.code) ? (b.code as RejectCode) : null;
  if (b.code !== undefined && b.code !== null && !code) return refuse(c, 400, 'error.badRequest');
  if (code === 'other' && !reason) return refuse(c, 400, 'review.reasonNeeded');
  if (!Number.isInteger(seq) || seq < 1) return refuse(c, 400, 'error.badRequest');
  if (reason.length > MAX.note - 20)
    return refuse(c, 400, 'edit.tooLong', { label: 'field.reason', max: MAX.note - 20 });
  const current = await revisionFor(viewer, a.id, { id: a.current_revision_id! });
  const target = await revisionFor(viewer, a.id, { seq });
  if (!current) return refuse(c, 404, 'error.notFound');
  if (!target) return refuse(c, 404, 'edit.noRevision');
  if (target.body === current.body && target.summary === current.summary) return refuse(c, 400, 'edit.sameText');
  // The text comes back with its citations. They must be of documents the page still rests on, or its readers would change.
  if (target.evidence_document_ids.some((d) => !current.evidence_document_ids.includes(d)))
    return refuse(c, 409, 'edit.otherSources');

  // Undoing people's edits returns the page to what it was. Undoing the writer's work is a person's decision
  // about those lines, and is recorded as one, so that the writer does not make the same change again.
  const undone = await sql<
    { author_type: string }[]
  >`select author_type from revisions where article_id = ${a.id} and seq > ${seq}`;
  // The agents are told why: a person who undoes their work says so, in a word picked or their own.
  if (undone.some((r) => r.author_type !== 'user') && !code && !reason) return refuse(c, 400, 'review.reasonNeeded');
  const was = standing(target.meta, target.body);
  const human = undone.every((r) => r.author_type === 'user')
    ? was
    : attribute(
        { body: current.body, summary: current.summary, meta: current.meta },
        { body: target.body, summary: target.summary },
        viewer.name,
        current.seq + 1,
        was,
      );
  const kept = new Set((target.meta?.amendments ?? []).map((m) => m.id));
  const stored = await save(
    a,
    // The marks of the restored text point to the amendments recorded with it.
    {
      ...current,
      meta: {
        ...current.meta,
        amendments: [
          ...(current.meta?.amendments ?? []).filter((m) => !kept.has(m.id)),
          ...(target.meta?.amendments ?? []),
        ],
      },
    },
    viewer,
    {
      summary: target.summary,
      body: target.body,
      changeKind: 'revert',
      note: words.note.reverted(seq, reasonText(null, reason, code)),
      human,
      evidenceIds: [...new Set([...current.evidence_segment_ids, ...target.evidence_segment_ids])],
      keepFlags: true,
    },
  );
  if (!stored) return refuse(c, 409, 'edit.conflict');
  // A revert undone brings back what it had undone: the memory it left the agents is lifted (compile/approve.ts).
  await liftUndone({
    articleId: a.id,
    restoredSeq: seq,
    by: { id: viewer.userId, name: viewer.name },
    revisionId: stored.revisionId,
  }).catch((e) => log.warn("a revert's memory could not be lifted", { article: a.id, error: errorMessage(e) }));
  // What the agents had changed and a person undid is not changed back by them (compile/approve.ts).
  if (undone.some((r) => r.author_type !== 'user'))
    await rememberUndone({
      articleId: a.id,
      undoneId: current.id,
      restoredSeq: seq,
      by: { id: viewer.userId, name: viewer.name },
      reason,
      code,
      revertId: stored.revisionId,
    }).catch((e) => log.warn('an undone revision could not be remembered', { article: a.id, error: errorMessage(e) }));
  return c.json({ ok: true, revision_id: stored.revisionId, seq: stored.seq });
});

/**
 * Lock one section of the page against automatic editing, with a reason (compile/section-locks.ts):
 * PUT { reason }. The same people who may edit the page by hand may lock and unlock its sections: a
 * lock holds the agents to the text as it stands, which is no more than editing it back would do.
 * Locking the whole page is an administrator's (api/review.ts, ai-mode).
 */
edit.put('/:id/sections/:key/lock', async (c) => {
  const who = await editor(c);
  if (who instanceof Response) return who;
  const { viewer, body: b } = who;
  const a = await articleFor(viewer, c.req.param('id'));
  if (!a) return refuse(c, 404, 'error.notFound');
  const reason =
    typeof b.reason === 'string'
      ? b.reason
          .replace(/[\u0000-\u001f\u007f]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
  if (!reason) return refuse(c, 400, 'review.reasonNeeded');
  if (reason.length > MAX.note) return refuse(c, 400, 'edit.tooLong', { label: 'field.reason', max: MAX.note });
  const lock = await lockSection(a.id, c.req.param('key'), reason, { id: viewer.userId, name: viewer.name });
  if (!lock) return refuse(c, 404, 'edit.noSection');
  log.info('section locked', { article: a.id, key: lock.key, by: viewer.login });
  return c.json({ ok: true, ai: await pageAi(viewer, a.id) });
});

edit.delete('/:id/sections/:key/lock', async (c) => {
  const viewer = c.get('viewer');
  if (viewer.guest || !viewer.userId) return refuse(c, 401, 'edit.signIn');
  if (!(await mayEdit(viewer))) return refuse(c, 403, 'edit.adminsOnly');
  const a = await articleFor(viewer, c.req.param('id'));
  if (!a) return refuse(c, 404, 'error.notFound');
  if (!(await unlockSection(a.id, c.req.param('key')))) return refuse(c, 404, 'edit.noSection');
  log.info('section unlocked', { article: a.id, key: c.req.param('key'), by: viewer.login });
  return c.json({ ok: true, ai: await pageAi(viewer, a.id) });
});
