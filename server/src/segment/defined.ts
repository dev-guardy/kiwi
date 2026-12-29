/**
 * The terms a passage says the meaning of, and where it does.
 *
 * "상관이 뭐야?" is answered by one item of one article ("2. “상관”이란 …사람을 말한다"), and every other passage of the act
 * writes the word more often than that article, which defines thirty. Of 200 terms defined by the rules of a wiki, that
 * article was not among what a search for the term showed for 70. What a definition looks like is a matter of form:
 * the term, in quotes mostly, and "이란", "means"; a line "term: what it is" under a heading that says that terms are
 * defined there; a table of terms. Read when a passage is indexed. Pure.
 */
import { normName } from '../util/text.ts';
import { opensItem } from './grammar.ts';

/** A term and the words that define it, whole lines of the passage. */
export interface Defined {
  term: string;
  text: string;
}

const OPEN = '[“"„‟「『‘\'｢《<〈]';
const CLOSE = '[”"‟“」』’\'｣》>〉]';
/** What an item begins with: "3.", "3의2.", "가.", "(a)", "①", "-". */
const MARK = '(?:(?:\\d{1,3}(?:의\\s?\\d{1,2})?|[가-하]|[a-zA-Z])[.)]|\\([0-9a-zA-Z가-하]{1,3}\\)|[①-⑳]|[-•∙◦○●▪·*])?';
const NOTE = '(?:\\s*[(（][^()（）]{1,80}[)）])?';
/** "“상관”이란", "“비상근무”라 함은", "“교대근무자”는 … 말한다". */
const QUOTED = new RegExp(
  `${OPEN}([^“”"「」『』‘’\\n]{1,60}?)${CLOSE}${NOTE}\\s*(?:(?:이)?란(?=[\\s,(（「『“"‘'])|(?:이)?라\\s*(?:함은|하면|는\\s*것은)|(?:은|는)(?=\\s[^\\n]{4,}(?:말한다|뜻한다|의미한다|말함|한다)))`,
  'g',
);
/** The same at the head of a line, without quotes: "성능 기반 항행이라 함은", "수익은 …을 말한다". */
const BARE = new RegExp(
  `^\\s*(?:제\\s*\\d+\\s*조[^)]{0,80}\\)\\s*)?${MARK}\\s*([\\p{L}\\p{N}][^\\n.,:;“”"]{1,40}?${NOTE})(?:(?:이)?란(?:\\s*용어[는은])?\\s(?=[^\\n]{8,})|(?:이)?라\\s*함은\\s|(?:은|는)\\s(?=[^\\n]{8,}(?:말한다|뜻한다|의미한다|말함)[.\\s]*$))`,
  'u',
);
/** "“Operator” means", "The term “operator” is defined as", "Operator means" at the head of a line. */
const ENGLISH_QUOTED =
  /[“"]([^“”"\n]{2,80})[”"](?:\s*\([^()\n]{1,40}\))?,?\s+(?:shall\s+)?(?:means?|refers?\s+to|is\s+defined\s+as)\b/g;
const ENGLISH_BARE =
  /^\s*(?:\([a-z0-9]{1,4}\)\s*|\d{1,3}[.)]\s*|[-•*]\s*)?([A-Z][\w’'/ ()-]{1,60}?)\s+(?:means|is\s+defined\s+as)\s/;
/** "항공로: …", "- Datum(reference datum): …", under a heading that says terms are defined there. */
const LISTED = new RegExp(`^\\s*${MARK}\\s*([\\p{L}\\p{N}][^\\n:：]{0,60}?)\\s*[:：]\\s*(?=\\S.{5,})`, 'u');
const OF_TERMS = /용어|정의|약어|약자|glossary|definitions?\b|terminology|abbreviations?|acronyms?/i;
/** The columns of a table of terms. */
const TERM_COLUMN = /^(?:용어|약어|약자|약칭|영문약어|단어|terms?|abbreviations?|acronyms?|words?)$/i;
const SENSE_COLUMN =
  /^(?:정의|뜻|의미|설명|내용|풀이|해설|원어|원문|full\s?name|definitions?|meanings?|descriptions?|explanations?)$/i;
/** Not a term but what stands for one ("이 훈령", "다음 각 호"), or a clause ("…할 때는"). */
const NO_TERM = /^(?:이|그|저|위|다음|다른|각|제\s*\d+)\s|^경우$|(?:\s때|으로|에서|에게)$/;
/** "“시스템” 또는 “체계”란": the one before is defined as well. */
const BESIDE = new RegExp(`${OPEN}([^“”"「」『』‘’\\n]{1,60})${CLOSE}${NOTE}\\s*(?:또는|이나|나|및|,|or)\\s*$`);
/** Words a term is made of, at the most; and one that is not in quotes. */
const WORDS_MOST = 8;
const BARE_WORDS_MOST = 4;
const DEFINED_MOST = 200;

const cells = (line: string): string[] =>
  line
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());

/**
 * The item a line opens, to the end of what is set under it: lines up to the next that begins as it does. A line that
 * opens no item stands alone.
 */
function itemFrom(lines: readonly string[], at: number): string {
  const kind = (line: string): string | undefined =>
    /^\s*[①-⑳]/.test(line)
      ? '①'
      : /^\s*\d{1,3}(?:의\s?\d{1,2})?[.)]/.test(line)
        ? '1'
        : /^\s*[가-하][.)]/.test(line)
          ? '가'
          : /^\s*제\s*\d+\s*조/.test(line)
            ? '조'
            : undefined;
  const rank = ['조', '①', '1', '가'];
  const own = kind(lines[at]!);
  if (!own) return lines[at]!.trim();
  let to = at + 1;
  while (to < lines.length) {
    const next = kind(lines[to]!);
    if (next ? rank.indexOf(next) <= rank.indexOf(own) : lines[to]!.startsWith('|')) break;
    // Words of the paragraph after a list of items are not of the last item.
    if (!next && !opensItem(lines[to]!) && to > at + 1 && kind(lines[to - 1]!)) break;
    to++;
  }
  return lines.slice(at, to).join('\n').trim();
}

/** "산란 측정기" is no "산" that is told the meaning of: 란 follows a vowel, and 이란 anything; so do 는 and 은. */
function insideWord(m: RegExpExecArray): boolean {
  const said = m[0].slice(m[0].indexOf(m[1]!) + m[1]!.length);
  const last = /([가-힣])$/.exec(m[1]!)?.[1];
  if (!last) return false;
  const closed = (last.charCodeAt(0) - 0xac00) % 28 !== 0;
  return closed ? /^(?:란|는)/.test(said) : /^은/.test(said);
}

/** The terms a passage under `heading` defines, in its order; the first place where one is. */
export function definitionsIn(heading: string, text: string): Defined[] {
  const lines = text.split('\n');
  const out = new Map<string, Defined>();
  const add = (said: string, at: number, defines?: string) => {
    const term = said.replace(/[*_]/g, '').replace(/\s+/g, ' ').trim();
    const key = normName(term);
    if (key.length < 2 || term.split(' ').length > WORDS_MOST || NO_TERM.test(term) || out.has(key)) return;
    if (out.size < DEFINED_MOST) out.set(key, { term, text: defines ?? itemFrom(lines, at) });
  };
  const ofTerms = OF_TERMS.test(heading);
  let columns: { term: number; sense: number; head: string } | undefined;
  lines.forEach((line, at) => {
    if (line.startsWith('|')) {
      const row = cells(line);
      const [term, sense] = [row.findIndex((c) => TERM_COLUMN.test(c)), row.findIndex((c) => SENSE_COLUMN.test(c))];
      if (term >= 0 && sense >= 0) columns = { term, sense, head: line };
      else if (columns && row[columns.term] && row[columns.sense])
        add(row[columns.term]!, at, `${columns.head}\n${line}`);
      return;
    }
    columns = undefined;
    for (const quoted of [QUOTED, ENGLISH_QUOTED])
      for (const m of line.matchAll(quoted)) {
        add(m[1]!, at);
        const beside = BESIDE.exec(line.slice(0, m.index));
        if (beside) add(beside[1]!, at);
      }
    const bare = BARE.exec(line);
    if (bare && bare[1]!.split(/\s+/).length <= BARE_WORDS_MOST && !insideWord(bare)) add(bare[1]!, at);
    else {
      const listed = ENGLISH_BARE.exec(line) ?? (ofTerms ? LISTED.exec(line) : null);
      if (listed) add(listed[1]!, at);
    }
  });
  return [...out.values()];
}

/** The words by which a passage defines one of `keys` (a query in normal form, search/meaning.ts), the longest of them it does. */
export function definitionOf(
  heading: string,
  text: string,
  keys: ReadonlySet<string>,
): { key: string; text: string } | undefined {
  return definitionsIn(heading, text)
    .flatMap((d) =>
      termKeys(d.term)
        .filter((k) => keys.has(k))
        .map((key) => ({ key, text: d.text })),
    )
    .sort((a, b) => b.key.length - a.key.length)[0];
}

/** What a term goes by in a search, in normal form: as it is written, without its note, and by the note where that is a name ("결심고도(DH)"). */
export function termKeys(term: string): string[] {
  const m = /^(.*?)\s*[(（]([^()（）]+)[)）]\s*$/.exec(term);
  const names = m ? [term, m[1]!, ...m[2]!.split(/[,;:/]/)] : [term];
  return [...new Set(names.map(normName))].filter((k) => k.length >= 2 && !/^\d+$/.test(k));
}
