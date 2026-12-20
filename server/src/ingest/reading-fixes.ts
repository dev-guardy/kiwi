/**
 * Words a picture was misread as, corrected: what a second look at the picture found when a person said its reading
 * was wrong (social/reading.ts). Kept with the reading, so that a later reading of the same picture is held to them
 * too where it makes the same mistake (ingest/figures.ts).
 */

export interface ReadingFix {
  misread: string;
  printed: string;
  /** The comment that raised it. */
  comment?: string;
  at?: string;
}

/** A fix that can be applied: two different strings, the misread one long enough not to stand for anything. */
const usable = (f: ReadingFix) => f.misread.trim().length >= 2 && f.printed.trim() !== '' && f.misread !== f.printed;

const WORD = /[\p{L}\p{N}]+/gu;
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The words a fix changes, each as a fix of its own: "가랑시 기휙조정실(이하 기쪼실)" read for "가람시 기획조정실(이하 기조실)"
 * also says that "기쪼실" is "기조실" wherever else the picture's reading has it. Only where both sides have the same
 * words in the same order, and only words of two letters or more. Pure.
 */
export function wordFixes(f: ReadingFix): ReadingFix[] {
  const a = f.misread.match(WORD) ?? [];
  const b = f.printed.match(WORD) ?? [];
  if (a.length < 2 || a.length !== b.length) return [];
  return a.flatMap((w, i) => (w !== b[i] && w.length >= 2 ? [{ misread: w, printed: b[i]! }] : []));
}

/**
 * Text with every misread string replaced by what the picture prints, longest first so a short one stays inside it;
 * then each misread word a fix holds, where a word starts with it ("기쪼실은" is "기조실은"). Pure.
 */
export function applyFixes(text: string, fixes: readonly ReadingFix[]): string {
  let out = text;
  const whole = [...fixes].filter(usable);
  for (const f of whole.sort((a, b) => b.misread.length - a.misread.length)) out = out.split(f.misread).join(f.printed);
  for (const w of whole.flatMap(wordFixes).sort((a, b) => b.misread.length - a.misread.length))
    out = out.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${literal(w.misread)}`, 'gu'), `$1${w.printed}`);
  return out;
}

/** The fixes that change something in these texts. Pure. */
export const fixesFor = (texts: readonly string[], fixes: readonly ReadingFix[]): ReadingFix[] =>
  fixes.filter((f) => usable(f) && texts.some((t) => applyFixes(t, [f]) !== t));

/** Whether a fix says anything: two different strings, the misread one long enough not to stand for anything. Pure. */
export const changes = (f: ReadingFix): boolean => usable(f);

type PageLike = { kind: 'page'; lines: string[]; figures: string[] };
type FigureLike = { kind: string; description: string; text: string };

/** A kept reading with the fixes applied to what it says, and the fixes kept with it. Pure. */
export function fixedReading<R extends PageLike | FigureLike>(reading: R, fixes: readonly ReadingFix[]): R {
  if (fixes.length === 0) return reading;
  const kept = [...((reading as { fixes?: ReadingFix[] }).fixes ?? []), ...fixes];
  if (reading.kind === 'page' && 'lines' in reading)
    return {
      ...reading,
      lines: reading.lines.map((l) => applyFixes(l, fixes)),
      figures: reading.figures.map((l) => applyFixes(l, fixes)),
      fixes: kept,
    };
  const f = reading as FigureLike;
  return { ...reading, text: applyFixes(f.text, fixes), description: applyFixes(f.description, fixes), fixes: kept };
}
