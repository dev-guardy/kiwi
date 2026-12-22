// Keep the words of the keepers' screens out of what a reader's browser fetches (src/i18n/index.tsx).
//
// The interface's text is in two files per language: `locales/<locale>.ts`, fetched before anything is drawn, and
// `locales/<locale>-work.ts`, fetched with the pages routes.tsx wraps in `work()` (the console, the drive, the
// review and the editor). A word of the second kind shown on a page of the first would show as its key. This follows
// what the readers' pages import, finds every key named there (whole, or by the start of a template), and fails on one
// that only the second file has. It fails as well on a word nothing shows, which would only be translated for nothing.
//
// Usage: node scripts/check-words.mjs [--json]   (exit 1 on a violation; --json prints what each side uses)
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../src/', import.meta.url));
const read = (file) => readFileSync(join(root, file), 'utf8');
const keysIn = (dir) =>
  readdirSync(join(root, dir), { withFileTypes: true })
    .filter((e) => e.isFile())
    .flatMap((e) => [...read(join(dir, e.name)).matchAll(/^ {2}'([^']+)':/gm)].map((m) => m[1]));

const readers = new Set(keysIn('i18n/locales/en'));
const work = new Set(existsSync(join(root, 'i18n/locales/en/work')) ? keysIn('i18n/locales/en/work') : []);
const every = [...readers, ...work];

/** The file an import names, or undefined for a package or a style sheet. */
function fileOf(from, spec) {
  const base = normalize(join(dirname(from), spec));
  return ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
    .map((end) => base + end)
    .find((f) => /\.tsx?$/.test(f) && existsSync(join(root, f)) && statSync(join(root, f)).isFile());
}

/** What a file brings with it, its own lazily loaded parts too; a part loaded with `work` has its words. */
function importsOf(file) {
  const code = read(file);
  const named = [...code.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?'(\.[^']+)'/gm)];
  const lazily = [...code.matchAll(/^(.*)import\('(\.[^']+)'\)/gm)]
    .filter((m) => !/\bwork\(|\bwork\(/.test(m[1]))
    .map((m) => [m[0], m[2]]);
  return [...named, ...lazily].map((m) => fileOf(file, m[1])).filter((f) => f && !f.startsWith('i18n/'));
}

const reached = new Set();
const follow = (file) => {
  if (reached.has(file)) return;
  reached.add(file);
  for (const next of importsOf(file)) follow(next);
};
follow('main.tsx');

/** The keys the code of a file names: whole, a count's or a note's by its stem, or by the start of a template. */
function namedIn(code) {
  const whole = new Set([...code.matchAll(/['"]([\w-]+(?:\.[\w-]+)+)['"]/g)].map((m) => m[1]));
  const starts = [...code.matchAll(/`([\w-]+\.[\w.-]*)\$\{/g)].map((m) => m[1]);
  const stem = (key) => key.replace(/(?:_one|_other|\.note)$/, '');
  return every.filter((key) => whole.has(key) || whole.has(stem(key)) || starts.some((s) => key.startsWith(s)));
}

const used = new Map();
for (const file of reached) for (const key of namedIn(read(file))) used.set(key, [...(used.get(key) ?? []), file]);

const sources = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
  .map((e) => relative(root, join(e.parentPath, e.name)))
  .filter((f) => !f.startsWith(join('i18n', 'locales')));
const shown = new Set(sources.flatMap((f) => namedIn(read(f))));
const idle = every.filter((key) => !shown.has(key));

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ readers: [...used.keys()], idle }));
} else {
  const wrong = [...used].filter(([key]) => work.has(key));
  for (const [key, files] of wrong)
    console.error(`${key} is in locales/<locale>/work and shown to readers (${files.join(', ')}): move it out`);
  for (const key of idle) console.error(`${key} is shown nowhere: take it out of every language`);
  if (wrong.length || idle.length) process.exit(1);
  console.log(`words: ${readers.size} for readers, ${work.size} with the keepers' pages`);
}
