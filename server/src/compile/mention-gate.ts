/**
 * Whether a mention of a concept in another document is evidence about the concept.
 *
 * The scans of compile/mentions.ts find a concept's name wherever it is written. A name is not a
 * subject: "당직근무" in one unit's rules is not "당직근무" in another's, and "로봇" in a broker's
 * note on one company is not the robot programme another document defines. Evidence taken on the
 * name alone puts one scope's rules and one author's figures on a page about another.
 *
 * Nor is a name written in the right place something said of it. A letterhead, a signature, a line of a table of
 * contents, a number cited from another rule all hold the name and tell the page nothing. Such mentions used to be
 * taken unasked wherever the two documents were known to share a subject, and of 1,077 on one wiki 417 said nothing of
 * their concept: a page on inspections of duty got a section on another matter for the reference number under it.
 *
 * So every mention outside the documents a concept was drawn from is put to a model, one to a call: what the passage
 * says of the concept, in a few words, and then which of four kinds of mention it is. Asked thirty at a time for a
 * plain yes or no, the same model gave another answer for a third of them the second time; asked one by one for a kind
 * it gave the same for nine in ten. Where the documents are not known to be about the same subject (`fits`: no
 * relation between them, ingest/relations.ts, and no subject both profiles name, ingest/profile.ts; the issuer is left
 * out, since one issuer writes about many things), the model is shown the sources of the concept too, so that a scheme
 * another body keeps under the same name is told apart. Its answer is kept by what it was shown (mention_judgements),
 * so the same question is never asked twice.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { type DocumentProfile, profilesOf } from '../ingest/profile.ts';
import { chatJson, modelFor } from '../llm/client.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { between, normName, truncate } from '../util/text.ts';

/** A concept's name found in a document: the passages it was found in. */
export interface Mention {
  topicId: string;
  documentId: string;
  segmentIds: string[];
}

/** Version of the question: a change of wording asks again. */
const JUDGE_VERSION = 'mention-2';
/** Questions put at the same time, the passage shown around the name, and how much of a concept's description. */
const AT_ONCE = 6;
const SHOWN = 360;
const DESCRIBED = 160;

/** What a document is about, as its profile says, without who issued it: the names a subject is recognised by. */
export function subjectTerms(
  p: Pick<DocumentProfile, 'applies_to' | 'subjects' | 'identifiers'> | undefined,
): Set<string> {
  const names = [
    ...(p?.applies_to?.value.entities ?? []),
    ...(p?.subjects?.value ?? []),
    p?.identifiers.series?.value.name ?? '',
  ];
  return new Set(names.map(normName).filter((n) => n.length >= 2));
}

/**
 * Whether two documents are known to be about the same subject: true, false when both profiles
 * name subjects and none is shared, undefined when nothing is known (no profile, or one silent).
 */
export function fits(a: Set<string>, b: Set<string>, related: boolean): boolean | undefined {
  if (related) return true;
  if (a.size === 0 || b.size === 0) return undefined;
  for (const t of a)
    if (b.has(t) || [...b].some((u) => u.length >= 3 && t.length >= 3 && (u.includes(t) || t.includes(u)))) return true;
  return false;
}

/**
 * Whether a document is known to be about other subjects than every one of some others: each has
 * a profile naming its subjects, none is shared, and no relation ties them. Unknown is not apart.
 */
export async function subjectsApart(documentId: string, others: string[]): Promise<boolean> {
  const rest = others.filter((d) => d !== documentId);
  if (rest.length === 0 || rest.length < others.length) return false;
  const profiles = await profilesOf([documentId, ...rest]);
  const mine = subjectTerms(profiles.get(documentId));
  const related = await sql<{ n: number }[]>`
    select count(*)::int as n from document_relations where status <> 'rejected'
      and ((from_document_id = ${documentId} and to_document_id = any(${rest})) or (to_document_id = ${documentId} and from_document_id = any(${rest})))`.catch(
    () => [{ n: 0 }],
  );
  if ((related[0]?.n ?? 0) > 0) return false;
  return rest.every((d) => fits(mine, subjectTerms(profiles.get(d)), false) === false);
}

const Judged = z.object({ says: z.string().default(''), is: z.string().default('') });

/** The stretch of a passage around the first place a name stands in it. */
export function around(text: string, names: string[], shown = SHOWN): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const lower = flat.toLowerCase();
  const at =
    names
      .map((n) => lower.indexOf(n.toLowerCase()))
      .filter((i) => i >= 0)
      .sort((x, y) => x - y)[0] ?? 0;
  const from = Math.max(0, at - Math.floor(shown / 2));
  return `${from > 0 ? '…' : ''}${between(flat, from, from + shown)}${from + shown < flat.length ? '…' : ''}`;
}

/** One mention as the model is shown it. */
export interface ShownMention {
  /** The concept's name, and what it is. */
  concept: string;
  /** The titles of the sources its page rests on; empty where the passage's source is known to be about the same. */
  conceptDocs: string;
  passageDoc: string;
  passage: string;
}

export const conceptLine = (name: string, descriptor: string): string =>
  [name, truncate(descriptor, DESCRIBED)].filter(Boolean).join(' — ');

/** Whether a passage says something of the concept it names, and what; nothing when the model could not be asked. */
export async function saysOf(
  shown: ShownMention,
  taskId?: string | number,
): Promise<{ about: boolean; why: string } | undefined> {
  try {
    const { says, is } = await chatJson(
      {
        purpose: 'compile.mention',
        taskId,
        system: prompts.mention.system,
        maxTokens: 260,
        temperature: 0,
        user: prompts.mention.user(shown),
      },
      Judged,
    );
    return { about: is === 'is' || is === 'applies', why: truncate(`${is}: ${says}`, 120) };
  } catch (e) {
    log.warn('mention not judged; left out', { passage: shown.passageDoc, error: errorMessage(e) });
    return undefined;
  }
}

/**
 * The pictures of a screen among these passages. One in a document shows the screen, and what the screen happens to name
 * is no evidence on it: a talk about a wiki had pictures of its pages, and the lists on them became sources of the pages
 * they listed. A screenshot brought in as a file by itself is read as a page, and is none of these.
 */
async function screensIn(segmentIds: readonly string[]): Promise<Set<string>> {
  const rows = await sql<{ id: string }[]>`
    select s.id from segments s join media m on m.id = s.media_id
    where s.id = any(${[...new Set(segmentIds)]}) and s.kind = 'figure' and m.reading->>'kind' = 'screenshot'`;
  return new Set(rows.map((r) => r.id));
}

/**
 * The passages of each mention that are evidence about its concept, by `topicId\ndocumentId`.
 * A mention none of whose passages is admitted is left out. When the model cannot be asked, the
 * mentions that needed it are left out too: a name found is not a reason to attach.
 */
export async function admitMentions(all: Mention[], taskId?: string | number): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (all.length === 0) return out;
  const screens = await screensIn(all.flatMap((m) => m.segmentIds));
  const mentions = all.flatMap((m) => {
    const segmentIds = m.segmentIds.filter((s) => !screens.has(s));
    return segmentIds.length ? [{ ...m, segmentIds }] : [];
  });
  if (mentions.length === 0) return out;
  const topicIds = [...new Set(mentions.map((m) => m.topicId))];
  // The documents each concept was drawn from (its planner's and editors' evidence, not earlier mentions).
  const drawn = await sql<{ topic_id: string; document_id: string }[]>`
    select distinct topic_id, document_id from topic_evidence where topic_id = any(${topicIds}) and origin <> 'retrieval'`;
  const from = new Map<string, string[]>();
  for (const r of drawn) from.set(r.topic_id, [...(from.get(r.topic_id) ?? []), r.document_id]);
  const docIds = [...new Set([...mentions.map((m) => m.documentId), ...drawn.map((r) => r.document_id)])];
  const profiles = await profilesOf(docIds);
  const terms = new Map(docIds.map((d) => [d, subjectTerms(profiles.get(d))]));
  const relations = await sql<{ a: string; b: string }[]>`
    select from_document_id as a, to_document_id as b from document_relations
    where status <> 'rejected' and from_document_id = any(${docIds}) and to_document_id = any(${docIds})`.catch(
    () => [],
  );
  const related = new Set(relations.flatMap((r) => [`${r.a}\n${r.b}`, `${r.b}\n${r.a}`]));

  const ask: Array<Mention & { fit: boolean }> = [];
  for (const m of mentions) {
    const sources = from.get(m.topicId) ?? [];
    if (sources.includes(m.documentId)) out.set(`${m.topicId}\n${m.documentId}`, m.segmentIds);
    else {
      const fit = sources.some(
        (d) => fits(terms.get(d)!, terms.get(m.documentId)!, related.has(`${d}\n${m.documentId}`)) === true,
      );
      ask.push({ ...m, fit });
    }
  }
  if (ask.length === 0) return out;

  // What the model is shown, and what it said before about the same.
  const topics = new Map(
    (
      await sql<
        { id: string; name: string; descriptor: string }[]
      >`select id, name, descriptor from topics where id = any(${[...new Set(ask.map((m) => m.topicId))]})`
    ).map((t) => [t.id, t]),
  );
  const names = new Map<string, string[]>();
  for (const r of await sql<
    { topic_id: string; name: string }[]
  >`select topic_id, name from topic_names where topic_id = any(${[...topics.keys()]})`)
    names.set(r.topic_id, [...(names.get(r.topic_id) ?? []), r.name]);
  const segIds = [...new Set(ask.flatMap((m) => m.segmentIds))];
  const segments = new Map(
    (
      await sql<
        { id: string; text: string; label: string }[]
      >`select id, text, label from segments where id = any(${segIds})`
    ).map((s) => [s.id, s]),
  );
  const titles = new Map(
    (await sql<{ id: string; title: string }[]>`select id, title from documents where id = any(${docIds})`).map((d) => [
      d.id,
      d.title,
    ]),
  );
  const questions = ask.flatMap((m) => {
    const t = topics.get(m.topicId);
    if (!t) return [];
    return m.segmentIds.map((segmentId) => {
      const s = segments.get(segmentId);
      const shown: ShownMention = {
        concept: conceptLine(t.name, t.descriptor),
        conceptDocs: m.fit
          ? ''
          : (from.get(m.topicId) ?? [])
              .slice(0, 3)
              .map((d) => titles.get(d) ?? '')
              .join(' / '),
        passageDoc: [titles.get(m.documentId) ?? '', s?.label ?? ''].filter(Boolean).join(' › '),
        passage: around(s?.text ?? '', [t.name, ...(names.get(m.topicId) ?? [])]),
      };
      const hash = createHash('sha256')
        .update(JSON.stringify([JUDGE_VERSION, shown]))
        .digest('hex')
        .slice(0, 32);
      return { m, segmentId, shown, hash };
    });
  });
  const known = new Map(
    (
      await sql<{ topic_id: string; segment_id: string; input_hash: string; about: boolean }[]>`
        select topic_id, segment_id, input_hash, about from mention_judgements
        where topic_id = any(${[...topics.keys()]}) and segment_id = any(${segIds})`
    ).map((r) => [`${r.topic_id}\n${r.segment_id}\n${r.input_hash}`, r.about]),
  );
  const verdict = new Map<string, boolean>();
  const open = questions.filter((q) => {
    const k = known.get(`${q.m.topicId}\n${q.segmentId}\n${q.hash}`);
    if (k !== undefined) verdict.set(`${q.m.topicId}\n${q.segmentId}`, k);
    return k === undefined;
  });
  await mapLimit(open, AT_ONCE, async (q) => {
    const said = await saysOf(q.shown, taskId);
    if (!said) return;
    verdict.set(`${q.m.topicId}\n${q.segmentId}`, said.about);
    await sql`
      insert into mention_judgements (topic_id, segment_id, input_hash, about, why, model)
      values (${q.m.topicId}, ${q.segmentId}, ${q.hash}, ${said.about}, ${said.why}, ${modelFor('plan')})
      on conflict do nothing`;
  });
  for (const m of ask) {
    const admitted = m.segmentIds.filter((s) => verdict.get(`${m.topicId}\n${s}`) === true);
    if (admitted.length) out.set(`${m.topicId}\n${m.documentId}`, admitted);
  }
  return out;
}
