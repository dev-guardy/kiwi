/**
 * The other names a page answers to, as its sources give them.
 *
 * A page is found by the names its sources use for its subject, so a name the sources give it
 * is one readers will search for ("CCTV" for 영상정보처리기기). A name is taken only where a
 * passage ties it to the subject, and is kept with that passage:
 *   - a passage that writes an abbreviation in brackets right beside one of the page's names
 *     defines it: "영상정보처리기기(CCTV)", "RoveDock Drive (RDD)", "RDD(RoveDock Drive)". An
 *     abbreviation the passages write against a number ("KRW 48,000") is a unit, not a name.
 *   - a name the writer proposes stands when one passage writes it together with one of the
 *     page's names ("CCTV 등 영상정보처리기기"). A name found only away from the subject may name
 *     something else.
 * Nothing is taken for what a name looks like or for what the writer remembers.
 */
import { normName } from '../util/text.ts';

export interface Passage {
  id: string;
  text: string;
}

export interface SourcedName {
  name: string;
  /** The passage that ties the name to the subject. */
  segment_id: string;
}

/** Written as an abbreviation: capital letters, two at least. A code with digits in it ("RD-117", "900120/KS") names a model or a listing, not the thing. */
const ABBREVIATION = /^\p{Lu}[\p{Lu}&.\-/]{1,11}$/u;
const BRACKETED = /^\s*[(（]\s*([^()（）\n]{2,14}?)\s*[)）]([^\n]*)/;
/** An abbreviation right before a bracket, not the last word of a longer name in Latin letters ("ROVEDOCK DRIVE(RDD)"). */
const BEFORE_BRACKET =
  /(?:^|[^\p{L}\p{N}\s]|[^\p{Script=Latin}\p{N}\s]\s+|^\s+)(\p{Lu}[\p{Lu}&.\-/]{1,11})\s*[(（]\s*$/u;
const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** The text with its spaces taken out, lower-cased, and where each remaining character was. */
function squash(text: string): { s: string; at: number[] } {
  const chars: string[] = [];
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/\s/.test(ch)) continue;
    const low = ch.toLowerCase();
    for (let k = 0; k < low.length; k++) {
      chars.push(low[k]!);
      at.push(i);
    }
  }
  return { s: chars.join(''), at };
}

/** An abbreviation the passages write against a number: a unit or a currency. */
const measured = (abbr: string, passages: Passage[]) => {
  const re = new RegExp(`\\d\\s*${escaped(abbr)}(?![\\p{L}\\p{N}])|(?<![\\p{L}\\p{N}])${escaped(abbr)}\\s*\\d`, 'u');
  return passages.some((p) => re.test(p.text));
};

/** An abbreviation the passages also write on its own, outside a bracket: one defined to be used. */
const usedAlone = (abbr: string, passages: Passage[]) => {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?<![(（]\\s*)${escaped(abbr)}(?![\\p{L}\\p{N}])(?!\\s*[)）])`, 'u');
  return passages.some((p) => re.test(p.text));
};

/**
 * Abbreviations defined in brackets beside one of `names` in the passages ("영상정보 처리기기(CCTV)"),
 * and abbreviations written in front of a bracketed one of `names` ("CCTV(영상정보처리기기)"). A
 * bracket that ends a line of labels ("QMX (RHS)" under a chart) marks a reading, not a name: it
 * counts only when the passages also use the abbreviation on its own. The first passage that
 * defines a name is the one kept.
 */
export function definedBeside(names: string[], passages: Passage[]): SourcedName[] {
  const found = new Map<string, SourcedName>();
  const own = new Set(names.map(normName));
  const keep = (abbr: string, segment_id: string, inProse: boolean) => {
    const n = normName(abbr);
    if (!ABBREVIATION.test(abbr) || own.has(n) || found.has(n) || measured(abbr, passages)) return;
    if (inProse || usedAlone(abbr, passages)) found.set(n, { name: abbr, segment_id });
  };
  for (const p of passages) {
    const { s, at } = squash(p.text);
    for (const name of names) {
      const needle = squash(name).s;
      if (needle.length < 2) continue;
      for (let i = s.indexOf(needle); i >= 0; i = s.indexOf(needle, i + 1)) {
        const start = at[i]!;
        const end = at[i + needle.length - 1]! + 1;
        // The name itself, not the end of a longer word.
        if (isWordChar(p.text[start - 1])) continue;
        const after = BRACKETED.exec(p.text.slice(end));
        if (after) keep(after[1]!, p.id, /\p{L}/u.test(after[2]!));
        // An abbreviation is not spelled out by another abbreviation.
        const closing = /^\s*[)）]([^\n]*)/.exec(p.text.slice(end));
        const before = closing && !ABBREVIATION.test(name.trim()) ? BEFORE_BRACKET.exec(p.text.slice(0, start)) : null;
        if (before) keep(before[1]!, p.id, /\p{L}/u.test(closing![1]!));
      }
    }
  }
  return [...found.values()];
}

/** Of the names a writer proposes, those a passage writes together with one of `names`, each with the first such passage. */
export function tiedNames(proposed: string[], names: string[], passages: Passage[]): SourcedName[] {
  const squashed = passages.map((p) => ({ id: p.id, s: squash(p.text).s }));
  const own = names.map((n) => squash(n).s).filter((n) => n.length >= 2);
  const out: SourcedName[] = [];
  for (const name of proposed) {
    const n = squash(name).s;
    if (n.length < 2) continue;
    const p = squashed.find((q) => q.s.includes(n) && own.some((o) => o !== n && q.s.includes(o)));
    if (p) out.push({ name: name.trim(), segment_id: p.id });
  }
  return out;
}

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/**
 * The labels of the rows of the page's tables of two rows or more, normalised: the names a page
 * sets out as one of several ("| 일직 | … |", "| 숙직 | … |" on a page about 당직). A kind or a part
 * of the subject is not another name for it: as an alias, a search for the part would land on the
 * whole as if it were the thing.
 */
export function rowLabels(body: string): Set<string> {
  const out = new Set<string>();
  const lines = body.split('\n');
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!/^\s*\|/.test(lines[i]!) || !TABLE_RULE.test(lines[i + 1]!)) continue;
    const rows: string[] = [];
    let j = i + 2;
    for (; j < lines.length && /^\s*\|/.test(lines[j]!); j++) rows.push(lines[j]!);
    if (rows.length >= 2) {
      for (const row of rows) {
        const cell = row.replace(/^\s*\|/, '').split('|')[0] ?? '';
        const label = normName(
          cell.replace(/\[@[a-z0-9_]+\]|\{\{[^}]*\}\}|[*_`]/g, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1'),
        );
        if (label) out.add(label);
      }
    }
    i = j - 1;
  }
  return out;
}
