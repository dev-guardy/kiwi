/**
 * Whether a mention of a concept in another document is evidence about the concept.
 *
 * The scans of compile/mentions.ts find a concept's name wherever it is written. A name is not a
 * subject: "당직근무" in one unit's rules is not "당직근무" in another's, and "로봇" in a broker's
 * note on one company is not the robot programme another document defines. Evidence taken on the
 * name alone puts one scope's rules and one author's figures on a page about another.
 *
 * So a mention is taken without asking only when its document is known to be about the same
 * subject as a document the concept was drawn from (`fits`): the same document, a relation between
 * the two that nobody rejected (ingest/relations.ts: a revision, the next of a series, the same
 * subject), or profiles that name a subject in common (ingest/profile.ts; the issuer is left out,
 * since one issuer writes about many things). Every other mention, including those whose documents
 * have no profile yet, is put to a model in one batched call per scan, shown the concept and the
 * passage with what each document is. Its answer is kept by what it was shown (mention_judgements),
 * so the same question is never asked twice.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { type DocumentProfile, profileLines, profilesOf } from '../ingest/profile.ts';
import { chatJson, modelFor } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';

/** A concept's name found in a document: the passages it was found in. */
export interface Mention {
  topicId: string;
  documentId: string;
  segmentIds: string[];
}

/** Version of the question: a change of wording asks again. */
const JUDGE_VERSION = 'mention-1';
/** Questions per call, and the passage shown around the name. */
const PER_CALL = 30;
const SHOWN = 360;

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

const Judged = z.object({
  judgements: z.array(z.object({ n: z.number().int(), about: z.boolean(), why: z.string().default('') })).default([]),
});

/** The stretch of a passage around the first place a name stands in it. */
function around(text: string, names: string[]): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const lower = flat.toLowerCase();
  const at =
    names
      .map((n) => lower.indexOf(n.toLowerCase()))
      .filter((i) => i >= 0)
      .sort((x, y) => x - y)[0] ?? 0;
  const from = Math.max(0, at - SHOWN / 2);
  return `${from > 0 ? '…' : ''}${flat.slice(from, from + SHOWN)}${from + SHOWN < flat.length ? '…' : ''}`;
}

/**
 * The passages of each mention that are evidence about its concept, by `topicId\ndocumentId`.
 * A mention none of whose passages is admitted is left out. When the model cannot be asked, the
 * mentions that needed it are left out too: a name found is not a reason to attach.
 */
export async function admitMentions(mentions: Mention[], taskId?: string | number): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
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

  const ask: Mention[] = [];
  for (const m of mentions) {
    const sources = from.get(m.topicId) ?? [];
    const fit = sources.some(
      (d) =>
        d === m.documentId ||
        fits(terms.get(d)!, terms.get(m.documentId)!, related.has(`${d}\n${m.documentId}`)) === true,
    );
    if (fit) out.set(`${m.topicId}\n${m.documentId}`, m.segmentIds);
    else ask.push(m);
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
  const texts = new Map(
    (await sql<{ id: string; text: string }[]>`select id, text from segments where id = any(${segIds})`).map((s) => [
      s.id,
      s.text,
    ]),
  );
  const lines = await profileLines(docIds);
  const titles = new Map(
    (await sql<{ id: string; title: string }[]>`select id, title from documents where id = any(${docIds})`).map((d) => [
      d.id,
      d.title,
    ]),
  );
  const describe = (d: string) => [titles.get(d) ?? '', lines.get(d) ?? ''].filter(Boolean).join(' — ');

  const questions = ask.flatMap((m) => {
    const t = topics.get(m.topicId);
    if (!t) return [];
    return m.segmentIds.map((segmentId) => {
      const shown = {
        concept: `${t.name} — ${t.descriptor}`,
        conceptDocs: (from.get(m.topicId) ?? []).slice(0, 2).map(describe).join(' / '),
        passageDoc: describe(m.documentId),
        passage: around(texts.get(segmentId) ?? '', [t.name, ...(names.get(m.topicId) ?? [])]),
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
  for (let i = 0; i < open.length; i += PER_CALL) {
    const batch = open.slice(i, i + PER_CALL);
    try {
      const reply = await chatJson(
        {
          purpose: 'compile.mention',
          taskId,
          system: prompts.mention.system,
          maxTokens: 60 + 40 * batch.length,
          user: batch.map((q, k) => prompts.mention.item(k + 1, q.shown)).join('\n\n'),
        },
        Judged,
      );
      const rows = reply.judgements.flatMap((j) => {
        const q = batch[j.n - 1];
        return q
          ? [
              {
                topic_id: q.m.topicId,
                segment_id: q.segmentId,
                input_hash: q.hash,
                about: j.about,
                why: j.why.slice(0, 120),
              },
            ]
          : [];
      });
      for (const r of rows) verdict.set(`${r.topic_id}\n${r.segment_id}`, r.about);
      if (rows.length)
        await sql`
          insert into mention_judgements (topic_id, segment_id, input_hash, about, why, model)
          select x.topic_id, x.segment_id, x.input_hash, x.about, x.why, ${modelFor('plan')}
          from jsonb_to_recordset(${sql.json(rows as never)}) as x(topic_id text, segment_id text, input_hash text, about boolean, why text)
          on conflict do nothing`;
    } catch (e) {
      log.warn('mentions not judged; left out', { mentions: batch.length, error: errorMessage(e) });
    }
  }
  for (const m of ask) {
    const admitted = m.segmentIds.filter((s) => verdict.get(`${m.topicId}\n${s}`) === true);
    if (admitted.length) out.set(`${m.topicId}\n${m.documentId}`, admitted);
  }
  return out;
}
