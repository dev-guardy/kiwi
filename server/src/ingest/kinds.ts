/**
 * The kinds of source the interface has words for.
 *
 * A source's kind is what its profile names first (ingest/profile.ts, displayKind): a short
 * lower-case English name the model chooses. The profile prompts offer the model the names
 * below and let it make up another when none fits. So this list is the vocabulary, not a
 * closed set. A source of another kind is listed under the model's own name, as written.
 * test/source-kinds.test.ts keeps this list equal to the names the prompts in every content
 * pack offer.
 *
 * The names are stable ids: documents.doc_type holds them, and the /docs facet filters by them.
 * Their words for a reader are in the interface language. For the server that is
 * `sources.kind.*` in src/i18n; the web client keeps the same keys.
 */
import type { Key } from '../i18n/index.ts';

/** The names the profile prompts offer, in the order they offer them. */
export const DOCUMENT_KINDS = [
  'regulation',
  'law',
  'guideline',
  'directive',
  'analyst report',
  'research paper',
  'report',
  'plan',
  'slide deck',
  'minutes',
  'manual',
  'training material',
  'contract',
  'notice',
  'form',
  'letter',
  'memo',
  'data table',
  'press release',
  'policy',
  'standard',
  'specification',
  'court decision',
  'license',
  'article',
  'encyclopedia article',
  'book',
  'thesis',
  'white paper',
  'case study',
  'brochure',
  'datasheet',
  'software documentation',
  'prescribing information',
  'recipe',
  'syllabus',
  'faq',
  'email',
  'transcript',
  'agenda',
  'proposal',
  'resume',
  'survey',
  'financial statement',
  'invoice',
  'receipt',
  'patent',
] as const;

/** The kind of a source with no profile yet, and of sources an earlier classifier put in no kind. */
export const NO_KIND = ['document', 'other'] as const;

/** The key of a kind's word ("analyst report" → "sources.kind.analyst_report"), or undefined for a name the vocabulary lacks. */
export function kindKey(kind: string): Key | undefined {
  if (!(DOCUMENT_KINDS as readonly string[]).includes(kind) && !(NO_KIND as readonly string[]).includes(kind))
    return undefined;
  return `sources.kind.${kind.replace(/ /g, '_')}` as Key;
}

/** A kind in the reader's words, or as the model named it when the vocabulary has no word for it. */
export function kindLabel(kind: string, t: (key: Key) => string): string {
  const key = kindKey(kind);
  return key ? t(key) : kind;
}
