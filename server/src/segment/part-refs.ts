/**
 * What a passage refers to by the numbers English gives the parts of a document: "Section 5.6.4", "§ 164.502(a)(1)",
 * "Articles 15 to 22", "Appendix B", "Section 4.2 of RFC 9110", "Article 6(1) of Regulation (EU) 2016/679".
 *
 * The articles of a Korean rule are read by refs.ts, where a number is the key of a passage. Here a part goes by the
 * heading it stands under, and a heading may print its number in several ways ("5.6.4. Quoted strings", "Section 5.6.4",
 * "§ 5.6.4"): a place is named as search/numbered.ts names it, and which passage has it is told by the headings of the
 * source (`partAmong`).
 *
 * Whose part it is, the words around the number say:
 *
 *   - of another source, by the number standards and laws go by ("RFC 9110", "ISO/IEC 27001", "Regulation (EU) 2016/679")
 *     or by a name in capitals ("the Data Protection Act 2018"), after it with "of" or just before it;
 *   - of the source itself, where nothing is said or "this" is ("Section 9 of this Agreement");
 *   - of something that cannot be told ("section 12 of the Act"): then nothing is read.
 *
 * A part of the source itself counts only where the source has a heading of that number, so a sentence that merely
 * looks like a reference comes to nothing. Pure.
 */
import { headingsOf } from '../search/numbered.ts';
import { easternParts } from './eastern-refs.ts';
import { nameNorm, namesOfTitle, type PlaceKey } from './refs.ts';

export interface PartRef {
  /** "Section 5.6.4", "Article 17", "Appendix B" (search/numbered.ts). */
  place: PlaceKey;
  /** The part it stands in, where it says so: "Schedule 1" of "Clause 4 of Schedule 1". */
  inside?: PlaceKey;
  /** What it names under that: "(a)(1)". */
  under?: string;
  said: string;
  /** Another source: its name in normal form, and as printed. None for the passage's own. */
  of?: SourceName;
}

const RANK =
  '[Aa]rticles?|ARTICLES?|[Aa]rts?\\.|[Ss]ections?|SECTIONS?|[Ss]ecs?\\.|§{1,2}|[Cc]lauses?|CLAUSE|[Aa]ppendix|[Aa]ppendices|APPENDIX|[Aa]nnex(?:es)?|ANNEX|[Ss]chedules?|SCHEDULE|[Ee]xhibits?|EXHIBIT|[Aa]ttachments?|[Cc]hapters?|CHAPTER|[Ss]ubparts?|[Pp]arts?|PART' +
  // The same in other languages of Europe.
  '|[Aa]rt[íi]culos?|[Aa]rtigos?|[Aa]rticol[oi]|[Aa]rtikeln?|[Сс]тать(?:я|и|е|ю|ей)|[Сс]татей|[Cc]ap[íi]tulos?|[Cc]hapitres?|[Kk]apiteln?|[Гг]лав(?:а|ы|е|ой)|[Ss]ecci[óo]n|[Aa]bschnitte?s?';
/** "5.6.4", "164.502", "12A", "II", "B", "A.1". A hyphen joins the parts of one number ("4-1"); a dash makes a range. */
const DIGITS = '\\d{1,4}(?:[.-]\\d{1,4}){0,4}(?:\\s?(?:bis|ter|quater)(?=[\\s,.;)]|$)|[A-Za-z]?(?![A-Za-z0-9]))';
const LETTERS = '(?:[IVXLC]{1,7}|[A-Z](?:[.-]?\\d{1,2}(?:\\.\\d{1,2})*)?)(?![A-Za-z0-9])';
const UNDER = '(?:\\s?\\([A-Za-z0-9]{1,5}\\))*';
const FIRST = new RegExp(
  `(?<![A-Za-z])(?<rank>${RANK})\\s*(?<no>(?<=[\\s§])(?:${DIGITS}|${LETTERS}))(?<under>${UNDER})`,
  'g',
);
/** The next of several: ", 3.2", " and 4", " to 22(1)". */
const NEXT = new RegExp(
  `^(?<by>\\s*(?:,\\s*(?:and|or)|,|and(?:/or)?|or|&|to|through|[–—]|y|e|et|ou|o|und|oder|sowie|bis|al?|à|au)\\s*)(?:§{1,2}\\s*)?(?<no>${DIGITS}|(?<=\\s)${LETTERS})(?<under>${UNDER})`,
);
const RANGES = /to|through|[–—]|^\s*(?:bis|al?|à|au)\s*$/;
/** What makes the next number an amount of something: "Sections 3 and 4 days". */
const COUNTS =
  /^\s*(?:days?|weeks?|months?|years?|hours?|minutes?|per\s?cent|%|percent|people|persons|times|copies)\b/i;
/** Parts a range names, at the most: a wider one names a region of the source. */
const RANGE_MOST = 20;

/** The numbers standards, recommendations and laws of record go by. */
const SERIES =
  '(?:RFC|BCP|ISO(?:/IEC)?(?:/IEEE)?|IEC|IEEE|ETSI|ITU-T|FIPS(?:\\s+PUB)?|(?:NIST\\s+)?SP|NIST\\s?IR|ANSI|ASTM|DIN|EN|BS|PEP|JEP|JIS|KS)\\s?-?\\s?(?:[A-Z]{1,3}\\s?)?\\d[\\d.:-]*[A-Z]?(?:-\\d+)?(?![a-z])';
const ACT_NO =
  '(?:Regulation|Directive|Decision)\\s+(?:\\((?:EU|EC|EEC|Euratom|EU,\\s*Euratom)\\)\\s+)?(?:No\\.?\\s+)?\\d{2,4}/\\d{2,4}(?:/(?:EC|EU|EEC|JHA))?';
/** Words a name in capitals ends in. */
const NAMED =
  'Act|Code|Regulations?|Directive|Law|Rules?|Policy|Agreement|Standards?|Guidelines?|Handbook|Manual|Constitution|Convention|Treaty|Charter|Statute';
const NAME = `(?:[A-Z][\\w&’'-]*(?:\\.[A-Z]\\.?)*\\s+(?:(?:of|and|on|for|the|to)\\s+)*){1,7}(?:${NAMED})(?:\\s+(?:of\\s+)?\\d{4})?(?![\\w-])`;
/** A short name of capitals ("GDPR"): a source's only where the text gives it to one, or the wiki holds one of that name. */
const ACRONYM = '[A-Z]{3,8}(?![A-Za-z0-9])';
const OTHER = `${ACT_NO}|${SERIES}|${NAME}|${ACRONYM}`;
/** After the numbers: whose they are. */
const OF = /^\s*,?\s*(?:of|to|in|under)\s+/;
const OF_OTHER = new RegExp(`^(?:the\\s+|that\\s+|said\\s+)?["“\\[(]?(?<name>${OTHER})`);
const OF_PART = new RegExp(`^(?:the\\s+)?(?<rank>${RANK})\\s*(?<no>(?<=[\\s§])(?:${DIGITS}|${LETTERS}))`);
/** "of this Agreement", "of our policy": its own. "of the Act", "of that Regulation", "of title 5": another's that is not named here. */
const OF_THIS = /^(?:this|these|the\s+present|our)\b/i;
const OF_UNNAMED = /^(?:(?:the|that|such|said|those)\s+(?<what>[A-Za-z]+)|title\s+\d+)/;
/** "Article 16 thereof": of what the sentence named last, which is not told here. */
const THEREOF = /^\s*,?\s*there(?:of|in)\b/;
/** "Article 16 TFEU", "Art. 6 GDPR": articles are cited with the short name of their treaty or law right after them. */
const ARTICLE_OF = /^\s+(?<name>[A-Z]{3,8})(?![\w-])/;
const BEFORE = new RegExp(`(?:^|[\\s("“\\[])(?<name>${OTHER})["”\\])]*\\s*,?\\s*(?:at\\s+|in\\s+)?$`);
/** "45 CFR § 164.502", "42 U.S.C. 1320d": a code cited by its title and section. */
const CODE_BEFORE =
  /(?<title>\d{1,3})\s+(?<code>C\.?\s?F\.?\s?R\.?|U\.?\s?S\.?\s?C\.?(?:\s?A\.?)?)\s*(?:[Pp]arts?\s*)?$/;
/** The same in other languages: "del Reglamento", "der Verordnung", "du code", and the paragraph said before it. */
const PARAGRAPH =
  '(?:\\.?[ªº°])?(?:\\s*,?\\s*(?:Abs(?:\\.|atz)|S(?:\\.|atz)|Nr\\.|Nummer|Buchst(?:\\.|abe)|lit\\.|Halbsatz|Unterabsatz|apartados?|p[áa]rrafos?|letras?|paragraphes?|alinéas?|points?|comma|lettera|n\\.[º°]?)\\s*[\\da-z]{1,3}\\)?(?:\\s*(?:,|y|e|et|und|oder|bis|à|a)\\s*[\\da-z]{1,3}(?![\\p{L}\\d])\\)?)*|\\s*\\.?\\s?[a-z]\\))*';
const OF_FOREIGN = new RegExp(
  `^${PARAGRAPH}\\s*,?\\s*(?:de(?:l|r|s| la| los| las|n)?|du|d['’]|dell[ae]?|dell['’]|d[oa]s?|van|im|в)\\s+(?!not\\b|(?:la\\s+|el\\s+)?(?:pr[ée]sente?|esta|este|dieses|dieser|vorliegenden|cette|ce)\\b)\\p{L}`,
  'u',
);
const FOREIGN_THIS =
  /^\s*,?\s*(?:de\s+(?:esta|este|cette|ce)|de\s+la\s+pr[ée]sente|del?\s+presente|du\s+présent|della?\s+presente|d[ao]\s+presente|dieses|dieser)\b/u;
/** The short name of a law, right after the article: "§ 26 Abs. 8 BDSG", "Art. 6 Abs. 1 DSGVO". */
const SHORT_NAME = new RegExp(`^${PARAGRAPH}\\s+(?<name>[A-Z][A-Za-z]{0,6}[A-Z][A-Za-z]{0,3})(?![\\w-])`, 'u');
/** "según su artículo 40.7", "nach dessen Artikel 5": of what the sentence is about, which is not told here. */
const ITS = /(?<![\p{L}])(?:sus?|son|leurs?|suo|seu|dessen|deren|seine[mnrs]?|ihre[mnrs]?|its|their|whose)\s+$/iu;
/** Capitals that open a sentence and are no part of the name after them. */
const OPENS =
  /^(?:(?:See|Under|In|Per|The|This|And|Or|As|By|For|If|When|Where|With|Unless|Pursuant|Subject|Notwithstanding|Any|Each|All|Such|Of|To|From|Both|Also|Cf\.?|Compare)\s+)+/;
/** The entry of a list of references a tag stands for: "[CACHING] Fielding, R., … RFC 9111", "[12] ISO/IEC 27001:2022". */
const ENTRY = /^\s*(?:[-*•]\s*)?\[([^\]\n]{1,30})\]\s*(\S[^\n]{10,}(?:\n(?!\s*(?:[-*•]\s*)?\[)[^\n]+){0,6})/gm;
const TAG_LAST = /(?:^|\n)\s*\[[^\]\n]{1,30}\]\s*$/;
/** A tag that says whose a part is: "Section 7.1 of [HTTP/1.1]", "[RFC8446], Section 4.1". */
const TAG_AFTER = /^\[([^\]\n]{1,30})\]/;
const TAG_BEFORE = /\[([^\]\n]{1,30})\]\s*,?\s*(?:at\s+|in\s+)?$/;

const rankOf = (typed: string): string => {
  const w = typed.toLowerCase();
  if (w.startsWith('§') || w.startsWith('sec')) return 'Section';
  if (/^(?:art|стат)/.test(w)) return 'Article';
  if (/^(?:cap|chap|kap|глав)/.test(w)) return 'Chapter';
  if (w.startsWith('abschn')) return 'Section';
  if (w === 'appendices') return 'Appendix';
  if (w === 'annexes') return 'Annex';
  return w[0]!.toUpperCase() + w.slice(1).replace(/s$/, '');
};
const severalSaid = (typed: string) =>
  /s\.?$|§§|ices$|es$|oli$|eln$|^статей$|^статьи$/i.test(typed) && !/annex$|§$/i.test(typed);

/** The numbers between two: "Articles 15 to 22", "Sections 3.1 to 3.4". */
function between(a: string, b: string): string[] {
  const [x, y] = [/^(.*?)(\d+)$/.exec(a), /^(.*?)(\d+)$/.exec(b)];
  if (!x || !y || x[1] !== y[1]) return [];
  const [from, to] = [Number(x[2]), Number(y[2])];
  return to > from && to - from <= RANGE_MOST
    ? Array.from({ length: to - from - 1 }, (_, i) => `${x[1]}${from + 1 + i}`)
    : [];
}

/** The name a source is told by, without the words that only open its sentence. */
const cleanName = (name: string): string =>
  name
    .replace(OPENS, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.,:;-]+$/, '')
    .trim();

export interface SourceName {
  /** In normal form (refs.ts, nameNorm). */
  name: string;
  printed: string;
}
/** What a source calls itself and others, for the references of its passages. */
export interface PartNaming {
  self: ReadonlySet<string>;
  /** What a tag of its list of references stands for. */
  tags: ReadonlyMap<string, SourceName>;
  /** Short names of capitals that stand for a source: those it gives, and names of sources the wiki holds. */
  short: ReadonlyMap<string, SourceName>;
}
const NUMBERED_NAME = new RegExp(`(?<![A-Za-z])(?:${ACT_NO}|${SERIES})`, 'g');
const GIVES_SHORT = new RegExp(
  `(?<name>${ACT_NO}|${NAME})[^()\\n]{0,160}?\\(\\s*(?:the\\s+)?["“]?(?<short>[A-Z]{3,8})["”]?\\s*\\)`,
  'g',
);
/** A number as every source writes it: without who issues it, "No", and the year of the edition. */
const bareNumber = (name: string): string =>
  name
    .replace(/^NIST\s?IR(?=[\s-]*\d)/i, 'NISTIR')
    .replace(/^NIST\s+(?=SP)/i, '')
    .replace(/^FIPS\s+PUB\b/i, 'FIPS')
    .replace(/^(RFC|BCP)[\s-]*0+(?=\d)/i, '$1 ')
    .replace(/\bNo\.?\s+(?=\d)/, '')
    .replace(/^((?:ISO|IEC|IEEE|EN|BS|DIN|ETSI)\b.*\d):\d{4}.*$/, '$1');
const named = (printed: string): SourceName => {
  const name = cleanName(printed);
  return { name: nameNorm(bareNumber(name)), printed: name };
};

/** A title that gives the number it goes by: first of all, or last after a mark. A survey of RFC 9110 is not RFC 9110. */
const TITLE_NUMBER = [
  new RegExp(`^(?:the\\s+)?(?<no>${ACT_NO}|${SERIES})`, 'i'),
  new RegExp(`[(（:–—-]\\s*(?<no>${ACT_NO}|${SERIES})\\s*[)）]?$`, 'i'),
];
/** A file named by the number of what is in it: "rfc9110.html", "NIST.SP.800-63b.pdf". */
const FILE_NUMBER = /^(?:RFC|BCP|ISO|IEC|IEEE|ETSI|ITU|FIPS|NIST|SP\s?\d)/;

/**
 * The names a source goes by in the references of others, in normal form: its title, the number of a standard or a law
 * its title or its file's name gives, and a short name in brackets ("General Data Protection Regulation (GDPR)").
 */
export function sourceNames(title: string, filename = ''): string[] {
  const file = filename
    .replace(/\.[A-Za-z]{2,5}$/, '')
    .replace(/[._]+/g, ' ')
    .toUpperCase();
  return [
    ...new Set([
      ...namesOfTitle(title),
      ...[
        ...TITLE_NUMBER.map((t) => t.exec(title)?.groups?.no),
        FILE_NUMBER.test(file) ? file.match(NUMBERED_NAME)?.[0] : undefined,
      ]
        .filter((n) => n !== undefined)
        .map((n) => named(n).name),
      ...[...title.matchAll(/[(（]([A-Z]{3,8})[)）]/g)].map((m) => m[1]!.toLowerCase()),
    ]),
  ].filter((n) => n.length >= 2);
}

/** What a source calls itself and others, read from its passages; `held`: the names of the wiki's sources, in normal form. */
export function partNaming(
  self: ReadonlySet<string>,
  texts: Iterable<string>,
  held: ReadonlySet<string> = new Set(),
): PartNaming {
  const tags = new Map<string, SourceName>();
  const short = new Map<string, SourceName>();
  // A tag that ends one passage has its entry at the head of the next.
  let left = '';
  for (const text of texts) {
    const listed = left + text;
    left = TAG_LAST.exec(text)?.[0] ?? '';
    if (listed.includes('['))
      for (const m of listed.matchAll(ENTRY)) {
        // The number of the work, not one its title is about.
        const id = [...m[2]!.replace(/["“][^"”\n]*["”]/g, '').matchAll(NUMBERED_NAME)].at(-1);
        if (id && /[A-Za-z0-9]/.test(m[1]!) && !tags.has(m[1]!)) tags.set(m[1]!, named(id[0]));
      }
    for (const m of text.matchAll(GIVES_SHORT))
      if (!short.has(m.groups!.short!)) short.set(m.groups!.short!, named(m.groups!.name!));
    for (const m of text.matchAll(/(?<![A-Za-z])[A-Z]{3,8}(?![A-Za-z0-9])/g))
      if (!short.has(m[0]) && held.has(m[0].toLowerCase()))
        short.set(m[0], { name: m[0].toLowerCase(), printed: m[0] });
  }
  return { self, tags, short };
}

const isSelf = (name: string, self: ReadonlySet<string>): boolean => {
  const norm = nameNorm(name);
  return self.has(norm) || [...self].some((s) => norm.length >= 5 && s.endsWith(norm));
};

/** `start`, `end`: how far the words that say whose it is reach, where they are said beside the number. */
type Whose = { start?: number; end?: number } & ({ own: true; inside?: PlaceKey } | { of: SourceName });

/** Whose the parts are that stand at `from`–`to` of the text; nothing where it is another's that is not named. */
function whose(text: string, from: number, to: number, naming: PartNaming): Whose | undefined {
  const { self, tags, short } = naming;
  const called = (printed: string): Whose | undefined => {
    const name = cleanName(printed);
    if (/^[A-Z]{3,8}$/.test(name)) {
      const of = short.get(name);
      return of && (self.has(of.name) || isSelf(of.printed, self) ? { own: true } : { of });
    }
    if (!name) return undefined;
    return isSelf(name, self) ? { own: true } : { of: named(name) };
  };
  // A tag of its list of references, or the number itself in the brackets: whose else it may be, it is not its own.
  const tagged = (tag: string): Whose | undefined => {
    const of = tags.get(tag) ?? (new RegExp(`^(?:${ACT_NO}|${SERIES})$`).test(tag) ? named(tag) : undefined);
    return of && { of };
  };
  const after = text.slice(to, to + 200);
  const of = OF.exec(after);
  if (of) {
    const rest = after.slice(of[0].length);
    if (OF_THIS.test(rest)) return { own: true };
    const at = to + of[0].length;
    const until = (w: Whose | undefined, length: number): Whose | undefined => w && { ...w, end: at + length };
    const tag = TAG_AFTER.exec(rest);
    if (tag) return until(tagged(tag[1]!), tag[0].length);
    const part = OF_PART.exec(rest);
    // "Clause 4 of Schedule 1": the wider part says whose both are.
    if (part) {
      const end = at + part[0].length;
      const wider = whose(text, end, end, naming);
      const inside = `${rankOf(part.groups!.rank!)} ${part.groups!.no}`;
      return wider && 'own' in wider ? { own: true, inside, end } : wider;
    }
    const other = OF_OTHER.exec(rest);
    if (other) return until(called(other.groups!.name!), other[0].length);
    const unnamed = OF_UNNAMED.exec(rest);
    if (unnamed) {
      const what = unnamed.groups?.what?.toLowerCase();
      return what && [...self].some((s) => s.endsWith(what)) ? { own: true } : undefined;
    }
  }
  if (THEREOF.test(after) || ITS.test(text.slice(Math.max(0, from - 12), from))) return undefined;
  const cited = /^(?:art|§)/i.test(text.slice(from, from + 3)) && (ARTICLE_OF.exec(after) ?? SHORT_NAME.exec(after));
  if (cited) return isSelf(cited.groups!.name!, self) ? { own: true } : called(cited.groups!.name!);
  if (FOREIGN_THIS.test(after)) return { own: true };
  if (OF_FOREIGN.test(after)) return undefined;
  if (from === to) return { own: true };
  const before = text.slice(Math.max(0, from - 120), from);
  const since = (w: Whose | undefined, at: number): Whose | undefined =>
    w && { ...w, start: from - before.length + at };
  const tag = TAG_BEFORE.exec(before);
  if (tag && (tags.has(tag[1]!) || new RegExp(SERIES).test(tag[1]!))) return since(tagged(tag[1]!), tag.index);
  const code = CODE_BEFORE.exec(before);
  if (code) {
    const printed = `${code.groups!.title} ${code.groups!.code!.replace(/[.\s]/g, '')}`;
    // "45 CFR 164.502" said in the part of that title that has it.
    return [...self].some((n) => n.startsWith(nameNorm(printed)))
      ? { own: true }
      : since({ of: named(printed) }, code.index);
  }
  const other = BEFORE.exec(before);
  if (!other) return { own: true };
  const name = other.groups!.name!;
  return since(called(name), other.index + other[0].indexOf(name) + name.indexOf(cleanName(name))) ?? { own: true };
}

/** A chapter or a section by its number in Korean ("제3장 제2절", "3.2절"), and an appendix by its letter ("부록 A"). */
const KOREAN =
  /(?<![\d.\p{Script=Hangul}])(?:제\s?(?<chapter>\d{1,2})\s?장(?:\s?제\s?(?<section>\d{1,2})\s?절)?|제\s?(?<alone>\d{1,2})\s?절|제?\s?(?<no>\d{1,2}(?:\.\d{1,2}){1,3})\s?(?:절|항|장)(?!\p{Script=Hangul}{2,})|부록\s?(?<annex>[A-Z]|\d{1,2})(?![\w.]))/gu;
/** The rule it is of, just before it: "「도서관법」 제3장", "도서관법 시행령 제2장". */
const KOREAN_OF =
  /(?:[「『]\s*(?<marked>[^「」『』\n]{2,60})\s*[」』]\s*(?:\([^()\n]{0,40}\)\s*)?|(?<![\p{L}\d])(?<bare>\p{Script=Hangul}{2,20}(?:법|법률|규정|규칙|훈령|예규|고시|지침|조례|편람|표준)(?:\s?(?:시행령|시행규칙))?)\s+)(?:의\s?)?$/u;
/** "법 제3장", "같은 영 제2장": of a rule that is not named here. */
const KOREAN_UNNAMED = /(?:^|[^\p{L}])(?:같은|동|위|해당|그)?\s?(?:법률?|영|령|규칙|규정|훈령|예규|고시|지침)\s?$/u;
const NUMBER_BEFORE = new RegExp(`(?<no>${SERIES})(?:\\s?의)?\\s*$`);
const KOREAN_THIS = /(?:이|본)\s?\p{Script=Hangul}{1,6}(?:의|에서)?\s?$/u;
const SEE = /^\s?(?:을|를)?\s?(?:참고|참조)/u;
/** Between two of one source: "제3장부터 제5장까지", "제3장 및 제5장". */
const KOREAN_JOINED = /^(?:(?<on>\s?부터\s?)|\s?(?:및|과|와|또는|[,ㆍ·])\s?)$/u;

/**
 * The same said in Korean. In a rule its chapters are its own where nothing else is said; in any other text "제5장" is as
 * often of the rule the sentence is about, and only what says so ("이 지침 제5장", "제5장 참조") is its own.
 */
function koreanParts(text: string, self: ReadonlySet<string>, rule: boolean): Array<PartRef & { at: number }> {
  const said = [...text.matchAll(KOREAN)];
  const out: Array<PartRef & { at: number }> = [];
  /** Whose the one before is, for "「…법」 제3장부터 제5장까지", "「…법」 제3장 및 제5장": nothing where that is not told. */
  let last: { end: number; of?: SourceName; told: boolean; chapter?: string } | undefined;
  for (const m of said) {
    const { chapter, section, alone, no, annex } = m.groups!;
    const end = m.index + m[0].length;
    const before = text.slice(Math.max(0, m.index - 90), m.index);
    const joined = last && KOREAN_JOINED.exec(text.slice(last.end, m.index));
    const by = joined ? undefined : KOREAN_OF.exec(before);
    const printed = (by?.groups?.marked ?? by?.groups?.bare)?.trim();
    const number = joined ? undefined : NUMBER_BEFORE.exec(before)?.groups?.no;
    const of = joined ? last!.of : number ? named(number) : printed ? { name: nameNorm(printed), printed } : undefined;
    const ours = KOREAN_THIS.test(before) || (!!of && self.has(of.name));
    const told = joined
      ? last!.told
      : !!of || ours || !(KOREAN_UNNAMED.test(before) || ((chapter || alone) && !rule && !SEE.test(text.slice(end))));
    const first = last?.chapter;
    last = { end, of, told, chapter: section ? undefined : chapter };
    if (!told) continue;
    const place = chapter
      ? section
        ? `제${section}절`
        : `제${chapter}장`
      : alone
        ? `제${alone}절`
        : (no ?? `Appendix ${annex}`);
    const from =
      of && !ours && !joined
        ? m.index - (number ? before.length - before.lastIndexOf(number) : by![0].length)
        : m.index;
    const one = {
      place,
      ...(section ? { inside: `제${chapter}장` } : {}),
      said: text.slice(from, end).trim(),
      ...(of && !ours ? { of } : {}),
      at: m.index,
    };
    // "제3장부터 제5장까지": those between are meant as well.
    const left = joined?.groups?.on && first && chapter && !section ? between(first, chapter) : [];
    out.push(...left.map((n) => ({ ...one, place: `제${n}장` })), one);
  }
  return out;
}

const NO_NAMES: PartNaming = { self: new Set(), tags: new Map(), short: new Map() };

/**
 * The parts a passage refers to, its own source's and others', in the order it says them. `rule`: it is an article of a
 * rule, whose chapters are its own.
 */
export function partRefs(text: string, naming: PartNaming = NO_NAMES, { rule = false } = {}): PartRef[] {
  const out: Array<PartRef & { at: number }> = /[장절항록]/.test(text) ? koreanParts(text, naming.self, rule) : [];
  if (/第/.test(text)) out.push(...easternParts(text, naming.self));
  let done = 0;
  for (const m of text.matchAll(FIRST)) {
    if (m.index < done) continue;
    const g = m.groups!;
    const rank = rankOf(g.rank!);
    const all = [{ no: g.no!, under: g.under!, said: m[0] }];
    let end = m.index + m[0].length;
    const several = severalSaid(g.rank!);
    for (;;) {
      const rest = text.slice(end, end + 60);
      const n = NEXT.exec(rest);
      if (!n || (!several && !RANGES.test(n.groups!.by!))) break;
      if (COUNTS.test(text.slice(end + n[0].length, end + n[0].length + 14))) break;
      const { by, no, under } = n.groups as { by: string; no: string; under: string };
      if (RANGES.test(by)) {
        const mid = between(all.at(-1)!.no, no);
        // "Section 3 to 200 people": no range, and no part.
        if (!several && mid.length === 0) break;
        for (const x of mid) all.push({ no: x, under: '', said: text.slice(m.index, end + n[0].length) });
      }
      all.push({ no, under, said: n[0].slice(by.length) });
      end += n[0].length;
    }
    const of = whose(text, m.index, end, naming);
    done = of?.end ?? end;
    if (!of) continue;
    // One number alone is said with whose it is: "Section 4 of RFC 9110".
    if (all.length === 1)
      all[0]!.said = text.slice('of' in of ? (of.start ?? m.index) : m.index, done).replace(/[\s.,:;-]+$/, '');
    for (const x of all)
      out.push({
        place: `${rank} ${x.no.replace(/\s?(bis|ter|quater)$/, '-$1')}`,
        ...('inside' in of && of.inside ? { inside: of.inside } : {}),
        ...(x.under ? { under: x.under.replace(/\s/g, '') } : {}),
        said: x.said,
        ...('of' in of ? { of: of.of } : {}),
        at: m.index,
      });
  }
  return out.sort((a, b) => a.at - b.at).map(({ at: _, ...ref }) => ref);
}

/** What a place may be headed as besides: a clause under a bare number, a part of an appendix by its letter ("A.1"). */
function alsoHeaded(place: PlaceKey): PlaceKey[] {
  const [rank, no] = [place.slice(0, place.indexOf(' ')), place.slice(place.indexOf(' ') + 1)];
  if (rank === 'Clause' || (rank === 'Appendix' && /\d/.test(no))) return [place, `Section ${no}`];
  // "Artículo 6.1" is the first paragraph of the sixth; in a contract, "Article 6.1" may have a heading of its own.
  if (rank === 'Article' && /^\d+\.\d/.test(no)) return [place, `Section ${no}`, `Article ${no.split('.')[0]}`];
  return [place];
}

export interface Headed {
  key: PlaceKey;
  label: string;
  path: readonly string[];
}

/** "Article 14" is no "§ 14": a law that counts its parts by "§" says "Artikel 14" of another. */
const SIGN = /^\s*§/;
/** "Abschnitt 2" is a part over the paragraphs, and "§ 2" one of them; "section 2" may be said of either. */
const DIVIDES = /^\s*(?:Abschnitt|Secci[óo]n)/i;

/** How many of the headings two passages stand under are the same, from the top. */
const together = (a: readonly string[], b: readonly string[]) => {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return n;
};

/** What a reference is looked for by: the part's number, and the wider part it stands in. */
export type Sought = Pick<PartRef, 'place' | 'inside'> & Partial<Pick<PartRef, 'said'>>;

/**
 * Finds the passage a part of a source begins with: the one its number heads, or the first under that heading. Where the
 * number heads several (a contract and the schedule after it both begin at 1), the one nearest to the passage that says
 * it, by the headings they share.
 */
export function partFinder<P extends Headed>(passages: readonly P[]): (ref: Sought, from?: Headed) => P | undefined {
  const known = new Map<string, readonly P[]>();
  const headed = ({ place, inside }: Sought, divides: boolean): readonly P[] => {
    const within = inside && headingsOf(inside)[0];
    const among = within ? passages.filter((p) => p.path.some((h) => within.is(h))) : passages;
    for (const one of alsoHeaded(place)) {
      const heading = headingsOf(one)[0];
      if (!heading) continue;
      const noSign = divides || one.startsWith('Article ');
      const heads = among.filter(
        (p, i) => heading.is(p.label) && !(noSign && SIGN.test(p.label)) && among[i - 1]?.label !== p.label,
      );
      if (heads.some((p) => SIGN.test(p.label))) return heads.filter((p) => SIGN.test(p.label));
      const under = (p?: P) => p?.path.some((h) => heading.is(h)) ?? false;
      const first = among.flatMap((p, i) => (under(p) && !under(among[i - 1]) ? [i] : []));
      // A lone passage under a heading that others stand under elsewhere is a line of the contents, printed before them.
      const full = first.filter((i) => under(among[i + 1]));
      // The sections of each chapter count from 1: one is a passage of its own name, another a heading over its articles.
      const besides = full.filter((i) => !heading.is(among[i - 1]?.label ?? '') && !heads.includes(among[i]!));
      if (heads.length) return [...heads, ...besides.map((i) => among[i]!)];
      if (first.length) return (full.length ? full : first).map((i) => among[i]!);
    }
    return [];
  };
  return (ref, from) => {
    const divides = DIVIDES.test(ref.said ?? '');
    const by = `${ref.inside ?? ''}/${ref.place}/${divides}`;
    const found = known.get(by) ?? known.set(by, headed(ref, divides)).get(by)!;
    if (found.length < 2 || !from) return found[0];
    const at = [...from.path, from.label];
    const near = (p: P) => together([...p.path, p.label], at);
    return found.reduce((best, p) => (near(p) > near(best) ? p : best));
  };
}

/** `partFinder` for one reference. */
export const partAmong = <P extends Headed>(ref: Sought, passages: readonly P[], from?: Headed): P | undefined =>
  partFinder(passages)(ref, from);
