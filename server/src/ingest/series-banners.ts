/**
 * How often the lines of a source's cover are printed on the covers of other sources of the
 * same issuer. A line an issuer prints on report after report ("COMPANY" "UPDATE", "SECTOR",
 * "Company Analysis") is the banner of a series, never the headline of one report nor its
 * subject (cover.ts, chooseTitle). It is found by counting, never from a list of words.
 *
 * Each edition keeps fingerprints of its cover lines (document_versions.meta.cover_keys): short
 * hashes of the lines' words, not the words. An edition taken in before they were kept has its
 * cover read again the first time another source of its issuer needs it, a few at a time.
 */
import { createHash } from 'node:crypto';
import { sql } from '../db.ts';
import { parseIsolated } from '../parse/isolate.ts';
import type { FileFormat } from '../parse/registry.ts';
import { getFile } from '../storage.ts';
import { errorMessage, log } from '../util/log.ts';
import { normForHash } from '../util/text.ts';
import { type CoverLine, coverOf, type Recurrence } from './cover.ts';

/** Other sources of the issuer looked at, the latest first. */
const ISSUER_COVERS = 40;
/** Covers without fingerprints read again for one source: the rest are read for the next. */
const READ_AGAIN = 12;

const fingerprint = (words: string) => createHash('sha256').update(words).digest('hex').slice(0, 16);

/** The fingerprints of a cover's lines, as an edition keeps them. */
export function coverKeys(cover: CoverLine[]): string[] {
  return [
    ...new Set(
      cover
        .map((l) => normForHash(l.text))
        .filter((k) => k.length >= 2)
        .map(fingerprint),
    ),
  ];
}

async function readAgain(r: {
  version_id: string;
  storage_key: string;
  format: FileFormat;
}): Promise<string[] | undefined> {
  try {
    const read = await parseIsolated(new Uint8Array(await getFile(r.storage_key)), r.format);
    const keys = coverKeys(coverOf(read.lines));
    await sql`update document_versions set meta = coalesce(meta, '{}'::jsonb) || ${sql.json({ cover_keys: keys } as never)} where id = ${r.version_id}`;
    return keys;
  } catch (e) {
    log.warn('cover not read again for banners', { version: r.version_id, error: errorMessage(e).slice(0, 200) });
    return undefined;
  }
}

/** How often each line of this cover is printed on the covers of the issuer's other sources. */
export async function recurrence(o: {
  documentId?: string;
  versionId?: string;
  issuer?: string;
  cover: CoverLine[];
}): Promise<Recurrence> {
  const issuer = o.issuer?.replace(/\s+/g, '');
  if (!issuer || !o.cover.length) return { covers: 0, lines: new Map() };
  const rows = await sql<{ version_id: string; storage_key: string; format: FileFormat; keys: string[] | null }[]>`
    select v.id as version_id, v.storage_key, v.format, v.meta->'cover_keys' as keys
    from documents d join document_versions v on v.id = d.current_version_id
    where d.id <> ${o.documentId ?? ''} and v.id <> ${o.versionId ?? ''} and d.issuer is not null and regexp_replace(d.issuer, '[[:space:]]', '', 'g') = ${issuer}
    order by d.created_at desc limit ${ISSUER_COVERS}`;
  const covers: Array<Set<string>> = [];
  let readNow = 0;
  for (const r of rows) {
    const keys = Array.isArray(r.keys) ? r.keys : readNow++ < READ_AGAIN ? await readAgain(r) : undefined;
    if (keys) covers.push(new Set(keys));
  }
  const lines = new Map<string, number>();
  for (const l of o.cover) {
    const words = normForHash(l.text);
    if (words.length < 2 || lines.has(words)) continue;
    const f = fingerprint(words);
    lines.set(words, covers.filter((c) => c.has(f)).length);
  }
  return { covers: covers.length, lines };
}
