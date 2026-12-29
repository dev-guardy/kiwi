/**
 * The articles of a law, a statute or a set of house rules that is not in Korean: "第八条", "第三十七條之一", "Artículo 9.",
 * "Artikel 6", "§ 12 Leihfrist", "Art. 5º", "Статья 4.". A Korean rule is read by a grammar of its own (grammar.ts), by
 * which its articles are known wherever they are cited; here each article opens a passage that goes by its number and
 * name, under the chapter it stands in, as a clause of an agreement does (clauses.ts). Cut by length alone, a Japanese law
 * of 185 articles was 79 passages called "Part 1" to "Part 79", and who asked for its Article 27 was shown none.
 *
 * What a language calls an article is a word; that a text is such a rule its numbers say: they go up by one from line to
 * line, and each has words under it. A list of the same articles before them (contents) has none, and a text that quotes
 * the articles of another has them in no order. Pure.
 */
import { estimateTokens } from '../util/text.ts';
import { HAN, hanNumber } from './han.ts';
import type { CutLine } from './turns.ts';

/** What an article is called, by the languages that share the word. "§" is one in German, Swedish, Czech and others. */
const WORDS: ReadonlyArray<string> = [
  'Art[íi]culo|ART[ÍI]CULO|Artigo|ARTIGO|Articolo|ARTICOLO|Articolul|Articol|Article|ARTICLE|Artikkel|Artikel|ARTIKEL|Artykuł|ARTYKUŁ|Artikla|Art\\.|ART\\.|Arts?\\s(?=\\d)',
  'Статья|СТАТЬЯ|Стаття|СТАТТЯ|Член|Члан',
  'Člen|Článek|Článok|Članak|Čl\\.',
  'Άρθρο|ΆΡΘΡΟ|ΑΡΘΡΟ',
  'Madde|MADDE|Pasal|PASAL|Điều|ĐIỀU',
  '§',
];
const FIRST_SAID =
  'premier|Premier|PREMIER|1er|1ER|primero|PRIMERO|primeiro|PRIMEIRO|[úÚ]nico|[ÚU]NICO|unique|Unique|unico|UNICO';
const SUB =
  '(?:\\s?(?:bis|ter|quater|quinquies|sexies|septies|octies)\\b|\\s?-\\s?[A-Z](?![\\p{L}\\d])|[a-zA-Z](?![\\p{L}\\d]))';
/**
 * A number and what may follow it where it heads an article: a dot, a name in capitals or brackets, a dash, nothing. A
 * line that goes on in small letters is a sentence wrapped at a reference ("Article 5 of the Regulation").
 */
const western = (words: string) =>
  new RegExp(
    `^(?:${words})\\s*(?<no>\\d{1,4}|${FIRST_SAID})(?!\\.\\d)(?<sub>${SUB})?\\s*(?:[.:)º°ª]|\\.º|\\.°)*(?=\\s*$|\\s*[-–—]\\s*\\S|\\s*[(\\[]\\s*[\\p{Lu}\\d]|\\s+[\\p{Lu}\\p{Lt}¿¡“”„"«'‘\\d]|\\s+(?:La|Le|Les|El|Os?|Il|Die|Der|Das)\\s)`,
    'u',
  );
const EAST = new RegExp(
  `^第\\s*(?<no>[${HAN}]+)\\s*[条條](?:\\s*[の之]\\s*(?<sub>[${HAN}]+))?(?!\\s*(?:第|の|に|及び|又は|若しくは|から|まで|[、，,和或至或及与與]|规定|規定))`,
  'u',
);
const GRAMMARS: readonly RegExp[] = [EAST, ...WORDS.map(western)];

/** What the parts that hold articles are called. "Erster Teil", "2. Abschnitt" and "第三章" have the number before the word. */
const DIVISION_WORDS =
  'Libro|Livre|Livro|Buch|Boek|Książka|Księga|Книга|Parte|Partie|Part|Teil|Deel|Część|Часть|T[íi]tulo|Titre|Titel|Titolo|Tytuł|Title|Раздел|Розділ|Cap[íi]tulo|Chapitre|Chapter|Kapitel|Capitolo|Capo|Hoofdstuk|Rozdział|Глава|Bölüm|Chương|Bab|Secci[óo]n|Section|Se[cç]ção|Seção|Sezione|Abschnitt|Unterabschnitt|Sous-section|Subsecci[óo]n|Afdeling|Paragraaf|Oddział|Підрозділ|Kısım|Mục';
const NUMBER_SAID = '(?:[IVXLCDM]+(?:er|ER)?|\\d{1,3}[a-z]?)(?![\\p{L}\\d])';
const ORDINAL_DE = 'Erste|Zweite|Dritte|Vierte|Fünfte|Sechste|Siebte|Siebente|Achte|Neunte|Zehnte|Elfte|Zwölfte';
const DIVISION = new RegExp(
  `^(?:(?<word>${DIVISION_WORDS})\\s+(?:${NUMBER_SAID}|\\p{L}{4,12}(?=\\s*(?:[.:–—-]|$)))|(?:\\d{1,2}\\.|(?:${ORDINAL_DE})[rs]?)\\s+(?<after>${DIVISION_WORDS})(?![\\p{L}]))`,
  'iu',
);
const DIVISION_EAST = new RegExp(
  `^第\\s*[${HAN}]+\\s*(?<word>[編编篇部章節节款目])(?:\\s*[の之]\\s*[${HAN}]+)?(?=\\s|$|[（(])`,
  'u',
);
/** What follows the last article: supplementary provisions, tables, forms. */
const TAIL =
  /^(?:附\s*[則则](?=\s|$|[（(])|附[件表录錄]\s*[一二三四五六七八九十\d]*(?=\s|$|[:：（(])|別\s*[表紙記]\s*(?:第?\s*[一二三四五六七八九十\d]+)?(?=\s|$|[（(])|Disposici[oó]n(?:es)?\s+(?:adicional|transitoria|derogatoria|final)(?:es|s)?(?=[\s.:]|$)|(?:Annexe?|Anexo|Allegato|Anlage|Bijlage|Bilaga|Liite|Załącznik|Приложение|Додаток|Příloga|Phụ lục|Lampiran)(?:\s+(?:[IVXLC]+|\d{1,3}|[A-Z]|№\s?\d+|nr\.?\s?\d+))?(?=[\s.:–—-]|$))/iu;

/** "Disposición adicional segunda de la Ley 14/1986": of another law, in a line wrapped at it. */
const TAIL_OF = /^Disposici[oó]n(?:es)?\s+\p{L}+\s+\p{L}+\s+(?:de\s|del\s|y\s)/iu;

/** One that goes on with what it says on the same line: its number and name, and the rest. */
const TAIL_SAYS = /^(Disposici[oó]n\s[^.]{5,40}\.\s+[^.]{2,140}\.)\s+(\S.*)$/su;

/** Whether a line heads what follows the last article. */
const headsTail = (t: string): boolean =>
  t.length <= HEADING_MOST && !/^\p{Ll}|[。；;,]$/u.test(t) && TAIL.test(t) && !TAIL_OF.test(t);

/** Articles such a rule has at the least, and the share of steps between them that go up by one. */
const LEAST = 4;
const IN_ORDER = 0.6;
/** Fewer than one in so many of a run are quoted in its supplements. */
const QUOTED_SHARE = 10;
/** Leader dots, close together or apart: "Plazos. . . . . . . 12". */
const LEADERS = /(?:\s?[.·․‥…]){4,}/g;
/** Contents name this share of the articles that come after them, which say this many times more. */
const NAMED_AGAIN = 0.8;
const MORE_SAID = 2.5;
/** Of one article no more than this is counted, in tokens: the last of a run has all that follows it. */
const SAYS_MOST = 400;
/** What an article says, in tokens, taken over all: names one under another are contents. */
const SAYS = 14;
/** A line that is a heading and no sentence, in letters. */
const HEADING_MOST = 160;
/** An article without a name goes by how it begins, up to this many letters. */
const BEGINS = 60;
const BEGINS_EAST = 26;

interface Head {
  at: number;
  n: number;
  sub: number;
}

const FIRST = new RegExp(`^(?:${FIRST_SAID})$`);
function headAt(l: CutLine, at: number, grammar: RegExp): Head | undefined {
  if (l.table || l.figure) return undefined;
  const g = grammar.exec(l.text.trim())?.groups;
  if (!g) return undefined;
  const n = FIRST.test(g.no!) ? 1 : grammar === EAST ? hanNumber(g.no!) : Number(g.no);
  const sub = !g.sub ? 0 : grammar === EAST ? hanNumber(g.sub) : (g.sub.trim().toLowerCase().codePointAt(0) ?? 0) - 95;
  return n > 0 ? { at, n, sub } : undefined;
}

/** The longest run of values that rise, by their places: headings are in order, and a reference that opens a line is not. */
export function risingRun(values: readonly number[]): number[] {
  const best = new Array<number>(values.length).fill(1);
  const prev = new Array<number>(values.length).fill(-1);
  let tail = -1;
  for (let a = 0; a < values.length; a++) {
    for (let b = 0; b < a; b++) {
      // The tightest predecessor on ties, so that the run stays consecutive.
      if (
        values[b]! < values[a]! &&
        (best[b]! + 1 > best[a]! || (best[b]! + 1 === best[a]! && prev[a] !== -1 && values[b]! > values[prev[a]!]!))
      ) {
        best[a] = best[b]! + 1;
        prev[a] = b;
      }
    }
    if (tail === -1 || best[a]! > best[tail]!) tail = a;
  }
  const run: number[] = [];
  for (let k = tail; k !== -1; k = prev[k]!) run.unshift(k);
  return run;
}

/** The heads of each count from the first article on: the body's, and those of every supplement after it. */
function counts(heads: Head[]): Head[][] {
  const out: Head[][] = [];
  for (const h of heads) {
    const run = out.at(-1);
    if (!run || (h.n === 1 && !h.sub && run.some((x) => x.n > 1))) out.push([h]);
    else run.push(h);
  }
  return out.map((run) => risingRun(run.map((h) => h.n * 1000 + h.sub)).map((k) => run[k]!));
}

const inOrder = (run: Head[]): boolean =>
  run.slice(1).filter((h, k) => h.n === run[k]!.n || h.n === run[k]!.n + 1).length >= (run.length - 1) * IN_ORDER;

/**
 * The run without the few articles after what follows its last one: a supplement by which a law changes others quotes
 * theirs ("«Artículo 105 bis. …»" under "Disposición final quinta").
 */
function withoutQuoted(run: Head[], lines: readonly CutLine[]): Head[] {
  const end = run.findIndex(
    (h, k) => k > 0 && lines.slice(run[k - 1]!.at + 1, h.at).some((l) => headsTail(l.text.trim())),
  );
  return end > 0 && (run.length - end) * QUOTED_SHARE <= run.length ? run.slice(0, end) : run;
}

const ENDS = /[.。!?;；:：]$/;
const grammarOf = (t: string) => GRAMMARS.find((g) => g.test(t));
/** The word a line that heads a part calls it by. A sentence that opens with such a word heads none ("Part 2 applies to boats."). */
const kindOf = (t: string, east: boolean): string | undefined => {
  const m = (east ? DIVISION_EAST : DIVISION).exec(t);
  // Nor does one wrapped at a reference: "Sección 3 del Capítulo IV del citado reglamento."
  if (
    !m ||
    (east ? /[。；]$/ : /[;,]$|\.\s+\p{Lu}.*\.$/u).test(t) ||
    /^(?:\.?[ªº°])?\s+\p{Ll}/u.test(t.slice(m[0].length))
  )
    return undefined;
  return (m.groups!.word ?? m.groups!.after)!.toLowerCase();
};
/** Whether a part is the first of its kind by its number: "第一章", "TÍTULO I", "Erster Teil", "Capítulo preliminar". */
const isFirst = (number: string): boolean => {
  const said = new RegExp(`[${HAN}]+`).exec(number);
  if (/^第/.test(number)) return hanNumber(said![0]) === 1;
  return (
    /(?:^|\s)(?:1|I)(?:er|\.)?$|^1\.\s/i.test(number) ||
    (!/\d|(?<!\p{L})[IVXLC]+$/u.test(number) &&
      !/^(?:Zweite|Dritte|Vierte|Fünfte|Sechste|Sieb|Achte|Neunte|Zehnte)/i.test(number))
  );
};
const clean = (t: string) => t.replace(/\s+/g, ' ').trim();

/** What an article is called: its number and name, or the number and how it begins. */
export function articleName(text: string): string {
  const t = clean(text);
  const grammar = grammarOf(t);
  const number = grammar?.exec(t)?.[0] ?? '';
  const rest = t.slice(number.length).trim();
  if (grammar === EAST) {
    const named = /^(?:[（(][^（）()]{1,40}[)）]|【[^】]{1,40}】)/.exec(rest)?.[0];
    if (named) return `${number}${named}`;
    if (!rest || (rest.length <= BEGINS_EAST && !/[。、，]/.test(rest))) return clean(`${number} ${rest}`);
    return `${number} ${rest.slice(0, BEGINS_EAST).trimEnd()}…`;
  }
  if (t.length <= HEADING_MOST && !/[.!?]\s+\S/.test(rest)) return t.replace(/[.:]$/, '');
  const named = /^[-–—\s]*(?:[([][^()[\]]{2,90}[)\]]|[^.:;?!]{2,110}(?=[.:]\s))/u.exec(rest)?.[0];
  return clean(`${number} ${named ?? `${rest.slice(0, BEGINS).trimEnd()}…`}`);
}

/**
 * The lines with each article marked as what opens a part, and the chapters over them as headings; undefined for a text
 * that is no such rule, and for one whose file marks its articles as headings itself.
 */
export function byArticles(lines: CutLine[]): CutLine[] | undefined {
  const before: number[] = [0];
  for (const l of lines) before.push(before.at(-1)! + estimateTokens(l.text.replace(LEADERS, '')));
  let found: { runs: Head[][]; listed: ReadonlySet<number>; east: boolean; size: number } | undefined;
  for (const grammar of GRAMMARS) {
    const heads = lines.flatMap((l, i) => headAt(l, i, grammar) ?? []);
    if (heads.length < LEAST) continue;
    // How much stands under each, with its own line, up to the next.
    const sizes = new Map(
      heads.map((h, k) => [h, Math.min(SAYS_MOST, before[heads[k + 1]?.at ?? lines.length]! - before[h.at]!)]),
    );
    const mean = (run: Head[]) => run.reduce((n, h) => n + sizes.get(h)!, 0) / run.length;
    const rising = counts(heads)
      .map((run) => withoutQuoted(run, lines))
      .filter((run) => inOrder(run));
    // The contents name the articles the run after them has, and say next to nothing beside.
    const contents = (run: Head[], k: number) => {
      const own = new Set(rising[k + 1]?.map((h) => `${h.n}.${h.sub}`));
      return (
        run.filter((h) => own.has(`${h.n}.${h.sub}`)).length >= run.length * NAMED_AGAIN &&
        mean(rising[k + 1]!) >= mean(run) * MORE_SAID
      );
    };
    const runs = rising.filter(
      (run, k) =>
        mean(run) >= SAYS * 2 && run.filter((h) => sizes.get(h)! >= SAYS).length * 2 >= run.length && !contents(run, k),
    );
    const size = Math.max(0, ...runs.map((r) => r.length));
    if (size < LEAST || (found && found.size >= size)) continue;
    // A file that marks its articles as headings has said what they are.
    const marked = runs.flat().filter((h) => lines[h.at]!.heading).length;
    if (marked * 2 >= runs.flat().length) continue;
    // What else opens as an article does: the contents, a reference a line was wrapped at.
    const own = new Set(runs.flat());
    const listed = new Set(heads.filter((h) => !own.has(h)).map((h) => h.at));
    found = { runs, listed, east: grammar === EAST, size };
  }
  if (!found) return undefined;
  const { runs, listed, east } = found;
  const articles = new Set(runs.flat().map((h) => h.at));
  const first = Math.min(...articles);
  const last = Math.max(...articles);

  const text = (i: number) => lines[i]?.text.trim() ?? '';
  const short = (i: number) => {
    const l = lines[i];
    return !!l && !l.table && !l.figure && text(i).length <= HEADING_MOST;
  };
  const kinds = lines.map((_, i) => (short(i) && !articles.has(i) ? kindOf(text(i), east) : undefined));
  /** The caption over a Japanese article: "（目的）" on a line of its own. */
  const caption = (i: number) => (/^[（(][^（）()]{1,60}[)）]$/.test(text(i)) ? text(i) : undefined);
  /** The name printed on the line under a number that stands alone on its own. */
  const nameUnder = (i: number, number: RegExp): string | undefined => {
    if (
      text(i)
        .replace(number, '')
        .replace(/[\s.:–—-]/g, '')
    )
      return undefined;
    const t = text(i + 1);
    if (!t || !short(i + 1) || articles.has(i + 1) || kinds[i + 1] || lines[i + 1]!.nested !== undefined)
      return undefined;
    return ENDS.test(t) || !/^[\p{Lu}\p{Lo}“"„«¿]/u.test(t) || caption(i + 1) ? undefined : t;
  };
  const divided = east ? DIVISION_EAST : DIVISION;

  // Over the first article stand the parts it is the first of. What is over those is their contents, or a title.
  const parts = new Set<number>();
  for (let i = first - 1; i >= 0; i--) {
    if (!text(i) || caption(i) || (kinds[i - 1] && nameUnder(i - 1, divided))) continue;
    const kind = kinds[i];
    if (!kind || [...parts].some((k) => kinds[k] === kind)) break;
    if (runs[0]![0]!.n === 1 && !isFirst(divided.exec(text(i))![0])) break;
    parts.add(i);
  }
  // Further on, one has articles before the next of its kind.
  let [article, next] = [Number.POSITIVE_INFINITY, new Map<string, number>()];
  for (let i = lines.length - 1; i > first; i--) {
    if (articles.has(i)) article = i;
    const kind = kinds[i];
    if (!kind) continue;
    if (article < (next.get(kind) ?? Number.POSITIVE_INFINITY) && article < Number.POSITIVE_INFINITY) parts.add(i);
    next.set(kind, i);
  }
  // The kind that comes first holds the ones that come after it: a book its chapters, a chapter its sections.
  const order = [...new Set([...parts].sort((a, b) => a - b).map((i) => kinds[i]!))];
  const above = Math.max(0, ...lines.slice(0, first).map((l, i) => (parts.has(i) ? 0 : (l.heading ?? 0))));

  const out: CutLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const under = caption(i);
    if (east && under && articles.has(i + 1)) {
      // It is of the article under it, and no end of the one before.
      const own = lines[++i]!;
      const called = `${EAST.exec(own.text.trim())![0].trim()}${under}`;
      out.push({
        ...own,
        page: l.page ?? own.page,
        text: `${under} ${own.text.trim()}`,
        apart: true,
        clause: true,
        called,
      });
    } else if (articles.has(i)) {
      const name = east ? undefined : nameUnder(i, grammarOf(text(i))!);
      if (name) i++;
      const joined = name ? { text: `${l.text.trim()} ${name}`, full: lines[i]!.full } : {};
      out.push({ ...l, heading: undefined, ...joined, apart: true, clause: true });
    } else if (parts.has(i)) {
      const name = nameUnder(i, divided);
      if (name) i++;
      out.push({
        ...l,
        ...(name ? { text: `${l.text.trim()} ${name}` } : {}),
        heading: above + 1 + order.indexOf(kinds[i - (name ? 1 : 0)]!),
      });
    } else if (i > first && !l.heading && short(i) && headsTail(text(i)) && (i > last || /^附/.test(text(i))))
      // A name that ends with a full stop goes on in no next line, however far to the right it reaches.
      out.push({ ...l, heading: above + 1, ...(ENDS.test(text(i)) ? { full: false } : {}) });
    else if (i > last && !l.table && !TAIL_OF.test(text(i)) && TAIL_SAYS.test(text(i))) {
      const [, name, rest] = TAIL_SAYS.exec(text(i))!;
      out.push({ ...l, text: name!, heading: above + 1, full: false }, { ...l, text: rest! });
    }
    // What is numbered within an article heads nothing, nor does what the contents list.
    else out.push((i > first && i <= last) || listed.has(i) || kinds[i] ? { ...l, plain: true } : l);
  }
  return out;
}
