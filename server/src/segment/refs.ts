/**
 * What a passage refers to, as its words say: another source by its name, a place in it by its number ("「도서관법」
 * 제28조제2항", "영 제3조", "별표 2"), or a place in its own source ("제5조에 따른").
 *
 * Sources that lay down rules are written as one body. A decree carries out an act, a directive carries out the decree,
 * a ruling reads all three, and each says so by name and number at the very place it matters. Those words are the
 * connections between sources that nobody has to infer: read here, they lead from any passage to the passages it rests
 * on and to those that rest on it (search/linked.ts).
 *
 * Read by grammar alone:
 *
 *   - a name in the brackets names are written in (「…」), or words that end as the name of a rule does;
 *   - a short name the source itself gives one ("「개인정보 보호법」(이하 “법”이라 한다)"), for the whole source where it is
 *     given once, for the passage where a collection gives it again and again; and what a decree calls its act where it
 *     gives no name ("법", "영");
 *   - "같은 법", "동법 시행령", "위 훈령": the last one named that is of that kind;
 *   - a number that goes on from the one before it ("제3조, 제5조 및 제7조", "제3조부터 제7조까지"): of the same source;
 *   - a number with no name: the source's own, where it has articles.
 *
 * A name is kept as written, in its normal form: whether the wiki holds the source it names is found when it is asked
 * for, so that a source added later is connected to those that named it before it came. Pure.
 */

import { normName } from '../util/text.ts';
import { annexHead, onlyCell } from './annex.ts';
import { ITEM_LETTERS } from './grammar.ts';

/** A place in a source, by the key the segmenter gives its passage: "제28조", "제6조의2", "별표 1", "별지 3". */
export type PlaceKey = string;

export interface Ref {
  /** The source named, in normal form (normName); none for the passage's own source. */
  name?: string;
  /** The name as written, or as the short name stands for. */
  printed?: string;
  /** Where in it; none where the source is named as a whole. */
  place?: PlaceKey;
  /** The words that say so. */
  said: string;
}

/** What a source calls others: its own names, and the short names it gives. */
export interface Naming {
  /** The source's own names, in normal form. */
  self: ReadonlySet<string>;
  /** Short names that stand for one source throughout: normal form to the name as written. */
  short: ReadonlyMap<string, string>;
  /** Names known to be names of sources, in normal form: written in brackets somewhere here, or held by the wiki. */
  known: ReadonlySet<string>;
  /** Keys of the source's own articles, appendices and forms. */
  own: ReadonlySet<PlaceKey>;
  /** Words for a kind of rule that mean the source itself where they stand alone: "영" in a decree. */
  itself: ReadonlySet<string>;
  /** Short names given in one part of a long passage, by its key without the part's number: they are meant in all its parts. */
  parts: ReadonlyMap<PlaceKey, ReadonlyMap<string, string>>;
}

export interface PassageRead {
  key: string;
  kind: string;
  text: string;
}

const OPEN = '「｢『';
const CLOSE = '」｣』';
/** A name in its brackets. */
const QUOTED = `[${OPEN}]([^${OPEN}${CLOSE}\\n]{2,90})[${CLOSE}]`;
/** What may stand between a name and the number of an article: its number and date, the short name it is given. */
const ASIDE = '(?:\\s*[(（][^()（）]{0,80}[)）])*';
/** The kinds of rule a name ends in, the longest first. */
const KIND =
  '시행규칙|시행세칙|시행령|법률|법|규칙|세칙|훈령|예규|규정|규율|고시|지시|지침|통칙|내규|강령|직제|조례|협정|조약';
/** The end of a word that names a rule: a kind, or a decree that has a name of its own ("교육공무원임용령"). */
const NAMES = `(?:${KIND}|령)$`;
/** Kinds that carry out another rule, whose name they are written after. */
const UNDER = '시행규칙|시행세칙|시행령';

const ARTICLE_NO = '제\\s*(\\d{1,4})\\s*조(?!\\s*(?:원|항공|각))(?:\\s*의\\s*(\\d{1,3})(?!\\s*[항호]))?';
const APPENDIX_NO =
  '(별표|별지)(?:\\s*제?\\s*(\\d{1,3})(?:\\s*호)?(?:\\s*(?:의|-)\\s*(\\d{1,2}))?)?(?=[\\s\\]】>〉)）,.·ㆍ에의과와을를은는이및또]|\\s*호|\\s*서식|$)';
const PLACE = new RegExp(`${ARTICLE_NO}|${APPENDIX_NO}`, 'g');
/** The paragraph, item and clause that may follow an article's number, said with it. */
const WITHIN = new RegExp(`^(?:\\s*(?:제\\s*\\d+\\s*(?:항|호)(?:\\s*의\\s*\\d+)?|[${ITEM_LETTERS}]목))+`);

/** What stands between two places of one source: "제3조제1항, 제5조 및 제7조", "제3조부터 제7조까지". */
const GOES_ON = new RegExp(
  `^(?:\\s|제\\s*\\d+\\s*(?:항|호|목)(?:\\s*의\\s*\\d+)?|각\\s*[호목]|[${ITEM_LETTERS}]목|본문|단서|전단|후단|외의\\s*부분|및|또는|이나|혹은|내지|부터|까지|[,，·ㆍ、~∼～–-]|의\\s*규정)*$`,
);
/** A range: every article between the two is meant. */
const RANGE = /(?:부터|내지|[~∼～])\s*$/;
/** Articles a range names, at the most: a wider one names a part of the source, not its articles. */
const RANGE_MOST = 20;

/** The end of a name written out in full: where it begins, only its brackets or a list of names could say. */
const UNREAD = new RegExp(`(?:관한|위한|대한)\\s+(?:${KIND}|특별법|특례법|기본법)$`);
/**
 * A word for a rule laid down by others, alone before a number ("법 제4조", "시행령 제18조제3항"): never a place of the
 * source that says it, unless that is what the source itself is. Which rule is meant is told once, often on the first
 * page; where that could not be read, the number is still not the source's own.
 */
const LONE = /^(?:법률?|영|시행령|시행규칙|시행세칙|규칙|특례규정|특례법|특별법|기본법)$/;
/** What such a word means under the act it goes with. */
const UNDER_ACT: Readonly<Record<string, string>> = {
  법: '',
  법률: '',
  영: ' 시행령',
  시행령: ' 시행령',
  규칙: ' 시행규칙',
  시행규칙: ' 시행규칙',
};
/** The key of a passage that speaks for the whole of a source laid down in articles. */
const LAID_DOWN = /^(?:제\d+조|머리)/;
/** The word a decree goes by in what it lays down. */
const DECREE = /(?:규정|직제|(?<!훈|명)령)$/;
/** What an appendix says after its title: the article of its own source it belongs to ("표시방법(제15조제1항 관련)"). */
const RELATED = /^[^)）\n]{0,60}관련\s*[)）]/;

/** A number that heads its article rather than names one: at the start of a line, its title after it. */
const HEADS = /^\s*(?:[(（]|[<〈［[]?\s*삭\s*제)/;
const HEADS_NOT = /^\s*[(（][^)）]*[)）]\s*(?:에|의|을|를|과|와|및|제\s*\d+\s*항|부터|까지|,)/;

/** "같은 법", "동법 시행령", "위 훈령": the last source named, or the one that carries it out. */
const SAME = new RegExp(`(?:^|[\\s(（「,·])(?:같은|동|위|상기)\\s*(${KIND}|영)(?:\\s*(${UNDER}))?\\s*$`);
/** "이 법", "본 훈령": the source itself. */
const OWN = new RegExp(`(?:^|[\\s(（“"‘'])(?:이|본)\\s*(${KIND}|영)\\s*$`);
/** What an amendment leaves behind an article whose number it changed ("[종전 제34조는 제34조의2로 이동 <2026. 6. 9.>]"): history, and no citation. */
const MOVED = /[[［][^[\]［］]*이동\s*[<〈][^\]］]*[\]］]/g;
/** Words that end as a name does and name nothing: what an order is made as, any law at all. */
const NO_NAME =
  /^(?:.*(?<!예)방법|.*[공보신통권경광예선사]고시|대통령령|총리령|부령|.{2,6}부령|.*명령|연령|.*행동요령|법령|관계법령|관련법령|관계법률|관련법률|다른법령|다른법률|다른법|법률|규정|규칙|지침|기준|훈령|예규|고시|지시|시행령|시행규칙|같은법|동법|이법|본법|구법|신법|현행법|일반법|특별법|특례규정|준용규정|벌칙규정|적용규정|해당규정|종전규정|종전의규정|위규정|동규정|본규정|이규정|문법|위법|불법|합법|입법|수법|기법|용법|준법)$/;

/** Words that say what a rule is for and not whose it is: the word before them is part of the name ("개인정보 보호법"). */
const SHARED = new RegExp(
  `^(?:운영|안전|관리|업무|처리|업무처리|시행|세부|보호|예방|설치|특례|기본|내부|자체|복무|근무)(?:${KIND})$`,
);

/** "(이하 “법”이라 한다)": the short name given to what stands before it. */
const GIVES = /[(（]\s*이하\s*(?:에서는?\s*)?[“”"‘’'「｢]\s*([^“”"‘’'」｣]{1,40}?)\s*[“”"‘’'」｣]\s*(?:이?라|으?로)/g;

/** "(이하 각각 “법” 및 “시행령”, “시행규칙”이라 한다)", "(이하 “법, 영, 규칙”이라 한다)": several at once, for the names before them. */
const GIVES_SEVERAL = /[(（]\s*이하\s*([^()（）\n]{3,200}?)(?:이?라|으?로)\s*(?:각각\s*)?(?:통칭|한|함|하|부)/g;
/** The names before such a list, in order: in brackets, or as what carries out the one before ("같은 법 시행령 및 시행규칙"). */
const LISTED = new RegExp(
  `${QUOTED}(?:${ASIDE}\\s*(${UNDER})(?![가-힣]))?|(?:(?:같은|동|위)\\s*(?:${KIND}|영)\\s*|(?:및|와|과|[,·ㆍ])\\s*)(${UNDER})(?=[\\s,·ㆍ(（]|및|와|과|$)`,
  'g',
);

const key = (n: string, sub?: string) => `제${Number(n)}조${sub ? `의${Number(sub)}` : ''}`;
const appendixKey = (kind: string, n?: string, sub?: string) =>
  `${kind}${n ? ` ${Number(n)}` : ''}${sub ? `의${Number(sub)}` : ''}`;
/** A name as written, without the number, date or short name put beside it in brackets. */
export const plainName = (name: string): string =>
  name
    .replace(/\s*[(（][^()（）]*[)）]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
/** A name's normal form; the number and date an order is written with are no part of it. */
export const nameNorm = (name: string): string => normName(name.replace(/[(（][^()（）]*[)）]/g, ''));

/** The name a rule carries out another under: "도서관법 시행령" is of "도서관법". None for a rule that stands alone. */
const above = (name: string): string | undefined =>
  new RegExp(`^(.{2,}?)\\s*(?:${UNDER})$`).exec(name.trim())?.[1]?.trim();

/**
 * Whether a short name one source gives another can stand for it in every source: long enough, ending as a rule's name
 * does, and not a word any rule of its kind is called by ("관리규정", "시행령").
 */
export const standsAlone = (short: string): boolean =>
  short.length >= 4 && new RegExp(`(?:${KIND})$`).test(short) && !SHARED.test(short) && !NO_NAME.test(short);

/** The key of a passage without the number of its part, where it was cut in several. */
const wholeKey = (k: PlaceKey): PlaceKey => k.replace(/#\d+$/, '');

/** A name's normal form in two: what it carries out, and the kind it is ("도서관법", "시행령"). */
export function underOf(name: string): { base: string; under: string } {
  const under = new RegExp(`(?:${UNDER})$`).exec(name)?.[0] ?? '';
  return { base: under ? name.slice(0, -under.length) : name, under };
}

/**
 * The names a source goes by, from its title: the title, and the short name a law is printed with ("… 기본법 ( 약칭:
 * 열람기본법 )"). A word in brackets that says something else of it (an edition, a language) is no name.
 */
export function namesOfTitle(title: string): string[] {
  const short = [...title.matchAll(/[(（[]\s*(?:약칭|약어|줄임말)\s*[:：]\s*([^)）\]]{2,60}?)\s*[)）\]]/g)].map(
    (m) => m[1]!,
  );
  const bare = title.replace(/[(（[]\s*(?:약칭|약어|줄임말)\s*[:：][^)）\]]*[)）\]]/g, '').trim();
  return [...new Set([bare, ...short].map((n) => nameNorm(n)).filter((n) => n.length >= 2))];
}

/**
 * What "같은 법", "위 훈령", "동 시행령" mean, of the sources named so far: the last that is of the kind said, or the
 * decree or the rules under the last act. Where none is, the one named last, if its name does not say its kind.
 * "동법" just after a directive (`near`) is said of that directive as often as of the act before it: of neither, then.
 */
function sameAs(
  kind: string,
  under: string | undefined,
  sofar: ReadonlySet<string>,
  near: boolean,
): string | undefined {
  const lately = [...sofar].reverse();
  const act = lately.map((n) => above(n) ?? n).find((n) => callsKind('법', n));
  const laidUnder = under ?? (kind === '영' ? '시행령' : new RegExp(`^(?:${UNDER})$`).test(kind) ? kind : undefined);
  if (under === undefined && !/^법률?$/.test(kind)) {
    const own = lately.find((n) => callsKind(kind, n));
    if (own) return own;
  }
  if (laidUnder) {
    const base = act ?? (lately[0] && (above(lately[0]) ?? lately[0]));
    return base && `${base} ${laidUnder}`;
  }
  if (/^법률?$/.test(kind) && act) return near && !callsKind('법', above(lately[0]!) ?? lately[0]!) ? undefined : act;
  return lately[0] && !new RegExp(NAMES).test(lately[0]) ? lately[0] : undefined;
}

/** The source named just before `at`, by its brackets, by a short name or by words that end as a rule's name does. */
function namedBefore(
  before: string,
  naming: Naming,
  local: ReadonlyMap<string, string>,
  last: string | undefined,
  sofar: ReadonlySet<string>,
  laidDown: boolean,
): { name: string } | { own: boolean } | undefined {
  const quoted = new RegExp(`${QUOTED}${ASIDE}\\s*(${UNDER})?\\s*[[【(〔]?\\s*$`).exec(before);
  if (quoted) return { name: `${quoted[1]!.trim()}${quoted[2] ? ` ${quoted[2]}` : ''}` };
  const bare = before.replace(new RegExp(`${ASIDE}\\s*[[【(〔]?\\s*$`), '');
  const own = OWN.exec(bare);
  // "이 훈령 제82조" in a collection, which has no articles, is said of the directive it has just named.
  if (own && (laidDown || sofar.size === 0)) return { own: true };
  const same = own ?? SAME.exec(bare);
  if (same) {
    if (sofar.size === 0) return undefined;
    const name = sameAs(same[1]!, same[2], sofar, /(?:같은|동)\s*[가-힣]+\s*$/.test(same[0]));
    return name ? { name } : { own: false };
  }
  // The words before the number, as far back as a sentence or a bracket lets a name run.
  const run = /[^\n.,;:()（）“”"‘’'「」｢｣『』<>〈〉[\]【】]{0,60}$/.exec(bare)?.[0] ?? '';
  const words = run.split(/\s+/).filter(Boolean);
  if (words.length === 0) return undefined;
  const lastWord = words.at(-1)!;
  if (!new RegExp(`(?:${KIND}|령|영|헌법)$`).test(lastWord)) {
    // A short name need not end as a rule's name does ("통칙", "직제" do; "공공감사 기준" may not).
    const given = normName(lastWord);
    const long = local.get(given) ?? naming.short.get(given);
    return long && given.length >= 2 ? { name: long } : undefined;
  }
  const under = words.length > 1 && new RegExp(`^(?:${UNDER})$`).test(lastWord) ? lastWord : undefined;
  // The longest run of words that is a name known here, and then a short name given here.
  for (let i = 0; i < words.length; i++) {
    const said = words.slice(i).join(' ');
    const norm = normName(said);
    if (naming.self.has(norm)) return { own: true };
    if (norm.length >= 2 && naming.known.has(norm)) return { name: said };
  }
  for (let i = Math.max(0, words.length - 4); i < words.length; i++) {
    const upTo = under ? words.slice(i, -1) : words.slice(i);
    const given = normName(upTo.join(' '));
    const long = given && (local.get(given) ?? naming.short.get(given));
    if (long)
      return naming.self.has(nameNorm(under ? `${long} ${under}` : long))
        ? { own: true }
        : { name: under ? `${long} ${under}` : long };
  }
  if (under) {
    const base = wordsNaming(words.slice(0, -1));
    if (base) return { name: `${base} ${under}` };
    const given = local.get(under) ?? naming.short.get(under);
    if (given) return { name: given };
  }
  if (new RegExp(`^(?:${UNDER})$`).test(lastWord) && last) return { name: `${above(last) ?? last} ${lastWord}` };
  if (LONE.test(lastWord)) {
    if (naming.itself.has(lastWord)) return { own: true };
    // The one act this passage has named, itself or by what is laid down under it; of two, neither.
    const acts = new Set([...sofar].map((n) => above(n) ?? n).filter((n) => callsKind('법', n)));
    const kind = UNDER_ACT[lastWord];
    if (acts.size !== 1 || kind === undefined) return { own: false };
    return { name: [...acts][0]! + kind };
  }
  const alone = wordsNaming(words);
  // "임용령 제31조" after "공무원임용령 제31조" is said of it.
  if (alone) return { name: [...sofar].reverse().find((n) => nameNorm(n).endsWith(normName(alone))) ?? alone };
  // "… 이용에 관한 법률 제5조": a name whose beginning cannot be told, but another source's for certain.
  return UNREAD.test(bare) ? { own: false } : undefined;
}

/** The name the last of these words is, with the word before it where it does not name a rule by itself. */
function wordsNaming(words: string[]): string | undefined {
  const last = words.at(-1);
  if (!last || !new RegExp(`[가-힣]${NAMES}`).test(last) || NO_NAME.test(normName(last))) return undefined;
  if (!SHARED.test(last)) return last;
  const before = words.at(-2);
  return before && /[가-힣]$/.test(before) ? `${before} ${last}` : undefined;
}

/** Whether a word for a kind of rule can stand for the rule of this name: "법" for an act, "영" for a decree. */
const callsKind = (short: string, name: string): boolean =>
  /^법률?$/.test(short)
    ? /(?:법|법률)$/.test(name)
    : /^(?:영|시행령)$/.test(short)
      ? /(?<!훈|명)령$/.test(name)
      : /^(?:규칙|시행규칙)$/.test(short)
        ? /시행규칙$/.test(name)
        : normName(name).endsWith(short);

/** The names a list of sources gives, in order, with what carries out the one before it named in full. */
function listed(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(LISTED)) {
    const under = m[2] ?? m[3];
    const base = m[1]?.trim() ?? out.at(-1);
    if (base) out.push(under ? `${m[1] ? base : (above(base) ?? base)} ${under}` : base);
  }
  return out;
}

/**
 * The short names a text gives sources: "「개인정보 보호법」(이하 “법”이라 한다)", "같은 법 시행령(이하 “영”이라 한다)",
 * and several at once.
 */
function shortNames(text: string, last?: string): Array<{ short: string; name: string }> {
  const out: Array<{ short: string; name: string }> = [];
  let named = last;
  for (const m of text.matchAll(GIVES)) {
    const before = text.slice(Math.max(0, m.index - 140), m.index);
    const short = normName(m[1]!);
    if (!short) continue;
    const all = [...before.matchAll(new RegExp(QUOTED, 'g'))];
    const quoted = new RegExp(`${QUOTED}${ASIDE}\\s*(${UNDER})?\\s*$`).exec(before);
    const same = SAME.exec(before);
    const prior = quoted ? all.at(-2)?.[1] : all.at(-1)?.[1];
    if (quoted) named = `${quoted[1]!.trim()}${quoted[2] ? ` ${quoted[2]}` : ''}`;
    else if (same && (prior ?? named)) {
      const from = (prior ?? named)!.trim();
      const base = above(from) ?? from;
      const under =
        same[2] ?? (same[1] === '영' ? '시행령' : new RegExp(`^(?:${UNDER})$`).test(same[1]!) ? same[1] : undefined);
      named = under ? `${base} ${under}` : base;
    } else {
      // "시행규칙(이하 “규칙”이라 한다)" after a list: "같은 법 시행령(…)·시행규칙(…)".
      const inList = new RegExp(`(?:^|[\\s·ㆍ,및])(${UNDER})\\s*$`).exec(before);
      // "개인정보 보호법 시행령(이하 “시행령”이라 한다)": a name written without its brackets.
      const words = (/[^\n.,;:()（）“”"‘’'「」｢｣『』<>〈〉[\]【】]{0,60}$/.exec(before)?.[0] ?? '')
        .split(/\s+/)
        .filter(Boolean);
      const bare = inList ? wordsNaming(words.slice(0, -1)) : undefined;
      if (!inList || !(bare ?? named)) continue;
      named = `${bare ?? above(named!) ?? named} ${inList[1]}`;
    }
    out.push({ short, name: named });
  }
  for (const m of text.matchAll(GIVES_SEVERAL)) {
    const shorts = [...m[1]!.matchAll(/[“”"‘’'「｢]\s*([^“”"‘’'」｣]{1,60}?)\s*[“”"‘’'」｣]/g)].flatMap((x) =>
      x[1]!
        .split(/[,·ㆍ/]/)
        .map(normName)
        .filter(Boolean),
    );
    if (shorts.length < 2) continue;
    const names = listed(text.slice(Math.max(0, m.index - 300), m.index));
    for (const short of shorts) {
      const name = names.find((n) => callsKind(short, n));
      if (name) out.push({ short, name });
    }
  }
  return out;
}

/** What is meant by a word for the decree or the rules under an act that has a short name, where nothing else is said. */
function withUnder(short: Map<string, string>, given: (word: string) => boolean): Map<string, string> {
  const act = short.get('법') ?? short.get('법률');
  if (act)
    for (const word of ['영', '시행령', '시행규칙'])
      if (!given(word)) short.set(word, `${above(act) ?? act}${UNDER_ACT[word]}`);
  return short;
}

/** The short names meant by one thing each. */
function meantOnce(given: ReadonlyMap<string, ReadonlyMap<string, string>>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [s, to] of given) if (to.size === 1) out.set(s, [...to.values()][0]!);
  return out;
}

/**
 * What a source calls others, read from the whole of it: `title` with the names it goes by, its passages, and the
 * names of the sources the wiki holds (`held`, in normal form).
 */
export function namingOf(title: string, passages: readonly PassageRead[], held: Iterable<string> = []): Naming {
  const self = new Set(namesOfTitle(title));
  const known = new Set<string>(held);
  const given = new Map<string, Map<string, string>>();
  const inParts = new Map<PlaceKey, Map<string, Map<string, string>>>();
  const give = (into: Map<string, Map<string, string>>, short: string, name: string) => {
    const to = into.get(short) ?? new Map<string, string>();
    to.set(nameNorm(name), name);
    into.set(short, to);
  };
  for (const p of passages) {
    for (const m of p.text.matchAll(new RegExp(QUOTED, 'g')))
      if (new RegExp(`(?:${KIND})$`).test(plainName(m[1]!))) known.add(nameNorm(m[1]!));
    const whole = wholeKey(p.key);
    for (const { short, name } of shortNames(p.text)) {
      // "법" given in an article is meant in all of them; given in an addendum, or in one answer of a collection, in it alone.
      if (!LONE.test(short) || LAID_DOWN.test(whole)) give(given, short, name);
      if (whole === p.key) continue;
      const here = inParts.get(whole) ?? new Map<string, Map<string, string>>();
      give(here, short, name);
      inParts.set(whole, here);
    }
  }
  // A short name that stands for one source here stands for it throughout.
  const short = withUnder(meantOnce(given), (w) => given.has(w));
  // A decree calls its act "법" and itself "영", whether or not it says so.
  const bare = title.replace(/[(（[][^)）\]]*[)）\]]/g, '').trim();
  const act = above(bare);
  if (act) {
    const rules = /(?:시행규칙|시행세칙)$/.test(bare);
    if (!given.has('법')) short.set('법', act);
    if (rules && !given.has('영')) short.set('영', `${act} 시행령`);
  }
  const own = new Set(passages.map((p) => wholeKey(p.key).replace(/ \(\d+\)$/, '')));
  const kind = new RegExp(`(?:${KIND})$`).exec(bare)?.[0];
  const itself = new Set([...(kind ? [kind] : []), ...(DECREE.test(bare) ? ['영'] : [])]);
  for (const word of itself) if (given.has(word)) itself.delete(word);
  return { self, short, known, own, itself, parts: new Map([...inParts].map(([k, v]) => [k, meantOnce(v)])) };
}

/** What one passage refers to, each source and place once, in the order they are said. */
export function refsOf(passage: PassageRead, naming: Naming): Ref[] {
  // Blanked and not cut, so that what is said stays where it stands.
  const text = passage.text.replace(MOVED, (m) => ' '.repeat(m.length));
  // A short name given in this passage is meant in it, whatever the rest of the source calls so.
  const said = new Map([
    ...(naming.parts.get(wholeKey(passage.key)) ?? []),
    ...shortNames(text).map((s): [string, string] => [s.short, s.name]),
  ]);
  const local = withUnder(said, (w) => said.has(w));
  const out = new Map<string, Ref>();
  const add = (r: Ref) => {
    const name = r.name && naming.self.has(r.name) ? undefined : r.name;
    if (!name && !r.place) return;
    if (!name && r.place === wholeKey(passage.key)) return;
    const id = `${name ?? ''}|${r.place ?? ''}`;
    if (out.has(id)) return;
    out.set(id, {
      ...(name ? { name, printed: r.printed! } : {}),
      ...(r.place ? { place: r.place } : {}),
      said: r.said,
    });
  };
  // A short name in the brackets names are written in ("「회책법」") stands for what it was given to.
  const full = (name: string): string => {
    const bare = plainName(name);
    const under = new RegExp(`\\s*(${UNDER})$`).exec(bare);
    const base = under ? bare.slice(0, under.index) : bare;
    const given = (n: string) => local.get(normName(n)) ?? naming.short.get(normName(n));
    const long = given(bare);
    if (long) return plainName(long);
    const baseLong = under && base ? given(base) : undefined;
    return baseLong ? `${plainName(baseLong)} ${under![1]}` : bare;
  };
  // An appendix names itself on its first line, under the name of its rule ("■ 도서관법 시행규칙 [별지 제3호서식]").
  const firstLine = text.split('\n', 1)[0]!;
  const ownNumber =
    passage.kind === 'appendix' && annexHead(firstLine.startsWith('|') ? onlyCell(firstLine) : firstLine)
      ? firstLine.length
      : 0;
  const hasArticles = [...naming.own].some((k) => /^제\d+조/.test(k));
  let last: string | undefined;
  /** The sources named so far, the last of them last, as "같은 법" and "법" may mean one of them. */
  const sofar = new Set<string>();
  const names = (name: string) => {
    last = name;
    sofar.delete(name);
    sofar.add(name);
  };
  // `unread`: another source's place, whose name could not be told: what goes on from it is no place of this one.
  let prev: { name?: string; own: boolean; unread?: true; end: number; n?: number; sub?: number } | undefined;
  const quotes = [...text.matchAll(new RegExp(QUOTED, 'g'))].filter(
    (m) => new RegExp(`(?:${KIND})$`).test(plainName(m[1]!)) || naming.known.has(nameNorm(m[1]!)),
  );
  let q = 0;
  for (const m of text.matchAll(PLACE)) {
    const at = m.index;
    const end = at + m[0].length;
    // The sources named on the way here: the last of them is what "같은 법" means.
    for (; q < quotes.length && quotes[q]!.index < at; q++) {
      const printed = full(quotes[q]![1]!);
      names(printed);
      add({ name: nameNorm(printed), printed, said: printed });
    }
    const after = text.slice(end);
    const lineStart = at === 0 || text[at - 1] === '\n';
    const article = m[1] !== undefined;
    // The heading of an article (its own, or one of an addendum's), or of an appendix, names no other place.
    if (lineStart && article && HEADS.test(after) && !HEADS_NOT.test(after)) {
      prev = undefined;
      continue;
    }
    if (
      !article &&
      passage.kind === 'appendix' &&
      (/^[[［【<〈\s]*$/.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at)) || at < ownNumber)
    ) {
      prev = undefined;
      continue;
    }
    const place = article ? key(m[1]!, m[2]) : appendixKey(m[3]!, m[4], m[5]);
    const within = WITHIN.exec(after)?.[0] ?? '';
    const between = prev ? text.slice(prev.end, at) : '';
    const before = text.slice(Math.max(0, at - 160), at);
    const titled =
      article &&
      naming.own.has(place) &&
      /[(（]\s*$/.test(before) &&
      RELATED.test(after) &&
      !new RegExp(`[${CLOSE}]\\s*[(（]\\s*$`).test(before);
    const named = titled ? { own: true as const } : namedBefore(before, naming, local, last, sofar, hasArticles);
    let to: { name?: string; own: boolean; unread?: true } | undefined;
    if (named)
      to =
        'name' in named
          ? { name: full(named.name), own: false }
          : named.own
            ? { own: true }
            : { own: false, unread: true };
    else if (prev && GOES_ON.test(between))
      to = { name: prev.name, own: prev.own, ...(prev.unread ? { unread: true as const } : {}) };
    // A number with no name. An addendum changes other rules by their numbers, and names them a line or a page before.
    else if (passage.kind === 'addendum') to = undefined;
    else if (hasArticles || !article) to = naming.own.has(place) ? { own: true } : undefined;
    else if (last) to = { name: last, own: false };
    if (to?.unread) prev = { ...to, end: end + within.length };
    else if (to) {
      const said = text
        .slice(at, end + within.length)
        .replace(/\s+/g, ' ')
        .trim();
      if (to.name) names(to.name);
      const ref = (p: PlaceKey, words: string): Ref =>
        to!.name
          ? { name: nameNorm(to!.name), printed: to!.name, place: p, said: `${to!.name} ${words}` }
          : { place: p, said: words };
      // "제3조부터 제7조까지": those between are named too.
      if (
        prev &&
        prev.n !== undefined &&
        article &&
        RANGE.test(between) &&
        prev.name === to.name &&
        prev.own === to.own
      ) {
        const n = Number(m[1]);
        if (n - prev.n > 1 && n - prev.n <= RANGE_MOST)
          for (let k = prev.n + 1; k < n; k++) add(ref(key(String(k)), key(String(k))));
      }
      add(ref(place, said));
      prev = { ...to, end: end + within.length, ...(article ? { n: Number(m[1]) } : {}) };
    } else prev = undefined;
  }
  for (; q < quotes.length; q++) {
    const printed = full(quotes[q]![1]!);
    add({ name: nameNorm(printed), printed, said: printed });
  }
  return [...out.values()];
}
