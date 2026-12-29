/**
 * What a passage in Japanese or Chinese refers to by number: "第十八条第一項", "第二十条の二", "第六十六条、第六十七条",
 * "第七条から第十条まで", "第四章". Whose the article is, the words before it say:
 *
 *   - of the source itself, where nothing is said or "この法律", "本法" is;
 *   - of another, by its name ("行政手続法第二条", "《中华人民共和国刑法》第二百五十三条");
 *   - of one named before and not here ("同法第三条", "法第二十条"): then nothing is read.
 *
 * Read into the places search/numbered.ts names, as part-refs.ts reads those of European languages. Pure.
 */
import { HAN, hanNumber } from './han.ts';
import type { PartRef } from './part-refs.ts';
import { nameNorm } from './refs.ts';

const PLACE = new RegExp(
  `第\\s*(?<no>[${HAN}]{1,9})\\s*(?<rank>[条條章節节])(?:\\s*[の之]\\s*(?<sub>[${HAN}]{1,4})(?!\\s*[項项号號款]))?(?:\\s*第\\s*[${HAN}]{1,4}\\s*[項项款号號])*`,
  'gu',
);
const RANKS: Readonly<Record<string, string>> = {
  条: 'Article',
  條: 'Article',
  章: 'Chapter',
  節: 'Section',
  节: 'Section',
};
/** The kinds of rule a name ends in. */
const KIND =
  '(?:基本法|法律|法|政令|省令|府令|令|規則|规则|条例|條例|規程|规程|規定|规定|办法|辦法|细则|細則|準則|准则|指針|指针|章程|宪法|憲法|法典)';
/** What names another just before: in brackets, or run into the number, its date or number in brackets after it. */
const NOTE = '(?:\\s*[（(][^（）()]{0,60}[)）])?\\s*';
const MARKED = new RegExp(`[《「『](?<name>[^《》「」『』]{2,60})[》」』]${NOTE}(?:的)?$`, 'u');
const NAMED = new RegExp(`(?<name>[\\p{Script=Han}\\p{Script=Katakana}ー]{0,40}${KIND})${NOTE}(?:の|的)?$`, 'u');
const THIS = new RegExp(`(?:この|本)${KIND}(?:の|的)?$`, 'u');
/** "附則第二条": of the supplementary provisions, which count their own articles. */
const SUPPLEMENT = /附\s*[則则](?:の|的)?\s*$/u;
/** Said of one named before: "同法", "法", "新令", "旧法", "前条に規定する法". */
const UNNAMED = new RegExp(`^(?:同|該|该|上记|前記|新|旧|改正(?:前|後)?の?|当該)?${KIND}$`, 'u');
/** Between two of one source. */
const JOINED =
  /^\s*(?:(?<on>から|至|到|乃至|ないし|[~〜～–—-])|[、，,・]|及び|又は|並びに|若しくは|及|和|或者|或|与|與|以及|(?:まで)?(?:、|及び))\s*$/u;
const RANGE_MOST = 20;

export function easternParts(text: string, self: ReadonlySet<string>): Array<PartRef & { at: number }> {
  const out: Array<PartRef & { at: number }> = [];
  let last: { end: number; of?: PartRef['of']; told: boolean; rank: string; n: number } | undefined;
  for (const m of text.matchAll(PLACE)) {
    const g = m.groups!;
    const n = hanNumber(g.no!);
    if (!n) continue;
    const rank = RANKS[g.rank!]!;
    const joined = last && last.rank === rank ? JOINED.exec(text.slice(last.end, m.index)) : null;
    const before = text.slice(Math.max(0, m.index - 120), m.index);
    const ours = THIS.test(before);
    const by = joined || ours ? null : (MARKED.exec(before) ?? NAMED.exec(before));
    const name = by?.groups?.name;
    const unnamed = !!name && UNNAMED.test(name);
    const of = joined ? last!.of : name && !unnamed ? { name: nameNorm(name), printed: name } : undefined;
    const own = !!of && self.has(of.name);
    const told = joined ? last!.told : !unnamed && !SUPPLEMENT.test(before);
    const first = last;
    last = { end: m.index + m[0].length, of, told, rank, n };
    if (!told) continue;
    const start = by && of && !own ? m.index - (before.length - by.index) : m.index;
    const one = { said: text.slice(start, last.end).trim(), ...(of && !own ? { of } : {}), at: m.index };
    if (joined?.groups?.on && first && n > first.n && n - first.n <= RANGE_MOST)
      for (let k = first.n + 1; k < n; k++) out.push({ ...one, place: `${rank} ${k}` });
    out.push({ ...one, place: `${rank} ${n}${g.sub ? `-${hanNumber(g.sub)}` : ''}` });
  }
  return out;
}
