/**
 * A question file brought up to the documents as they are read now.
 *
 * The place of an answer is a stretch of an edition's text and the passages that hold it (types.ts, Gold).
 * Reading a file again with a better parser moves both: a table that gains a row of its head pushes every
 * place after it along, and the passages it was cut into are new ones. The words quoted are still there.
 * So each place is looked for again by its quote, nearest to where it stood, and takes the passages that
 * hold it now. A place whose words are gone is reported and left as it was: its question can no longer be
 * checked against the documents, and whoever runs the comparison decides whether to drop it.
 */
import { corpusHash, partsIn, type SourceText } from './corpus.ts';
import { locate } from './locate.ts';
import type { QuestionFile } from './types.ts';

/** How far around the old place the words are looked for first: a quote that stands twice (a row repeated on two pages) is found where it was. */
const NEARBY = 6000;

export interface Relocated {
  file: QuestionFile;
  /** Places that stand elsewhere or in other passages than the file said. */
  moved: number;
  /** Places whose words are no longer in their edition. */
  lost: Array<{ question_id: string; version_id: string; quote: string }>;
}

export function relocate(file: QuestionFile, editions: SourceText[]): Relocated {
  const byVersion = new Map(editions.map((d) => [d.version_id, d]));
  let moved = 0;
  const lost: Relocated['lost'] = [];
  const questions = file.questions.map((q) => ({
    ...q,
    gold: q.gold.map((g) => {
      const d = byVersion.get(g.version_id);
      // A place known only as a page has no words to look for.
      if (!g.quote) return g;
      if (!d) {
        lost.push({ question_id: q.id, version_id: g.version_id, quote: g.quote });
        return g;
      }
      const from = Math.max(0, g.start - NEARBY);
      const near = locate(d.text.slice(from, g.end + NEARBY), g.quote);
      const at = near ? { start: near.start + from, end: near.end + from } : locate(d.text, g.quote);
      if (!at) {
        lost.push({ question_id: q.id, version_id: g.version_id, quote: g.quote });
        return g;
      }
      const segment_ids = partsIn(d, at.start, at.end).map((p) => p.segment_id);
      if (at.start !== g.start || at.end !== g.end || segment_ids.join() !== g.segment_ids.join()) moved++;
      return { ...g, start: at.start, end: at.end, segment_ids };
    }),
  }));
  const docs = editions.filter((d) => d.current);
  return {
    file: {
      ...file,
      corpus: {
        documents: docs.length,
        editions: editions.length,
        characters: docs.reduce((n, d) => n + d.text.length, 0),
        hash: corpusHash(editions),
      },
      questions,
    },
    moved,
    lost,
  };
}
