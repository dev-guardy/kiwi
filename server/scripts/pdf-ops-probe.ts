// Shows how a PDF page draws its paths (table rulings), with the operators around them.
// Usage: tsx scripts/pdf-ops-probe.ts <file.pdf> <page> [maxPaths]
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'));
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const [file, pageArg, maxArg] = process.argv.slice(2);
const task = pdfjs.getDocument({
  data: new Uint8Array(await readFile(file!)),
  cMapUrl: `${join(pdfRoot, 'cmaps')}/`,
  cMapPacked: true,
  standardFontDataUrl: `${join(pdfRoot, 'standard_fonts')}/`,
  verbosity: 0,
});
const doc = await task.promise;
const page = await doc.getPage(Number(pageArg ?? 1));
const ops = await page.getOperatorList();
const names = new Map<number, string>();
for (const [k, v] of Object.entries(pdfjs.OPS)) names.set(v as number, k);
const tally = new Map<string, number>();
const paint = new Map<string, number>();
let shown = 0;
const max = Number(maxArg ?? 8);
for (let i = 0; i < ops.fnArray.length; i++) {
  const name = names.get(ops.fnArray[i]!) ?? String(ops.fnArray[i]);
  tally.set(name, (tally.get(name) ?? 0) + 1);
  if (name !== 'constructPath') continue;
  const a = ops.argsArray[i] as [number, Array<ArrayLike<number> | null>, ArrayLike<number>];
  const op = names.get(a[0]) ?? String(a[0]);
  paint.set(op, (paint.get(op) ?? 0) + 1);
  if (op !== 'endPath' && shown < max) {
    shown++;
    const before = [i - 4, i - 3, i - 2, i - 1]
      .filter((k) => k >= 0)
      .map(
        (k) =>
          `${names.get(ops.fnArray[k]!)}${names.get(ops.fnArray[k]!) === 'transform' ? JSON.stringify(Array.from(ops.argsArray[k] as number[]).map((n) => Math.round(n * 100) / 100)) : ''}`,
      );
    const data = a[1]?.[0] ? Array.from(a[1][0] as ArrayLike<number>).map((n) => Math.round(n * 10) / 10) : [];
    console.log(`${op}  after ${before.join(', ')}\n   path(${data.length}): ${JSON.stringify(data.slice(0, 40))}`);
  }
}
console.log('ops', Object.fromEntries(tally));
console.log('paint ops of paths', Object.fromEntries(paint));
await task.destroy();
