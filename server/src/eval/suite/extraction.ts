/**
 * Extraction: was every file read, as well as it says it was? Status per file, page and slide
 * counts, the strings each file must yield on the right page, tables with their headers and
 * units, and the scanned page: reported as needing OCR or read by the vision model, never an
 * empty document that looks fine.
 */
import { PACKS } from '../../content/index.ts';
import type { Extraction } from '../../parse/types.ts';
import { describe, matches, squash, type Wanted } from './expect.ts';
import { type CheckResult, type Evidence, fromEvidence } from './types.ts';
import { type FileState, short, type World } from './world.ts';

const AREA = 'extraction';

/** The statuses a file may have here: with a vision model, or without one. */
const allowed = (w: World, f: FileState): string[] | undefined =>
  w.vision ? f.expect.status : (f.expect.status_without_vision ?? f.expect.status);

/**
 * The file's extraction status: the one the server stored (document_versions.extraction), or,
 * on a server from before that column, one derived from the version's state and warnings.
 */
export function statusOf(f: FileState): { status: string; reason?: string; stored: boolean } | undefined {
  const v = f.version;
  if (!v) return f.refused ? { status: 'unsupported', reason: f.refused, stored: false } : undefined;
  const x: Extraction | null = v.extraction;
  if (x) return { status: x.status, reason: x.reason, stored: true };
  if (v.status === 'failed') return { status: 'failed', reason: v.error ?? undefined, stored: false };
  if (v.status === 'uploaded') return { status: 'not read yet', stored: false };
  const scans = Object.values(PACKS).map((p) => p.words.parse.scansUnread);
  const warnings = v.meta?.warnings ?? [];
  if (warnings.some((m) => scans.includes(m)))
    return { status: 'needs_ocr', reason: 'scans unread (from warnings)', stored: false };
  return warnings.length
    ? { status: 'partial', reason: warnings.join('; '), stored: false }
    : { status: 'ok', stored: false };
}

/** The text of the file's current reading: its version's segments, each with its pages. */
function placedText(
  w: World,
  f: FileState,
): Array<{ text: string; from: number | null; to: number | null; label: string }> {
  const v = f.version;
  if (!v) return [];
  return (w.placed.get(v.id) ?? []).map((p) => {
    const s = w.segments.get(p.segment_id);
    return { text: `${p.label}\n${s?.text ?? ''}`, from: p.page_start, to: p.page_end, label: p.label };
  });
}

/** The cells of a table row as read: "| a | b |" or "a | b". */
const cellsOf = (line: string): string[] => {
  const t = line.trim();
  if (!t.includes('|')) return [];
  return t
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => squash(c));
};
const sameCells = (got: string[], want: string[]): boolean =>
  got.length === want.length && got.every((c, i) => c === squash(want[i]!));

function find(w: World, f: FileState, want: Wanted): { found: boolean; where: string } {
  const parts = placedText(w, f);
  const on = want.page
    ? parts.filter((p) => p.from !== null && want.page! >= p.from && want.page! <= (p.to ?? p.from))
    : parts;
  const hit = on.find((p) => matches(want, p.text));
  if (hit) return { found: true, where: hit.label };
  // Found, but not on the page it is on: say where, which is the evidence of a page error.
  const elsewhere = parts.find((p) => matches(want, p.text));
  return {
    found: false,
    where: elsewhere
      ? `found under "${elsewhere.label}" (pages ${elsewhere.from ?? '?'}–${elsewhere.to ?? '?'}) instead`
      : 'not in any segment',
  };
}

export async function checkExtraction(w: World): Promise<CheckResult[]> {
  const status: Evidence[] = [];
  const pages: Evidence[] = [];
  const strings: Evidence[] = [];
  const tables: Evidence[] = [];
  const order: Evidence[] = [];
  const empty: Evidence[] = [];
  let derived = 0;

  for (const f of w.files.values()) {
    const fx = f.expect;
    if (fx.duplicate_of) {
      const original = w.files.get(fx.duplicate_of);
      const same = !!f.version && f.version.id === original?.version?.id;
      status.push({
        label: f.name,
        detail: same
          ? `the same bytes as ${fx.duplicate_of}: stored once, as that file's version`
          : 'not recognised as the same file',
        ok: same,
      });
      continue;
    }
    const st = statusOf(f);
    if (st && !st.stored) derived++;
    const ok = allowed(w, f);
    status.push({
      label: f.name,
      detail: st
        ? `${st.status}${st.reason ? ` (${short(st.reason, 80)})` : ''}; expected ${ok?.join(' or ') ?? 'any'}${w.vision ? '' : ' without a vision model'}`
        : 'not taken in',
      ok: !!st && (!ok || ok.includes(st.status)),
    });
    if (!f.version) continue;

    if (fx.pages !== undefined)
      pages.push({
        label: f.name,
        detail: `${f.version.page_count ?? 'no'} pages read, ${fx.pages} in the file`,
        ok: f.version.page_count === fx.pages,
      });

    for (const want of [...(fx.strings ?? []), ...(fx.footnotes ?? [])]) {
      if (want.vision && !w.vision) {
        strings.push({
          label: `${f.name}: ${describe(want)}`,
          detail: 'only a vision model can read it; none is configured',
        });
        continue;
      }
      const r = find(w, f, want);
      strings.push({
        label: `${f.name}: ${describe(want)}`,
        detail: r.found ? `found under "${short(r.where, 60)}"` : r.where,
        ok: r.found,
      });
    }

    for (const t of fx.tables ?? []) {
      const parts = placedText(w, f).filter(
        (p) => !t.page || (p.from !== null && t.page >= p.from && t.page <= (p.to ?? p.from)),
      );
      const lines = parts.flatMap((p) => p.text.split('\n'));
      // A table is kept when a row of it has exactly these cells, in this order: units, signs,
      // decimals and footnote marks included, and no cell run into its neighbour.
      const lineWith = (cells: string[]) => lines.find((l) => sameCells(cellsOf(l), cells));
      const header = lineWith(t.header);
      const row = t.row ? lineWith(t.row) : 'none asked';
      const near = !row && t.row ? lines.find((l) => t.row!.every((c) => squash(l).includes(squash(c)))) : undefined;
      tables.push({
        label: `${f.name}: table "${t.header.join(' | ')}"${t.page ? ` on page ${t.page}` : ''}`,
        detail:
          header && row
            ? `header and row kept: ${short(header, 100)}`
            : !header
              ? 'no row holds exactly the header cells with their units'
              : near
                ? `row read with its cells run together: ${short(near, 100)}`
                : `header kept, row ${t.row!.join(' | ')} not found`,
        ok: !!header && !!row,
      });
    }

    if (fx.order) {
      // The reading order: each heading after the one before it in the text as read.
      const text = placedText(w, f)
        .map((p) => p.text)
        .join('\n');
      let at = -1;
      const broken: string[] = [];
      for (const h of fx.order) {
        const i = text.indexOf(h, at + 1);
        if (i < 0 || i < at) broken.push(h);
        else at = i;
      }
      order.push({
        label: `${f.name}: reading order`,
        detail: broken.length
          ? `out of order or missing: ${broken.join(', ')}`
          : `${fx.order.length} headings in order`,
        ok: broken.length === 0,
      });
    }

    // Read as fine but empty is the failure this guards against: a status that is not
    // ok or partial must name its reason, and ok or partial must come with text.
    const material = placedText(w, f).reduce((n, p) => n + p.text.replace(/\s+/g, '').length, 0);
    if (st && (st.status === 'ok' || st.status === 'partial'))
      empty.push({ label: f.name, detail: `${st.status} with ${material} characters of text`, ok: material > 40 });
    else if (st)
      empty.push({ label: f.name, detail: `${st.status}, reason: ${st.reason ?? 'none given'}`, ok: !!st.reason });
    if (fx.scanned) {
      const read = material > 40;
      empty.push({
        label: `${f.name} (scanned page)`,
        detail: read ? `read by the vision model: ${material} characters` : `not read; status ${st?.status ?? 'none'}`,
        ok: w.vision ? read : st?.status === 'needs_ocr',
      });
    }
  }

  // A title a reader recognises: the one the file gives itself, not a sheet name, a table row or a heading inside it.
  const titles: Evidence[] = [];
  for (const f of w.files.values()) {
    if (!f.expect.title || !f.version?.document_id) continue;
    const title = w.documents.get(f.version.document_id)?.title ?? '';
    const ok =
      new RegExp(f.expect.title, 'iu').test(title) && !title.includes('|') && title.length >= 4 && title.length <= 120;
    titles.push({ label: f.name, detail: `"${short(title, 80)}"${ok ? '' : `; expected /${f.expect.title}/`}`, ok });
  }

  const base = { area: AREA, meaning: 'deterministic' as const };
  const note = derived ? ` (status derived from warnings for ${derived} file(s): no extraction column)` : '';
  return [
    fromEvidence(
      { ...base, id: 'extraction.status', title: 'Extraction status per file' },
      status,
      (g, n) => `${g}/${n} files with an expected status${note}`,
    ),
    fromEvidence(
      { ...base, id: 'extraction.pages', title: 'Page and slide counts' },
      pages,
      (g, n) => `${g}/${n} counts right`,
    ),
    fromEvidence(
      { ...base, id: 'extraction.strings', title: 'Required text on the right page or slide' },
      strings,
      (g, n) => `${g}/${n} strings found where expected`,
    ),
    fromEvidence(
      { ...base, id: 'extraction.tables', title: 'Tables keep their cells, units, signs and footnote marks' },
      tables,
      (g, n) => `${g}/${n} tables kept cell by cell`,
    ),
    fromEvidence(
      { ...base, id: 'extraction.reading_order', title: 'Multi-column pages read in reading order' },
      order,
      (g, n) => `${g}/${n} files read in order`,
    ),
    fromEvidence(
      { ...base, id: 'extraction.never_silent', title: 'No file is empty without saying why' },
      empty,
      (g, n) => `${g}/${n} in order`,
    ),
    // The server may name a document with a model's reading of it: a check of the whole pipeline, model included.
    fromEvidence(
      { ...base, meaning: 'model', id: 'extraction.titles', title: 'Sources have the title they give themselves' },
      titles,
      (g, n) => `${g}/${n} titles recognisable`,
    ),
  ];
}
