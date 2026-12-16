/**
 * Where a PDF's tables are and how their rows and columns run, as a document layout model sees each page.
 *
 * A PDF has no table objects. Where the cells are ruled, the rulings say where they are (parse/pdf-table.ts); a table
 * printed without them, as most tables of a broker's report are, reaches the text as rows of numbers with nothing to
 * say which column each belongs to ("1개월 6개월 12개월 가나전자 (%) -3.1 -12.0 4.4"). A layout model looks at the page
 * as a picture and says where each table is and where its cells are, ruled or not.
 *
 * The model is asked for that and nothing else. The text stays the PDF's own: the service reads no text again (no OCR),
 * and what it would make of the page's text is not used. Its own text came out wrong where two tables stood side by
 * side (the figures of a statement of income set against the headings of the balance sheet beside it), and its
 * matching of text to cells kept half of a rating's legend under a table in the table's last row
 * and dropped the rest, so that a rating of 4.0 read as a sell. This server fills the cells itself with the text it reads from the page (parse/pdf-layout.ts),
 * every piece of it once.
 *
 * The service is Docling Serve (MIT; its layout and table models are permissively licensed): `LAYOUT_BASE_URL`. Without
 * it, or where it fails, a page is read as before. What it said of a file is kept by the file's checksum and the
 * service's version, so that the readings of one file (the parse, its quality flags, its profile) are all made from
 * the same layout and the service is asked once.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { config } from '../config.ts';
import { errorMessage, log } from '../util/log.ts';

/** A box on a page in PDF space: points from the page's lower left corner, y upwards, as pdf.js gives text. */
export interface LayoutBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** A cell of a table as the model placed it: its row and column (0-based), how many each it spans, and where it is. */
export interface LayoutCell {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  box: LayoutBox;
  /** A heading of its column. */
  header: boolean;
}

export interface LayoutTable {
  box: LayoutBox;
  rows: number;
  cols: number;
  cells: LayoutCell[];
}

export interface PageLayout {
  /** The page's size as the service measured it, to check it against the page as read. */
  width: number;
  height: number;
  tables: LayoutTable[];
  /** Where the model saw pictures: a chart drawn as plain lines and shapes, which nothing drawn on the page names one. */
  pictures: LayoutBox[];
}

export interface PdfLayout {
  /** The service and its models, as it reported them. */
  engine: string;
  /** By page number, 1-based: the pages the service read. */
  pages: Record<number, PageLayout>;
  /** Pages it was asked for and did not read (an error, a time limit): those are read as without a layout. */
  failed: number[];
}

/** What changes how the service is asked or what is taken from its answer: a cached layout of another version is not used. */
const ASKED = 'tables-pictures-v2:no-ocr:accurate:no-cell-matching';

export const layoutEnabled = (): boolean => !!config.layout.baseUrl;

type Bbox = { l: number; t: number; r: number; b: number; coord_origin?: string };

/** A Docling box in PDF space. Docling gives some boxes from the top of the page and some from the bottom. */
function boxOf(b: Bbox, height: number): LayoutBox {
  const [top, bottom] =
    b.coord_origin === 'BOTTOMLEFT'
      ? [Math.max(b.t, b.b), Math.min(b.t, b.b)]
      : [height - Math.min(b.t, b.b), height - Math.max(b.t, b.b)];
  return { x1: Math.min(b.l, b.r), y1: bottom, x2: Math.max(b.l, b.r), y2: top };
}

interface DoclingCell {
  bbox?: Bbox;
  start_row_offset_idx: number;
  end_row_offset_idx: number;
  start_col_offset_idx: number;
  end_col_offset_idx: number;
  column_header?: boolean;
}
interface DoclingDocument {
  pages?: Record<string, { size?: { width: number; height: number } }>;
  tables?: Array<{
    prov?: Array<{ page_no: number; bbox: Bbox }>;
    data?: { num_rows: number; num_cols: number; table_cells?: DoclingCell[] };
  }>;
  pictures?: Array<{ prov?: Array<{ page_no: number; bbox: Bbox }> }>;
}

/** The pages of a Docling document, with the tables on each and their cells: what this server takes from it. */
export function fromDocling(doc: DoclingDocument): Record<number, PageLayout> {
  const pages: Record<number, PageLayout> = {};
  for (const [no, p] of Object.entries(doc.pages ?? {})) {
    if (p.size) pages[Number(no)] = { width: p.size.width, height: p.size.height, tables: [], pictures: [] };
  }
  for (const picture of doc.pictures ?? []) {
    const prov = picture.prov?.[0];
    const page = prov ? pages[prov.page_no] : undefined;
    if (prov && page) page.pictures.push(boxOf(prov.bbox, page.height));
  }
  for (const t of doc.tables ?? []) {
    const prov = t.prov?.[0];
    const page = prov ? pages[prov.page_no] : undefined;
    if (!prov || !page || !t.data) continue;
    const cells = (t.data.table_cells ?? []).flatMap((c): LayoutCell[] =>
      c.bbox && c.end_row_offset_idx > c.start_row_offset_idx && c.end_col_offset_idx > c.start_col_offset_idx
        ? [
            {
              row: c.start_row_offset_idx,
              col: c.start_col_offset_idx,
              rowSpan: c.end_row_offset_idx - c.start_row_offset_idx,
              colSpan: c.end_col_offset_idx - c.start_col_offset_idx,
              box: boxOf(c.bbox, page.height),
              header: c.column_header === true,
            },
          ]
        : [],
    );
    page.tables.push({ box: boxOf(prov.bbox, page.height), rows: t.data.num_rows, cols: t.data.num_cols, cells });
  }
  return pages;
}

/** How long the service's versions are taken as known: the service may be upgraded while this server runs. */
const ENGINE_KNOWN_MS = 10 * 60_000;
let engine: Promise<string> | undefined;
let engineAt = 0;

/** The service's versions, asked again every few minutes: what a kept layout was made by. */
export function engineOf(): Promise<string> {
  if (engine && Date.now() - engineAt > ENGINE_KNOWN_MS) engine = undefined;
  if (!engine) engineAt = Date.now();
  engine ??= (async () => {
    const res = await fetch(`${base()}/version`, { headers: headers(), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`layout service: /version ${res.status}`);
    const v = (await res.json()) as Record<string, string>;
    return ['docling-serve', 'docling', 'docling-ibm-models', 'docling-parse']
      .map((k) => `${k} ${v[k] ?? '?'}`)
      .join(', ');
  })().catch((e) => {
    engine = undefined;
    throw e;
  });
  return engine;
}

const base = () => config.layout.baseUrl!.replace(/\/+$/, '');
const headers = (): Record<string, string> => (config.layout.apiKey ? { 'X-Api-Key': config.layout.apiKey } : {});

/** Pages `first` to `last` of the file, read by the service. */
export async function askPages(data: Uint8Array, first: number, last: number): Promise<Record<number, PageLayout>> {
  const form = new FormData();
  form.append('files', new Blob([data], { type: 'application/pdf' }), 'document.pdf');
  form.append('to_formats', 'json');
  // The text is the PDF's own, and pictures are cut out by this server: the service reads neither.
  form.append('do_ocr', 'false');
  form.append('include_images', 'false');
  form.append('image_export_mode', 'placeholder');
  form.append('table_mode', 'accurate');
  // The cells as the model drew them, not as its own text was matched to them: a note under a table falls outside.
  form.append('table_cell_matching', 'false');
  form.append('page_range', String(first));
  form.append('page_range', String(last));
  const res = await fetch(`${base()}/v1/convert/file`, {
    method: 'POST',
    body: form,
    headers: headers(),
    signal: AbortSignal.timeout(config.layout.timeoutMs),
  });
  if (!res.ok) throw new Error(`layout service: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as {
    status?: string;
    errors?: unknown[];
    document?: { json_content?: DoclingDocument };
  };
  if (!body.document?.json_content)
    throw new Error(
      `layout service: ${body.status ?? 'no document'} ${JSON.stringify(body.errors ?? []).slice(0, 200)}`,
    );
  return fromDocling(body.document.json_content);
}

const cacheDir = (sha: string) => resolve(config.dataDir, 'layout', sha.slice(0, 2));

/** The layout of this file kept last, made by whatever version of the service: what is read while the service is away. */
async function keptLast(sha: string): Promise<PdfLayout | undefined> {
  const dir = cacheDir(sha);
  const names = (await readdir(dir).catch(() => [] as string[])).filter(
    (n) => n.startsWith(`${sha}-`) && n.endsWith('.json'),
  );
  const dated = await Promise.all(names.map(async (n) => ({ n, at: (await stat(resolve(dir, n))).mtimeMs })));
  const last = dated.sort((a, b) => b.at - a.at)[0];
  return last ? (JSON.parse(await readFile(resolve(dir, last.n), 'utf8')) as PdfLayout) : undefined;
}

/**
 * The layout of a PDF, from what is kept for the file or from the service, in parts of `LAYOUT_PAGES_PER_REQUEST`
 * pages; `pages` counts the file's pages, asked only when the service is. A part the service fails on is recorded and
 * read without a layout; none at all is `undefined`. While the service cannot be reached, the layout kept last for the
 * file is used: a file read again then reads as it did.
 */
export async function pdfLayout(data: Uint8Array, pages: () => Promise<number>): Promise<PdfLayout | undefined> {
  if (!layoutEnabled()) return undefined;
  const sha = createHash('sha256').update(data).digest('hex');
  let name: string;
  try {
    name = await engineOf();
  } catch (e) {
    log.warn('layout service not reached', { error: errorMessage(e) });
    return keptLast(sha).catch(() => undefined);
  }
  const key = createHash('sha256').update(`${name}|${ASKED}`).digest('hex').slice(0, 16);
  const path = resolve(cacheDir(sha), `${sha}-${key}.json`);
  try {
    return JSON.parse(await readFile(path, 'utf8')) as PdfLayout;
  } catch {
    /* not asked before */
  }
  let count: number;
  try {
    count = Math.min(await pages(), config.parse.maxPdfPages);
  } catch (e) {
    log.warn('pages not counted for the layout service', { error: errorMessage(e) });
    return undefined;
  }
  if (count < 1) return undefined;
  const size = config.layout.pagesPerRequest;
  const parts = Array.from(
    { length: Math.ceil(count / size) },
    (_, i) => [i * size + 1, Math.min(count, (i + 1) * size)] as const,
  );
  const out: PdfLayout = { engine: name, pages: {}, failed: [] };
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(config.layout.concurrency, parts.length) }, async () => {
      while (next < parts.length) {
        const [first, last] = parts[next++]!;
        try {
          Object.assign(out.pages, await askPages(data, first, last));
        } catch (e) {
          log.warn('layout service failed on pages', { first, last, error: errorMessage(e) });
          for (let p = first; p <= last; p++) out.failed.push(p);
        }
      }
    }),
  );
  out.failed.sort((a, b) => a - b);
  // The service read nothing: what was kept for the file last, if anything, as while it is away.
  if (Object.keys(out.pages).length === 0) return keptLast(sha).catch(() => undefined);
  // Kept only whole: a layout with pages the service failed on is asked for again next time.
  if (out.failed.length === 0) {
    try {
      // Written aside under a name of its own and moved into place whole: two readings of one file at once (its parse
      // and its profile) each write their own, and neither is read half written.
      const aside = `${path}.${process.pid}.${Date.now()}.tmp`;
      await mkdir(dirname(path), { recursive: true });
      await writeFile(aside, JSON.stringify(out));
      await rename(aside, path);
    } catch (e) {
      log.warn('layout not kept', { error: errorMessage(e) });
    }
  }
  return out;
}
