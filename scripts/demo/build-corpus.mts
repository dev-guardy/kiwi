/**
 * Builds the demo corpus in examples/demo/files/ from the text sources in examples/demo/src/.
 *
 * The office files, PDFs and the scanned notice are generated here rather than kept as hand-made
 * binaries, so anyone can see exactly what they contain and rebuild them. The writers are small
 * and use only node built-ins and libraries the repository already depends on. Running the
 * script twice gives byte-identical files; `--check` rebuilds in memory and fails if a file in
 * files/ differs from what the sources produce, so a stale corpus is noticed.
 *
 *   pnpm demo:corpus            write examples/demo/files/
 *   pnpm demo:corpus --check    compare only
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBlocks, readCsv } from './lib/blocks.mts';
import { docx } from './lib/docx.mts';
import { hwpx } from './lib/hwpx.mts';
import { pdfFromBlocks, scannedPdf } from './lib/pdf.mts';
import { pptx } from './lib/pptx.mts';
import { scannedPage } from './lib/render.mts';
import { xlsx } from './lib/xlsx.mts';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = join(root, 'examples/demo/src');
const OUT = join(root, 'examples/demo/files');

type Build = (source: string) => Uint8Array | Promise<Uint8Array>;
const copy: Build = (source) => new TextEncoder().encode(source);

/** Every file of the corpus: its name in files/, the source it is made from, and how. */
const CORPUS: Array<{ file: string; from: string; build: Build }> = [
  { file: 'garam-parking-regulation-2026-03.hwpx', from: 'garam-parking-regulation-2026-03.txt', build: hwpx },
  { file: 'garam-parking-regulation-2026-09.hwpx', from: 'garam-parking-regulation-2026-09.txt', build: hwpx },
  { file: 'dongbu-parking-rules.txt', from: 'dongbu-parking-rules.txt', build: copy },
  // The district rules' amended edition, under its own name: arrives with the city's amendment.
  { file: 'dongbu-parking-rules-2026-11.txt', from: 'dongbu-parking-rules-2026-11.txt', build: copy },
  {
    file: 'dongbu-notice-2026-41.pdf',
    from: 'dongbu-notice-2026-41.txt',
    build: (s) => scannedPdf([{ jpeg: scannedPage(s.trimEnd().split('\n')), width: 1240, height: 1754 }]),
  },
  {
    file: 'transport-working-meeting-2026-06.docx',
    from: 'transport-working-meeting-2026-06.md',
    build: (s) => docx(readBlocks(s), '공유 전동킥보드 관리 실무회의 결과'),
  },
  { file: 'ninefold-quillon-2026-04.md', from: 'ninefold-quillon-2026-04.md', build: copy },
  // The same bytes under another name, as when one report is saved twice from different mails.
  { file: 'NR-2026-031-quillon-initiation.md', from: 'ninefold-quillon-2026-04.md', build: copy },
  { file: 'ninefold-quillon-2026-08.md', from: 'ninefold-quillon-2026-08.md', build: copy },
  {
    file: 'seorin-quillon-2026-05.docx',
    from: 'seorin-quillon-2026-05.md',
    build: (s) => docx(readBlocks(s), '퀼론모빌리티 기업 분석'),
  },
  { file: 'garam-mobility-bulletin-01.md', from: 'garam-mobility-bulletin-01.md', build: copy },
  { file: 'garam-mobility-bulletin-02.md', from: 'garam-mobility-bulletin-02.md', build: copy },
  { file: 'bulletin-01-correction.txt', from: 'bulletin-01-correction.txt', build: copy },
  {
    file: 'parking-compliance-note.pdf',
    from: 'parking-compliance-note.md',
    build: (s) =>
      pdfFromBlocks(readBlocks(s), {
        title: 'Parking Compliance near E-Scooter Docks',
        footer: 'Garam Urban Mobility Lab Working Note 2026-03',
      }),
  },
  { file: 'parking-compliance-note.ko.md', from: 'parking-compliance-note.ko.md', build: copy },
  {
    file: 'quillon-h1-2026-report.pdf',
    from: 'quillon-h1-2026-report.md',
    build: (s) =>
      pdfFromBlocks(readBlocks(s), {
        title: 'Quillon Mobility Operating Report, First Half 2026',
        footer: 'Quillon Mobility · Operating Report H1 2026',
      }),
  },
  {
    file: 'rovedock-manual.pdf',
    from: 'rovedock-manual.md',
    build: (s) =>
      pdfFromBlocks(readBlocks(s), {
        title: 'RoveDock RD-200 Installation and Operation Manual',
        footer: 'RoveDock RD-200 Manual, Edition 1.2',
      }),
  },
  {
    file: 'rovedock-launch-deck.pptx',
    from: 'rovedock-launch-deck.md',
    build: (s) => pptx(s, 'RoveDock launch in Garam City'),
  },
  {
    file: 'quillon-quarterly-2026.xlsx',
    from: 'quillon-quarterly-2026.csv',
    build: (s) => xlsx(readCsv(s), 'Quarterly', 'Quillon Mobility quarterly figures'),
  },
  { file: 'garam-towing-by-district.csv', from: 'garam-towing-by-district.csv', build: copy },
];

const check = process.argv.includes('--check');
await mkdir(OUT, { recursive: true });
const stale: string[] = [];
for (const { file, from, build } of CORPUS) {
  const source = (await readFile(join(SRC, from), 'utf8')).replace(/\r\n/g, '\n');
  const bytes = await build(source);
  const target = join(OUT, file);
  if (check) {
    const current = await readFile(target).catch(() => undefined);
    if (!current || Buffer.compare(current, Buffer.from(bytes)) !== 0) stale.push(file);
    continue;
  }
  await writeFile(target, bytes);
  console.log(`${file.padEnd(42)} ${String(bytes.length).padStart(8)} bytes  from src/${from}`);
}
// A file in files/ that no source makes would be ingested by the demo without anyone knowing why.
const known = new Set(CORPUS.map((c) => c.file));
const extra = (await readdir(OUT)).filter((f) => !known.has(f) && !f.startsWith('.'));
if (extra.length) {
  console.error(`files/ holds files no source makes: ${extra.join(', ')}`);
  process.exitCode = 1;
}
if (check) {
  if (stale.length) {
    console.error(`out of date (run pnpm demo:corpus): ${stale.join(', ')}`);
    process.exitCode = 1;
  } else console.log(`corpus is up to date (${CORPUS.length} files)`);
}
