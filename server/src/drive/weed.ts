/**
 * Weeding what arrives: the librarian's first step (drive/librarian.ts). A source handed in that tells this wiki
 * nothing it does not know goes to the trash, with its reason, before it is filed. What is thrown away by mistake is
 * worse than what is kept by mistake, so each way of going has to be shown, and anything that speaks for keeping
 * a source keeps it.
 *
 * Three ways, decided apart:
 *  - Said already. It is a copy, or a part, of one source that was here before it: every passage of it (and every
 *    picture) is in that source's current edition, or it is confirmed the same source (ingest/relate.ts,
 *    `duplicate`); and every class of reader that may read it may read that source too, so nobody loses a word.
 *    Decided by the passages and the relations, not by a model. A source gathered from several (a compilation may be
 *    worth having as it is), or related to another as an edition, a correction, a withdrawal, a translation or the next
 *    of a series (what it changes is the news), is never weeded so.
 *  - Written here. It is the agents' own writing come back, a page or a thread saved as a picture or a PDF
 *    (drive/own-words.ts), and all who may read it may read what was written: taken for a source, it would bear out the
 *    next page with what the last one said.
 *  - Nothing to look up. A small source (a picture, or little text) that the model, shown all of it, is sure holds
 *    nothing a reader would ever look for: a test or placeholder file, an empty one, a personal or incidental
 *    photograph, a screenshot with nothing to read. Even then it stays when anything shows it carries information: an
 *    issuer or a number it was given, a relation found to another source, a page other than its own already resting
 *    on it.
 *
 * Only a source that waits to be filed is weighed, never one a person placed, and never one a person took back out
 * of the trash: that is their decision. What goes is the agent's change, recorded with its reason in the drive's
 * record, and is taken back out of the trash like any other. An administrator turns weeding off with
 * `drive.weeding` ('keep').
 */
import { z } from 'zod';
import { isKept, loadViewerClasses } from '../auth/acl.ts';
import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import { chatJson } from '../llm/client.ts';
import { stopIfPaused } from '../pause.ts';
import { getSetting } from '../settings.ts';
import { errorMessage, log } from '../util/log.ts';
import { truncate } from '../util/text.ts';
import { namedReason } from './named.ts';
import { ownWriting } from './own-words.ts';
import type { Actor } from './store.ts';
import { trashSource } from './trash.ts';

/** Whether the agents put in the trash what arrives saying nothing new ('trash', the default), or leave it ('keep'). */
export type Weeding = 'trash' | 'keep';
export const WEEDING_KEY = 'drive.weeding';
export async function weeding(): Promise<Weeding> {
  return (await getSetting<Weeding>(WEEDING_KEY, 'trash')) === 'keep' ? 'keep' : 'trash';
}

/** Passages shorter than this (a page number, a lone date) are not what a source says. */
export const PASSAGE_MIN = 8;
/** A source with less text than this is too little to call said already by its passages. */
export const SAID_MIN_CHARS = 200;
/** A source with no more text than this, or a picture, is small: the model, shown all of it, is asked whether to keep it. */
export const SMALL_CHARS = 1500;
/** How sure the model must be that nothing in a source is worth keeping. */
export const NOTHING_CONFIDENCE = 0.8;
/** Relations that make a source news, however much of it another already says. */
const NEWS = ['revision_of', 'corrects', 'retracts', 'translation_of', 'series_next'];

export interface Weighed {
  id: string;
  title: string;
  reason: string;
}

interface Source {
  id: string;
  title: string;
  audience_id: string;
  level: number;
  created_at: Date;
}

/** Who may read what: every class of reader that may read `mine` may read `other`. */
type Classes = Awaited<ReturnType<typeof loadViewerClasses>>;
const reads = (c: Classes[number], s: { audience_id: string; level: number }) =>
  c.audiences.includes(s.audience_id) && c.clearance >= s.level;
export const readBySame = (classes: Classes, mine: Source, other: { audience_id: string; level: number }) =>
  // One that is shown is not to go for the sake of one that is not.
  (isKept(mine.audience_id) || !isKept(other.audience_id)) && classes.every((c) => !reads(c, mine) || reads(c, other));

/** Of these sources, those related to another as news, or (`any`) related to another at all, confirmed. */
async function related(ids: string[], kinds?: string[]): Promise<Set<string>> {
  const rows = await sql<{ id: string }[]>`
    select from_document_id as id from document_relations
    where status = 'confirmed' and from_document_id = any(${ids}) ${kinds ? sql`and kind = any(${kinds})` : sql``}
    union select to_document_id from document_relations
    where status = 'confirmed' and to_document_id = any(${ids}) ${kinds ? sql`and kind = any(${kinds})` : sql``}`;
  return new Set(rows.map((r) => r.id));
}

/**
 * Of these waiting sources, those one source here before them already says: a copy or a part of it, its passages and
 * pictures all in that source's current edition, or the same source confirmed; read by everyone who reads them.
 */
export async function saidAlready(sources: Source[]): Promise<Weighed[]> {
  if (sources.length === 0) return [];
  const news = await related(
    sources.map((s) => s.id),
    NEWS,
  );
  const weighed = sources.filter((s) => !news.has(s.id));
  if (weighed.length === 0) return [];
  const ids = weighed.map((s) => s.id);
  const classes = await loadViewerClasses();
  const out: Weighed[] = [];

  // The same source, confirmed: a copy in another form, or in another collection.
  const copies = await sql<(Source & { of: string })[]>`
    select r.of, o.id, o.title, o.audience_id, o.level, o.created_at from (
      select from_document_id as of, to_document_id as other from document_relations where status = 'confirmed' and kind = 'duplicate' and from_document_id = any(${ids})
      union select to_document_id, from_document_id from document_relations where status = 'confirmed' and kind = 'duplicate' and to_document_id = any(${ids})
    ) r join documents o on o.id = r.other and o.current_version_id is not null and o.space_id is null
    order by o.created_at`;
  for (const s of weighed) {
    const copy = copies.find((c) => c.of === s.id && c.created_at < s.created_at && readBySame(classes, s, c));
    if (copy) out.push({ id: s.id, title: s.title, reason: prompts.drive.weed.copy(copy.title) });
  }

  // A copy or a part of one source: every passage and every picture of it in that source's current edition.
  const rest = weighed.filter((s) => !out.some((o) => o.id === s.id));
  if (rest.length === 0) return out;
  const passages = await sql<{ document_id: string; norm_hash: string; n: number; media_id: string | null }[]>`
    select d.id as document_id, s.norm_hash, length(s.text)::int as n, s.media_id
    from documents d join version_segments vs on vs.version_id = d.current_version_id join segments s on s.id = vs.segment_id
    where d.id = any(${rest.map((s) => s.id)}) and (length(btrim(s.text)) >= ${PASSAGE_MIN} or s.media_id is not null)`;
  const hashes = [...new Set(passages.map((p) => p.norm_hash))];
  const elsewhere = hashes.length
    ? await sql<
        {
          norm_hash: string;
          media_id: string | null;
          id: string;
          title: string;
          audience_id: string;
          level: number;
          created_at: Date;
        }[]
      >`
        select s.norm_hash, s.media_id, o.id, o.title, o.audience_id, o.level, o.created_at
        from segments s join documents o on o.id = s.document_id
        join version_segments vs on vs.segment_id = s.id and vs.version_id = o.current_version_id
        where s.norm_hash = any(${hashes}) and o.space_id is null`
    : [];
  for (const s of rest) {
    const mine = passages.filter((p) => p.document_id === s.id);
    if (mine.reduce((n, p) => n + p.n, 0) < SAID_MIN_CHARS) continue;
    // The sources here before it, read by everyone who reads it, that hold each of its passages and pictures.
    const holders = mine.map(
      (p) =>
        new Set(
          elsewhere
            .filter(
              (o) =>
                o.norm_hash === p.norm_hash &&
                (p.media_id === null || o.media_id === p.media_id) &&
                o.id !== s.id &&
                o.created_at < s.created_at &&
                readBySame(classes, s, o),
            )
            .map((o) => o.id),
        ),
    );
    // One source that holds all of it.
    const [one] = [...(holders[0] ?? [])].filter((id) => holders.every((h) => h.has(id)));
    const title = one ? elsewhere.find((o) => o.id === one)?.title : undefined;
    if (title) out.push({ id: s.id, title: s.title, reason: prompts.drive.weed.said(title) });
  }
  return out;
}

/** Of these waiting sources, those that are the agents' own writing come back, which all their readers may read here. */
export async function writtenHere(sources: Source[]): Promise<Weighed[]> {
  if (sources.length === 0) return [];
  const classes = await loadViewerClasses();
  const texts = await sql<{ id: string; picture: boolean; text: string }[]>`
    select d.id, v.format = 'image' as picture, string_agg(s.text, E'\n' order by vs.ordinal) as text
    from documents d join document_versions v on v.id = d.current_version_id
    join version_segments vs on vs.version_id = v.id join segments s on s.id = vs.segment_id
    where d.id = any(${sources.map((s) => s.id)}) group by d.id, v.format`;
  const out: Weighed[] = [];
  for (const s of sources) {
    const read = texts.find((t) => t.id === s.id);
    if (!read) continue;
    const readers = classes.filter((c) => reads(c, s));
    const [first] =
      (await ownWriting({ ...read, before: s.created_at }, (w) =>
        readers.every((c) => c.clearance >= w.level && w.required_audiences.every((a) => c.audiences.includes(a))),
      )) ?? [];
    if (first) out.push({ id: s.id, title: s.title, reason: prompts.drive.weed.written(first.title) });
  }
  return out;
}

const Reply = z.object({
  sources: z
    .array(
      z.object({
        source: z.number().int(),
        keep: z.boolean().catch(true),
        confidence: z.number().catch(0),
        reason: z.string().catch(''),
      }),
    )
    .catch([]),
});

/**
 * Of these waiting sources, the small ones the model, shown all of each, is sure hold nothing a reader would look up,
 * and that nothing else shows to carry information.
 */
export async function nothingToLookUp(sources: Source[], lines: Map<string, string>, actor: Actor): Promise<Weighed[]> {
  if (sources.length === 0) return [];
  const ids = sources.map((s) => s.id);
  const [sizes, relatedTo] = await Promise.all([
    sql<{ id: string; chars: number; picture: boolean; text: string; marked: boolean; used: boolean }[]>`
      select d.id, coalesce(sum(length(s.text)), 0)::int as chars, bool_or(v.format = 'image') as picture,
             left(coalesce(string_agg(s.text, ' ' order by vs.ordinal), ''), ${SMALL_CHARS + 200}) as text,
             -- Given an issuer or a number: a document someone issued, not a stray file.
             (d.issuer is not null and btrim(d.issuer) <> '') or (d.rule_no is not null and btrim(d.rule_no) <> '') as marked,
             -- A page other than its own already rests on it.
             exists (select 1 from topic_evidence te join topics t on t.id = te.topic_id
                     where te.document_id = d.id and not (t.kind = 'doc' and t.document_id = d.id)) as used
      from documents d join document_versions v on v.id = d.current_version_id
      left join version_segments vs on vs.version_id = d.current_version_id left join segments s on s.id = vs.segment_id
      where d.id = any(${ids}) group by d.id, v.id`,
    related(ids),
  ]);
  const small = sources.flatMap((s) => {
    const z = sizes.find((x) => x.id === s.id);
    return z && (z.picture || z.chars <= SMALL_CHARS) && !z.marked && !z.used && !relatedTo.has(s.id)
      ? [{ ...s, ...z }]
      : [];
  });
  if (small.length === 0) return [];
  // Sources are weighed together only with those the same readers read: the reason given for one is kept in the drive's
  // record with it, and must not tell anything of a source its readers may not see.
  const byReaders = new Map<string, typeof small>();
  for (const s of small) {
    const key = `${s.audience_id}\u0000${s.level}`;
    byReaders.set(key, [...(byReaders.get(key) ?? []), s]);
  }
  const out: Weighed[] = [];
  for (const group of byReaders.values()) {
    await stopIfPaused();
    const reply = await chatJson(
      {
        purpose: 'drive.weed',
        taskId: actor.taskId ?? undefined,
        maxTokens: 1500,
        system: prompts.drive.weed.system,
        user: prompts.drive.weed.user(
          group
            .map((s, i) =>
              prompts.drive.weed.source(i + 1, {
                title: truncate(s.title, 120),
                line: lines.get(s.id) ?? '',
                picture: s.picture,
                text: truncate(s.text.replace(/\s+/g, ' ').trim(), SMALL_CHARS),
              }),
            )
            .join('\n\n'),
        ),
      },
      Reply,
    );
    const shown = { folders: [], sources: group.map((s) => s.title) };
    for (const r of reply.sources) {
      const s = group[r.source - 1];
      if (s && r.keep === false && r.confidence >= NOTHING_CONFIDENCE && r.reason.trim())
        out.push({
          id: s.id,
          title: s.title,
          reason: prompts.drive.weed.nothing(truncate(namedReason(r.reason, shown), 300)),
        });
    }
  }
  return out;
}

/**
 * Weigh what waits in a collection, and put in the trash what says nothing new. `lines`: what each source is, as the
 * librarian shows it. Returns the sources trashed.
 */
export async function weed(
  collectionId: string,
  waiting: string[],
  lines: Map<string, string>,
  actor: Actor,
): Promise<Weighed[]> {
  if (waiting.length === 0 || (await weeding()) !== 'trash') return [];
  // Waiting, never placed by a person, never taken back out of the trash by one.
  const sources = await sql<Source[]>`
    select d.id, d.title, d.audience_id, d.level, d.created_at from documents d
    where d.id = any(${waiting}) and d.collection_id = ${collectionId} and d.filed_by = 'none' and d.current_version_id is not null
      and d.space_id is null
      and not exists (select 1 from document_versions v where v.document_id = d.id and (v.placed_by is not null or v.intake ? 'restored_from'))
    order by d.created_at, d.id`;
  if (sources.length === 0) return [];
  const copies = await saidAlready(sources);
  const said = [...copies, ...(await writtenHere(sources.filter((s) => !copies.some((x) => x.id === s.id))))];
  let nothing: Weighed[] = [];
  try {
    nothing = await nothingToLookUp(
      sources.filter((s) => !said.some((x) => x.id === s.id)),
      lines,
      actor,
    );
  } catch (e) {
    // What the model could not answer is filed as it is; it is looked at once, not again.
    log.warn('small sources could not be weighed', { collection: collectionId, error: errorMessage(e) });
  }
  const gone: Weighed[] = [];
  for (const w of [...said, ...nothing]) {
    const t = await trashSource(w.id, null, { actor, reason: w.reason });
    if (t) gone.push(w);
  }
  if (gone.length)
    log.info('sources that said nothing new were put in the trash', { collection: collectionId, n: gone.length });
  return gone;
}
