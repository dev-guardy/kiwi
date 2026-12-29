/**
 * The places a query asks for by number, as people type them: "도서관법 28조", "28조의2", "27조부터 29조", "별표 3",
 * "별지 제5호 서식", "3장", "부칙 2조", "88쪽" (search/numbered.ts), and the part of one that is meant: "28조 2항 3호". Read
 * off the words; whose places they are is found out in search/clause.ts. Pure.
 */
import { nameNorm, type PlaceKey } from '../segment/refs.ts';
import { type PartSaid, partAt } from '../segment/within.ts';
import { normName } from '../util/text.ts';
import { isWithin, NUMBERED, numberedKeys } from './numbered.ts';

export interface PlaceSaid {
  /** The keys asked for, in order (segment/segmenter.ts gives a passage its key): several where a range or a list is. */
  keys: PlaceKey[];
  /** The part of the last of them that is asked for: its paragraph, item and clause. */
  part?: PartSaid;
  /** The words before it that may name its source: from the place before it, or from the start. */
  before: string;
  /** As typed. */
  said: string;
}

/** Articles a range asks for, at the most. */
const RANGE_MOST = 10;
/** Letters that make another word of the number and 조 before them: money ("28조원"), a word that begins so ("2조치"). */
const NO_ARTICLE = '(?!\\s*원|각|치|건|직|합|금|달|명|개|씩|별)';
/**
 * "28조의2", and the ways its number is typed by whoever does not know where 조 stands in it: "28의2조", "28-2조",
 * "28조-2". A greater number after the dash is the other end of a range ("27-29조").
 */
const ARTICLE = `(?:제\\s*)?(?<!\\d)(?<n>\\d{1,4})(?:\\s*(?<join>의|-)\\s*(?<inner>\\d{1,3}))?\\s*조${NO_ARTICLE}(?:\\s*(?:의|-(?=\\s*\\d{1,2}(?!\\d|\\s*조)))\\s*(?<sub>\\d{1,3})(?!\\s*[항호번]))?`;
const APPENDIX =
  '(?<annex>별표|별지|별첨|붙임)(?:\\s*서식)?(?:\\s*제?\\s*(?<no>\\d{1,3})(?:\\s*호)?(?:\\s*(?:의|-)\\s*(?<of>\\d{1,2}))?)?(?:\\s*서식)?';
/** A form by its number alone, as they are spoken of: "3호 서식", "제15호의2 서식". It is one of those kept apart (별지). */
const FORM =
  '(?:제\\s*)?(?<!\\d)(?<form>\\d{1,3})(?:\\s*-\\s*(?<fa>\\d{1,2}))?\\s*호(?:\\s*의\\s*(?<fb>\\d{1,2}))?\\s*서식';
const DIVISION =
  '(?:제\\s*)?(?<at>\\d{1,2})\\s*(?<rank>편|장|절)(?=$|[\\s,.?!의에을를은는이과와])|제\\s*(?<atno>\\d{1,2})\\s*(?<atrank>부|관)(?=$|[\\s,.?!의에을를은는이과와])';
const ADDENDUM = '부칙';
const PLACE = new RegExp(`${ARTICLE}|${APPENDIX}|${FORM}|${DIVISION}|${ADDENDUM}|${NUMBERED}`, 'g');
/** A number that stands before an article's and shares its 조: "27, 28조", "27~29조". */
const NUMBER_BEFORE = /(?:제\s*)?(\d{1,4})\s*(,|·|및|와|과|이랑|랑|하고|부터|에서|내지|[~∼～–-])\s*$/;
const RANGES = /^(?:부터|에서|내지|[~∼～–-])$/;
/** What joins two places said one after the other. */
const JOINS_RANGE = /^\s*(?:부터|에서|내지|[~∼～–-])\s*$/;

/** What is said between two places and names nothing: the particle of the one before, and what joins it to the next. */
const JOINING =
  /^[\s,·ㆍ/&~∼～–-]*(?:(?:에서|부터|까지|내지|이랑|랑|하고|와|과|및|의|에|은|는|이|가|을|를|도|그리고|또는|혹은|이나|나|대|vs\.?|and|or|to)(?=[\s,]|$)[\s,·ㆍ/&~∼～–-]*)*/i;

const article = (n: number, sub?: string): PlaceKey => `제${n}조${sub ? `의${Number(sub)}` : ''}`;
const between = (a: number, b: number): PlaceKey[] =>
  b > a && b - a <= RANGE_MOST ? Array.from({ length: b - a - 1 }, (_, i) => article(a + 1 + i)) : [];

/** The places a query names, in the order it names them, and the words after the last. */
export function placesIn(query: string): { places: PlaceSaid[]; after: string } {
  const places: PlaceSaid[] = [];
  let end = 0;
  let lastNumber: number | undefined;
  for (const m of query.matchAll(PLACE)) {
    let from = m.index;
    let keys: PlaceKey[];
    const g = m.groups!;
    const numbered = numberedKeys(g);
    const rank = g.rank ?? g.atrank;
    const part = rank || numbered ? undefined : partAt(query.slice(m.index + m[0].length));
    const to = m.index + m[0].length + (part?.length ?? 0);
    const addendum = places.at(-1);
    if (g.n !== undefined) {
      // "28-2조" is 제28조의2, "27-29조" the three of them.
      const other = g.join === '-' && Number(g.inner) > Number(g.n) ? Number(g.inner) : undefined;
      const n = other ?? Number(g.n);
      keys = [article(n, other ? g.sub : (g.inner ?? g.sub))];
      if (other) keys.unshift(article(Number(g.n)), ...between(Number(g.n), other));
      // "부칙 2조": an article of the addendum, not of the source.
      if (addendum?.keys[0] === '부칙' && /^\s*(?:의\s*)?$/.test(query.slice(end, from))) {
        addendum.part = { article: keys[0]!, ...part?.part };
        addendum.said = query.slice(query.lastIndexOf('부칙', from), to).trim();
        end = to;
        continue;
      }
      // "27조부터 29조까지": those between are asked for as well.
      if (lastNumber !== undefined && JOINS_RANGE.test(query.slice(end, from))) keys.unshift(...between(lastNumber, n));
      // "27, 28조", "27~29조": the numbers before it that share its 조.
      let next = n;
      for (;;) {
        const b = NUMBER_BEFORE.exec(query.slice(end, from));
        if (!b) break;
        const k = Number(b[1]);
        if (RANGES.test(b[2]!)) keys.unshift(...between(k, next));
        keys.unshift(article(k));
        from = end + b.index;
        next = k;
      }
      lastNumber = n;
    } else {
      lastNumber = undefined;
      if (g.annex) keys = [`${g.annex}${g.no ? ` ${Number(g.no)}` : ''}${g.of ? `의${Number(g.of)}` : ''}`];
      else if (g.form) keys = [`별지 ${Number(g.form)}${(g.fa ?? g.fb) ? `의${Number(g.fa ?? g.fb)}` : ''}`];
      else keys = numbered ?? [rank ? `제${Number(g.at ?? g.atno)}${rank}` : '부칙'];
      // "2장 1절": the section of that chapter, not the first of every chapter.
      const wider = addendum?.keys.length === 1 ? addendum.keys[0]! : '';
      if (isWithin(wider, keys[0]!) && /^\s*$/.test(query.slice(end, from))) {
        addendum!.keys = [`${wider} ${keys[0]}`];
        addendum!.said = `${addendum!.said} ${m[0].trim()}`;
        end = to;
        continue;
      }
    }
    const before = query.slice(end, from);
    places.push({
      keys,
      ...(part ? { part: part.part } : {}),
      before: (places.length ? before.replace(JOINING, '') : before).trim(),
      said: query.slice(from, to).trim(),
    });
    end = to;
  }
  return { places, after: query.slice(end).trim() };
}

/** Words read together as the name of a source, at the most. */
const NAME_WORDS = 14;
/** What Korean sets after a name, and what joins one to the next, the longest first. */
export const PARTICLE = /(?:에서는|에서의|에서|에는|에도|이랑|하고|의|에|은|는|이|가|을|를|과|와|랑|중|도|の|的)$/;

/** A run of a text's words that may be a name: its normal forms, as typed and without the particle after it. */
export interface NameRun {
  norms: string[];
  words: string[];
  /** How many words stand between it and the place it may be the source of. */
  away: number;
}

/** The runs of words of `text` that may name a source, the longest first and then the nearest to its end. */
export function nameRuns(text: string): NameRun[] {
  const words = text
    .replace(/[「」『』｢｣“”"‘’'?!,]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(-NAME_WORDS);
  const runs: NameRun[] = [];
  for (let j = words.length; j > 0; j--)
    for (let i = 0; i < j; i++) {
      const run = words.slice(i, j);
      const last = run.at(-1)!;
      const cut = last.replace(PARTICLE, '');
      const norms = [nameNorm(run.join(' '))];
      if (cut && cut !== last) norms.push(nameNorm([...run.slice(0, -1), cut].join(' ')));
      runs.push({ norms: norms.filter((n) => n.length >= 2), words: run, away: words.length - j });
    }
  return runs.filter((r) => r.norms.length).sort((a, b) => b.norms[0]!.length - a.norms[0]!.length || a.away - b.away);
}

/** Whether a source's name holds every word of a run, in their order: "당직 예규" in "가람시 당직 및 비상근무 예규". */
export function holdsWords(name: string, words: readonly string[]): boolean {
  let at = 0;
  return words.every((w, i) => {
    const whole = normName(w);
    const forms = i === words.length - 1 ? [whole, normName(w.replace(PARTICLE, ''))] : [whole];
    // A word of one letter ("등", "및") is no name, and stands in many: it is held only between two that are.
    const found = forms
      .filter((f) => f.length >= (i > 0 && i < words.length - 1 ? 1 : 2))
      .map((f) => ({ f, k: name.indexOf(f, at) }))
      .find((x) => x.k >= 0);
    if (!found) return false;
    at = found.k + found.f.length;
    return true;
  });
}
