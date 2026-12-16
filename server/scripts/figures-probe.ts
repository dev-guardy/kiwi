// What pictures a file yields. Usage: tsx scripts/figures-probe.ts [--save dir] <file>...
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { detectFormat, parseFile } from '../src/parse/index.ts';

const args = process.argv.slice(2);
const save = args[0] === '--save' ? args.splice(0, 2)[1] : undefined;
for (const f of args) {
  try {
    const data = new Uint8Array(await readFile(f));
    const t0 = Date.now();
    const parsed = await parseFile(data, detectFormat(data, f));
    const figs = parsed.lines.filter((l) => l.figure);
    console.log(
      `${basename(f)}  pages ${parsed.pageCount ?? '-'}  lines ${parsed.lines.length}  figures ${figs.length} (${figs.filter((l) => l.figure!.scan).length} scans)  ${Date.now() - t0}ms`,
    );
    for (const l of figs.slice(0, 12))
      console.log(
        `   p${l.page ?? '-'} ${l.figure!.width}x${l.figure!.height} ${l.figure!.mime} ${l.figure!.hash.slice(0, 10)} ${l.figure!.scan ? 'SCAN ' : ''}${l.figure!.caption ?? ''}`,
      );
    if (parsed.warnings.length) console.log('   warnings:', parsed.warnings.join(' / '));
    if (save) {
      await mkdir(save, { recursive: true });
      for (const [hash, m] of parsed.media ?? [])
        await writeFile(join(save, `${basename(f).slice(0, 30)}-${hash.slice(0, 10)}.${m.mime.split('/')[1]}`), m.data);
    }
  } catch (e) {
    console.log(`${basename(f)}  ERROR ${e instanceof Error ? e.message : e}`);
  }
}
