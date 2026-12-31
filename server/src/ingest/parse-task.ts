import { isSlidePlace, words } from '../content/index.ts';
import { sql } from '../db.ts';
import type { FileFormat } from '../parse/index.ts';
import { parseIsolated } from '../parse/isolate.ts';
import { passageCounts, passageFlags } from '../parse/quality.ts';
import { extractionOf, failureOf } from '../parse/status.ts';
import { type Extraction, ParseFailure } from '../parse/types.ts';
import { type DocumentHeader, segmentFile } from '../segment/segmenter.ts';
import { getFile } from '../storage.ts';
import { columnsMean } from '../tables/meant.ts';
import { enqueue } from '../tasks/queue.ts';
import { BAND } from '../tasks/schedule.ts';
import { errorMessage } from '../util/log.ts';
import { chooseIssuer, chooseTitle, coverOf, coverPassages, noteName, partNames, titleRecord } from './cover.ts';
import { readFigures } from './figures.ts';
import { spellingInUse } from './identity.ts';
import { storePageLabels, storeQuality } from './passage-quality.ts';
import { displayKind, readProfile } from './profile.ts';
import { judgeBeforeLink } from './relate.ts';
import { coverKeys, recurrence } from './series-banners.ts';

const FULL_DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function parseTask(payload: Record<string, unknown>, task: { id: string }): Promise<unknown> {
  const versionId = String(payload.versionId);
  const [v] = await sql<{ id: string; filename: string; format: FileFormat; storage_key: string }[]>`
    select id, filename, format, storage_key from document_versions where id = ${versionId}`;
  if (!v) return { skipped: 'version not found' };

  let extraction: Extraction | undefined;
  try {
    const data = await getFile(v.storage_key);
    // Read in a process of its own, stopped at the time and memory limits (parse/isolate.ts).
    const read = await parseIsolated(new Uint8Array(data), v.format);
    // Pictures are stored and looked at before the text is cut up: a scanned page becomes its text here.
    const seen = await readFigures(read, {
      title: read.titleHint ?? read.printedTitle ?? v.filename.replace(/\.[^.]+$/, ''),
      taskId: task.id,
    });
    const parsed = { ...read, lines: seen.lines, warnings: [...read.warnings, ...seen.warnings] };
    const first = segmentFile(parsed);
    // What the figures of a register are is asked once, and its tally reckoned by it (tables/meant.ts).
    const means = await columnsMean(first.registers, task.id);
    const seg = means.size ? segmentFile(parsed, { means }) : first;
    extraction = extractionOf(read, seen.stats, { segments: seg.segments.length, tokens: seg.tokens });
    // Passages read in a way that cannot be trusted for their numbers, their order or their pictures (parse/quality.ts).
    const quality = passageFlags(parsed.lines, seg.segments, extraction);
    extraction = { ...extraction, counts: { ...extraction.counts, ...passageCounts(quality) }, quality: 'parse' };
    if (seg.segments.length === 0) {
      // A file of pictures nobody read is not an empty file: say what it needs.
      if (extraction.status === 'needs_ocr')
        throw new ParseFailure('needs_ocr', extraction.reason ?? 'scans_unread', words.parse.scansUnread);
      throw new ParseFailure('failed', 'no_text', words.parse.noBody);
    }

    const header: DocumentHeader = { ...seg.header };
    // What the edition is, read by the model from its cover, its outline and passages across it (profile.ts).
    // The parser's title guesses go to the model as hints. A slide's place ("슬라이드 1") is no guess at all.
    const cover = coverOf(parsed.lines);
    const hints = read.untitled
      ? []
      : [
          ...new Set(
            [read.printedTitle, read.titleHint, header.title].filter((t): t is string => !!t && !isSlidePlace(t)),
          ),
        ];
    // A register's entries say nothing of what the file is: the profile is read from the rest.
    const told = seg.segments.filter((s) => s.kind !== 'rows');
    const reading = await readProfile({
      versionId,
      filename: v.filename,
      format: read.format,
      pages: parsed.pageCount ?? null,
      segments: told,
      cover,
      hints,
      untitled: read.untitled,
      header,
      taskId: task.id,
    });
    const profile = reading?.profile;
    const statuteTitle = header.rule_no || header.origin ? header.title : undefined;
    // The title block of a statute is the document's own record; the profile fills what it does not say.
    const issuer = chooseIssuer(
      header,
      profile?.issuer?.value,
      seg.segments.map((s) => s.text),
    );
    header.issuer = issuer ? await spellingInUse(issuer) : undefined;
    const titled = chooseTitle({
      statuteTitle,
      modelTitle: profile?.title?.value,
      modelConfidence: profile?.title?.confidence,
      titleTells: profile?.title?.tells,
      coverSubject: profile?.cover_subject?.value,
      // What a foreign title says stands beside it in the wiki's language (identity.ts): said twice it is no clearer.
      describedTitle: profile?.title_gloss ? undefined : profile?.described_title?.value,
      supportingText: (profile?.title?.segments ?? []).map((o) => seg.segments[o]?.text ?? ''),
      cover,
      coverText: coverPassages(seg.segments),
      // The issuer's series banners, by how often each line is printed on its other covers (series-banners.ts).
      recurrence: await recurrence({ versionId, issuer: header.issuer, cover }),
      hints,
      parts: partNames(parsed.lines),
      filename: v.filename,
      untitled: read.untitled,
      called: v.format === 'md' && !read.titleHint ? noteName(v.filename) : undefined,
      texts: seg.segments.map((s) => s.text),
    });
    header.title = titled.title;
    const issued = profile?.dates.issued?.value;
    const effective = profile?.dates.effective?.value;
    if (issued && FULL_DATE.test(issued)) header.issued_date ??= issued;
    if (effective && FULL_DATE.test(effective)) header.effective_date ??= effective;
    const docType = displayKind(profile);
    // Sources it may be another edition of, or related to, are judged now, while a model is at hand: linking holds a lock and asks none (relate.ts).
    await judgeBeforeLink(versionId, { passages: seg.segments, profile, title: header.title, header }, task.id);

    await sql.begin(async (tx) => {
      await tx`
        insert into version_drafts (version_id, segments) values (${versionId}, ${tx.json(seg.segments as never)})
        on conflict (version_id) do update set segments = excluded.segments`;
      await storeQuality(tx, versionId, quality);
      await storePageLabels(tx, versionId, read.pageLabels);
      await tx`
        update document_versions set status = 'parsed', error = null, title = ${header.title ?? null},
          meta = ${tx.json({ header, statute_from: seg.statuteFrom, doc_type: docType, titles: titleRecord(titled), cover_keys: coverKeys(cover), warnings: parsed.warnings } as never)},
          effective_date = ${header.effective_date ?? null}, issued_date = ${header.issued_date ?? null},
          revision_kind = ${header.revision_kind ?? null}, page_count = ${parsed.pageCount ?? null},
          segment_count = ${seg.segments.length}, token_count = ${seg.tokens}, parsed_at = now(),
          extraction = ${tx.json(extraction as never)}
        where id = ${versionId}`;
      await enqueue('link', versionId, { versionId }, { priority: BAND.link }, tx);
    });
    return {
      segments: seg.segments.length,
      tokens: seg.tokens,
      title: header.title,
      kind: docType,
      profiled: reading ? (reading.asked ? 'read' : 'kept') : 'none',
      extraction: extraction.status,
      ...(seen.stats.pictures ? { figures: seen.stats } : {}),
    };
  } catch (e) {
    const failed = { ...failureOf(e), counts: extraction?.counts ?? {} };
    await sql`update document_versions set status = 'failed', error = ${errorMessage(e).slice(0, 1000)}, extraction = ${sql.json(failed as never)} where id = ${versionId}`;
    throw e;
  }
}
