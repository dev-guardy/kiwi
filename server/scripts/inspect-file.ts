// Parse and segment files, print a one-line summary each. Usage: tsx scripts/inspect-file.ts [--dump] <file>...
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { detectFormat, parseFile } from '../src/parse/index.ts';
import { segmentFile } from '../src/segment/segmenter.ts';

const args = process.argv.slice(2);
const dump = args[0] === '--dump';
for (const f of dump ? args.slice(1) : args) {
  const t0 = Date.now();
  try {
    const data = new Uint8Array(await readFile(f));
    const format = detectFormat(data, f);
    const parsed = await parseFile(data, format);
    const seg = segmentFile(parsed);
    const kinds: Record<string, number> = {};
    for (const s of seg.segments) kinds[s.kind] = (kinds[s.kind] ?? 0) + 1;
    const big = Math.max(0, ...seg.segments.map((s) => s.tokens));
    console.log(
      [
        basename(f).padEnd(58),
        format.padEnd(5),
        `${Date.now() - t0}ms`.padStart(7),
        `p${parsed.pageCount ?? '-'}`.padStart(5),
        `lines ${parsed.lines.length}`.padStart(11),
        (seg.statuteFrom === null ? 'headings' : 'statute').padEnd(10),
        `segs ${seg.segments.length}`.padStart(9),
        `tok ${seg.tokens}`.padStart(10),
        `max ${big}`.padStart(9),
        JSON.stringify(kinds),
        JSON.stringify(seg.header),
      ].join(' '),
    );
    if (parsed.warnings.length) console.log('   warnings:', parsed.warnings.join(' / '));
    if (dump) {
      console.log('--- first 25 lines');
      for (const l of parsed.lines.slice(0, 25))
        console.log(`  p${l.page ?? '-'}${l.full ? 'F' : ' '}${l.trailingSpace ? 'S' : ' '} ${l.text}`);
      console.log('--- segments');
      for (const s of seg.segments)
        console.log(
          `  [${s.ordinal}] ${s.kind} ${s.key} | ${s.label} | path=${s.path.join(' > ')} | ${s.tokens}t p${s.page_start ?? '-'} ${s.material ? '' : '(no material)'}\n      ${s.text.slice(0, 160).replace(/\n/g, ' ⏎ ')}`,
        );
    }
  } catch (e) {
    console.log(basename(f).padEnd(58), 'ERROR', e instanceof Error ? e.message : e);
  }
}
