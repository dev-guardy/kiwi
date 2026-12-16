/**
 * Questions people wrote, brought into the comparison (`cli eval rag import`).
 *
 * The questions a model writes from the documents are checked, and are still tidier than what people
 * ask. Where an organisation has questions of its own (a help desk's log, a test set someone built, a
 * public benchmark over public files), those are the better measurement, and this reads them from a
 * table: one question and its answer in each row, and, where known, the file the answer stands in
 * and its page. A place makes two more figures possible (whether the right page was in the context,
 * and what the answering model makes of that page alone), and is not required.
 *
 * Nothing here asks a model. Pure, but for reading the table.
 */
import { z } from 'zod';
import { records, sniffDelimiter } from '../../parse/sheet.ts';
import { sha256 } from '../../util/ids.ts';
import { partsIn, type SourceText } from './corpus.ts';
import { locate } from './locate.ts';
import { type Gold, KINDS, type Kind, type Question } from './types.ts';

export interface Columns {
  question: string;
  answer: string;
  /** The file's name as it was uploaded, with or without its extension. */
  file?: string;
  /** A page of that file, or a range ("12", "12-14"). */
  page?: string;
  /** One of the comparison's kinds; a row without one is a `fact`. */
  kind?: string;
  /** Columns whose values group the questions in the report (a domain, a kind of content). */
  tags: string[];
}

export interface Imported {
  questions: Question[];
  rows: number;
  /** Why rows were left out, or kept without a place. */
  dropped: Record<string, number>;
  /** File names the table gives that no document here has. */
  unknown_files: string[];
}

/** A table as records by column name. The first row names the columns. */
export function tableRows(text: string): Array<Record<string, string>> {
  const body = text.replace(/^﻿/, '');
  const rows = [...records(body, sniffDelimiter(body, ','))].filter((r) => r.some((c) => c.trim()));
  const head = (rows.shift() ?? []).map((c) => c.trim());
  return rows.map((r) => Object.fromEntries(head.map((name, i) => [name, (r[i] ?? '').trim()])));
}

/** A file's name as two tables would agree on it: without its folder and extension, in one Unicode form, whatever its case and spacing. */
const fileKey = (name: string): string =>
  name
    .normalize('NFC')
    .replace(/^.*[\\/]/, '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const pagesOf = (cell: string): { from: number; to: number } | undefined => {
  const m = /^\s*(\d+)\s*(?:[-–~]\s*(\d+))?\s*$/.exec(cell);
  if (!m) return undefined;
  const from = Number(m[1]);
  const to = m[2] ? Number(m[2]) : from;
  return from >= 1 && to >= from ? { from, to } : undefined;
};

/** The stretch of an edition's text that its passages on these pages make up. */
function placeOn(d: SourceText, pages: { from: number; to: number }): Gold | undefined {
  const on = d.parts.filter(
    (p) => p.page_start !== null && p.page_start <= pages.to && (p.page_end ?? p.page_start) >= pages.from,
  );
  if (on.length === 0) return undefined;
  const [start, end] = [Math.min(...on.map((p) => p.start)), Math.max(...on.map((p) => p.end))];
  return {
    document_id: d.id,
    version_id: d.version_id,
    start,
    end,
    quote: '',
    segment_ids: partsIn(d, start, end).map((p) => p.segment_id),
  };
}

/** The questions of a table, each placed in the editions in force where the table says where its answer stands. */
export function importQuestions(rows: Array<Record<string, string>>, docs: SourceText[], c: Columns): Imported {
  const byFile = new Map(docs.map((d) => [fileKey(d.filename), d]));
  const dropped: Record<string, number> = {};
  const drop = (why: string) => {
    dropped[why] = (dropped[why] ?? 0) + 1;
  };
  const unknown = new Set<string>();
  const seen = new Set<string>();
  const questions: Question[] = [];
  for (const row of rows) {
    const question = (row[c.question] ?? '').replace(/\s+/g, ' ').trim();
    const answer = (row[c.answer] ?? '').trim();
    const named = c.kind ? (row[c.kind] ?? '').trim().toLowerCase() : '';
    if (named && !(KINDS as readonly string[]).includes(named)) {
      drop(`kind "${named}" is none of ${KINDS.join(', ')}`);
      continue;
    }
    const kind = (named || 'fact') as Kind;
    if (!question) {
      drop('no question');
      continue;
    }
    // Only a question meant to have no answer comes without one.
    if (!answer && kind !== 'none') {
      drop('no answer');
      continue;
    }
    const id = `q_${sha256(`${kind}\n${question}`).slice(0, 10)}`;
    if (seen.has(id)) {
      drop('asked already');
      continue;
    }
    seen.add(id);
    const gold: Gold[] = [];
    const file = c.file ? (row[c.file] ?? '').trim() : '';
    if (file && kind !== 'none') {
      const doc = byFile.get(fileKey(file));
      const pages = c.page ? pagesOf(row[c.page] ?? '') : undefined;
      if (!doc) {
        unknown.add(file);
        drop('kept without a place: no document has that file name');
      } else if (!pages) drop('kept without a place: no page given');
      else {
        const place = placeOn(doc, pages);
        if (place) gold.push(place);
        else drop('kept without a place: nothing was read on that page');
      }
    }
    const tags = c.tags.map((t) => (row[t] ?? '').trim()).filter(Boolean);
    // A list of points (one to a line, as the comparison writes them) is how a summary or a survey is graded.
    const points =
      kind === 'summary' || kind === 'survey'
        ? answer
            .split('\n')
            .map((l) => l.replace(/^\s*[-*•]\s*/, '').trim())
            .filter(Boolean)
        : undefined;
    questions.push({
      id,
      kind,
      question,
      answer: kind === 'none' ? '' : answer,
      ...(points ? { points } : {}),
      gold,
      ...(tags.length ? { tags } : {}),
    });
  }
  return { questions, rows: rows.length, dropped, unknown_files: [...unknown] };
}

/**
 * A question of a list (`cli eval rag import questions.json`): what a table's row cannot say. A public benchmark
 * often gives several places for one answer (a multi-hop question rests on two to four documents, each with the
 * sentence that counts), set answers to choose among, and questions meant to have no answer.
 */
const Listed = z.object({
  /** The benchmark's own name for the question, kept as the question's id where given. */
  id: z.string().optional(),
  question: z.string(),
  answer: z.string().default(''),
  /** One of the comparison's kinds; a question without one is a `fact`, and `none` is a question the documents do not answer. */
  kind: z.string().optional(),
  /** The benchmark's own groups (its question types, its domains). */
  tags: z.array(z.string()).optional(),
  /** Set answers to choose among; `answer` is the right one. */
  options: z.array(z.string()).min(2).max(8).optional(),
  /** Where the answer stands: for each place, the file, and where known the words that count there or the page. */
  places: z.array(z.object({ file: z.string(), quote: z.string().optional(), page: z.string().optional() })).optional(),
});
export const QuestionList = z.array(Listed);

/** The whole of an edition as the place of an answer: any piece of it holds the place. */
const wholeOf = (d: SourceText): Gold => ({
  document_id: d.id,
  version_id: d.version_id,
  start: 0,
  end: d.text.length,
  quote: '',
  segment_ids: d.parts.map((p) => p.segment_id),
  whole: true,
});

/**
 * The questions of a list, each placed in the editions in force: at the words quoted where they are found there, on
 * the page named, or in the document as a whole where the list says no more than which document.
 */
export function importList(list: z.infer<typeof QuestionList>, docs: SourceText[]): Imported {
  const byFile = new Map(docs.map((d) => [fileKey(d.filename), d]));
  const dropped: Record<string, number> = {};
  const drop = (why: string) => {
    dropped[why] = (dropped[why] ?? 0) + 1;
  };
  const unknown = new Set<string>();
  const seen = new Set<string>();
  const questions: Question[] = [];
  for (const row of list) {
    const question = row.question.replace(/\s+/g, ' ').trim();
    const answer = row.answer.trim();
    const named = (row.kind ?? '').trim().toLowerCase();
    if (named && !(KINDS as readonly string[]).includes(named)) {
      drop(`kind "${named}" is none of ${KINDS.join(', ')}`);
      continue;
    }
    const kind = (named || 'fact') as Kind;
    if (!question) {
      drop('no question');
      continue;
    }
    if (!answer && kind !== 'none') {
      drop('no answer');
      continue;
    }
    if (row.options && !row.options.includes(answer)) {
      drop('the answer is none of the options');
      continue;
    }
    const id = row.id?.trim() || `q_${sha256(`${kind}\n${question}`).slice(0, 10)}`;
    if (seen.has(id)) {
      drop('asked already');
      continue;
    }
    seen.add(id);
    const gold: Gold[] = [];
    for (const place of kind === 'none' ? [] : (row.places ?? [])) {
      const doc = byFile.get(fileKey(place.file));
      if (!doc) {
        unknown.add(place.file);
        drop('a place left out: no document has that file name');
        continue;
      }
      const pages = place.page ? pagesOf(place.page) : undefined;
      const at = place.quote ? locate(doc.text, place.quote) : undefined;
      if (at)
        gold.push({
          document_id: doc.id,
          version_id: doc.version_id,
          start: at.start,
          end: at.end,
          quote: place.quote!.trim(),
          segment_ids: partsIn(doc, at.start, at.end).map((p) => p.segment_id),
        });
      else {
        // Words that are not found as quoted (a benchmark's fact may be a paraphrase) leave the document as the place.
        if (place.quote) drop('a place kept as its whole document: the quoted words were not found in it');
        gold.push((pages && placeOn(doc, pages)) || wholeOf(doc));
      }
    }
    const tags = (row.tags ?? []).map((t) => t.trim()).filter(Boolean);
    questions.push({
      id,
      kind,
      question,
      answer: kind === 'none' ? '' : answer,
      ...(row.options ? { options: row.options } : {}),
      gold,
      ...(tags.length ? { tags } : {}),
    });
  }
  return { questions, rows: list.length, dropped, unknown_files: [...unknown] };
}
