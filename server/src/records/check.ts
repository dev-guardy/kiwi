/**
 * What a model read of a source's cases, held against the source (records/read.ts).
 *
 * A case is told by a name, a day and figures, and statistics are made of them: one invented day moves a case to
 * another year. So each is looked for in the passages the case is said to stand in. A name none of them prints is
 * dropped, a day is cut back to as much of it as they say, a sentence with a figure they do not have is left out. Pure.
 */
import { z } from 'zod';
import { sentencesOf } from '../compile/markup.ts';
import { missingFigures } from '../compile/numbers.ts';
import { realDate } from '../ingest/profile-check.ts';
import { normForHash, openingWords } from '../util/text.ts';

export const MATERIALS = ['table', 'picture', 'file', 'text'] as const;
export type MaterialKind = (typeof MATERIALS)[number];
/** What came with a case: what it is, and the passage it stands in (by its place in the edition) where the source has it. */
export interface Material {
  name: string;
  as: MaterialKind;
  at: number | null;
}
export interface Field {
  name: string;
  value: string;
}
export interface Case {
  kind: string;
  title: string;
  raised_by: string | null;
  role: string | null;
  raised_on: string | null;
  asked: string | null;
  outcome: string | null;
  outcome_on: string | null;
  handled_by: string | null;
  state: 'open' | 'done' | null;
  fields: Field[];
  materials: Material[];
  passages: number[];
  listed: boolean;
}

/** A passage of the edition, by its place in it. */
export interface CasePassage {
  ordinal: number;
  text: string;
}

const KIND_CHARS = 30;
const TITLE_CHARS = 80;
const NAME_CHARS = 60;
const ROLE_CHARS = 120;
const TEXT_CHARS = 500;
const VALUE_CHARS = 160;
const FIELDS_MOST = 6;
const MATERIALS_MOST = 12;

const said = (most: number) =>
  z
    .union([z.string(), z.number()])
    .nullish()
    .catch(null)
    .transform((v) => {
      const s = String(v ?? '')
        .replace(/\s+/g, ' ')
        .trim();
      return s && !/^(?:null|none|n\/a|-)$/i.test(s) ? s.slice(0, most) : null;
    });
const numbers = z.array(z.coerce.number().int()).nullish().catch([]);

/** A case as the model writes it, with passages by the numbers it was shown (ordinal + 1). */
export const CaseReply = z.object({
  kind: said(KIND_CHARS),
  title: said(TITLE_CHARS),
  who: said(NAME_CHARS),
  role: said(ROLE_CHARS),
  on: said(20),
  asked: said(TEXT_CHARS),
  outcome: said(TEXT_CHARS),
  outcome_on: said(20),
  by: said(NAME_CHARS),
  state: said(10),
  fields: z
    .array(z.object({ name: said(NAME_CHARS), value: said(VALUE_CHARS) }))
    .nullish()
    .catch([]),
  materials: z
    .array(z.object({ name: said(TITLE_CHARS), as: said(10), at: z.coerce.number().int().nullish().catch(null) }))
    .nullish()
    .catch([]),
  passages: numbers,
});
export type CaseReply = z.infer<typeof CaseReply>;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const APART = '\\s*(?:[-./]|년|월|年|月|\\s)\\s*';

const monthNamed = (mo: number) => `${MONTHS[mo - 1]}[a-z]{0,6}\\.?`;

/** The ways a day is printed, as a pattern. */
function dayForms(year: string, y: string, mo: number, d: number): string {
  const [mm, dd, month] = [`0?${mo}`, `0?${d}`, monthNamed(mo)];
  return [
    `${year}${APART}${mm}${APART}${dd}`,
    `${y}${String(mo).padStart(2, '0')}${String(d).padStart(2, '0')}`,
    `${dd}${APART}${mm}${APART}${year}`,
    `${mm}${APART}${dd}${APART}${year}`,
    `${month}\\s+${dd}(?:st|nd|rd|th)?\\b`,
    `${dd}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${month}`,
    `${mm}${APART}${dd}`,
  ].join('|');
}

/** Whether a text prints a day more than once: that of a question, and again that of its answer. */
function saidTwice(day: string, text: string): boolean {
  const [y, mo, d] = day.split('-') as [string, string?, string?];
  if (!mo || !d) return true;
  const year = `(?:${y}|${y.slice(2)})`;
  return (
    [...text.matchAll(new RegExp(`(?<!\\d)(?:${dayForms(year, y, Number(mo), Number(d))})(?!\\d)`, 'gi'))].length > 1
  );
}

/**
 * As much of a day as a text says, however it is written: "2025. 3. 3.", "'25.3.3.", "3 March 2025", "2025년 3월". A day
 * printed without its year ("3월 3일") is the year's where the text names that year. Nothing where not even the year is said.
 */
export function daySaid(date: string | null, text: string): string | null {
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?/.exec(date?.trim() ?? '');
  if (!m) return null;
  const [y, mo, d] = [m[1]!, m[2] && Number(m[2]), m[3] && Number(m[3])];
  const year = `(?:${y}|['’‘]\\s?${y.slice(2)}|${y.slice(2)}(?=\\s*[-./년]))`;
  const has = (re: string) => new RegExp(`(?<!\\d)(?:${re})(?!\\d)`, 'i').test(text);
  const yearSaid = has(year) || text.includes(y);
  if (!yearSaid) return null;
  if (!mo) return y;
  const mm = `0?${mo}`;
  const month = monthNamed(mo);
  const upToMonth = `${y}-${String(mo).padStart(2, '0')}`;
  if (d) {
    const whole = `${upToMonth}-${String(d).padStart(2, '0')}`;
    if (realDate(whole) && has(dayForms(year, y, mo, d))) return whole;
  }
  if (!realDate(upToMonth)) return y;
  return has(`${year}${APART}${mm}|${mm}${APART}${year}|${month}\\s+${year}|${mm}\\s*월`) || has(month) ? upToMonth : y;
}

/** Whether a text prints a name, each of its words, however it is spaced or pointed. */
export function nameSaid(name: string, text: string): boolean {
  const all = normForHash(text);
  if (all.includes(normForHash(name))) return true;
  const words = name
    .split(/[\s,·/]+/)
    .map(normForHash)
    .filter(Boolean);
  return words.length > 1 && words.every((w) => all.includes(w));
}

/** A telling cut to the sentences whose figures the passages have. */
function borneOut(text: string | null, passages: CasePassage[]): string | null {
  if (!text) return null;
  const cited = passages.map((p) => ({ id: '', document_id: '', text: p.text }));
  if (!missingFigures(text, cited).length) return text;
  return (
    sentencesOf(text)
      .filter((s) => !missingFigures(s, cited).length)
      .join(' ')
      .trim() || null
  );
}

/** A title out of what was asked, where the source gives none that holds. */
const titleOf = (text: string | null): string | null => (text ? openingWords(text, TITLE_CHARS) : null);

/**
 * Whether a box holds who raised the case and nothing else ("Walked by: Dara Finch, safety officer"). Some sources had it
 * beside the name and some had not, and the cases counted by that box were those of half the walks.
 */
const saysAgain = (value: string, who: string, role: string): boolean => {
  const [v, name, post] = [value, who, role].map(normForHash) as [string, string, string];
  return v.includes(name) && ['', post].includes(v.replace(name, ''));
};

/** The cases of a reply that the passages bear out. `shown` are those the model was shown, under this title. */
export function checkCases(
  replies: CaseReply[],
  shown: CasePassage[],
  heading = '',
  /** What the source says once of all its cases: the site inspected, the office. */
  shared: ReadonlyArray<{ name?: string | null; value?: string | null }> = [],
): Case[] {
  const by = new Map(shown.map((p) => [p.ordinal, p]));
  return replies.flatMap((r): Case[] => {
    const at = [...new Set((r.passages ?? []).map((n) => n - 1))].filter((o) => by.has(o)).sort((a, b) => a - b);
    // Told without its passages, a case is looked for in all that was shown.
    const own = at.length ? at.map((o) => by.get(o)!) : shown;
    const text = own.map((p) => p.text).join('\n');
    // The day may be printed once at the top for all the cases under it.
    const all = shown.map((p) => p.text).join('\n');
    const who = r.who && nameSaid(r.who, all) ? r.who : null;
    const on = daySaid(r.on, text) ?? daySaid(r.on, all);
    const asked = borneOut(r.asked, own);
    const title = borneOut(r.title, own) ?? titleOf(asked);
    if (!title) return [];
    const outcome = borneOut(r.outcome, own);
    const settled = daySaid(r.outcome_on, text);
    // A source that gives one day gives that of the question; it is not the answer's too.
    const outcome_on = settled && settled === on && !saidTwice(settled, text) ? null : settled;
    return [
      {
        kind: r.kind ?? '',
        title,
        raised_by: who,
        role: r.role && nameSaid(r.role, all) ? r.role : null,
        raised_on: on,
        asked,
        outcome,
        // An answer is not older than what it answers: a day read from the wrong line is none.
        outcome_on: outcome_on && on && outcome_on < on.slice(0, outcome_on.length) ? null : outcome_on,
        handled_by: r.by && nameSaid(r.by, all) ? r.by : null,
        // What was only begun ("parts are on order") is told as an outcome and is not one.
        state: r.state === 'open' || r.state === 'done' ? r.state : outcome ? 'done' : null,
        // What all of them share may stand in the title alone ("Safety walk: Orchard Hall"), and is not that title.
        fields: [...(r.fields ?? []), ...shared]
          .flatMap((f) =>
            f.name && f.value && f.value !== heading && nameSaid(f.value, `${heading}\n${all}`)
              ? [{ name: f.name, value: f.value }]
              : [],
          )
          .filter((f) => !who || !saysAgain(f.value, who, r.role ?? ''))
          .filter((f, i, list) => list.findIndex((x) => normForHash(x.name) === normForHash(f.name)) === i)
          .slice(0, FIELDS_MOST),
        materials: (r.materials ?? [])
          .flatMap((m): Material[] =>
            m.name
              ? [
                  {
                    name: m.name,
                    as: MATERIALS.includes(m.as as MaterialKind) ? (m.as as MaterialKind) : 'file',
                    at: m.at && by.has(m.at - 1) ? m.at - 1 : null,
                  },
                ]
              : [],
          )
          .slice(0, MATERIALS_MOST),
        passages: at,
        listed: false,
      },
    ];
  });
}
