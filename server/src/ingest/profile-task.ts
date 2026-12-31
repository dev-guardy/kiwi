/**
 * Profiles and relations for sources taken in before there were profiles, and for any source
 * whose profile is out of date ('profile' task, `cli profile`); and relations for a source once
 * it is linked ('relate' task).
 *
 * A source's current edition is profiled as parse-task would (ingest/profile.ts): the stored
 * original is read again for its cover (how large each line of the first pages is printed),
 * and the edition's passages are taken as they are linked, so nothing about them changes: not
 * their text, ids, labels or order. No revision is written; reading again is not a change of
 * the source.
 *
 * The title read from the profile replaces the one the source has only when the old one is
 * not a title (a page header, a rating, a date, a bullet) and the new one is found in the
 * source; the old title stays a name its pages answer to (identity.ts). A title a person set is
 * never touched.
 */
import { isSlidePlace } from '../content/index.ts';
import { sql } from '../db.ts';
import { parseIsolated } from '../parse/isolate.ts';
import type { FileFormat } from '../parse/registry.ts';
import { tellOtherCases } from '../records/apart.ts';
import { settleEffect } from '../segment/effect.ts';
import type { DocumentHeader } from '../segment/segmenter.ts';
import { getFile } from '../storage.ts';
import { errorMessage, log } from '../util/log.ts';
import { normForHash } from '../util/text.ts';
import {
  balanced,
  bannerLines,
  type CoverLine,
  chooseIssuer,
  chooseTitle,
  coverOf,
  coverPassages,
  isBanner,
  noteName,
  partNames,
  type TitleRecord,
  tidy,
  titleRecord,
  titleShaped,
  titleWorthReplacing,
} from './cover.ts';
import { applyDisplay, followRename, spellingInUse } from './identity.ts';
import { displayKind, type ProfileSegment, readProfile } from './profile.ts';
import { candidatesFor, loadEdition, relateEdition } from './relate.ts';
import { recordRelation, withdrawRelation } from './relations.ts';
import { runsOn } from './run-on-title.ts';
import { coverKeys, recurrence } from './series-banners.ts';

const FULL_DATE = /^\d{4}-\d{2}-\d{2}$/;

interface Current {
  document_id: string;
  version_id: string;
  title: string | null;
  filename: string;
  format: FileFormat;
  storage_key: string;
  page_count: number | null;
  meta: { header?: DocumentHeader; titles?: TitleRecord; doc_type?: string } | null;
  issued_date: string | null;
  effective_date: string | null;
  title_set: boolean;
}

/** The cover of a stored original, read again; empty when it cannot be read (the profile is read without one). */
async function coverAgain(c: Current): Promise<{
  cover: CoverLine[];
  said: string[];
  parts?: string[];
  called?: string | undefined;
  untitled?: boolean | undefined;
}> {
  try {
    const read = await parseIsolated(new Uint8Array(await getFile(c.storage_key)), c.format);
    return {
      cover: coverOf(read.lines),
      said: [read.printedTitle, read.titleHint].filter((t): t is string => !!t),
      parts: partNames(read.lines),
      untitled: read.untitled,
      called: c.format === 'md' && !read.titleHint ? noteName(c.filename) : undefined,
    };
  } catch (e) {
    log.warn('cover not read again', { version: c.version_id, error: errorMessage(e).slice(0, 200) });
    return { cover: [], said: [] };
  }
}

/**
 * Whether a title read now should replace the one a source has: the new one comes from the
 * source's own title block or the model's reading found in the source, and the old one is
 * not shaped like a title or shares nothing with the new one.
 */
export function retitleWanted(
  current: string,
  chosen: { title: string; from: string; subject?: string; uncertain?: boolean },
  o: { readSubject?: string; banners?: ReadonlySet<string> } = {},
): boolean {
  // A banner of the issuer's series ("SECTOR") is no title, whatever stands in for one.
  const banner = (t: string) => !!o.banners && isBanner(t, o.banners);
  if (chosen.from !== 'hint' && chosen.from !== 'filename' && banner(current) && !banner(chosen.title)) return true;
  // A prominent line standing in for a title (no model read the source), or a description of a
  // source with no title of its own, replaces only what is no title at all (a table's header row).
  if (chosen.from === 'cover' || chosen.from === 'described') return !titleShaped(current) || runsOn(current);
  // The name of the file is what a note is called (cover.ts, noteName), and otherwise what stands in for a title.
  if (chosen.from === 'filename') return chosen.uncertain === false && current !== chosen.title;
  if (chosen.from !== 'header' && chosen.from !== 'model') return false;
  // The same words as the source prints them: a quote closed ("Fully ‘CHARGED’"), the subject in front as
  // first printed and set apart by a colon ("퀼론모빌리티 (900120): …" for "퀼론모빌리티 900120 …").
  if (
    current !== chosen.title &&
    normForHash(current) === normForHash(chosen.title) &&
    balanced(chosen.title) &&
    (!!chosen.subject || !balanced(current))
  )
    return true;
  // What a title was once held with and is none of it ("… CONTENTS …").
  if (current !== chosen.title && tidy(current) === chosen.title) return true;
  // The subject the cover prints put in front ("퀼론모빌리티: 4Q25 Review: 숨 고르기"), or one put there
  // before that the cover does not print as its subject taken off again.
  if (chosen.subject && chosen.title === `${chosen.subject}: ${current}`) return true;
  if (o.readSubject && !chosen.subject && normForHash(current) === normForHash(`${o.readSubject}${chosen.title}`))
    return true;
  return !titleShaped(current) || titleWorthReplacing(current, chosen.title);
}

export async function profileTask(payload: Record<string, unknown>, task: { id?: string } = {}): Promise<unknown> {
  const documentId = String(payload.documentId);
  const [c] = await sql<Current[]>`
    select d.id as document_id, v.id as version_id, v.title, v.filename, v.format, v.storage_key, v.page_count, v.meta,
           v.issued_date::text, v.effective_date::text,
           exists (select 1 from document_overrides o where o.document_id = d.id and o.field = 'title') as title_set
    from documents d join document_versions v on v.id = d.current_version_id where d.id = ${documentId}`;
  if (!c) return { skipped: 'no current edition' };

  const segments = await sql<ProfileSegment[]>`
    select vs.ordinal, s.kind, vs.label, vs.path, s.text, s.tokens, vs.page_start, vs.page_end
    from version_segments vs join segments s on s.id = vs.segment_id where vs.version_id = ${c.version_id} and s.kind <> 'rows' order by vs.ordinal`;
  const { cover, said, parts, called, untitled } = await coverAgain(c);
  const kept: DocumentHeader = c.meta?.header ?? {};
  const header: DocumentHeader = { ...settleEffect(kept, segments) };
  const hints = untitled
    ? []
    : [...new Set([...said, header.title].filter((t): t is string => !!t && !isSlidePlace(t)))];
  const reading = await readProfile({
    versionId: c.version_id,
    filename: c.filename,
    format: c.format,
    pages: c.page_count,
    segments,
    cover,
    hints,
    untitled,
    header,
    taskId: task.id,
  });
  if (!reading) return { skipped: 'no model' };
  const profile = reading.profile;

  // Who issued it: a statute's title block, else the profile, as the source prints it and as the sources here spell it.
  const issuer = chooseIssuer(
    header,
    profile.issuer?.value,
    segments.map((s) => s.text),
  );
  header.issuer = issuer ? await spellingInUse(issuer) : undefined;
  // The issuer's series banners, by how often each line is printed on its other covers.
  const recurring = await recurrence({ documentId, versionId: c.version_id, issuer: header.issuer, cover });
  const chosen = chooseTitle({
    statuteTitle: header.rule_no || header.origin ? header.title : undefined,
    modelTitle: profile.title?.value,
    modelConfidence: profile.title?.confidence,
    titleTells: profile.title?.tells,
    coverSubject: profile.cover_subject?.value,
    // What a foreign title says stands beside it in the wiki's language (identity.ts): said twice it is no clearer.
    describedTitle: profile.title_gloss ? undefined : profile.described_title?.value,
    supportingText: (profile.title?.segments ?? []).map((o) => segments.find((s) => s.ordinal === o)?.text ?? ''),
    cover,
    coverText: coverPassages(segments),
    recurrence: recurring,
    hints,
    parts,
    filename: c.filename,
    untitled,
    called,
    texts: segments.map((s) => s.text),
  });
  const current = c.title ?? c.filename;
  const retitle =
    !c.title_set &&
    // Named by the one case it reports (records/task.ts): its own heading is what was given up.
    c.meta?.titles?.from !== 'case' &&
    retitleWanted(current, chosen, { readSubject: profile.cover_subject?.value, banners: bannerLines(recurring) });
  const issued = profile.dates.issued?.value;
  const effective = profile.dates.effective?.value;
  // A date of effect that was an earlier edition's (segment/effect.ts): the one place a date once stored is moved.
  const unsettled = !!kept.effective_date && kept.effective_date !== header.effective_date;

  const renamed = await sql.begin(async (tx) => {
    await tx`
      update document_versions set
        title = ${retitle ? chosen.title : current},
        meta = meta || ${tx.json({ header, doc_type: displayKind(profile), ...(c.meta?.titles?.from === 'case' ? {} : { titles: titleRecord(chosen) }), ...(cover.length ? { cover_keys: coverKeys(cover) } : {}) } as never)},
        -- Dates are filled where the edition had none; one it had is not moved by reading again.
        issued_date = coalesce(issued_date, ${issued && FULL_DATE.test(issued) ? issued : null}::date),
        effective_date = coalesce(${unsettled ? null : sql`effective_date`}, ${effective && FULL_DATE.test(effective) ? effective : null}::date)
      where id = ${c.version_id}`;
    return applyDisplay(documentId, tx);
  });
  await followRename(renamed);
  if (payload.relate !== false) await relateDocument(documentId, task.id);
  return {
    profiled: reading.asked ? 'read' : 'kept',
    dropped: reading.dropped.length,
    title: renamed ? { from: renamed.from, to: renamed.to } : null,
    kind: displayKind(profile),
  };
}

/**
 * Relations of a source's current edition with the sources that may be related to it, in
 * every collection: settled by rule, by a kept verdict, or by asking a model now, and recorded.
 * Linking is not changed here: a pair found to be editions of one source after both were
 * linked apart is recorded, for a person to merge (placement.ts).
 */
export async function relateDocument(
  documentId: string,
  taskId?: string | number,
): Promise<{ candidates: number; recorded: number }> {
  const [d] = await sql<
    { version_id: string | null }[]
  >`select current_version_id as version_id from documents where id = ${documentId}`;
  if (!d?.version_id) return { candidates: 0, recorded: 0 };
  const edition = await loadEdition(d.version_id);
  if (!edition) return { candidates: 0, recorded: 0 };
  const found = await candidatesFor(edition);
  // Two papers on one form, each telling a case of its own, are no editions of one another however alike they read.
  const apart = await tellOtherCases(
    documentId,
    found.map((c) => c.documentId),
  );
  const candidates = found.filter((c) => !apart.has(c.documentId));
  // A model's relation recorded before is read again too, found or not, so one no longer borne out is withdrawn.
  const known = new Set(candidates.map((c) => c.documentId));
  const before = await sql<{ document_id: string; version_id: string | null; collection_id: string }[]>`
    select d.id as document_id, d.current_version_id as version_id, d.collection_id
    from document_relations r join documents d on d.id = case when r.from_document_id = ${documentId} then r.to_document_id else r.from_document_id end
    where (r.from_document_id = ${documentId} or r.to_document_id = ${documentId}) and r.decided_by = 'model' and r.status <> 'rejected'`;
  for (const r of before)
    if (r.version_id && !known.has(r.document_id) && !apart.has(r.document_id))
      candidates.push({
        documentId: r.document_id,
        versionId: r.version_id,
        collectionId: r.collection_id,
        found: ['recorded'],
      });
  const judged = await relateEdition(edition, candidates, { ask: true, taskId });
  let recorded = 0;
  await sql.begin(async (tx) => {
    for (const other of apart) await withdrawRelation(tx, documentId, other, 'each tells a case of its own');
    for (const j of judged) {
      if (j.candidate.documentId === documentId) continue;
      // Read again and found to be nothing: a model's earlier relation between the two is withdrawn.
      if (!j.decision) {
        const why = !j.verdict
          ? 'nothing left to suggest a relation'
          : j.verdict.relation === 'none'
            ? 'model found no relation on reading again'
            : 'model reading not borne out on reading again';
        if (!j.open) await withdrawRelation(tx, documentId, j.candidate.documentId, why);
        continue;
      }
      const id = await recordRelation(tx, {
        thisDocumentId: documentId,
        thisVersionId: d.version_id,
        otherDocumentId: j.candidate.documentId,
        otherVersionId: j.candidate.versionId,
        decision: j.decision,
        evidence: { signals: j.signals, rule: j.decision.rule, ...(j.verdict ? { verdict: j.verdict } : {}) },
      });
      if (id) recorded++;
    }
  });
  return { candidates: candidates.length, recorded };
}

export async function relateTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  return relateDocument(String(payload.documentId), task.id);
}
