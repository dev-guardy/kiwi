// Keep the stylesheets on the design tokens (CONTRIBUTING.md, "Layout and sizes").
//
// A size, weight, line height, letter spacing, radius or distance that is not one of the
// tokens defined in :root is how an interface drifts into thirty font sizes: each was right
// for the place it was written in and wrong for the whole. This fails when a stylesheet
// carries one, or uses a token that is defined nowhere (a typo the browser ignores in
// silence), and prints how many distinct values are in use.
//
// Usage: node scripts/check-styles.mjs [--summary]   (exit 1 on a violation)
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../src', import.meta.url));
const summaryOnly = process.argv.includes('--summary');

/** Places a rule does not hold, each with its reason. `file` and `selector` are matched as substrings. */
const EXEMPT = [
  { prop: 'font-size', selector: 'html', reason: 'the root size: the scale every rem is measured in' },
  { prop: '*', selector: '@media print', reason: 'paper has its own sizes (pt) and its own black and white' },
  {
    prop: '*',
    selector: '.textLayer',
    reason: "pdf.js's text layer: placed and sized by pdf.js's own measures, to lie exactly over the drawn page",
  },
  {
    prop: '*',
    selector: '.hwp-over',
    reason: "an HWP page's text and shades: placed by the HWP engine's own measures, to lie exactly over the drawing",
  },
];

const SPACING =
  /^(padding|margin|gap|row-gap|column-gap|inset|top|right|bottom|left|scroll-margin|scroll-padding)(-(top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?$/;
const RADIUS = /^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/;

async function filesOf(dir, test) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesOf(p, test)));
    else if (test(e.name)) out.push(p);
  }
  return out.sort();
}
const sheets = (dir) => filesOf(dir, (n) => n.endsWith('.css'));
const scripts = (dir) => filesOf(dir, (n) => /\.(tsx?|mjs)$/.test(n));

/** Every declaration of a sheet with the selectors it sits in and its line. */
function declarations(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const out = [];
  const stack = [];
  let start = 0;
  let line = 1;
  let lineAtStart = 1;
  let depth = 0; // parentheses: a ';' or '{' inside url() or a data URI is not structure
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') line++;
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth > 0) continue;
    if (ch === '{') {
      stack.push(text.slice(start, i).trim().replace(/\s+/g, ' '));
      start = i + 1;
      lineAtStart = line;
    } else if (ch === '}' || ch === ';') {
      const seg = text.slice(start, i);
      const at = seg.indexOf(':');
      if (at > 0 && seg.trim() && !seg.trim().startsWith('@')) {
        const lead = seg.length - seg.trimStart().length;
        const before = text.slice(start, start + lead);
        out.push({
          prop: seg.slice(0, at).trim(),
          value: seg
            .slice(at + 1)
            .trim()
            .replace(/\s+/g, ' '),
          selectors: [...stack],
          line: lineAtStart + (before.match(/\n/g)?.length ?? 0),
        });
      }
      if (ch === '}') stack.pop();
      start = i + 1;
      lineAtStart = line;
    }
  }
  return out;
}

/** The parts of a value outside the fallbacks of var(): what the declaration itself says. */
const withoutVarFallbacks = (v) => v.replace(/var\((--[\w-]+)\s*,[^()]*(\([^()]*\)[^()]*)*\)/g, 'var($1)');

const checks = {
  size: (v) => /^var\(--fs-[\w-]+\)$/.test(v) || v === 'inherit' || /^\d*\.?\d+em$/.test(v),
  weight: (v) => /^(300|400|500|600|650|700|inherit|normal)$/.test(v),
  leading: (v) => /^var\(--lh-[\w-]+\)$/.test(v) || /^(0|1|inherit|normal)$/.test(v),
  tracking: (v) => /^var\(--ls-[\w-]+\)$/.test(v) || /^(0|normal|inherit)$/.test(v),
  radius: (v) => v.split(/[\s/]+/).every((t) => /^(var\(--r-[\w-]+\)|50%|0|inherit)$/.test(t)),
  // A distance: tokens, and the few literals that are not a choice (nothing, a hairline, a share, what is left).
  spacing: (v) =>
    !/(?<![\w.-])-?\d*\.?\d+rem\b/.test(v) &&
    !(v.match(/(?<![\w.-])-?\d*\.?\d+px\b/g) ?? []).some((t) => Math.abs(parseFloat(t)) > 2),
};

const kindOf = (prop) =>
  prop === 'font-size'
    ? 'size'
    : prop === 'font-weight'
      ? 'weight'
      : prop === 'line-height'
        ? 'leading'
        : prop === 'letter-spacing'
          ? 'tracking'
          : RADIUS.test(prop)
            ? 'radius'
            : SPACING.test(prop)
              ? 'spacing'
              : undefined;

const exempt = (file, d) => {
  const where = d.selectors.join(' ');
  if (d.selectors[0]?.startsWith(':root')) return true; // where the tokens are defined
  return EXEMPT.some(
    (e) =>
      (e.prop === '*' || e.prop === d.prop) &&
      (!e.file || file.includes(e.file)) &&
      (e.selector === 'html' ? d.selectors.at(-1) === 'html' : where.includes(e.selector)),
  );
};

const seen = {
  size: new Set(),
  weight: new Set(),
  leading: new Set(),
  tracking: new Set(),
  radius: new Set(),
  spacing: new Set(),
  hex: new Set(),
};
const problems = [];
const all = await Promise.all(
  (await sheets(root)).map(async (path) => ({ path, list: declarations(await readFile(path, 'utf8')) })),
);
// A token used must be one defined: in a sheet, or set from a script (a style of its own, `--x`). A use with a
// fallback, var(--x, …), says that it may be missing.
const defined = new Set(all.flatMap(({ list }) => list.filter((d) => d.prop.startsWith('--')).map((d) => d.prop)));
for (const path of await scripts(root))
  for (const m of (await readFile(path, 'utf8')).matchAll(/['"`](--[a-z][\w-]*)['"`]/g)) defined.add(m[1]);
for (const { path, list } of all) {
  const file = relative(join(root, '..'), path);
  for (const d of list) {
    for (const m of d.value.matchAll(/var\((--[\w-]+)\s*\)/g))
      if (!defined.has(m[1]))
        problems.push(
          `${file}:${d.line}  ${d.selectors.at(-1) ?? ''} { ${d.prop}: ${d.value} }  — ${m[1]} is not defined`,
        );
    if (d.prop.startsWith('--') || exempt(file, d)) continue;
    const value = withoutVarFallbacks(d.value.replace(/\s*!important$/, ''));
    const kind = kindOf(d.prop);
    if (kind === 'spacing')
      for (const t of value.match(/var\(--[\w-]+\)|(?<![\w.-])-?\d*\.?\d+(rem|px|em)\b/g) ?? []) seen.spacing.add(t);
    else if (kind === 'radius') for (const t of value.split(/[\s/]+/)) seen.radius.add(t);
    else if (kind) seen[kind].add(value);
    if (kind && !checks[kind](value))
      problems.push(`${file}:${d.line}  ${d.selectors.at(-1) ?? ''} { ${d.prop}: ${d.value} }  — not a ${kind} token`);
    for (const hex of d.value.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []) {
      seen.hex.add(hex.toLowerCase());
      problems.push(
        `${file}:${d.line}  ${d.selectors.at(-1) ?? ''} { ${d.prop}: ${d.value} }  — a colour outside the tokens`,
      );
    }
  }
}

const count = (k) => seen[k].size;
console.log(
  `styles: ${count('size')} font sizes, ${count('weight')} weights, ${count('leading')} line heights, ${count('tracking')} letter spacings, ` +
    `${count('radius')} radii, ${count('spacing')} distances, ${count('hex')} raw colours`,
);
if (!summaryOnly && problems.length) {
  for (const p of problems.slice(0, 200)) console.error(p);
  if (problems.length > 200) console.error(`… and ${problems.length - 200} more`);
  console.error(`\n${problems.length} value(s) off the tokens. See CONTRIBUTING.md, "Layout and sizes".`);
  process.exit(1);
}
