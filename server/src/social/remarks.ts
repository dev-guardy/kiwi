/**
 * What an agent has on its desk stays there: what a check says of a sentence, and what its instructions call its papers.
 *
 * What a check says about a sentence stays out of it. Given a sentence to put right, the model that checks also speaks
 * of its work there: "(note: this rests on what a contributor thinks)" after the stop, a source and its date in
 * brackets, "that readers may post is not in the evidence" where the claim should have gone. In a post those read as
 * the writer's own, and nobody writes so.
 */

import { support } from '../compile/amend.ts';
import { citedIds } from '../compile/markup.ts';
import { isTableRow } from '../compile/write/lines.ts';
import { sentencesOf } from './sentences.ts';

/** Words in brackets, with what stands before them and the stop after them. */
const ASIDE = /(\s*)\(([^()\n]{6,})\)(\s*[.。])?/g;
/** The end of a sentence before such brackets: they are a sentence of their own, about the one before. */
const CLOSED = /[.!?。！？]["'”’」』]*(?:\s*\[@[a-z0-9_]+\])*\s*$/;
/** How much of the words in brackets a passage must hold for them to be a condition it sets: "(ships with two crews excepted)". */
const HELD = 0.6;
/** A sentence that says of a claim that nothing bears it out. */
const UNFOUND =
  /(?:근거|제공된 자료|주어진 자료|본문|원문)에(?:는|서|서는)?\s?(?:없|나오지|나와 있지|확인되지|찾을 수)|\b(?:evidence|passages?|sources? given)\b[^.]{0,30}\b(?:do(?:es)?(?: not|n't) (?:say|state|mention|support|show|give|specify)|is silent)\b|\bnot (?:stated|found|given|supported) (?:in|by) the (?:evidence|passages?|sources?)\b/i;

/** The check's lines without what it says there of its own work. `textOf` gives the words of a passage. Pure. */
export function unremarked(
  written: readonly string[],
  checked: ReadonlyArray<string | null>,
  textOf: (id: string) => string | undefined,
): Array<string | null> {
  return checked.map((now, i) => {
    const was = written[i] ?? '';
    if (!now || now === was || isTableRow(now)) return now;
    if (UNFOUND.test(now) && !UNFOUND.test(was)) return null;
    const source = citedIds(now)
      .flatMap((id) => textOf(id) ?? [])
      .join('\n');
    const line = now.replace(ASIDE, (whole, _gap: string, said: string, stop: string | undefined, at: number) => {
      if (was.includes(said)) return whole;
      const before = now.slice(0, at);
      // "(Under the rules of 2015) the pension …": whose words they are, said before the sentence.
      if (!before.trim()) return `${said.replace(/,\s*$/, '')},`;
      if (CLOSED.test(before)) return '';
      return support(said, source) >= HELD ? whole : (stop ?? '').trim();
    });
    return line.trim() ? line : null;
  });
}

/** What the writer's instructions call what they hold ("[자료]", "[Sources]"), and not a link's words. */
const LABELS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\[자료\]\s+(?=[「『“‘"'])/g, ''],
  [/(?<=(?:확인한|찾은|찾아본|살펴본|검토한|읽은)\s)\[자료\](?!\()/g, '자료'],
  [/(?:(?:현재|지금)\s+)?(?:(?:주어진|제공된|제시된|주신)\s+)?\[자료\](?!\()/g, '찾아본 자료'],
  [
    /\[(글|글 제목|질문|답|댓글|문장|절|기획|이미 달린 답)\](?=(?:에|의|은|는|이|가|을|를|도|만|과|와|로|으로)(?:[가-힣]|\s))/g,
    '$1',
  ],
  [/(?:\bthe\s+)?\[sources\](?!\()/gi, 'the sources I found'],
  [/(?:\bthe\s+)?\[passages\](?!\()/gi, 'the passages I found'],
  [/\bthe\s+\[(post|question|comment|answer|title|text)\](?!\()/gi, 'the $1'],
];
/** The same without brackets, in a sentence that cites nothing: one that cites may tell of papers handed in somewhere. */
const HANDED: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?:(?:현재|지금)\s+)?(?:주어진|제공된|제시된|주신)\s+(자료)(?:\s?조각)?(?=[에로만엔]|\s어디)/g, '찾아본 $1'],
  [/\b(the)\s+(?:provided|supplied|given)\s+(sources?|passages?|materials?|excerpts?|documents?)\b/gi, '$1 $2 I found'],
];

/** "시행령 조각이", a passage of it as the instructions say, without that word and with the particle its noun takes. */
const PIECE =
  /(자료|법령|문서|원문|시행령|시행규칙|훈령|예규|조문|규정)\s?조각(이|은|을|과|으로|의|도|만|에(?:는|도|서|서는)?)(?=[\s,.])/g;
const AFTER_VOWEL: Record<string, string> = { 이: '가', 은: '는', 을: '를', 과: '와', 으로: '로' };
const ofIt = (_all: string, noun: string, particle: string): string =>
  noun + ((noun.charCodeAt(noun.length - 1) - 0xac00) % 28 ? particle : (AFTER_VOWEL[particle] ?? particle));

/** A text that calls what its writer was given by names its reader knows. Pure. */
export function inReadersWords(text: string): string {
  const put = (s: string, list: typeof LABELS) => list.reduce((t, [r, to]) => t.replace(r, to), s);
  return text
    .split('\n')
    .map((line) =>
      sentencesOf(line).reduce((l, s) => {
        const named = put(s, LABELS);
        const said = citedIds(s).length ? named : put(named, HANDED).replace(PIECE, ofIt);
        return said === s
          ? l
          : l.replace(s, () => said.replace(/^[a-z]/, (c) => (/^\s*[a-z]/.test(s) ? c : c.toUpperCase())));
      }, line),
    )
    .join('\n');
}
