/**
 * How much of what a file says our reading keeps, file by file and format by format.
 *
 * Every file under the folders given is detected and read as an upload is (parse/isolate.ts: its own process, a time
 * and a memory limit), and what was read is set against a reading of the same file made another way: every text node
 * of an Office or HWPX package, part by part (body, text boxes, headers and footers, notes, comments, charts, SmartArt,
 * equations, drawings); `pdftotext` for a PDF, where it is installed; the text of an HTML or EPUB page outside its
 * scripts and styles. The measure is recall of letter trigrams: the letters and digits of each, spaces and punctuation
 * taken out, cut into runs of three, and how many of the reference's runs our reading has too. Spacing, line joins and
 * order between paragraphs do not move it; a paragraph, a text box or a cell left out does. A part far below the body
 * is what a parser does not read at all (a format's comments, its charts); a body below 0.95 is a file to look at.
 *
 *   npx tsx bench/formats.ts <dir…> [--out results.json] [--baseline before.json] [--only docx,xlsx] [--worst 15]
 *                                   [--jobs 4] [--timeout 60]
 *
 * Nothing is stored and no model is called: pictures are counted, not read. Formats with no second reading here
 * (HWP 5, the binary Office formats, mail) are measured for failures and time only.
 */
import { execFileSync } from 'node:child_process';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import { detectFormat } from '../src/parse/index.ts';
import { parseIsolated } from '../src/parse/isolate.ts';
import type { FileFormat } from '../src/parse/registry.ts';
import { loadRhwp } from '../src/parse/rhwp.ts';
import { openZip } from '../src/parse/zip.ts';
import { mapLimit } from '../src/util/concurrency.ts';

const args = process.argv.slice(2);
const option = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const valued = new Set(['out', 'baseline', 'only', 'worst', 'jobs', 'timeout']);
const roots = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1]?.slice(2) ?? ''));
const only = option('only')
  ?.split(',')
  .map((x) => x.trim().toLowerCase());
const WORST = Number(option('worst') ?? 15);
const JOBS = Number(option('jobs') ?? 4);
const TIMEOUT = Number(option('timeout') ?? 60);

/** What one file came to. */
interface Measured {
  file: string;
  ext: string;
  format?: FileFormat;
  /** Refused at detection, failed reading, or read. */
  outcome: 'refused' | 'failed' | 'read';
  why?: string;
  ms?: number;
  lines?: number;
  chars?: number;
  tables?: number;
  figures?: number;
  /** Recall of each part of the reference, and of all of it. */
  recall?: Record<string, number>;
  /** Trigrams in each part of the reference, to weigh a part's recall by. */
  size?: Record<string, number>;
  /** Share of our trigrams the reference has none of: text the file does not say, or says another way. */
  extra?: number;
}

/* ───────────── a second reading ───────────── */

const DECODE: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] === '#'
      ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : (DECODE[e] ?? m),
  );
/** The text of every element with one of these tag names, in order. */
const nodes = (xml: string, tags: string[]): string[] =>
  [...xml.matchAll(new RegExp(`<(${tags.join('|')})(?:\\s[^>]*)?>([^<]*)</\\1>`, 'g'))].map((m) => decode(m[2]!));
/** The XML without the fallback a writer adds for older readers, which says again what the choice says. */
const withoutFallback = (xml: string) => xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '');
const cut = (xml: string, open: string, close: string): { inside: string[]; rest: string } => {
  const inside: string[] = [];
  const re = new RegExp(`<${open}[\\s>][\\s\\S]*?</${close}>`, 'g');
  const rest = xml.replace(re, (m) => {
    inside.push(m);
    return '';
  });
  return { inside, rest };
};

type Parts = Record<string, string[]>;
const add = (parts: Parts, part: string, texts: string[]) => {
  if (texts.length) parts[part] = [...(parts[part] ?? []), ...texts];
};

function officeParts(data: Uint8Array, format: FileFormat): Parts | undefined {
  let zip: ReturnType<typeof openZip>;
  try {
    zip = openZip(data);
  } catch {
    return undefined;
  }
  const parts: Parts = {};
  const text = (name: string) => {
    const b = zip.read(name);
    return b ? withoutFallback(Buffer.from(b).toString('utf8')) : '';
  };
  const each = (re: RegExp, fn: (xml: string, name: string) => void) => {
    for (const name of zip.names().filter((n) => re.test(n))) fn(text(name), name);
  };
  const drawingText = (xml: string) => nodes(xml, ['a:t']);
  if (format === 'docx') {
    each(/^word\/document\.xml$/, (xml) => {
      const math = cut(xml, 'm:oMath', 'm:oMath');
      add(
        parts,
        'equations',
        math.inside.flatMap((m) => nodes(m, ['m:t'])),
      );
      const boxes = cut(math.rest, 'w:txbxContent', 'w:txbxContent');
      add(
        parts,
        'textboxes',
        boxes.inside.flatMap((b) => nodes(b, ['w:t'])),
      );
      add(parts, 'body', nodes(boxes.rest, ['w:t']));
      add(parts, 'drawings', drawingText(boxes.rest));
    });
    each(/^word\/(header|footer)\d*\.xml$/, (xml) => add(parts, 'headers', nodes(xml, ['w:t'])));
    each(/^word\/(footnotes|endnotes)\.xml$/, (xml) => add(parts, 'notes', nodes(xml, ['w:t'])));
    each(/^word\/comments\.xml$/, (xml) => add(parts, 'comments', nodes(xml, ['w:t'])));
  } else if (format === 'pptx') {
    each(/^ppt\/slides\/slide\d+\.xml$/, (xml) => add(parts, 'body', drawingText(xml)));
    each(/^ppt\/notesSlides\/notesSlide\d+\.xml$/, (xml) => add(parts, 'notes', drawingText(xml)));
    each(/^ppt\/comments\/.*\.xml$/, (xml) => add(parts, 'comments', nodes(xml, ['p:text'])));
  } else if (format === 'xlsx') {
    // The strings the sheets show; numbers are shown as their formats say and are left out of both readings.
    each(/^xl\/sharedStrings\.xml$/, (xml) => add(parts, 'body', nodes(xml, ['t'])));
    each(/^xl\/worksheets\/sheet\d+\.xml$/, (xml) => add(parts, 'body', nodes(xml, ['t'])));
    each(/^xl\/comments\d*\.xml$/, (xml) => add(parts, 'comments', nodes(xml, ['t'])));
    each(/^xl\/drawings\/drawing\d+\.xml$/, (xml) => add(parts, 'drawings', drawingText(xml)));
  } else if (format === 'hwpx') {
    each(/^Contents\/section\d+\.xml$/, (xml) => add(parts, 'body', nodes(xml, ['hp:t'])));
  } else if (format === 'epub') {
    each(/\.x?html?$/i, (xml) => add(parts, 'body', [htmlText(xml)]));
  }
  // What every package may carry: charts drawn from data, and SmartArt.
  if (format === 'docx' || format === 'pptx' || format === 'xlsx') {
    // Labels only: a value is shown as its number format says ("0.153" as "15.3%"), which no second reading follows.
    each(/\/charts\/chart\d+\.xml$/, (xml) =>
      add(parts, 'charts', [...nodes(xml, ['c:v']).filter((v) => /\p{L}/u.test(v)), ...drawingText(xml)]),
    );
    each(/\/diagrams\/data\d+\.xml$/, (xml) => add(parts, 'smartart', drawingText(xml)));
  }
  return parts;
}

/** The text of a page's body (its head, the title in it included, is what the page is called, not what it says). */
const htmlText = (html: string) =>
  decode(
    (/<body[\s>][\s\S]*$/i.exec(html)?.[0] ?? html)
      .replace(/<(script|style|noscript|template|head)[\s>][\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' '),
  );

/**
 * An HWP or HWPX file as the engine prints it, line by line: every page drawn as HTML (rhwp, the engine that also draws
 * a file's pages for its readers), each of its printed lines one line here. Everything printed is there: text boxes,
 * footnotes, headers and footers, page numbers.
 */
async function hwpPrinted(data: Uint8Array): Promise<Parts | undefined> {
  try {
    const mod = await loadRhwp();
    const doc = new mod.HwpDocument(new Uint8Array(data));
    try {
      const lines: string[] = [];
      for (let page = 0; page < Math.min(doc.pageCount(), 400); page++)
        for (const m of doc.renderPageHtml(page).matchAll(/<div class="text-line"[^>]*>([\s\S]*?)<\/div>/g))
          lines.push(htmlText(m[1]!.replace(/<\/span>\s*<span/g, '</span><span')));
      return { body: lines };
    } finally {
      doc.free();
    }
  } catch {
    return undefined;
  }
}

let pdftotext: boolean | undefined;
async function referenceOf(data: Uint8Array, format: FileFormat, path: string): Promise<Parts | undefined> {
  if (format === 'hwp' || format === 'hwpx' || format === 'hwp3') return hwpPrinted(data);
  if (format === 'docx' || format === 'pptx' || format === 'xlsx' || format === 'epub')
    return officeParts(data, format);
  if (format === 'html') return { body: [htmlText(Buffer.from(data).toString('utf8'))] };
  if (format === 'pdf') {
    if (pdftotext === undefined) {
      try {
        execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
        pdftotext = true;
      } catch {
        pdftotext = false;
      }
    }
    if (!pdftotext) return undefined;
    try {
      return {
        body: execFileSync('pdftotext', ['-q', '-layout', '-enc', 'UTF-8', path, '-'], { maxBuffer: 1 << 28 })
          .toString()
          .split('\n'),
      };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/* ───────────── the measure ───────────── */

const letters = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
function trigrams(texts: string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of texts) {
    const s = [...letters(t)];
    for (let i = 0; i + 3 <= s.length; i++) {
      const g = s[i]! + s[i + 1]! + s[i + 2]!;
      out.set(g, (out.get(g) ?? 0) + 1);
    }
  }
  return out;
}
const total = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
function recallOf(ref: Map<string, number>, ours: Map<string, number>): number {
  const n = total(ref);
  if (n === 0) return 1;
  let kept = 0;
  for (const [g, c] of ref) kept += Math.min(c, ours.get(g) ?? 0);
  return kept / n;
}

/* ───────────── a run ───────────── */

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesUnder(p)));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

async function measure(path: string, root: string): Promise<Measured> {
  const file = relative(root, path);
  const ext = extname(path).slice(1).toLowerCase();
  const data = new Uint8Array(await readFile(path));
  let format: FileFormat;
  try {
    format = detectFormat(data, path);
  } catch (e) {
    return { file, ext, outcome: 'refused', why: (e as { reason?: string }).reason ?? (e as Error).message };
  }
  const t0 = performance.now();
  let parsed: Awaited<ReturnType<typeof parseIsolated>>;
  try {
    parsed = await parseIsolated(data, format, { timeoutSeconds: TIMEOUT, memoryMb: 1024 });
  } catch (e) {
    const err = e as { reason?: string; message?: string };
    return {
      file,
      ext,
      format,
      outcome: 'failed',
      why: err.reason ?? err.message?.slice(0, 120),
      ms: Math.round(performance.now() - t0),
    };
  }
  const ms = Math.round(performance.now() - t0);
  const texts = [
    ...parsed.lines.flatMap((l) => [l.text, l.figure?.caption ?? '', l.figure?.words ?? '']),
    // The rows of a long sheet kept to be found (parse/types.ts, Records).
    ...(parsed.records ?? []).flatMap((r) => [...r.head, ...r.rows.map((row) => row.text)]),
  ].filter(Boolean);
  const out: Measured = {
    file,
    ext,
    format,
    outcome: 'read',
    ms,
    lines: parsed.lines.length,
    chars: texts.reduce((n, t) => n + t.length, 0),
    tables: parsed.lines.filter((l) => l.table).length,
    figures: parsed.lines.filter((l) => l.figure).length,
  };
  const ref = await referenceOf(data, format, path);
  if (!ref) return out;
  const ours = trigrams(texts);
  const all = trigrams(Object.values(ref).flat());
  out.recall = { all: recallOf(all, ours) };
  out.size = { all: total(all) };
  for (const [part, list] of Object.entries(ref)) {
    const g = trigrams(list);
    if (total(g) === 0) continue;
    out.recall[part] = recallOf(g, ours);
    out.size[part] = total(g);
  }
  // A PDF's running headers, page numbers and contents are printed on many pages and kept once (parse/pdf.ts): counted
  // as trigrams they read as lost. Its measure is the share of the second reading's lines whose text is in ours.
  if (format === 'pdf' || format === 'hwp' || format === 'hwpx' || format === 'hwp3') {
    const have = new Set(ours.keys());
    const lines = (ref.body ?? []).map((l) => [...trigrams([l]).keys()]).filter((g) => g.length >= 3);
    if (lines.length) {
      out.recall.lines = lines.filter((g) => g.filter((x) => have.has(x)).length >= g.length / 2).length / lines.length;
      out.size.lines = lines.length;
    }
  }
  const oursTotal = total(ours);
  if (oursTotal) {
    let unknown = 0;
    for (const [g, c] of ours) unknown += Math.max(0, c - (all.get(g) ?? 0));
    out.extra = unknown / oursTotal;
  }
  return out;
}

const pct = (x: number | undefined) => (x === undefined ? '   -' : `${(x * 100).toFixed(1).padStart(5)}%`);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
};

async function main() {
  if (roots.length === 0) {
    console.error('usage: tsx bench/formats.ts <dir…> [--out f] [--baseline f] [--only ext,…] [--worst n] [--jobs n]');
    process.exit(2);
  }
  const files: Array<{ path: string; root: string }> = [];
  for (const root of roots) {
    const s = await stat(root);
    for (const path of s.isDirectory() ? await filesUnder(root) : [root])
      if (!only || only.includes(extname(path).slice(1).toLowerCase())) files.push({ path, root });
  }
  let done = 0;
  const results = await mapLimit(files, JOBS, async ({ path, root }) => {
    const r = await measure(path, root);
    if (++done % 50 === 0) process.stderr.write(`${done}/${files.length}\n`);
    return r;
  });

  // By format: failures, time, and recall weighted by how much each file says.
  const byFormat = new Map<string, Measured[]>();
  for (const r of results)
    byFormat.set(r.format ?? `(${r.ext})`, [...(byFormat.get(r.format ?? `(${r.ext})`) ?? []), r]);
  console.log('format     files refused failed  median ms   max ms   recall  low<95%  part recall (weighted)');
  for (const [format, rs] of [...byFormat].sort((a, b) => b[1].length - a[1].length)) {
    const read = rs.filter((r) => r.outcome === 'read');
    const measured = read.filter((r) => r.recall);
    const weighted = (part: string) => {
      const w = measured.filter((r) => r.size?.[part]);
      const n = w.reduce((s, r) => s + r.size![part]!, 0);
      return n ? w.reduce((s, r) => s + r.recall![part]! * r.size![part]!, 0) / n : undefined;
    };
    const partNames = [...new Set(measured.flatMap((r) => Object.keys(r.recall!)))].filter((p) => p !== 'all');
    console.log(
      [
        format.padEnd(10),
        String(rs.length).padStart(5),
        String(rs.filter((r) => r.outcome === 'refused').length).padStart(7),
        String(rs.filter((r) => r.outcome === 'failed').length).padStart(6),
        String(median(read.map((r) => r.ms!))).padStart(10),
        String(Math.max(0, ...read.map((r) => r.ms!))).padStart(8),
        pct(weighted('all')).padStart(8),
        String(measured.filter((r) => r.recall!.all! < 0.95).length).padStart(8),
        ' ',
        partNames.map((p) => `${p} ${pct(weighted(p)).trim()}`).join(' · '),
      ].join(' '),
    );
  }
  const worst = results
    .filter((r) => r.recall && (r.size?.all ?? 0) >= 30)
    .sort((a, b) => a.recall!.all! - b.recall!.all!)
    .slice(0, WORST);
  if (worst.length) {
    console.log('\nleast kept:');
    for (const r of worst)
      console.log(
        `${pct(r.recall!.all)}  ${r.file}  ${Object.entries(r.recall!)
          .filter(([p]) => p !== 'all')
          .map(([p, v]) => `${p} ${pct(v).trim()}`)
          .join(' · ')}`,
      );
  }
  const failed = results.filter((r) => r.outcome === 'failed');
  if (failed.length) {
    console.log('\nfailed:');
    for (const r of failed.slice(0, 40)) console.log(`  ${r.file}: ${r.why}`);
  }
  const baseline = option('baseline');
  if (baseline) {
    const before = new Map(
      (JSON.parse(await readFile(baseline, 'utf8')) as Measured[]).map((r) => [r.file, r] as const),
    );
    const worse = results.filter((r) => {
      const b = before.get(r.file);
      if (!b) return false;
      if (b.outcome === 'read' && r.outcome !== 'read') return true;
      return (b.recall?.all ?? 1) - (r.recall?.all ?? 1) > 0.005;
    });
    const better = results.filter((r) => {
      const b = before.get(r.file);
      return (
        b && ((b.outcome !== 'read' && r.outcome === 'read') || (r.recall?.all ?? 0) - (b.recall?.all ?? 0) > 0.005)
      );
    });
    console.log(`\nagainst ${baseline}: ${better.length} better, ${worse.length} worse`);
    for (const r of worse.slice(0, 30)) {
      const b = before.get(r.file)!;
      console.log(`  worse ${r.file}: ${b.outcome} ${pct(b.recall?.all)} → ${r.outcome} ${pct(r.recall?.all)}`);
    }
  }
  const out = option('out');
  if (out) await writeFile(out, `${JSON.stringify(results, null, 1)}\n`);
}

await main();
