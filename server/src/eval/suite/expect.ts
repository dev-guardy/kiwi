/**
 * The ground truth of the demo corpus (examples/demo/expect.json): what each file holds, how
 * the files relate, which facts the wiki should state and how, and what search must find.
 * Read and checked for consistency here, so a typo in the file fails loudly instead of
 * quietly making a check pass.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

export type Relation =
  | 'duplicate'
  | 'revision_of'
  | 'series_next'
  | 'same_subject_independent'
  | 'corrects'
  | 'translation_of'
  | 'unrelated';
export const RELATIONS: readonly Relation[] = [
  'duplicate',
  'revision_of',
  'series_next',
  'same_subject_independent',
  'corrects',
  'translation_of',
  'unrelated',
];

/** Text a file must yield: literal `text` or a regular expression `pattern`, on `page` when given. */
export interface Wanted {
  text?: string;
  pattern?: string;
  page?: number;
  /** Only a vision model can read it (a scanned page, a slide that is a picture). */
  vision?: boolean;
}

export interface WantedTable {
  header: string[];
  row?: string[];
  page?: number;
}

export interface FileExpect {
  format: string;
  /** What the document's title should say (a regular expression): a name a reader recognises. */
  title?: string;
  /** What is special about the layout, for the reader of the report. */
  layout?: string;
  /** Headings that must come out in this order (the reading order of a multi-column page). */
  order?: string[];
  collection: 'demo' | 'members';
  lang: 'ko' | 'en';
  /** base: uploaded first; amendment: uploaded after the base corpus is written up. */
  phase: 'base' | 'amendment';
  /** Acceptable extraction statuses, and those acceptable when no vision model is configured. */
  status?: string[];
  status_without_vision?: string[];
  pages?: number;
  scanned?: boolean;
  strings?: Wanted[];
  tables?: WantedTable[];
  footnotes?: Wanted[];
  dates?: { issued?: string | null; effective?: string | null; as_of?: string | null };
  author?: string;
  kind?: 'regulation';
  /** Words that must never reach a reader who may not read this file. */
  restricted?: string[];
  duplicate_of?: string;
  /** Pieces of the passages that are about the document rather than its subject (a disclaimer, a notice, contacts): no section page may rest on them alone (planning.ts). */
  boilerplate?: string[];
}

export interface Fact {
  id: string;
  file: string;
  /** A regular expression that finds the fact stated in a line. */
  value: string;
  kind?: 'forecast';
  /** For forecasts: who made it and when, as they may be written. */
  author?: string;
  date?: string;
  /** For a replaced value: when it held or when it was replaced, as it may be written. A line stating the old value must date it (time.superseded). */
  when?: string;
  /** A later fact that replaces this one; `context` is what a line must also say when it states the old value. */
  superseded_by?: string;
  corrected_by?: string;
  context?: string;
  /**
   * A fact that holds only in part of the subject: a line stating it names the scope and cites
   * one of the files. `shared`: the value is also true of something else (Dongbu's new reply
   * time is the city's former one), so a line states this fact only when it names the scope or
   * cites one of the files.
   */
  scope?: { terms: string; files: string[]; shared?: boolean };
  /**
   * What a line stating the value must also be about, in the line, its heading or its table's
   * header, where the value alone is common ("24 hours": a reply time, and an office's opening hours).
   */
  about?: string;
  /** A fact the wiki is expected to state somewhere. */
  key?: boolean;
}

export interface Amendment {
  from: string;
  to: string;
  modified: string[];
  added: string[];
  removed: string[];
}

export interface SearchExpect {
  q: string;
  files: string[];
  page?: number;
  vision?: boolean;
  as?: 'guest' | 'member';
}

export interface Expectations {
  collections: Record<'demo' | 'members', { name: string; readers: 'all' | 'members' }>;
  files: Record<string, FileExpect>;
  pairs: Array<{ a: string; b: string; relation: Relation; why?: string }>;
  must_not_merge: Array<[string, string]>;
  facts: Fact[];
  /** The editions that arrive in the amendment phase, each with the one it amends and the passages that changed (by label prefix). */
  amendments: Amendment[];
  searches: SearchExpect[];
  /** Subjects a reader of this corpus would look up: a page across documents should exist for each. */
  topics: Array<{ name: string; pattern: string; files: string[] }>;
  control: {
    restricted_file: string;
    guest_must_not_find: string[];
    /** A file in examples/demo/extra uploaded in the access phase and then deleted, with words only it holds. */
    removed_file?: string;
    removed_markers?: string[];
  };
}

/**
 * The text a demo file was made from: src/ holds it under the same name with the extension of a
 * text format; a file that is text itself is its own source.
 */
async function sourceText(demoDir: string, name: string): Promise<string | undefined> {
  const stem = name.replace(/\.[^.]+$/, '');
  for (const ext of ['md', 'txt', 'csv']) {
    const p = join(demoDir, 'src', `${stem}.${ext}`);
    if (existsSync(p)) return readFile(p, 'utf8');
  }
  return /\.(md|txt|csv)$/.test(name) && existsSync(join(demoDir, 'files', name))
    ? readFile(join(demoDir, 'files', name), 'utf8')
    : undefined;
}

/** The repository's examples/demo, wherever the server is run from. */
export const DEMO_DIR = resolve(import.meta.dirname, '../../../../examples/demo');

export async function loadExpectations(
  path = join(DEMO_DIR, 'expect.json'),
): Promise<{ expect: Expectations; filesDir: string }> {
  const expect = JSON.parse(await readFile(path, 'utf8')) as Expectations;
  const problems: string[] = [];
  const known = (f: string, where: string) => {
    if (!expect.files[f]) problems.push(`${where}: unknown file ${f}`);
  };
  for (const p of expect.pairs) {
    known(p.a, 'pairs');
    known(p.b, 'pairs');
    if (!RELATIONS.includes(p.relation)) problems.push(`pairs: unknown relation ${p.relation}`);
  }
  for (const [a, b] of expect.must_not_merge) {
    known(a, 'must_not_merge');
    known(b, 'must_not_merge');
  }
  const ids = new Set(expect.facts.map((f) => f.id));
  for (const f of expect.facts) {
    known(f.file, `fact ${f.id}`);
    for (const ref of [f.superseded_by, f.corrected_by])
      if (ref && !ids.has(ref)) problems.push(`fact ${f.id}: unknown fact ${ref}`);
    for (const re of [f.value, f.author, f.date, f.when, f.context, f.scope?.terms]) {
      if (re === undefined) continue;
      try {
        new RegExp(re, 'u');
      } catch {
        problems.push(`fact ${f.id}: bad pattern ${re}`);
      }
    }
    for (const s of f.scope?.files ?? []) known(s, `fact ${f.id} scope`);
  }
  for (const s of expect.searches) for (const f of s.files) known(f, `search "${s.q}"`);
  for (const t of expect.topics ?? []) for (const f of t.files) known(f, `topic ${t.name}`);
  if (!Array.isArray(expect.amendments) || expect.amendments.length === 0) problems.push('amendments: none listed');
  for (const a of expect.amendments ?? []) {
    known(a.from, 'amendments');
    known(a.to, 'amendments');
    if (expect.files[a.to] && expect.files[a.to]!.phase !== 'amendment')
      problems.push(`amendments: ${a.to} is not uploaded in the amendment phase`);
  }
  known(expect.control.restricted_file, 'control');
  if (expect.control.removed_file && !existsSync(join(dirname(path), 'extra', expect.control.removed_file)))
    problems.push(`control: ${expect.control.removed_file} is not in extra/`);
  for (const m of expect.control.removed_markers ?? [])
    for (const f of Object.keys(expect.files))
      if (m && f.includes(m)) problems.push(`control: marker ${m} is in a file name`);
  for (const [name, f] of Object.entries(expect.files))
    if (f.duplicate_of) known(f.duplicate_of, `${name}.duplicate_of`);
  for (const [name, f] of Object.entries(expect.files)) {
    if (!f.boilerplate?.length) continue;
    const text = await sourceText(dirname(path), name);
    if (text === undefined) problems.push(`${name}.boilerplate: no source text to find it in`);
    else
      for (const b of f.boilerplate)
        if (!squash(text).includes(squash(b))) problems.push(`${name}.boilerplate: "${b}" is not in its source text`);
  }
  if (problems.length) throw new Error(`expect.json is inconsistent:\n  ${problems.join('\n  ')}`);
  return { expect, filesDir: join(dirname(path), 'files') };
}

/** A wanted string found in `text`. */
export function matches(w: Pick<Wanted, 'text' | 'pattern'>, text: string): boolean {
  if (w.text !== undefined) return squash(text).includes(squash(w.text));
  return new RegExp(w.pattern!, 'u').test(text);
}

/** Whitespace differs between formats (a PDF line break, a cell boundary); it is not what is being checked. */
export const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

export const describe = (w: Wanted): string =>
  `${w.text !== undefined ? `"${w.text}"` : `/${w.pattern}/`}${w.page ? ` on page ${w.page}` : ''}`;
