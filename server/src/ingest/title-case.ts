/**
 * A title set all in capitals, as covers and forms print one ("CITY COUNCIL MEETING MINUTES"), written as it is written
 * in running text. Nobody's guess: the case is read from a title the file gives itself with the same words, and else from
 * how the document's own sentences write each word. Where they do not tell of every word the title is left as it is
 * printed (an acronym is not a word). Pure.
 */
import { tonguesOf } from '../util/tongue.ts';

const letters = (s: string): number => s.match(/\p{L}/gu)?.length ?? 0;

/** So much of a title's letters in capitals, and it was set in them: "ALDER AND OTHERS v. BIRCH" has its one small word. */
const SHOUTED = 0.9;

/** Whether a title is set in capitals. One in a script that has none ("현대차 BUY(유지)") is not, whatever term stands in it. */
export function shouted(title: string): boolean {
  const capitals = title.match(/\p{Lu}/gu)?.length ?? 0;
  return capitals > 1 && capitals >= letters(title) * SHOUTED;
}

/**
 * A title set in capitals ("NIST PRIVACY FRAMEWORK: A TOOL FOR …", as a cover prints it), in the letter case of a title
 * the file gives itself with the same words ("NIST Privacy Framework: A Tool for …", its metadata): the words of the
 * one, as far as the capitals go, in the other's case.
 */
export function casedFrom(title: string, hints: readonly string[]): string {
  if (!shouted(title)) return title;
  const words = (s: string) => [...s.matchAll(/[\p{L}\p{N}]+/gu)];
  const mine = words(title).map((m) => m[0].toLowerCase());
  if (mine.length < 2) return title;
  for (const hint of hints) {
    if (!/\p{Ll}/u.test(hint) || shouted(hint)) continue;
    const theirs = words(hint);
    if (theirs.length < mine.length || !mine.every((w, i) => theirs[i]![0].toLowerCase() === w)) continue;
    const last = theirs[mine.length - 1]!;
    // The hint's own spelling up to the last of the same words, with the punctuation the title closes on.
    const tail = title.slice(title.search(/[^\p{L}\p{N}\s]*$/u));
    return `${hint.slice(0, last.index + last[0].length)}${/^[)\]’”]+$/.test(tail) ? tail : ''}`.trim();
  }
  return title;
}

/** An address or the name of a file: written small, whatever it names ("nasa.gov/reports"). */
const ADDRESS = /\S*(?:\/\/|www\.|@|\.\p{Ll}{2,})\S*/gu;

/** A word with what an apostrophe joins to it: "O’Brien", "council's", "l'accord". */
const WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)*/gu;
const inCapitals = (w: string): boolean => /\p{Lu}/u.test(w) && !/\p{Ll}/u.test(w);

/** The words an English title keeps small, but for its first. */
const SMALL = new Set(
  'a an the and but or nor for of to in on at by from with as per via into v vs et al re'.split(' '),
);

/** One word in capitals is an acronym's where it stands so among small ones; twice, and it was no slip. */
const ACRONYM_LEAST = 2;
/** A word and an acronym spelled alike ("it", "IT"): nobody can tell which the title means unless one is so much rarer. */
const RARE = 25;

/**
 * How a text writes a word of a title: small, with a capital, in letters of both cases, or in capitals, in a line that is
 * not set so and, of these, beside words that are not ("the NASA report").
 */
interface Written {
  small: number;
  capital: number;
  capitals: number;
  acronym: number;
  mixed: Map<string, number>;
}

function writtenIn(texts: Iterable<string>, wanted: ReadonlySet<string>): Map<string, Written> {
  const found = new Map<string, Written>();
  for (const text of texts)
    for (const line of text.split('\n')) {
      const words = [...line.replace(ADDRESS, ' ').matchAll(WORD)].map((m) => m[0]);
      const loud = shouted(line);
      words.forEach((w, i) => {
        const key = keyOf(w);
        if (!wanted.has(key)) return;
        const at = found.get(key) ?? {
          small: 0,
          capital: 0,
          capitals: 0,
          acronym: 0,
          mixed: new Map<string, number>(),
        };
        found.set(key, at);
        if (inCapitals(w)) {
          // A line or a clause set in capitals says nothing of how a word of it is written.
          if (loud) return;
          at.capitals++;
          const beside = [words[i - 1], words[i + 1]].filter((n): n is string => !!n && !/^\p{Lu}$/u.test(n));
          if (letters(w) > 1 && beside.length && !beside.some(inCapitals)) at.acronym++;
        } else if (!/\p{Lu}/u.test(w)) at.small++;
        else if (/^\P{L}*\p{Lu}[^\p{Lu}]*$/u.test(w)) at.capital++;
        else at.mixed.set(w, (at.mixed.get(w) ?? 0) + 1);
      });
    }
  return found;
}

/** A name or a word this long that no sentence has is no acronym: a document tells of those it is named by. */
const NAME_LEAST = 5;

/** The number of a part ("TITLE IX"). */
const ROMAN = /^[IVXLC]+$/;

const keyOf = (w: string): string => w.toLowerCase().replace(/’/g, "'");
const withCapital = (w: string): string => (/\p{Lu}/u.test(w) ? w : w.replace(/^\p{L}/u, (c) => c.toUpperCase()));

/** One word of a title in capitals as the text writes it: 'unheard' where no sentence has it, 'unclear' where they do not agree. */
function wordAs(word: string, at: Written | undefined, english: boolean): { as: string } | 'unheard' | 'unclear' {
  if (!at) return 'unheard';
  const [spelled, times] = [...at.mixed].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  const plain = at.small + at.capital;
  const acronym = at.acronym >= ACRONYM_LEAST ? at.acronym : 0;
  if (!acronym && at.capitals > plain + times) return 'unclear';
  const most = Math.max(plain, acronym, times);
  if (!most) return 'unheard';
  if (acronym && acronym < most && acronym * RARE > most) return 'unclear';
  if (most === acronym) return plain * RARE > acronym && plain > 1 ? 'unclear' : { as: word };
  if (most === times) return { as: spelled };
  const small = word.toLowerCase();
  if (english) return { as: SMALL.has(small) ? small : withCapital(small) };
  return { as: at.capital > at.small ? withCapital(small) : small };
}

/**
 * A title in capitals as the document's own text writes its words: "Alder Bridge Works v. Birch, Harbour Master, et al."
 * An English title has its words in capitals but for the small ones; one in another language has them as its sentences do
 * ("Bail de location du local", "Mietvertrag für Geschäftsräume").
 */
export function casedByText(title: string, texts: readonly string[]): string {
  if (!shouted(title)) return title;
  const asked = [...title.matchAll(WORD)].map((m) => m[0]).filter((w) => inCapitals(w) && letters(w) > 1);
  // One short word is an acronym or a command ("API"), and what is joined by underscores the name of something in a program.
  if (!asked.some((w) => letters(w) >= NAME_LEAST) || /\p{L}_\p{L}/u.test(title)) return title;
  const written = writtenIn(texts, new Set(asked.map(keyOf)));
  // An English title over a text in another script ("COST BASED OPTIMIZER" in a Korean manual) is an English one still.
  const tongues = tonguesOf(texts.join('\n'));
  const english = tongues.includes('en') || (!tongues.length && !/[^\P{L}\p{Script=Latin}]/u.test(title));
  let heard = 0;
  let unheard = 0;
  let unclear = false;
  let first = true;
  const cased = title.replace(WORD, (w, at: number) => {
    // The first word, and one after a colon, a dash or an opening quote, begins the title or a part of it.
    const opens = first || /(?:[:–—]\P{L}*|(?:^|\s)[“"‘]+)$/u.test(title.slice(0, at));
    first = false;
    if (!inCapitals(w)) return w;
    // A letter by itself is an initial or a number, but for the article.
    if (letters(w) < 2) return w === 'A' && english && !opens && !/^\./.test(title.slice(at + 1)) ? 'a' : w;
    const read = wordAs(w, written.get(keyOf(w)), english);
    if (read === 'unheard' && english && letters(w) >= NAME_LEAST && !/\p{N}/u.test(w)) {
      unheard++;
      return withCapital(w.toLowerCase());
    }
    if (read === 'unheard' && ROMAN.test(w)) return w;
    if (typeof read === 'string') {
      unclear = true;
      return w;
    }
    heard++;
    return opens ? withCapital(read.as) : read.as;
  });
  return unclear || unheard > heard ? title : cased;
}
