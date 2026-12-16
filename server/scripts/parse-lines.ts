// Prints the lines a parser reads from a file, optionally only those matching a pattern.
// Usage: tsx scripts/parse-lines.ts <file> [--tables] [--page N]
import { readFile } from 'node:fs/promises';
import { detectFormat, parseFile } from '../src/parse/index.ts';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'))!;
const onlyTables = args.includes('--tables');
const page = args.includes('--page') ? Number(args[args.indexOf('--page') + 1]) : undefined;
const data = new Uint8Array(await readFile(file));
const parsed = await parseFile(data, detectFormat(data, file));
const lines = parsed.lines.filter((l) => (!onlyTables || l.table) && (page === undefined || l.page === page));
for (const l of lines) console.log(`${String(l.page ?? '').padStart(3)} ${l.table ? 'T' : ' '} ${l.text}`);
console.error(
  `${parsed.format}: ${parsed.lines.length} lines, ${parsed.lines.filter((l) => l.table).length} table rows`,
  parsed.warnings,
);
