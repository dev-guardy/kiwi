/**
 * A term whose meaning a query asks for: "상관이 뭐야?", "결심고도 뜻", "definition of decision height", or the term by itself.
 *
 * Which terms there are is the sources' to say (segment/defined.ts, indexed with each passage as `defines`): a query is
 * looked up as the term it leaves when the words that only ask are taken off its ends, and where no source defines that,
 * nothing changes. Pure.
 */
import { normName } from '../util/text.ts';
import { PARTICLE } from './places.ts';

/** Words that ask what another word means, at the end of a query; in English at its front as well. */
const ASKS = /^(?:뜻|의미|정의|개념|용어|약자|약어|설명|말|원어|풀네임|의|이란|란)$/;
const ASKS_ENGLISH =
  /^(?:what|what's|whats|is|are|does|do|the|a|an|of|define|definition|meaning|mean|means|term|stand|stands|for|abbreviation|acronym|explain)$/i;

/** The terms a query may be asking the meaning of, in normal form: as typed and as its key words (search/understand.ts), without what only asks. */
export function termsAsked(text: string, key: string): string[] {
  const out = new Set<string>();
  // As typed, up to the last word that says what is asked about: "…기관의 장이 뭐야?" asks for "…기관의 장".
  const typed = text.split(/\s+/).filter(Boolean);
  const lastKey = key.split(/\s+/).at(-1) ?? '';
  const at = lastKey ? typed.findLastIndex((w) => w.startsWith(lastKey)) : -1;
  for (const said of [text, key, typed.slice(0, at + 1).join(' ')]) {
    let words = said
      .replace(/["“”'‘’「」『』?？!.。]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    const keep = () => {
      const last = words.at(-1);
      if (!last) return;
      out.add(normName(words.join(' ')));
      out.add(normName([...words.slice(0, -1), last.replace(/(?:이)?란$/, '')].join(' ')));
      out.add(normName([...words.slice(0, -1), last.replace(PARTICLE, '')].join(' ')));
    };
    keep();
    while (words.length > 1 && (ASKS.test(words.at(-1)!) || ASKS_ENGLISH.test(words.at(-1)!)))
      words = words.slice(0, -1);
    while (words.length > 1 && ASKS_ENGLISH.test(words[0]!)) words = words.slice(1);
    keep();
  }
  return [...out].filter((t) => t.length >= 2);
}
