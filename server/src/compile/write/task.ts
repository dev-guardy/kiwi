/**
 * The writing step: turns one topic into published pages.
 *
 * An article is a build artifact. It is regenerated from the source segments of
 * its topic, so an error cannot survive a rebuild and cannot compound across
 * revisions. People may edit a page as well (api/edit.ts); the lines they wrote are
 * the one thing here that is not rebuilt: see compile/human.ts. What makes rebuilding
 * affordable and stable:
 *   - nothing is rebuilt when its inputs are unchanged (input hash);
 *   - sections whose sources did not change are carried over word for word;
 *   - the previous text is shown to the writer as the form to keep.
 *
 * After the model replies, code decides what is published: citations must
 * resolve to segments that were shown, numbers must occur in the sources, every
 * line is checked against its citations by a second model, lines that still have
 * no support are removed, and source segments that the article failed to cover
 * are added as verbatim quotations. The permission of the article is derived
 * from everything that was shown to the models, not from what got cited.
 */
/*
 * This folder, in the order a pass runs: task.ts (this file) takes the task and decides the versions of the page;
 * evidence.ts gathers what each is written from; build.ts writes or amends it (calls.ts, amend.ts), edits its lines
 * (lines.ts, linkables.ts), verifies them (verify.ts), patches what it does not carry (carried.ts) and repairs its
 * lead (lead.ts); publish.ts stores the revision. types.ts holds what they share.
 */

import { type Fact, logDone, report, type Subject } from '../../agents/activity.ts';
import { workingAs } from '../../agents/current.ts';
import { withNoteFor } from '../../agents/note.ts';
import { styleKey, type WriterStyle, writerStyle } from '../../agents/params.ts';
import { canSee, type Guarded, loadViewer, loadViewerClasses, planVariants, type Viewer } from '../../auth/acl.ts';
import { config } from '../../config.ts';
import { prompts, words } from '../../content/index.ts';
import { sql } from '../../db.ts';
import { glossedSources } from '../../ingest/glossed.ts';
import { partsNow, passagesNow } from '../../ingest/successors.ts';
import { writerModel } from '../../llm/client.ts';
import { stopIfPaused } from '../../pause.ts';
import { gateFor, queueReview } from '../../review/gate.ts';
import { settle } from '../../review/settle.ts';
import { indexArticle } from '../../search/indexer.ts';
import { isFigureText } from '../../segment/segmenter.ts';
import { Defer, type TaskRow } from '../../tasks/queue.ts';
import { CONCEPT_MAX_DOCUMENTS, CONCEPT_MIN_DOCUMENTS, enqueueWrite } from '../../tasks/schedule.ts';
import { sha256 } from '../../util/ids.ts';
import { errorMessage, log } from '../../util/log.ts';
import { asPageTitle, normName, shownDots } from '../../util/text.ts';
import { claimChange } from '../change.ts';
import { claimsHeld, heldReason, storeSupport } from '../claims.ts';
import { checkConflicts, mayCheckConflicts, uncheckedRevisions } from '../conflicts.ts';
import { memoBackground } from '../context.ts';
import { correctionsOf, readableWith } from '../corrections.ts';
import { detailTargets, placeDetail, withoutDetail } from '../detail.ts';
import { standing } from '../human.ts';
import { kindWords } from '../kind-words.ts';
import { recountInlinks } from '../links.ts';
import { citedIds, citingNow } from '../markup.ts';
import { currentMemo, memoWithout } from '../memo.ts';
import { findMentionsOfConcept } from '../mentions.ts';
import { changeBetween } from '../note.ts';
import { nameInOwnLanguage } from '../own-name.ts';
import { passageYears, withOwnYears } from '../own-year.ts';
import { promptVersion } from '../prompts.ts';
import {
  conflicting,
  holdChanges,
  knownProposal,
  modeFor,
  propose,
  rejectionNotes,
  repeatsRejected,
  supersedeWaiting,
} from '../proposals.ts';
import { citingCut } from '../recut.ts';
import { restatementsIn } from '../restated.ts';
import { keepLockedSections } from '../section-locks.ts';
import { acrossDocuments, datedAbout, readingWhatWasDecided, synthesisAbout } from '../synthesis.ts';
import { heardOnly, messagesOnly, untrustedNumbers } from '../trust.ts';
import { loadAmendContext } from './amend.ts';
import { anewFor } from './anew.ts';
import { build } from './build.ts';
import { carriedBy } from './carried.ts';
import {
  asEv,
  changesEvidence,
  chooseConceptDocuments,
  conceptDocuments,
  conceptEvidence,
  countsPeople,
  docEvidence,
  docInfos,
  namesNothing,
  PAGE_GROUP,
  pageTitle,
  type SegRow,
  sectionEvidence,
  withCaseYears,
  withListings,
  withNotation,
} from './evidence.ts';
import { sameText, sameWords } from './lines.ts';
import { conceptNames, linkables } from './linkables.ts';
import { linkedEvidence } from './linked.ts';
import { draftOf, retire, storeRevision, syncConceptNames } from './publish.ts';
import {
  type Built,
  CONCEPT_WAIT_MS,
  type DocInfo,
  type Ev,
  HumanHold,
  PEOPLE_WAIT_MS,
  type Prior,
  type Topic,
  type Variant,
} from './types.ts';

// ───────────────────────── the task ─────────────────────────

/**
 * Why a revision was written, in words a reader sees in the article's history and in recent changes.
 *
 * `reasons`, `ev` and `docs` must be those of the variant being written, never of the whole
 * topic: the note is readable by everyone who can read the variant, and naming a document
 * the variant was not written from would reveal that document to people who cannot see it.
 */
export function describeCause(
  reasons: Topic['dirty_reasons'],
  ev: Pick<Ev, 'id' | 'label' | 'document_id'>[],
  isNew: boolean,
  docs: Map<string, Pick<DocInfo, 'title' | 'issued' | 'rule_no' | 'kept'>>,
  /** The sources differ only because editions the page already knew were read again; nothing was enacted. */
  reread = false,
): { kind: string; note: string } {
  const say = words.note;
  if (isNew) return { kind: 'create', note: say.created };
  if (reread) return { kind: 'update', note: say.reread };
  // In an article written from several documents "제3조" alone does not say whose. A source that is not shown has no
  // place in it to name: that it changed is all that is said.
  const several = docs.size > 1;
  const label = new Map(
    ev.flatMap((e): Array<[string, string]> => {
      const d = docs.get(e.document_id);
      return d?.kept ? [] : [[e.id, several && d ? `${d.title} ${e.label}` : e.label]];
    }),
  );
  const parts: string[] = [];
  const seen = new Set<string>();
  // Documents brought to the page (found to speak of it, or added by an editorial decision): named together, with their dates.
  const brought: string[] = [];
  let source = false;
  const named = (id: unknown) => {
    const d = typeof id === 'string' ? docs.get(id) : undefined;
    return d && !d.kept ? (d.issued ? say.dated(d.title, d.issued) : d.title) : undefined;
  };
  const STATUS: Record<string, 'corrected' | 'retracted' | 'superseded'> = {
    corrected: 'corrected',
    retracted: 'retracted',
    superseded: 'superseded',
    corrects: 'corrected',
    retracts: 'retracted',
    supersedes: 'superseded',
  };
  for (const r of reasons) {
    const type = String(r.type);
    const to = typeof r.to === 'string' ? label.get(r.to) : undefined;
    let text = '';
    if (type === 'modified') text = to ? say.modified(to) : '';
    else if (type === 'added') text = to ? say.added(to) : '';
    else if (type === 'removed') text = say.removed;
    else if (type === 'figure_read') text = say.figureRead(to);
    else if (type === 'table_read') text = say.tableRead(to);
    else if (type === 'code_read') text = say.codeRead(to);
    else if (type === 'evidence_added' || type === 'mention' || type === 'editorial') {
      const name = named(r.document_id);
      if (name && !brought.includes(name)) brought.push(name);
    } else if (type === 'merged') text = typeof r.name === 'string' && r.name ? say.merged(r.name) : '';
    else if (type === 'folded') text = typeof r.name === 'string' && r.name ? say.folded(r.name) : '';
    else if (STATUS[type]) text = say.sourceStatus(STATUS[type], named(r.document_id), false);
    else if (type === 'relation_withdrawn' && STATUS[String(r.relation)])
      text = say.sourceStatus(STATUS[String(r.relation)]!, named(r.document_id), true);
    else if (type === 'source_merged') text = say.sourceMerged(named(r.document_id), named(r.into));
    if (type === 'modified' || type === 'added' || type === 'removed') source = true;
    if (text && !seen.has(text)) {
      seen.add(text);
      parts.push(text);
    }
  }
  if (brought.length === 1) parts.push(say.reflected(brought[0]!));
  else if (brought.length > 1) parts.push(say.reflectedMany(brought.slice(0, 3), Math.max(0, brought.length - 3)));
  if (source)
    return { kind: 'source_revision', note: say.sourceRevision(parts.slice(0, 6), Math.max(0, parts.length - 6)) };
  if (parts.length) return { kind: 'update', note: parts.slice(0, 4).join(', ') };
  // A document's overview is rewritten whenever a new version of the document arrives.
  if (reasons.some((r) => String(r.type) === 'replanned')) {
    const doc = [...new Set(ev.map((e) => e.document_id))]
      .map((id) => docs.get(id))
      .find((d) => d && (d.issued || d.rule_no));
    const version = [doc?.issued?.replace(/-/g, '.'), doc?.rule_no].filter(Boolean).join(' ');
    return { kind: 'source_revision', note: say.newEdition(version) };
  }
  return { kind: 'update', note: say.rewritten };
}

/**
 * Why a page was written again when no passage of its sources changed: who asked, or what
 * moved around it. Never empty. A history line that says only what changed ("3 sections
 * revised") leaves its reader asking who decided to revise them.
 */
export function whyRewritten(o: {
  ordered: boolean;
  /** What the patrol queued it for, if the patrol did. */
  patrol?: unknown;
  /** Asked for outright, whatever the inputs. */
  forced: boolean;
  reread: boolean;
  reasons: Array<{ type?: unknown }>;
  recipeChanged: boolean;
  modelChanged: boolean;
}): string {
  const say = words.note.why;
  const has = (type: string) => o.reasons.some((r) => String(r.type) === type);
  if (o.ordered) return say.order;
  if (o.patrol === 'review') return say.review;
  if (o.reread) return words.note.reread;
  if (has('instruction')) return say.instruction;
  if (has('source_removed')) return say.removed;
  if (has('context')) return say.context;
  // A document these readers may not be told the name of spoke of the page's subject.
  if (has('mention') || has('evidence_added')) return say.sources;
  if (has('access')) return say.access;
  if (has('kept_back')) return say.wording;
  if (has('demand')) return say.demand;
  if (o.patrol === 'refresh' || o.recipeChanged) return say.refresh;
  if (o.modelChanged) return say.model;
  // Nothing above: asked for at the command line, or the set of passages itself moved.
  return o.forced ? say.operator : say.sources;
}

/**
 * Of these names, the ones that are not the title of another page every reader of this one
 * can open. A page does not answer to the name of something that has a page of its own: the
 * name leads there, and here it is a link. (A page some of these readers cannot open does not
 * take the name away from them; api/views.ts decides it again for each reader.) Nor does it answer to the word for
 * what it is one of several of (compile/kind-words.ts).
 */
export async function namesNotTaken(
  names: string[],
  topicId: string,
  readers: { required_audiences: string[]; level: number },
): Promise<string[]> {
  if (names.length === 0) return names;
  const taken = new Set(
    (
      await sql<{ norm: string }[]>`
        select distinct a.title_norm as norm from articles a
        where a.title_norm = any(${names.map(normName)}) and a.topic_id <> ${topicId} and a.status <> 'retired' and a.current_revision_id is not null
          and a.required_audiences <@ ${readers.required_audiences}::text[] and a.level <= ${readers.level}`
    ).map((r) => r.norm),
  );
  const kinds = await kindWords(names, [topicId], readers);
  return names.filter((n) => !taken.has(normName(n)) && !kinds.has(normName(n)));
}

/**
 * The evidence of a page, with each passage that repeats an earlier wording of another document's
 * clause (compile/restated.ts) tagged, and that clause as it now reads added after it, when every
 * reader of the page may read the clause's document.
 */
async function restatedEvidence(
  ev: Ev[],
  readers: { required_audiences: string[]; level: number },
): Promise<{ ev: Ev[]; docs: Map<string, DocInfo> }> {
  const found = await restatementsIn(
    ev.filter((e) => e.role === 'current').map((e) => ({ id: e.id, document_id: e.document_id, text: e.text })),
  );
  if (found.length === 0) return { ev, docs: new Map() };
  const access = new Map(
    (
      await sql<{ id: string; audience_id: string; level: number; open: boolean }[]>`
        select d.id, readers_of(d.audience_id) as audience_id, d.level, ('all' = any(a.principals)) as open from documents d join audiences a on a.id = readers_of(d.audience_id)
        where d.id = any(${[...new Set(found.map((r) => r.clause.document_id))]})`
    ).map((d) => [d.id, d]),
  );
  const readable = found.filter(
    (r) => access.has(r.clause.document_id) && readableWith(access.get(r.clause.document_id)!, readers),
  );
  if (readable.length === 0) return { ev, docs: new Map() };
  const have = new Set(ev.map((e) => e.id));
  const wanted = [...new Set(readable.map((r) => r.clause.now.id))].filter((id) => !have.has(id));
  const clauses = wanted.length
    ? (
        await sql<SegRow[]>`
          select s.id, s.document_id, s.kind, vs.label, vs.path, s.text, s.tokens, s.material, vs.ordinal
          from segments s join documents d on d.id = s.document_id
          join version_segments vs on vs.version_id = d.current_version_id and vs.segment_id = s.id
          where s.id = any(${wanted})`
      ).map((r) => asEv(r))
    : [];
  const byPassage = new Map(readable.map((r) => [r.passage, r]));
  const docs = await docInfos([...new Set(readable.map((r) => r.clause.document_id))]);
  const out: Ev[] = [];
  for (const e of ev) {
    const r = byPassage.get(e.id);
    out.push(
      r
        ? {
            ...e,
            restates: {
              clause: r.clause.now.id,
              name: docs.get(r.clause.document_id)?.kept
                ? prompts.evidence.unnamed
                : `${r.clause.title} ${r.clause.now.label}`.trim(),
              date: r.taken[0]!.date,
              taken: r.taken.map((t) => t.quantity),
              brought: r.clause.brought,
            },
          }
        : e,
    );
    // The clause as it now reads, right after the first passage that repeats it.
    const c = r && clauses.find((x) => x.id === r.clause.now.id && !out.includes(x));
    if (c) out.push(c);
  }
  const brought = new Set(clauses.map((c) => c.document_id));
  return { ev: out, docs: new Map([...docs].filter(([id]) => brought.has(id))) };
}

/**
 * The instructions administrators pinned to a topic's pages (api/app.ts), for one version of the page.
 * An instruction is for the version it was written on and may state what only its readers read: it
 * is given to a version whose readers may all read that one (the same readers or fewer), and only
 * while its author may read the version. An author who is no longer here instructs nothing.
 */
export async function instructionsFor(topicId: string): Promise<(variant: Guarded) => string[]> {
  const pins = await sql<{ body: string; author: string; required_audiences: string[]; level: number }[]>`
    select body, author, required_audiences, level from pins where topic_id = ${topicId} and status = 'active' and kind = 'instruction' order by created_at`;
  const authors = new Map<string, Viewer | undefined>();
  for (const a of new Set(pins.map((p) => p.author)))
    authors.set(a, a.startsWith('user:') ? await loadViewer(a.slice('user:'.length)) : undefined);
  const narrower = (variant: Guarded, pin: Guarded) =>
    variant.level >= pin.level && pin.required_audiences.every((a) => variant.required_audiences.includes(a));
  // An agent's instruction (a reader's comment it checked against the sources, social/comments.ts) was written from
  // what every reader of that version may read; it goes to the versions at least as closed, like a person's.
  return (variant) =>
    pins
      .filter((p) => {
        if (p.required_audiences.length === 0 || !narrower(variant, p)) return false;
        if (p.author.startsWith('agent:')) return true;
        const author = authors.get(p.author);
        return !!author && canSee(author, variant);
      })
      .map((p) => p.body);
}

/**
 * Which versions of a page an order reaches: those whoever gave it may read, by their rights now
 * (an order to write a page again, or to give up the lines people wrote in it, is for what they
 * can see). Work nobody ordered (a patrol, the command line) reaches every version; an order from
 * an account that is gone reaches none.
 */
export async function orderReaches(task: Pick<TaskRow, 'ordered_by'>): Promise<(variant: Guarded) => boolean> {
  if (!task.ordered_by) return () => true;
  const by = await loadViewer(task.ordered_by);
  return (variant) => !!by && canSee(by, variant);
}

export async function writeTask(payload: Record<string, unknown>, task: TaskRow): Promise<unknown> {
  const topicId = String(payload.topicId);
  // Written anew whatever its inputs. An order is carried out only on the versions of the page
  // whoever gave it may read (forcedOn, below); to the others this is an ordinary pass.
  const forced = payload.force === true;
  let [topic] = await sql<Topic[]>`
    select id, kind, document_id, version_id, name, name_norm, descriptor, status, dirty_reasons from topics where id = ${topicId}`;
  if (!topic) return { skipped: 'topic not found' };
  const existing = await sql<
    { id: string; variant_key: string }[]
  >`select id, variant_key from articles where topic_id = ${topicId} and status <> 'retired'`;
  /** A concept: how many documents spoke of it when this pass read its evidence. */
  let speaking: number | undefined;

  const finish = async (result: Record<string, unknown>) => {
    // New reasons that arrived while writing mean another pass is needed.
    const cleared = await sql`
      update topics set dirty = false, dirty_reasons = '[]', updated_at = now()
      where id = ${topicId} and dirty_reasons = ${sql.json(topic!.dirty_reasons as never)} returning id`;
    // How many documents spoke of a concept when its page was last looked at: the next rewrite
    // is due when that has doubled (tasks/schedule.ts, conceptCall).
    if (topic!.kind === 'concept' && speaking !== undefined) {
      await sql`update topics set held_at = null, written_documents = ${speaking} where id = ${topicId}`;
    }
    if (cleared.length === 0) await enqueueWrite(topicId);
    return result;
  };

  if (topic.status !== 'active') {
    await retire(existing.map((a) => a.id));
    if (topic.document_id) await syncConceptNames(topic.document_id);
    return finish({ retired: existing.length });
  }

  if (topic.kind === 'concept') {
    // Wait while one of the documents this page draws on is being read or planned again: a
    // moment later its passages are different ones. Its pages still being written are not
    // waited for. During a long import some page of some document always is, and a concept
    // that many documents mention would stand aside for ever, taken up and put back every few
    // seconds; when it is written is decided before it is queued (tasks/schedule.ts, conceptCall).
    const [busy] = await sql<{ n: number }[]>`
      select count(*)::int as n from tasks
      where status in ('queued', 'running') and id <> ${task.id}
        and ((kind = 'plan' and key in (select te.document_id from topic_evidence te where te.topic_id = ${topicId}))
             or (kind in ('parse', 'link') and key in (select v.id from document_versions v join topic_evidence te on te.document_id = v.document_id where te.topic_id = ${topicId})))`;
    if ((busy?.n ?? 0) > 0) throw new Defer(CONCEPT_WAIT_MS, 'waiting for documents in flight');
    await findMentionsOfConcept(topicId);
    // Worth a page, it is given the name it has in the wiki's language, and looked for again under that one.
    const [spoken] = await sql<{ n: number }[]>`
      select count(distinct document_id)::int as n from topic_evidence where topic_id = ${topicId}`;
    if ((spoken?.n ?? 0) >= CONCEPT_MIN_DOCUMENTS && (await nameInOwnLanguage(topicId, task.id)))
      await findMentionsOfConcept(topicId);
    [topic] = await sql<Topic[]>`
      select id, kind, document_id, version_id, name, name_norm, descriptor, status, dirty_reasons from topics where id = ${topicId}`;
    if (!topic) return { skipped: 'topic not found' };
  }

  // The overview of a source waits for whom it lists: a list of people is told otherwise than a text (people/listed.ts).
  if (topic.kind === 'doc' && topic.document_id) {
    const [reading] = await sql`
      select 1 from tasks where kind = 'people' and key = ${topic.document_id} and status in ('queued', 'running') and attempts < 2`;
    if (reading) throw new Defer(PEOPLE_WAIT_MS, 'waiting for whom it lists');
  }

  // Evidence, before permissions are applied.
  let ev: Ev[] = [];
  let intro = '';
  let omitted = 0;
  /** How many passages the document of an overview has in all, and whether its memo chose the ones shown. */
  let docParts = 0;
  let docRead = false;
  let docBlocks: Array<{ title: string; labels: string[] }> = [];
  let docLoose: string[] = [];
  let docFull = true;
  let docWhole = false;
  let docPages: Array<{ title: string; labels: string[] }> = [];
  // What was learned by reading the whole document first (compile/memo.ts): told to every writer of its pages.
  const memo = topic.document_id && topic.kind !== 'concept' ? await currentMemo(topic.document_id) : undefined;
  let docs: Map<string, DocInfo>;
  let variants: Variant[] = [];
  /** A concept more documents speak of than a page is written from: the documents each variant draws on. */
  const drawnFrom = new Map<string, string[]>();
  // A page across documents the editors proposed is planned and given evidence like a concept (compile/synthesis.ts).
  if (acrossDocuments(topic.kind)) {
    // Counted the way the scheduler counts (tasks/schedule.ts, enqueueWrite): what it compares the next count with.
    speaking =
      (
        await sql<
          { n: number }[]
        >`select count(distinct document_id)::int as n from topic_evidence where topic_id = ${topicId}`
      )[0]?.n ?? 0;
    // Who may read what is settled on every document that speaks of the concept; the text is
    // then read only from the documents a variant is written from.
    const standing = await conceptDocuments(topic.id);
    docs = await docInfos(standing.map((d) => d.document_id));
    const sources = [...docs.values()].map((d) => ({ document_id: d.id, audience_id: d.audience_id, level: d.level }));
    // A concept earns its own article when two or more documents speak of it.
    if (standing.length)
      variants = planVariants(sources, await loadViewerClasses(), config.compile.maxVariantsPerTopic).filter(
        (v) => v.document_ids.length >= CONCEPT_MIN_DOCUMENTS,
      );
    for (const v of variants) {
      if (v.document_ids.length > CONCEPT_MAX_DOCUMENTS)
        drawnFrom.set(
          v.variant_key,
          chooseConceptDocuments(standing.filter((d) => v.document_ids.includes(d.document_id))),
        );
    }
    // A page the editors proposed is named, and its subject set, from what they read (editorial.ts): only
    // readers of all of that are given the name. A variant for other readers is not written.
    if (topic.kind === 'synthesis') variants = await readingWhatWasDecided(topic.id, variants);
    const wanted = [...new Set(variants.flatMap((v) => drawnFrom.get(v.variant_key) ?? v.document_ids))];
    if (wanted.length) ev = await conceptEvidence(topic, wanted, standing.length);
  } else {
    if (topic.kind === 'section') ev = await sectionEvidence(topic);
    else if (topic.kind === 'doc')
      ({
        ev,
        parts: docParts,
        read: docRead,
        blocks: docBlocks,
        loose: docLoose,
        full: docFull,
        whole: docWhole,
        pages: docPages,
      } = await docEvidence(topic, memo));
    else {
      const c = await changesEvidence(topic);
      ev = c.ev;
      omitted = c.omitted;
      intro = `${prompts.writer.about.previous(c.prevLabel)}\n`;
    }
    docs = await docInfos([...new Set(ev.map((e) => e.document_id))]);
    // The page bears the name of its one source and is about it: when that source spoke needs no saying line by line.
    for (const d of docs.values()) {
      delete d.said_in;
      delete d.tells_its_time;
    }
    const sources = [...docs.values()].map((d) => ({ document_id: d.id, audience_id: d.audience_id, level: d.level }));
    if (ev.length) variants = planVariants(sources, [], 1);
  }
  // Passages whose numbers were not read reliably are marked, so the writer does not put them back together (compile/trust.ts).
  const untrusted = await untrustedNumbers(ev.map((e) => e.id));
  if (untrusted.size) ev = ev.map((e) => (untrusted.has(e.id) ? { ...e, untrusted: true } : e));
  ev = withNotation(ev);
  // So are those a machine wrote down from what was said.
  const heard = await heardOnly(ev.map((e) => e.id));
  if (heard.size) ev = ev.map((e) => (heard.has(e.id) ? { ...e, heard: true } : e));
  // And those that are messages people wrote one another.
  const talk = await messagesOnly(ev.map((e) => e.id));
  if (talk.size) ev = ev.map((e) => (talk.has(e.id) ? { ...e, talk: true } : e));
  // And of a source that tells many cases, each is from the year of its own.
  ev = await withCaseYears(ev, docs);
  // And those that list people, whose lines no page writes out.
  const { lists, ...listed } = await withListings(ev);
  ev = listed.ev;
  const keep = new Set(variants.map((v) => v.variant_key));
  await retire(existing.filter((a) => !keep.has(a.variant_key)).map((a) => a.id));
  // The memo names passages by id; the writer is told their labels.
  const labels = new Map(
    memo && topic.document_id
      ? (
          await sql<{ id: string; label: string }[]>`
            select vs.segment_id as id, vs.label from documents d join version_segments vs on vs.version_id = d.current_version_id where d.id = ${topic.document_id}`
        ).flatMap((r, _, all) =>
          namesNothing(
            r.label,
            all.map((x) => x.label),
          )
            ? []
            : [[r.id, r.label] as const],
        )
      : [],
  );

  const pinsFor = await instructionsFor(topicId);
  const forcedOn = await orderReaches(task);
  const changedIds = new Set<string>();
  for (const r of topic.dirty_reasons) if (typeof r.to === 'string') changedIds.add(r.to);
  // Each reason is about one document. A variant is told only the reasons about documents it is written from.
  const versionIds = [
    ...new Set(topic.dirty_reasons.map((r) => r.version_id).filter((v): v is string => typeof v === 'string')),
  ];
  const docOfVersion = new Map(
    (versionIds.length
      ? await sql<
          { id: string; document_id: string }[]
        >`select id, document_id from document_versions where id = any(${versionIds})`
      : []
    ).map((v) => [v.id, v.document_id]),
  );
  const reasonsFor = (documentIds: string[]) =>
    topic!.dirty_reasons.filter((r) => {
      if (typeof r.document_id === 'string') return documentIds.includes(r.document_id);
      if (typeof r.version_id === 'string') return documentIds.includes(docOfVersion.get(r.version_id) ?? '');
      return true;
    });

  // Documents correcting a source, read with it by the pages whose readers may read them (compile/corrections.ts).
  const corrections = await correctionsOf([...docs.keys()]);
  const correctingDocs = await docInfos([...new Set(corrections.map((c) => c.by))]);

  const results: Array<Record<string, unknown>> = [];
  for (const variant of variants) {
    const force = forced && forcedOn(variant);
    // The variant's readers are those who may read every document that speaks of the concept
    // to them; its text is written from the documents chosen among those.
    const from = drawnFrom.get(variant.variant_key) ?? variant.document_ids;
    const fixes = corrections.filter((c) => from.includes(c.of) && readableWith(c, variant));
    const fixEv = [
      ...new Map(
        fixes.flatMap((c) =>
          c.passages.map((p) => [p.id, { ...asEv(p), corrects: docs.get(c.of)?.title ?? '' }] as const),
        ),
      ).values(),
    ];
    // Passages that repeat an earlier wording of another document's clause are read with that clause as it now reads.
    const restated = await restatedEvidence([...ev.filter((e) => from.includes(e.document_id)), ...fixEv], variant);
    // A part of one source is read with what other sources say where its passages lead (compile/write/linked.ts).
    const linked =
      topic.kind === 'section'
        ? await linkedEvidence(restated.ev, variant)
        : { ev: [], docs: new Map<string, DocInfo>() };
    const vEv = [...restated.ev, ...linked.ev];
    const vDocs = new Map(
      [...docs, ...correctingDocs, ...restated.docs, ...linked.docs].filter(
        ([id]) => from.includes(id) || fixes.some((c) => c.by === id) || restated.docs.has(id) || linked.docs.has(id),
      ),
    );
    const mainDoc = topic.document_id ? docs.get(topic.document_id) : undefined;
    let title = '';
    let fixedAliases: string[] = [];
    let about = intro;
    if (topic.kind === 'doc') {
      title = pageTitle(mainDoc) || topic.name;
      // By the title its source prints and by what that says in the wiki's language, where it is shown by both.
      fixedAliases = (await glossedSources()).find((s) => s.id === topic.document_id)?.names ?? [];
      const profile = mainDoc?.profile ?? '';
      const counts = new Set(vEv.filter(countsPeople).map((e) => e.label));
      const named = (labels: string[]) => labels.filter((l) => !counts.has(l));
      const listed = (list: Array<{ title: string; labels: string[] }>) =>
        list.map((b) => prompts.writer.about.block(b.title, named(b.labels))).join('\n');
      const loose = named(docLoose);
      const held = [listed(docBlocks), docFull && loose.length ? prompts.writer.about.loose(loose) : '']
        .filter(Boolean)
        .join('\n');
      about += docWhole
        ? prompts.writer.about.doc(vEv.length, docParts, docRead, profile) + prompts.writer.about.whole
        : prompts.writer.about.doc(vEv.length, docParts, docRead, profile, held, listed(docPages), docFull);
    } else if (topic.kind === 'section') {
      title = `${pageTitle(mainDoc)}/${topic.name}`;
      about += prompts.writer.about.section(pageTitle(mainDoc), topic.descriptor || topic.name);
    } else if (topic.kind === 'changes') {
      title = `${pageTitle(mainDoc)}/${topic.name}`;
      about += prompts.writer.about.changes(pageTitle(mainDoc), omitted);
    } else if (topic.kind === 'synthesis') {
      title = asPageTitle(topic.name);
      about += await synthesisAbout(topic.id, from);
    } else {
      const names = await conceptNames(topic, variant.document_ids);
      title = asPageTitle(names.title || topic.name);
      fixedAliases = names.aliases;
      about += prompts.writer.about.concept(from.length);
    }
    // Sources the editors chose to add as later material (compile/synthesis.ts); nothing for most pages.
    if (acrossDocuments(topic.kind)) about += await datedAbout(topic.id, from);
    // As every name is shown (util/text.ts): a section's name may be copied from a heading typed with "․".
    title = shownDots(title);
    if (!title.replace('/', '').trim()) continue;

    // A page set aside when two variants came to have the same readers takes its address back when they part again.
    const revived = await sql`
      update articles set variant_key = ${variant.variant_key}
      where id = (select id from articles where topic_id = ${topicId} and status = 'retired' and starts_with(variant_key, ${`${variant.variant_key}~`}) order by updated_at desc limit 1)
        and not exists (select 1 from articles x where x.topic_id = ${topicId} and x.variant_key = ${variant.variant_key})
      returning id`;
    const [prior] = await sql<Prior[]>`
      select a.id as article_id, r.id as revision_id, a.title, r.summary, r.body, r.meta, r.evidence_segment_ids, r.evidence_document_ids, r.created_at, r.input_hash, r.stats, a.status
      from articles a left join revisions r on r.id = a.current_revision_id
      where a.topic_id = ${topicId} and a.variant_key = ${variant.variant_key}`;
    // Passages read again since the page was written are cited as the passages that hold them now, as the page is
    // shown and the evidence gives them: its lines keep their citations instead of being withheld as retired text.
    // What it was written from, as it was read then (compile/write/anew.ts).
    const readBefore = [...(prior?.evidence_segment_ids ?? [])];
    if (prior?.revision_id) {
      // One cut in several is cited, line by line, as the part that holds what the line says (compile/recut.ts).
      const parts = await partsNow(citedIds(`${prior.summary ?? ''}\n${prior.body ?? ''}`));
      prior.summary = prior.summary && citingCut(prior.summary, parts);
      prior.body = prior.body && citingCut(prior.body, parts);
      const moved = await passagesNow([
        ...new Set([...citedIds(`${prior.summary ?? ''}\n${prior.body ?? ''}`), ...(prior.evidence_segment_ids ?? [])]),
      ]);
      if (moved.size) {
        prior.summary = prior.summary && citingNow(prior.summary, moved);
        prior.body = prior.body && citingNow(prior.body, moved);
        prior.evidence_segment_ids = [...new Set((prior.evidence_segment_ids ?? []).map((id) => moved.get(id) ?? id))];
      }
    }
    const vPins = pinsFor(variant);
    // A picture keeps its id when it is read again, so what it was read as is part of the input.
    // (Left out when there are no pictures, so pages without any keep the hash they have.)
    const readings = vEv.filter((e) => isFigureText(e.text)).map((e) => sha256(e.text).slice(0, 12));
    // Likewise a passage found to have been read poorly: the page is written again with the warning. (Left out when none is.)
    const poor = vEv.filter((e) => e.untrusted).map((e) => e.id);
    // And a passage found to list people, whose lines the page no longer owes. (Left out when none does.)
    const listing = vEv.flatMap((e) => (e.lists ? [`${e.id}:${lists.get(e.id)?.total}`] : []));
    // And what is from another year than its source is: the cases of a source are read after the first pages from it. (Left out when none is.)
    const years = vEv.flatMap((e) =>
      e.said_in !== undefined && e.said_in !== (vDocs.get(e.document_id)?.said_in ?? null)
        ? [`${e.id}:${e.said_in}`]
        : [],
    );
    // And a source that is not shown, or was not and now is: its name comes off the page, or may go on it. (Left out when all are.)
    const kept = [...vDocs.values()].filter((d) => d.kept).map((d) => d.id);
    // How the page is written: kept with the page (its revision's stats), so that a later pass by another
    // agent keeps its form; a page written anew takes the form of the agent writing it. (Left out of the
    // inputs when it is the middle form, so pages written before agents had profiles keep their hash.)
    // The agent's wording note only on a page the administrator who wrote it may read (agents/note.ts).
    const style: WriterStyle | null =
      force || !prior?.revision_id
        ? writerStyle(await withNoteFor(await workingAs(), variant))
        : ((prior.stats as { style?: WriterStyle | null } | null)?.style ?? null);
    const inputHash = sha256(
      JSON.stringify([
        promptVersion(topic.kind),
        writerModel(),
        topic.kind,
        variant.variant_key,
        title,
        about,
        vEv.map((e) => `${e.role}:${e.id}`),
        vPins,
        config.compile.verify,
        ...(readings.length ? [readings] : []),
        ...(poor.length ? [{ poor }] : []),
        ...(listing.length ? [{ listing }] : []),
        ...(years.length ? [{ years }] : []),
        ...(kept.length ? [{ kept: kept.sort() }] : []),
        ...(style ? [{ style: styleKey(style) }] : []),
      ]),
    );
    if (!force && prior?.input_hash === inputHash && prior.status !== 'retired') {
      results.push({ variant: variant.variant_key, skipped: 'inputs unchanged' });
      continue;
    }
    const vReasons = reasonsFor(from);
    // New readers alone change no word of the page: same documents, same evidence. Keep the revision.
    if (
      !force &&
      prior?.revision_id &&
      (prior.status !== 'retired' || revived.length > 0) &&
      vReasons.length > 0 &&
      vReasons.every((r) => String(r.type) === 'access')
    ) {
      const shown = new Set(vEv.map((e) => e.id));
      const hadDocs = prior.evidence_document_ids ?? [];
      const sameDocs = hadDocs.length === from.length && hadDocs.every((d) => from.includes(d));
      if (sameDocs && (prior.evidence_segment_ids ?? []).every((id) => shown.has(id))) {
        await sql`update revisions set input_hash = ${inputHash} where id = ${prior.revision_id}`;
        if (prior.status === 'retired') {
          // Set aside only because another variant had come to the same readers: it stands as it was.
          await sql`update articles set status = 'published', required_audiences = ${variant.required_audiences}, level = ${variant.level}, updated_at = now() where id = ${prior.article_id}`;
          await indexArticle(prior.article_id);
        }
        results.push({ variant: variant.variant_key, skipped: 'readers changed, text unchanged' });
        continue;
      }
    }
    // What people asked of the agents for this page (compile/proposals.ts), settled before any model is called.
    // Why this pass came about, as a reviewer is shown it: the topic's reasons, and who sent it when no source moved.
    const asked: Array<Record<string, unknown>> = [
      ...vReasons,
      ...(task.ordered_by ? [{ type: 'ordered' }] : []),
      ...(typeof payload.patrol === 'string' ? [{ type: 'patrol', duty: payload.patrol }] : []),
    ];
    const control = await modeFor(prior?.article_id ?? null, from);
    // A locked page is never published by the agents. When a passage it cites was amended or repealed, its text may
    // now be wrong: a proposal is written for a person to decide (a review request), instead of keeping quiet.
    const clash =
      control.mode === 'locked' && prior?.article_id
        ? conflicting(asked, new Set(citedIds(`${prior.summary ?? ''}\n${prior.body ?? ''}`)))
        : [];
    if (control.mode === 'locked' && prior?.article_id) {
      // What would have been written about is kept on the page, and given back when it is unlocked.
      const held = await holdChanges(prior.article_id, asked);
      if (clash.length === 0) {
        results.push({ variant: variant.variant_key, skipped: 'locked', held });
        continue;
      }
    }
    const proposing = control.mode === 'review' || clash.length > 0;
    const known = await knownProposal(topic.id, variant.variant_key, inputHash, prior?.revision_id ?? null);
    // A person turned down what these very inputs gave: not written up again, unless an administrator orders it.
    if (known?.status === 'rejected' && !(force && task.ordered_by)) {
      results.push({ variant: variant.variant_key, skipped: 'rejected before', proposal: known.id });
      continue;
    }
    // What these very inputs gave is waiting already: for people where they asked to see it, and otherwise for
    // the policy to settle (review/settle.ts). Written again unasked, the same page was drafted up to six times
    // while its first draft waited, each draft replacing the last. A forced pass (an order, the patrol's second
    // try at a doubted page) writes again.
    if (known?.status === 'pending' && (proposing || !force)) {
      results.push({ variant: variant.variant_key, skipped: 'proposed already', proposal: known.id });
      continue;
    }
    // Reasons people gave for turning earlier proposals down, told to the writer. They are not inputs:
    // a rejection alone does not set the same pass going again.
    const rejections = await rejectionNotes(topic.id, variant.variant_key);
    // Paused meanwhile: the task goes back to the queue before this page's first model call (pause.ts).
    // A page whose writing has begun is finished: stopping in the middle would publish a half-checked text.
    await stopIfPaused();
    // From here the page is being worked on. Who may know its name is who may read this variant.
    // Lines people wrote stand until a person says otherwise. A rewrite ordered without that word is not carried out,
    // whoever queued it (an administrator's order says it with `discardHuman`; a patrol never does).
    const human = payload.discardHuman === true && force ? undefined : standing(prior?.meta, prior?.body);
    if (human && force) {
      results.push({ variant: variant.variant_key, skipped: 'holds edits made by people' });
      continue;
    }
    const subject: Subject = {
      type: 'article',
      id: prior?.article_id ?? null,
      title,
      required: variant.required_audiences,
      level: variant.level,
    };
    report('researching', { subject });
    const offered = await linkables(topic, from, vDocs, title);
    // A forced rebuild and an editor's instruction ask for a fresh article; a change in the sources asks for an amendment.
    // A picture or a table read anew has no "before" to amend from: the sections that cite it are written again, the rest carried over.
    // So does a correction: the lines it corrects cite passages that did not change, which an amendment leaves as they are.
    // A page people edited is amended or left alone, whatever the reason for this pass.
    const newCorrection = vEv.some(
      (e) => (e.corrects || e.restates) && !(prior?.evidence_segment_ids ?? []).includes(e.restates?.clause ?? e.id),
    );
    const amendable =
      !force &&
      !!prior?.body &&
      (!!human ||
        (!newCorrection &&
          !vReasons.some((r) =>
            ['instruction', 'figure_read', 'table_read', 'code_read', 'corrected', 'kept_back'].includes(
              String(r.type),
            ),
          )));
    const anew = amendable && !human && topic.kind === 'section' ? await anewFor(prior!, readBefore, vEv) : undefined;
    const amendCtx = amendable && !anew ? await loadAmendContext(prior!, vEv, from) : undefined;
    if (amendCtx && rejections.length) amendCtx.notes = rejections;
    let built: Built;
    try {
      // `fresh` asks for a page written from nothing: no section is carried over from the revision before.
      // The lines leading to the detail are not the writer's: it neither sees nor amends them; they are written again below.
      const base = prior?.body && !human ? { ...prior, body: withoutDetail(prior.body) } : prior;
      // What was noted of a list of people counts its columns and names its people: such a page is told by neither.
      const told = memo && memoWithout(memo, new Set(lists.keys()));
      const background = told ? memoBackground(told, (id) => labels.get(id), topic.kind === 'doc') : '';
      built = await build(
        topic,
        title,
        about,
        vEv,
        vDocs,
        offered,
        [...vPins, ...rejections],
        base?.body && (human || (payload.fresh !== true && !anew)) ? base : undefined,
        changedIds,
        fixedAliases,
        task.id,
        amendCtx,
        human,
        background,
        style,
      );
      if (style) built.stats.style = style;
      if (anew) built.stats.anew = anew;
    } catch (e) {
      if (!(e instanceof HumanHold) || !prior?.revision_id) throw e;
      // Left as it is. These inputs are remembered so that the same pass is not attempted again,
      // and when the sources did change, the page says so until a person has looked.
      await sql`
        update revisions set input_hash = ${inputHash},
          meta = case when ${e.sourcesChanged} then jsonb_set(meta, '{human_hold}', ${sql.json({ at: new Date().toISOString() } as never)}) else meta end
        where id = ${prior.revision_id}`;
      results.push({
        variant: variant.variant_key,
        skipped: 'holds edits made by people',
        sources_changed: e.sourcesChanged,
      });
      continue;
    }
    built.aliases = await namesNotTaken(built.aliases, topic.id, variant);
    // The sections carried over have the year their passages were taken to be from when they were written.
    if (acrossDocuments(topic.kind)) {
      const years = await passageYears([...new Set(citedIds(`${built.summary}\n${built.body}`))]);
      if (!built.human?.summary) built.summary = withOwnYears(built.summary, years);
      built.body = withOwnYears(built.body, years, new Set(built.human?.lines.map((l) => l.h)));
    }
    // A patrol's maintenance pass (refresh, review) is one run in recent changes, not a line per page (api/views.ts).
    if (typeof payload.patrol === 'string') built.stats.run = payload.patrol;
    // What a summary page leaves out stays one click away (compile/detail.ts).
    if ((topic.kind === 'doc' || acrossDocuments(topic.kind)) && !human) {
      const cited = [...new Set([...citedIds(built.body), ...citedIds(built.summary)])];
      const targets = await detailTargets(
        topic,
        topic.kind === 'doc' && topic.document_id ? [topic.document_id] : from,
        cited,
        variant,
      );
      const placed = placeDetail(built.body, targets, words.more);
      built.body = placed.body;
      const have = new Set(built.links.map((l) => normName(l.target)));
      built.links = [...built.links, ...placed.links.filter((l) => !have.has(normName(l.target)))];
      built.stats.detail_links = placed.links.length;
    }
    // Every edition these reasons speak of had already taken its place when the page was last written:
    // the file was read again, the regulation was not amended.
    const spoken = [
      ...new Set(
        vReasons
          .filter((r) => ['modified', 'added', 'removed', 'replanned'].includes(String(r.type)))
          .map((r) => r.version_id)
          .filter((x): x is string => typeof x === 'string'),
      ),
    ];
    const reread =
      !!prior?.created_at &&
      spoken.length > 0 &&
      (
        await sql<
          { n: number }[]
        >`select count(*)::int as n from document_versions where id = any(${spoken}) and first_linked_at is not null and first_linked_at < ${prior.created_at}`
      )[0]?.n === spoken.length;
    // A pass that changed no word is not a revision: the history is a list of changes. What it
    // learned (these inputs and passages were seen, a person's line has gone stale) is noted on
    // the revision that stands, so the same inputs are not taken for new again.
    if (prior?.revision_id && (sameText(prior, built) || sameWords(prior, built))) {
      const noted = {
        ...(built.human ? { human: built.human } : {}),
        ...(built.humanStale?.length ? { human_stale: built.humanStale } : {}),
      };
      const evidence = built.ev.map((e) => e.id);
      const sources = [...new Set(built.ev.map((e) => e.document_id))].sort();
      await sql`update revisions set input_hash = ${inputHash}, evidence_segment_ids = ${evidence}, evidence_document_ids = ${sources},
                meta = coalesce(meta, '{}'::jsonb) || ${sql.json(noted as never)} where id = ${prior.revision_id}`;
      results.push({ variant: variant.variant_key, skipped: 'nothing to change' });
      continue;
    }
    // A page written again so that it carries more of its sources (the patrol's coverage duty, compile/coverage.ts)
    // is published only if it does. One that carries no more changed its words for nothing, and one that carries
    // less undid what stood: either way the page stays as it is, and the document is not tried again in that state.
    if (payload.patrol === 'coverage' && prior?.revision_id && (topic.kind === 'section' || topic.kind === 'doc')) {
      const owed = built.ev.filter((e) => !!e.group && !e.group.startsWith(PAGE_GROUP));
      const before = carriedBy(prior.body ?? '', prior.summary ?? '', owed);
      const after = carriedBy(built.body, built.summary ?? '', owed);
      if (after.carried <= before.carried) {
        results.push({
          variant: variant.variant_key,
          skipped: 'carries no more',
          lines: after.lines,
          carried: after.carried,
          before: before.carried,
        });
        continue;
      }
    }
    const cause = describeCause(vReasons, built.ev, !prior?.revision_id, vDocs, reread);
    // "Rewritten" says nothing to someone reading the history. Why is known from who asked or
    // from what moved (whyRewritten); what changed is read off the two texts, and is said after
    // any other cause too ("새 판 반영: … (‘전망’ 절 고침)"). No model is asked for any of it.
    const pictures = new Set(built.ev.filter((e) => isFigureText(e.text)).map((e) => e.id));
    const changed = prior?.revision_id ? words.note.change(changeBetween(prior, built, (id) => pictures.has(id))) : '';
    if (prior?.revision_id && cause.note !== words.note.rewritten && cause.note !== words.note.reread)
      cause.note = words.note.withChange(cause.note, changed);
    if (prior?.revision_id && (cause.note === words.note.rewritten || cause.note === words.note.reread)) {
      const what = changed || words.note.unchangedWords;
      const why = whyRewritten({
        ordered: !!task.ordered_by,
        patrol: payload.patrol,
        forced: force,
        reread: cause.note === words.note.reread,
        reasons: vReasons,
        // (A revision a person wrote records neither: nothing is said about a recipe it never had.)
        recipeChanged: !!prior.stats?.prompt_version && prior.stats.prompt_version !== promptVersion(topic.kind),
        modelChanged: !!prior.stats?.model && prior.stats.model !== writerModel(),
      });
      cause.note = words.note.detail(why, what);
    }
    report('publishing');
    const draft = await draftOf(topic, variant, built, built.ev, inputHash, cause.kind, cause.note);
    // Sections a person locked keep their words; what the writer would change in them is a person's to decide (compile/section-locks.ts).
    const locks = await keepLockedSections(prior ?? null, draft, asked);
    // Asked again: a person may have locked the page or asked for review while it was being written.
    const now = await modeFor(prior?.article_id ?? null, from);
    const lockedNow = now.mode === 'locked' && !!prior?.article_id;
    if (lockedNow && clash.length === 0) {
      const held = await holdChanges(prior!.article_id, asked);
      results.push({ variant: variant.variant_key, skipped: 'locked', held });
      continue;
    }
    // A person said no to part of this before (turned it down, or undid it), and its sources are as they were: a person decides again.
    const repeats =
      now.mode === 'auto' &&
      (await repeatsRejected(
        topic.id,
        variant.variant_key,
        claimChange(prior?.revision_id ? { summary: prior.summary ?? '', body: prior.body ?? '' } : null, draft),
      ));
    // An important change is reviewed by an agent of another perspective first, and an agent that may only propose proposes (review/gate.ts).
    const before = prior?.revision_id
      ? { summary: prior.summary ?? '', body: prior.body ?? '', meta: prior.meta as Record<string, unknown> | null }
      : null;
    const gate = await gateFor({
      mode: now.mode,
      topicKind: topic.kind,
      before,
      draft,
      forPerson: lockedNow || repeats,
    });
    draft.meta = { ...draft.meta, agent: { id: gate.author.id, name: gate.author.name, version: gate.author.version } };
    // What supports the lines is kept by their wording, whether the draft is published or proposed (compile/claims.ts).
    await storeSupport(built.support ?? []).catch((e) =>
      log.warn('claim support not kept', { topic: topic.id, error: errorMessage(e) }),
    );
    // Too much of the draft could not be verified: a person decides on what is left.
    const unverified = claimsHeld(built.stats);
    if (now.mode === 'review' || lockedNow || repeats || gate.propose || unverified.held || locks.only) {
      const reasons = [...(unverified.held ? [...asked, heldReason(built.stats)] : asked), ...locks.reasons];
      const kept = await propose(
        {
          draft: locks.asked(draft),
          articleId: prior?.article_id ?? null,
          baseRevisionId: prior?.revision_id ?? null,
          reasons,
        },
        { author: { id: gate.author.id, version: gate.author.version }, important: gate.important },
      );
      // Lines the verifier could not support are not an agent's to review: there is nothing in them to weigh.
      const reviewing = kept.outcome === 'proposed' && !!gate.reviewer && !unverified.held && !locks.asks;
      if (reviewing) await queueReview(kept.id, gate.reviewer!);
      // With no review to wait for, the policy settles what nobody asked to see (review/settle.ts): at once,
      // so that a page is not kept back for the patrol's next round.
      const settled =
        kept.outcome === 'proposed' && !reviewing
          ? await settle(kept.id).catch((e) => {
              log.warn('a proposal was not settled', { proposal: kept.id, error: errorMessage(e) });
              return null;
            })
          : null;
      if (settled?.published) {
        const [pub] = await sql<{ article_id: string; seq: number }[]>`
          select article_id, seq from revisions where id = ${settled.published}`;
        const st = built.stats as { amend?: unknown; evidence?: number };
        logDone(st.amend ? 'amended' : 'wrote', {
          subject: { ...subject, id: pub?.article_id ?? subject.id },
          facts: [
            ...(task.ordered_by ? ([['ordered']] as Fact[]) : []),
            ['evidence', st.evidence ?? built.ev.length],
            ['revision', pub?.seq ?? 0],
          ],
        });
        results.push({
          variant: variant.variant_key,
          article: pub?.article_id,
          seq: pub?.seq,
          settled: true,
          ...(unverified.held ? { held: true } : {}),
          ...built.stats,
        });
        continue;
      }
      if (settled?.why === 'thinner') {
        results.push({ variant: variant.variant_key, skipped: 'says less than the page', proposal: kept.id });
        continue;
      }
      if (kept.outcome === 'proposed')
        logDone('proposed', {
          subject,
          facts: [...(task.ordered_by ? ([['ordered']] as Fact[]) : []), ['evidence', built.ev.length]],
        });
      results.push({
        variant: variant.variant_key,
        proposal: kept.id,
        outcome: kept.outcome,
        ...(lockedNow ? { locked: true } : {}),
        ...(repeats ? { repeats: true } : {}),
        ...(unverified.held ? { held: true } : {}),
        ...(gate.important.length
          ? { important: gate.important.map((r) => r.rule), reviewer: gate.reviewer?.id ?? null }
          : {}),
        ...built.stats,
      });
      continue;
    }
    const pub = (await storeRevision(draft))!;
    // Whatever waited for review here was written against the revision just replaced.
    await supersedeWaiting(topic.id, variant.variant_key);
    await locks.ask(draft, pub.revisionId);
    await recountInlinks([...new Set(built.links.map((l) => l.topicId).filter((x): x is string => !!x))]);
    await indexArticle(pub.articleId);
    const st = built.stats as { amend?: unknown; evidence?: number; units?: number };
    logDone(st.amend ? 'amended' : 'wrote', {
      subject: { ...subject, id: pub.articleId },
      facts: [
        ...(task.ordered_by ? ([['ordered']] as Fact[]) : []),
        ['evidence', st.evidence ?? built.ev.length],
        ['revision', pub.seq],
      ],
    });
    results.push({ variant: variant.variant_key, article: pub.articleId, seq: pub.seq, ...built.stats });
  }

  // A concept page drawn from several documents is looked at for disagreements as it is published,
  // not left for a later patrol to ask about (compile/conflicts.ts). A failed look is the patrol's to retry.
  if (topic.kind === 'concept' && results.some((r) => r.article) && (await mayCheckConflicts())) {
    for (const p of await uncheckedRevisions(topic.id)) {
      await checkConflicts(p.revision_id, p.title, task.id).catch((e) =>
        log.warn('disagreements not looked for', { topic: topic!.id, error: errorMessage(e) }),
      );
    }
  }

  // Concept names follow the section articles of every document involved.
  // (Of a concept more documents speak of than a page is written from, the documents written
  // from: the names of the others were set when their own pages were written.)
  const involved =
    topic.kind === 'concept'
      ? drawnFrom.size
        ? [...new Set([...drawnFrom.values()].flat())]
        : [
            ...new Set(
              (
                await sql<
                  { document_id: string }[]
                >`select distinct document_id from topic_evidence where topic_id = ${topicId}`
              ).map((r) => r.document_id),
            ),
          ]
      : topic.kind === 'section' && topic.document_id
        ? [topic.document_id]
        : [];
  for (const d of involved) await syncConceptNames(d);

  return finish({ kind: topic.kind, name: topic.name, variants: results });
}
