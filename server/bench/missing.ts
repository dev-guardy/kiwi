/**
 * The lines of a file's second reading that our reading lacks: what bench/formats.ts counts as lost, shown.
 *
 *   npx tsx bench/missing.ts <file> [--min 0.5] [--max 80]
 *
 * A line is shown when less than `--min` of its letter trigrams are in our reading: a PDF's against `pdftotext -layout`,
 * an HWP or HWPX file's against the lines the engine prints (bench/formats.ts).
 */
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { detectFormat } from '../src/parse/index.ts';
import { parseIsolated } from '../src/parse/isolate.ts';
import { loadRhwp } from '../src/parse/rhwp.ts';

const [path, ...rest] = process.argv.slice(2);
const opt = (n: string, d: number) => (rest.includes(`--${n}`) ? Number(rest[rest.indexOf(`--${n}`) + 1]) : d);
if (!path) throw new Error('usage: tsx bench/missing.ts <file> [--min 0.5] [--max 80]');
const letters = (s: string) => [
  ...s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ''),
];
const grams = (s: string) => {
  const l = letters(s);
  const out: string[] = [];
  for (let i = 0; i + 3 <= l.length; i++) out.push(l[i]! + l[i + 1]! + l[i + 2]!);
  return out;
};
const data = new Uint8Array(await readFile(path));
const format = detectFormat(data, path);
const parsed = await parseIsolated(data, format, { timeoutSeconds: 120 });
const ours = new Set(parsed.lines.flatMap((l) => grams(`${l.text} ${l.figure?.caption ?? ''}`)));
async function printedHwp(): Promise<string[]> {
  const mod = await loadRhwp();
  const doc = new mod.HwpDocument(new Uint8Array(data));
  try {
    const out: string[] = [];
    for (let page = 0; page < doc.pageCount(); page++)
      for (const m of doc.renderPageHtml(page).matchAll(/<div class="text-line"[^>]*>([\s\S]*?)<\/div>/g))
        out.push(
          `${m[1]!
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/g, ' ')
            .replace(/\s+/g, ' ')}\u0000p${page + 1}`,
        );
    return out;
  } finally {
    doc.free();
  }
}
const reference =
  format === 'pdf'
    ? execFileSync('pdftotext', ['-q', '-layout', '-enc', 'UTF-8', path, '-'], { maxBuffer: 1 << 28 })
        .toString()
        .split('\n')
    : format === 'hwp' || format === 'hwpx'
      ? await printedHwp()
      : [];
let shown = 0;
for (const line of reference) {
  const [text, where = ''] = line.split('\u0000');
  const g = grams(text!);
  if (g.length < 3) continue;
  const kept = g.filter((x) => ours.has(x)).length / g.length;
  if (kept < opt('min', 0.5) && shown++ < opt('max', 80))
    console.log(`${(kept * 100).toFixed(0).padStart(3)}% ${where.padEnd(4)}| ${text!.trim()}`);
}
console.log(`-- ${shown} lines missing; furniture: ${JSON.stringify(parsed.stats?.furniture ?? []).slice(0, 300)}`);
