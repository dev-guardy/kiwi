// Prints the text runs of one PDF page with their positions, grouped into visual lines.
// Usage: tsx scripts/pdf-items-probe.ts <file.pdf> <page>
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'));
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const [file, pageArg] = process.argv.slice(2);
const task = pdfjs.getDocument({
  data: new Uint8Array(await readFile(file!)),
  cMapUrl: `${join(pdfRoot, 'cmaps')}/`,
  cMapPacked: true,
  standardFontDataUrl: `${join(pdfRoot, 'standard_fonts')}/`,
  verbosity: 0,
});
const doc = await task.promise;
const page = await doc.getPage(Number(pageArg ?? 1));
const content = await page.getTextContent();
const items = content.items.filter(
  (i): i is typeof i & { str: string; transform: number[]; width: number } => 'str' in i && !!i.str.trim(),
);
const rows = new Map<number, typeof items>();
for (const it of items) {
  const y = Math.round(it.transform[5]! / 3) * 3;
  rows.set(y, [...(rows.get(y) ?? []), it]);
}
for (const [y, list] of [...rows].sort((a, b) => b[0] - a[0])) {
  console.log(
    String(y).padStart(4),
    list
      .sort((a, b) => a.transform[4]! - b.transform[4]!)
      .map((i) => `${Math.round(i.transform[4]!)}:${i.str}`)
      .join('  ‖ ')
      .slice(0, 230),
  );
}
await task.destroy();
