/**
 * What a file is read as, line by line, as an upload is read (parse/isolate.ts): for looking at what bench/formats.ts
 * measures.
 *
 *   npx tsx bench/read.ts <file> [--lines 80] [--from 0]
 *
 * Each line shows its marks: H<n> a heading, T a table row, P a part of the file (a sheet's tab, a header), F a
 * picture; then its page or slide, and its text.
 */
import { readFile } from 'node:fs/promises';
import { detectFormat } from '../src/parse/index.ts';
import { parseIsolated } from '../src/parse/isolate.ts';

const [path, ...rest] = process.argv.slice(2);
const opt = (n: string, d: number) => (rest.includes(`--${n}`) ? Number(rest[rest.indexOf(`--${n}`) + 1]) : d);
if (!path) throw new Error('usage: tsx bench/read.ts <file> [--lines 80] [--from 0]');
const data = new Uint8Array(await readFile(path));
const format = detectFormat(data, path);
const parsed = await parseIsolated(data, format, { timeoutSeconds: 120 });
const from = opt('from', 0);
for (const l of parsed.lines.slice(from, from + opt('lines', 80))) {
  const marks = [l.heading ? `H${l.heading}` : '', l.table ? 'T' : '', l.part ? 'P' : '', l.figure ? 'F' : ''].join('');
  console.log(`${marks.padEnd(3)} ${String(l.page ?? '').padStart(3)} | ${l.text.slice(0, 200)}`);
}
console.log(
  `-- ${format}: ${parsed.lines.length} lines; title ${JSON.stringify(parsed.titleHint ?? null)}; stats ${JSON.stringify(parsed.stats ?? {})}`,
);
if (parsed.warnings.length) console.log(`-- warnings: ${parsed.warnings.slice(0, 5).join(' | ')}`);
