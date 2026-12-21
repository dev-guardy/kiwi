/**
 * Export: what a person may read, taken away as one ZIP archive.
 *
 *   pages/<id>-<title>.md   every page the person may read, as the Markdown /a/<id>.md gives
 *                           (page-record.ts), with links between pages in the archive leading to their files
 *   originals/…             the uploaded files of the chosen collections, for an administrator who asks
 *   manifest.json           what is in the archive, and whether it is complete
 *
 * What goes in is decided by the rule that decides reading (auth/acl.ts). A page goes in when
 * the person holds every audience of every source it was written from, at its level, and of
 * the variants of one topic only the fullest they may read, as in search and in every list.
 * An original goes in when downloading it would be allowed (GET /api/versions/:id/file).
 * Being an administrator does not make someone a reader of everything, and a guest gets
 * nothing: an archive is a copy that outlives the session and its permissions.
 *
 * Only published text is exported. What the agents wrote and a person has not yet approved
 * (proposals) is not a page yet and stays out.
 *
 * The archive is streamed. Pages are read from the database a batch at a time and files
 * from disk a piece at a time, and nothing is produced faster than the client takes it.
 */
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { type Context, Hono } from 'hono';
import { canSee, fullest, type Viewer } from '../auth/acl.ts';
import { readableVersions } from '../auth/readable.ts';
import { viewerFromLogin } from '../auth/session.ts';
import { config } from '../config.ts';
import { sql } from '../db.ts';
import { defaultLocale, translator } from '../i18n/index.ts';
import { fileStream, storedSize } from '../storage.ts';
import { mapLimit } from '../util/concurrency.ts';
import { errorMessage, log } from '../util/log.ts';
import { ZIP_FIELD_MAX, ZipWriter } from '../util/zip-writer.ts';
import { requestBase } from './client.ts';
import { type Env, Refuse, worded } from './context.ts';
import { type PageRecord, pageMarkdown, pageRecord } from './page-record.ts';
import { slugOf } from './seo.ts';
import { documentVisible, visible } from './views.ts';

/** What the manifest says this archive is, so that a later reader can tell which layout it holds. */
const FORMAT = 'kiwi-export';
const FORMAT_VERSION = 1;

/** Pages read from the database at once: enough to keep the round trips few, little enough to hold. */
const PAGE_BATCH = 200;

/**
 * A ZIP without ZIP64 entries addresses 4 GiB. The configured cap is held below that, with room
 * for the manifest and the directory, so that no entry ever needs the larger fields.
 */
const ZIP_CEILING = ZIP_FIELD_MAX - 256 * 1024 * 1024;

export interface ExportRequest {
  viewer: Viewer;
  /** Collection ids. None: every collection the viewer may read, and every page they may read. */
  collections?: string[];
  /** Include the original files. Administrators only. */
  originals?: boolean;
  /** Where pages are addressed (PUBLIC_URL, or the address the request came to), without a trailing slash. None: paths only. */
  base?: string;
  /** Bytes of content the archive may hold before compression. Defaults to EXPORT_MAX_MB. */
  maxBytes?: number;
}

interface Original {
  version_id: string;
  document_id: string | null;
  document_title: string | null;
  collection_id: string;
  filename: string;
  format: string;
  bytes: number;
  sha256: string;
  storage_key: string;
  version_seq: number | null;
  status: string;
  issued: string | null;
  created_at: Date;
  path: string;
}

export interface ExportPlan {
  viewer: Viewer;
  /** The collections asked for, or every readable one. */
  collections: Array<{ id: string; name: string }>;
  /** Pages are limited to those written from a document in `collections` only when collections were named. */
  filtered: boolean;
  /** Names of every collection the viewer may read, for the collections a page was written from. */
  names: Map<string, string>;
  originals: Original[];
  base: string | undefined;
  maxBytes: number;
}

/** What an archive turned out to hold, filled in as it is written. */
export interface ExportSummary {
  pages: number;
  originals: number;
  complete: boolean;
}

/**
 * SQL fragment: the pages (alias `a`, its current revision `r`) that go into this viewer's
 * archive. Both the page and its revision are tested, as loadArticle tests them; with
 * collections named, only pages written from a document of one of them.
 */
const exportable = (viewer: Viewer, collections: string[] | undefined) =>
  sql`a.status <> 'retired' and ${visible(viewer, 'a')} and ${visible(viewer, 'r')} and ${fullest(viewer, 'a')}
      ${collections ? sql`and exists (select 1 from documents ed where ed.id = any(r.evidence_document_ids) and ed.collection_id = any(${collections}))` : sql``}`;

const megabytes = (bytes: number) => Math.ceil(bytes / (1024 * 1024));

/**
 * Decide what goes into an archive, and refuse before anything is sent: once the first byte of
 * the archive has gone out, a refusal can no longer reach the client as an answer.
 */
export async function planExport(req: ExportRequest): Promise<ExportPlan> {
  const { viewer } = req;
  if (viewer.guest || !viewer.userId) throw new Refuse(401, 'auth.signIn');
  if (req.originals && !viewer.isAdmin) throw new Refuse(403, 'export.originalsAdmins');

  const all = await sql<
    { id: string; name: string; audience_id: string; level: number }[]
  >`select id, name, audience_id, level from collections order by name, id`;
  const readable = all.filter((col) => canSee(viewer, { required_audiences: [col.audience_id], level: col.level }));
  const asked = [...new Set((req.collections ?? []).map((id) => id.trim()).filter(Boolean))];
  const chosen = asked.length ? asked.map((id) => readable.find((col) => col.id === id)) : readable;
  // A collection this viewer may not read is answered exactly like one that does not exist.
  if (chosen.some((col) => !col)) throw new Refuse(404, 'error.notFound');
  const collections = (chosen as typeof readable).map(({ id, name }) => ({ id, name }));
  const filtered = asked.length > 0;
  const ids = collections.map((col) => col.id);

  const originals = req.originals
    ? await originalsOf(viewer, ids, new Map(readable.map((col) => [col.id, col.name])))
    : [];
  const maxBytes = Math.min(req.maxBytes ?? config.export.maxBytes, ZIP_CEILING);
  // The text of the pages before compression, which is what the cap counts; front matter and
  // notes add a little, so an archive close to the cap can still be cut while it is written.
  const [pages] = await sql<{ bytes: string }[]>`
    select coalesce(sum(octet_length(r.summary) + octet_length(r.body)), 0)::text as bytes
    from articles a join revisions r on r.id = a.current_revision_id
    where ${exportable(viewer, filtered ? ids : undefined)}`;
  const estimate = Number(pages?.bytes ?? 0) + originals.reduce((n, o) => n + o.bytes, 0);
  if (estimate > maxBytes)
    throw new Refuse(400, 'export.tooLarge', { size: megabytes(estimate), max: megabytes(maxBytes) });

  return {
    viewer,
    collections,
    filtered,
    names: new Map(readable.map((col) => [col.id, col.name])),
    originals,
    base: req.base?.replace(/\/+$/, ''),
    maxBytes,
  };
}

/** One part of a path in the archive: no separators, no control characters, nothing a file system refuses. */
function pathPart(name: string, fallback: string, max = 100): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  if (!cleaned) return fallback;
  if ([...cleaned].length <= max) return cleaned;
  // Too long: shorten the name and keep its extension, which is how the file is opened.
  const dot = cleaned.lastIndexOf('.');
  const ext = dot > 0 && cleaned.length - dot <= 10 ? cleaned.slice(dot) : '';
  return [...cleaned.slice(0, cleaned.length - ext.length)].slice(0, max - ext.length).join('') + ext;
}

const pageFile = (id: string, title: string) => {
  const slug = slugOf(title);
  return slug ? `${id}-${slug}.md` : `${id}.md`;
};

/**
 * The uploaded files of the given collections that this viewer may download. The test is the
 * one the download route makes: the document's readers, or the collection's for an upload that
 * never became a document.
 */
async function originalsOf(viewer: Viewer, collectionIds: string[], names: Map<string, string>): Promise<Original[]> {
  const rows = await sql<(Omit<Original, 'bytes' | 'path'> & { bytes: string; audience_id: string; level: number })[]>`
    select v.id as version_id, v.document_id, d.title as document_title, v.collection_id, v.filename, v.format, v.bytes::text as bytes, v.sha256,
           v.storage_key, v.version_seq, v.status, coalesce(v.issued_date, v.effective_date)::text as issued, v.created_at,
           coalesce(d.audience_id, col.audience_id) as audience_id, coalesce(d.level, col.level) as level
    from document_versions v join collections col on col.id = v.collection_id left join documents d on d.id = v.document_id
    where v.collection_id = any(${collectionIds})
    order by col.name, d.title nulls last, v.document_id nulls last, v.version_seq nulls last, v.created_at, v.id`;
  // Read as each file is: by its source's readers, or before it is one, by its collection's or its security folder's.
  const readable = await readableVersions(
    viewer,
    rows.map((v) => v.version_id),
  );
  return rows
    .filter((v) => readable.has(v.version_id))
    .map(({ audience_id: _a, level: _l, ...v }) => {
      const folder = pathPart(names.get(v.collection_id) ?? '', v.collection_id);
      const document = v.document_id
        ? `${v.document_id}-${pathPart(v.document_title ?? '', 'document', 60)}`
        : 'not-a-document';
      return {
        ...v,
        bytes: Number(v.bytes),
        path: `originals/${folder}/${document}/${v.version_id}-${pathPart(v.filename, `file.${v.format}`)}`,
      };
    });
}

// ───────────────────────── pages as Markdown ─────────────────────────

interface PageOut {
  path: string;
  markdown: string;
  modified: Date;
  record: Record<string, unknown>;
}

/** Pages serialized at once within a batch: a few, beside whatever else the pool is serving. */
const PAGE_CONCURRENCY = 4;

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The pages of the archive, a batch at a time, each with its Markdown and its line in the
 * manifest. Which pages go in is `exportable`'s to say; what each one says is the page record's
 * (page-record.ts), the same as `/a/<id>.md`, `/a/<id>.json` and a connected assistant's `open`
 * give, read with the same permissions. The one change is where links lead: a link to a page
 * that is in the archive too leads to its file there, any other keeps the page's address.
 */
async function* pagesOf(plan: ExportPlan): AsyncGenerator<PageOut> {
  const { viewer } = plan;
  const base = plan.base ?? '';
  const scope = plan.filtered ? plan.collections.map((col) => col.id) : undefined;
  // A link as page-record.ts writes it: [shown](<base>/a/<id>-<slug>). Ids have no hyphen.
  const pageLink = new RegExp(`\\]\\(${escaped(base)}/a/([A-Za-z0-9_]+)(?:-[^)\\s]*)?\\)`, 'g');
  let after = '';
  for (;;) {
    const rows = await sql<{ id: string; name: string; status: string }[]>`
      select a.id, a.title as name, a.status
      from articles a join revisions r on r.id = a.current_revision_id
      where a.id > ${after} and ${exportable(viewer, scope)}
      order by a.id limit ${PAGE_BATCH}`;
    if (rows.length === 0) return;
    after = rows[rows.length - 1]!.id;

    // A page that stopped being readable since the batch was listed is left out, as if it had never been.
    const records = (
      await mapLimit(rows, PAGE_CONCURRENCY, async (row) => ({ row, page: await pageRecord(viewer, row.id, base) }))
    ).filter((x): x is { row: (typeof rows)[number]; page: PageRecord } => !!x.page);

    const linked = [
      ...new Set(
        records.flatMap(({ page }) => [...`${page.summary}\n${page.body}`.matchAll(pageLink)].map((m) => m[1]!)),
      ),
    ];
    const inArchive = new Map(
      linked.length
        ? (
            await sql<{ id: string; name: string }[]>`
            select a.id, a.title as name from articles a join revisions r on r.id = a.current_revision_id
            where a.id = any(${linked}) and ${exportable(viewer, scope)}`
          ).map((x) => [x.id, x.name])
        : [],
    );
    const relink = (text: string) =>
      text.replace(pageLink, (whole, id: string) => {
        const name = inArchive.get(id);
        return name === undefined ? whole : `](${pageFile(id, name)})`;
      });

    const sourceIds = [...new Set(records.flatMap(({ page }) => page.sources.map((src) => src.document_id)))];
    const collectionOf = new Map(
      sourceIds.length
        ? (
            await sql<
              { id: string; collection_id: string }[]
            >`select d.id, d.collection_id from documents d where d.id = any(${sourceIds}) and ${documentVisible(viewer)}`
          ).map((d) => [d.id, d.collection_id])
        : [],
    );

    for (const { row, page } of records) {
      const path = `pages/${pageFile(page.id, row.name)}`;
      const documents = page.sources.map((src) => src.document_id);
      yield {
        path,
        markdown: pageMarkdown({ ...page, summary: relink(page.summary), body: relink(page.body) }),
        modified: new Date(page.modified),
        record: {
          id: page.id,
          title: page.title,
          kind: page.kind,
          status: row.status,
          revision: page.revision.seq,
          modified: page.modified,
          path,
          collections: [...new Set(documents.map((d) => collectionOf.get(d)).filter((x): x is string => !!x))],
          documents,
        },
      };
    }
  }
}

// ───────────────────────── the archive ─────────────────────────

/**
 * The bytes of the archive. Pages come first, since everyone who exports gets them; originals
 * follow; the manifest comes last, since only then is it known what the archive holds. Content
 * that would pass the cap is not started: the archive ends there, closed properly, and its
 * manifest says it is incomplete.
 */
export async function* exportArchive(
  plan: ExportPlan,
  summary: ExportSummary = { pages: 0, originals: 0, complete: false },
): AsyncGenerator<Uint8Array> {
  const zip = new ZipWriter();
  const now = new Date();
  const pages: Array<Record<string, unknown>> = [];
  const originals: Array<Record<string, unknown>> = [];
  const missing: string[] = [];
  let content = 0;
  let cut = false;
  const fits = (bytes: number) => content + bytes <= plan.maxBytes && zip.bytes + bytes < ZIP_CEILING;

  for await (const page of pagesOf(plan)) {
    const bytes = Buffer.from(page.markdown, 'utf8');
    if (!fits(bytes.length)) {
      cut = true;
      break;
    }
    content += bytes.length;
    yield* zip.add(page.path, bytes, { modified: page.modified });
    pages.push(page.record);
    summary.pages = pages.length;
  }

  for (const o of cut ? [] : plan.originals) {
    // A file the database knows but the disk does not have is reported, not guessed at.
    const size = await storedSize(o.storage_key);
    if (size === undefined) {
      missing.push(o.version_id);
      continue;
    }
    if (!fits(size)) {
      cut = true;
      break;
    }
    content += size;
    // Office files, PDFs and pictures are mostly compressed already; the fastest level costs little and gains as much.
    yield* zip.add(o.path, fileStream(o.storage_key), { modified: o.created_at, level: 1 });
    originals.push({
      path: o.path,
      version_id: o.version_id,
      document_id: o.document_id,
      document_title: o.document_title,
      collection_id: o.collection_id,
      version_seq: o.version_seq,
      status: o.status,
      issued: o.issued,
      filename: o.filename,
      format: o.format,
      bytes: size,
      sha256: o.sha256,
    });
    summary.originals = originals.length;
  }

  summary.complete = !cut && missing.length === 0;
  const manifest = {
    format: FORMAT,
    format_version: FORMAT_VERSION,
    exported_at: now.toISOString(),
    exported_for: { login: plan.viewer.login, administrator: plan.viewer.isAdmin },
    base_url: plan.base ?? null,
    // "collections": pages written from a document of these collections; "all": every page this reader may read.
    pages_scope: plan.filtered ? 'collections' : 'all',
    collections: plan.collections,
    complete: summary.complete,
    // Set when content was left out because the archive reached the cap (bytes before compression).
    cut_at_bytes: cut ? plan.maxBytes : null,
    // Versions whose file was not found on disk.
    missing_originals: missing,
    pages,
    originals,
  };
  yield* zip.add('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, { modified: now });
  yield* zip.finish();
}

// ───────────────────────── HTTP and the command line ─────────────────────────

/** The address this request came to, for the addresses written into pages: PUBLIC_URL first, as everywhere (client.ts). */
const baseOf = (c: Context): string => requestBase(c);

const archiveName = (at: Date) => `kiwi-export-${at.toISOString().slice(0, 10)}.zip`;

export const exporter = new Hono<Env>();

/**
 * GET /api/export[?collection=<id>…][&originals=1]
 *
 * Without a collection: every page the person may read. With collections: the pages written
 * from their documents, and (originals=1, administrators) their files.
 */
exporter.get('/', async (c) => {
  const viewer = c.get('viewer');
  const plan = await planExport({
    viewer,
    collections: c.req.queries('collection'),
    originals: /^(1|true|on|yes)$/i.test(c.req.query('originals') ?? ''),
    base: baseOf(c),
  });
  log.info('export started', {
    user: viewer.userId,
    collections: plan.collections.length,
    originals: plan.originals.length,
  });
  const summary: ExportSummary = { pages: 0, originals: 0, complete: false };
  const archive = exportArchive(plan, summary);
  // A failure after the first byte cannot become an answer any more: the client sees a broken download, and the log says why.
  const logged = (async function* () {
    try {
      yield* archive;
      log.info('export finished', { user: viewer.userId, ...summary });
    } catch (e) {
      log.error('export failed', { user: viewer.userId, error: errorMessage(e), ...summary });
      throw e;
    }
  })();
  return c.body(ReadableStream.from(logged), 200, {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="${archiveName(new Date())}"`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
});

/**
 * `cli export --as <login> [--collection <id>]… [--originals] [--out <file>]`
 *
 * The same archive, written to a file. It is made for a named person, with that person's
 * permissions: from the command line too, an archive holds what someone may read.
 */
export async function exportCommand(args: string[]): Promise<number> {
  const option = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const login = option('--as');
  if (!login) {
    console.error(
      'usage: export --as <login> [--collection <id>]... [--originals] [--out <file.zip>]  (the archive holds what that person may read)',
    );
    return 2;
  }
  const viewer = await viewerFromLogin(login);
  if (!viewer) {
    console.error(`no enabled user with the login "${login}"`);
    return 2;
  }
  const out = option('--out') ?? archiveName(new Date());
  let plan: ExportPlan;
  try {
    plan = await planExport({
      viewer,
      collections: args.flatMap((a, i) => (args[i - 1] === '--collection' ? [a] : [])),
      originals: args.includes('--originals'),
      base: config.publicUrl,
    });
  } catch (e) {
    if (!(e instanceof Refuse)) throw e;
    console.error(worded(translator(defaultLocale()), e.key, e.vars));
    return 1;
  }
  const summary: ExportSummary = { pages: 0, originals: 0, complete: false };
  // "wx": an existing file is never overwritten.
  await pipeline(Readable.from(exportArchive(plan, summary)), createWriteStream(out, { flags: 'wx' }));
  console.log(
    `${out}: ${summary.pages} page(s), ${summary.originals} original(s)${summary.complete ? '' : ' (incomplete: see manifest.json)'}`,
  );
  return 0;
}
