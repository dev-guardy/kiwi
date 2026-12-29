/**
 * What "같은 조", "같은 항 제2호" and "동조 제3항" point at, written beside them for a model that reads the passage.
 *
 * A rule says a place once by its number and then again by "the same": "제8조제3항에 따라 같은 조 제1항에 따른 기한보다
 * 앞당겨진 기한으로 … 같은 항에 따른 기한을 적용하여". The last of these is 제8조제1항, the period as it was before it was
 * brought forward. Read in passing it was taken for the one brought forward, the opposite; told in other words it kept
 * its "같은 조" and lost the article that was meant (2026-12-29: eight answers of ten; with the place beside it, none).
 *
 * By grammar alone: such a word means the place of its kind that was said last, within one paragraph. Said last of
 * several at once ("제1항 및 제2항"), it could be either, and nothing is written. What stands in quotation marks is
 * another text's, with places of its own. Pure.
 */

const ARTICLE = '제\\s*\\d{1,4}\\s*조(?!\\s*(?:원|각))(?:\\s*의\\s*\\d{1,3}(?!\\s*[항호]))?';
const PARAGRAPH = '제\\s*\\d{1,3}\\s*항(?![목공해구])(?:\\s*의\\s*\\d{1,2})?';
const ITEM = '제\\s*\\d{1,3}\\s*호(?!\\s*(?:서식|실|기))(?:\\s*의\\s*\\d{1,2})?';
/** What may follow "같은 조": a mark, a particle, a place in it. "동조하는" and "동호회" are other words. */
const ENDS = '(?=[\\s제에의은는을를이가와과및중,.ㆍ·)）]|본문|단서|전단|후단|각|까지|부터|또는|$)';
const PLACES = new RegExp(
  `(?<same>(?:(?<![가-힣])같은\\s?|(?<![가-힣])동)(?<level>[조항호])${ENDS})(?:\\s*(?<p1>${PARAGRAPH}))?(?:\\s*(?<i1>${ITEM}))?` +
    `|(?<art>${ARTICLE})(?:\\s*(?<p2>${PARAGRAPH}))?(?:\\s*(?<i2>${ITEM}))?` +
    `|(?<p3>${PARAGRAPH})(?:\\s*(?<i3>${ITEM}))?` +
    `|(?<i4>${ITEM})`,
  'gu',
);
/** What stands between two places said at once: "제3조 및 제5조", "제1항부터 제3항까지", "제1호ㆍ제2호". */
const AT_ONCE =
  /^(?:\s|및|또는|이나|혹은|부터|까지|내지|각각|와|과|의|본문|단서|전단|후단|각\s*[호목]|[,，·ㆍ、~∼～–-])*$/;
/** The place a sentence is about, by what follows it, and where such a sentence is over. */
const TOLD_OF = /^\s*(?:은|는|에서는|에서도|에는)\s/;
const SENTENCE_ENDS = /(?:[다음함임됨]\.|\n)\s*/;
/** The rule an article's number is of, just before it: its name in brackets, or the word it goes by. */
const RULE =
  /(?:[「｢]([^「」｢｣\n]{2,90})[」｣](?:\s*[(（][^()（）]{0,80}[)）])*\s*(시행령|시행규칙)?|(?<![가-힣])((?:(?:같은|이|위)\s|동)?(?:법률?|영|시행령|시행규칙|규칙|규정|훈령|예규|고시|지침|조례)(?:\s*(?:시행령|시행규칙))?))\s*$/;
/** Where a paragraph of an article begins, and an article. */
const BEGINS = /^\s*(?:[①-⑳㉑-㉟]|제\s*\d+\s*조(?:\s*의\s*\d+)?\s*[(（])/;
/** An amendment's own words ("제3조 중 “가”를 “나”로 한다") move from place to place and are not read for what they lay down. */
const AMENDS = /중\s*[“"]/;
const QUOTED = /“[^“”]*”|‘[^‘’]*’|"[^"\n]*"/g;

interface Said {
  /** Of which rule, as it is said; none for the passage's own. */
  rule?: string | undefined;
  article?: string | undefined;
  paragraph?: string | undefined;
  item?: string | undefined;
}
export interface SamePlace {
  /** Where the words end that point at it. */
  end: number;
  said: string;
  place: string;
}

const tight = (s: string | undefined) => s?.replace(/\s+/g, '');
const written = (x: Said) =>
  `${x.rule && x.article ? `${x.rule} ` : ''}${[x.article, x.paragraph, x.item].filter(Boolean).join('')}`;
/** The one value all of these have; none where they differ. */
const shared = (all: readonly Said[], k: keyof Said) =>
  all.every((x) => x[k] === all[0]?.[k]) ? all[0]?.[k] : undefined;

/** The places "같은 …" points at in one paragraph of a passage, its quotations blanked. */
function inParagraph(text: string, from: number): SamePlace[] {
  const out: SamePlace[] = [];
  /** The places said last, at once. */
  let last: Said[] = [];
  let lastEnd = 0;
  /** What the sentence is about, where it is a place: "제14조는 …에 따라 …을 정하고 있는데, 동조 제1항은 …". */
  let about: Said | undefined;
  for (const m of text.matchAll(PLACES)) {
    const g = m.groups!;
    const between = text.slice(lastEnd, m.index);
    const goesOn = last.length > 0 && AT_ONCE.test(between);
    const before = last.at(-1);
    if (SENTENCE_ENDS.test(between)) about = undefined;
    let said: Said;
    if (g.same) {
      const level = g.level as '조' | '항' | '호';
      const rule = shared(last, 'rule');
      const article = shared(last, 'article');
      const paragraph = level === '조' ? undefined : shared(last, 'paragraph');
      const item = level === '호' ? shared(last, 'item') : undefined;
      // Said last, or what the sentence tells of: where these are two articles it could be either.
      const told = [...last, ...(about ? [about] : [])];
      const several = new Set(told.map((x) => `${x.rule}|${x.article}`)).size > 1;
      // "같은 항 마목" leaves out the item the clause is of: said of a list elsewhere, not of the paragraph just named.
      const skips = level === '항' && !g.i1 && /^\s*[가-하]목/.test(text.slice(m.index + m[0].length));
      const known = !several && !skips && (level === '조' ? article : level === '항' ? paragraph : item) !== undefined;
      said = {
        rule: several ? undefined : rule,
        article: several ? undefined : article,
        paragraph: tight(g.p1) ?? paragraph,
        item: tight(g.i1) ?? item,
      };
      if (known) {
        const end = m.index + m[0].length;
        out.push({ end: from + end, said: m[0], place: written(said) });
      } else {
        // Which was meant is not known, and neither is what is said of it next.
        last = [];
        lastEnd = m.index + m[0].length;
        continue;
      }
    } else if (g.art) {
      const named = RULE.exec(text.slice(0, m.index));
      const rule = named
        ? named[1]
          ? `「${named[1].trim()}」${named[2] ? ` ${named[2]}` : ''}`
          : named[3]!.trim()
        : goesOn
          ? before?.rule
          : undefined;
      said = { rule, article: tight(g.art), paragraph: tight(g.p2), item: tight(g.i2) };
    } else if (g.p3) {
      said = {
        ...(goesOn ? { rule: before?.rule, article: before?.article } : {}),
        paragraph: tight(g.p3),
        item: tight(g.i3),
      };
    } else {
      said = {
        ...(goesOn ? { rule: before?.rule, article: before?.article, paragraph: before?.paragraph } : {}),
        item: tight(g.i4),
      };
      // An item alone is of the paragraph it is in; what was said before it is still what "같은 항" means.
      if (!goesOn) {
        const kept = last.length === 1 ? last[0] : undefined;
        if (kept) said = { ...kept, item: undefined };
      }
    }
    last = goesOn ? [...last, said] : [said];
    lastEnd = m.index + m[0].length;
    if (TOLD_OF.test(text.slice(lastEnd, lastEnd + 12))) about = said;
  }
  return out;
}

/**
 * The places "같은 조", "같은 항" and the like point at in a passage, in order. In a page (`page`) each line stands for
 * itself: two items side by side may tell of two articles.
 */
export function samePlaces(text: string, page = false): SamePlace[] {
  if (!/같은\s?[조항호]|동[조항호]/.test(text) || AMENDS.test(text)) return [];
  const bare = text.replace(QUOTED, (q) => '\u0000'.repeat(q.length));
  const out: SamePlace[] = [];
  let from = 0;
  let block = '';
  const close = () => {
    out.push(...inParagraph(block, from));
    from += block.length;
    block = '';
  };
  for (const line of bare.split(/(?<=\n)/)) {
    if (page || BEGINS.test(line)) close();
    block += line;
  }
  close();
  return out;
}

/** The passage with the place beside each: "같은 항[→제8조제1항]에 따른". */
export function withSamePlaces(text: string, page = false): string {
  let out = '';
  let at = 0;
  for (const x of samePlaces(text, page)) {
    out += `${text.slice(at, x.end)}[→${x.place}]`;
    at = x.end;
  }
  return out + text.slice(at);
}

/** What such a mark is, for the reader of the passage. */
export const SAME_PLACE_NOTE =
  'In brackets with an arrow, as in “같은 항[→제3조제1항]”, stands the place the words before it point at. It is worked out here and is not in the source: name that place in the answer, without the brackets, and never “같은 조” alone.';

/** A mark withSamePlaces wrote. */
export const SAME_PLACE = /\[→(?:[^[\]\n]{0,120}?\s)?제\d+[^[\]\n]{0,40}\]/;
