// Run while the image is built (`kiwi selfcheck`), so a broken image fails the
// build instead of the first request: every source file must load under Node's
// TypeScript support, and the native and WebAssembly parsers must load on this platform.
// Nothing here opens a database or network connection.
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const src = '/app/server/src';
const require = createRequire(`${src}/`);

// Every module except the entry points, which start working as soon as they are imported: the
// processes' (main-*.ts, cli.ts) and the parser's own process (parse/reader.ts), which runs only
// as a child started by parse/isolate.ts.
const isEntry = (name) => /^(?:main-.*|cli)\.ts$/.test(name);
const isThread = (path) => path === join(src, 'parse', 'reader.ts');
const files = (await readdir(src, { recursive: true, withFileTypes: true }))
  .filter(
    (e) =>
      e.isFile() &&
      e.name.endsWith('.ts') &&
      !(e.parentPath === src && isEntry(e.name)) &&
      !isThread(join(e.parentPath, e.name)),
  )
  .map((e) => join(e.parentPath, e.name))
  .sort();
for (const file of files) await import(file);

// @napi-rs/canvas: a prebuilt binary per platform and libc.
const { createCanvas } = require('@napi-rs/canvas');
if (createCanvas(8, 8).toBuffer('image/png').length < 8) throw new Error('canvas produced no image');

// @rhwp/core: the HWP engine, a WebAssembly module read from the package folder.
const rhwpEntry = require.resolve('@rhwp/core');
const rhwp = await import(rhwpEntry);
await rhwp.default({ module_or_path: await readFile(rhwpEntry.replace(/rhwp\.js$/, 'rhwp_bg.wasm')) });

// pdfjs-dist: the build the parser imports, and the data folders it reads at run time.
await import(require.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'));
for (const dir of ['cmaps', 'standard_fonts'])
  if (!existsSync(join(pdfRoot, dir))) throw new Error(`pdfjs-dist is missing ${dir}`);

// A plain-text parse through the real code path.
const { parseFile } = await import(`${src}/parse/index.ts`);
const parsed = await parseFile(new TextEncoder().encode('제1조(목적) 이 규정은 점검을 위한 것이다.\n'), 'txt');
if (parsed.lines.length === 0) throw new Error('text parser returned nothing');

// The sample wikis a new installation offers.
const { samples } = await import(`${src}/sample/place.ts`);
if ((await samples()).length === 0) throw new Error('no sample wiki in the image');

console.log(`selfcheck ok: ${files.length} modules (node ${process.version}, ${process.platform}/${process.arch})`);
process.exit(0);
