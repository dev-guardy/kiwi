/**
 * The words names are made of, as the search engine's Korean analyzer takes them apart ("인사총무팀": 인사, 총무, 팀); a name
 * in other letters goes by its words, its capitals and its figures. Kept for the life of the process: names are few, and
 * the same ones come back.
 */
import { asked } from '../content/index.ts';
import { os } from '../search/os.ts';
import { errorMessage, log } from '../util/log.ts';
import { HANGUL } from '../util/text.ts';
import { joins, wordsOf } from './short.ts';

const known = new Map<string, string[]>();
const KNOWN_MOST = 200_000;
const PER_CALL = 400;
/** What stands between two names in one text for the analyzer; no name has it. */
const BETWEEN = '\n';

/** Parts told without the analyzer: words, capitals after small letters, figures from letters. Pure. */
export const partsPlain = (name: string): string[] =>
  name
    .normalize('NFKC')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/(\d+)/g, ' $1 ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

interface Analyzed {
  tokens?: Array<{ token: string; start_offset: number; end_offset: number }>;
}

/** The parts of each name, asked of the analyzer together. Where it is away, a Korean name is one part and its short forms wait. */
export async function partsOf(names: Iterable<string>): Promise<Map<string, string[]>> {
  const all = [...new Set(names)];
  const ask = all.filter((n) => !known.has(n));
  if (known.size + ask.length > KNOWN_MOST) known.clear();
  for (const n of ask) if (!HANGUL.test(n)) known.set(n, partsPlain(n));
  const korean = ask.filter((n) => HANGUL.test(n));
  for (let i = 0; i < korean.length; i += PER_CALL) {
    const batch = korean.slice(i, i + PER_CALL).map((n) => n.replace(/\s+/g, ' '));
    try {
      const text = batch.join(BETWEEN);
      const r = await os<Analyzed>('POST', '/_analyze', {
        tokenizer: { type: 'nori_tokenizer', decompound_mode: 'discard', discard_punctuation: true },
        text,
      });
      let from = 0;
      const cuts = batch.map((n) => {
        const span = [from, from + n.length] as const;
        from += n.length + BETWEEN.length;
        return span;
      });
      let at = 0;
      const parts: string[][] = batch.map(() => []);
      let end = -1;
      for (const t of r.tokens ?? []) {
        // A syllable read as an inflected verb comes as two tokens over one place ("실": 시, ㄹ): it is one part, as written.
        if (t.start_offset < end) continue;
        end = t.end_offset;
        while (at < cuts.length - 1 && t.start_offset >= cuts[at]![1]) at++;
        parts[at]!.push(text.slice(t.start_offset, t.end_offset));
      }
      korean.slice(i, i + PER_CALL).forEach((n, k) => {
        const whole = parts[k]!.join('');
        // Parts that do not add up to the name are no parts of it.
        known.set(n, whole === n.replace(/[^\p{L}\p{N}]+/gu, '') ? parts[k]!.flatMap(partsPlain) : partsPlain(n));
      });
    } catch (e) {
      log.warn('names could not be taken apart', { error: errorMessage(e) });
      return new Map(all.map((n) => [n, known.get(n) ?? partsPlain(n)]));
    }
  }
  return new Map(all.map((n) => [n, known.get(n) ?? partsPlain(n)]));
}

// ───────────────────────── a question ─────────────────────────

/** A word of a question, as the analyzer hears it. */
export interface Heard {
  /** The word without what is hung on it ("인사팀에서": 인사팀), the longest first. */
  stems: string[];
  /** Whether it only asks and names nothing: "누구야", "알려줘", "who", "is". */
  asking: boolean;
  /** What it says is done, as the analyzer has the verb: 쉬 of "쉬는". */
  does?: string[];
  /** Though it names nothing, it says something of what is asked: "가장 많이" of whatever there is most of, "물었어". */
  tells?: boolean;
}
/** Whether a word asks for whoever heads what it stands by. */
export const asksHead = (word: string): boolean => asked.head.includes(word.toLowerCase());
/** The parts of speech that name something (Korean noun kinds, foreign words, figures); all others hold a sentence together. */
const NAMING = /^(?:NNG|NNP|NR|SL|SN|SH|XR|UNKNOWN)/;
const VERB = /^VV/;
/** Of those that name nothing, the ones that say something by themselves: verbs, adjectives, adverbs, and what is counted. */
const TELLING = /^(?:VV|VA|MAG|NNBC)/;
const LIGHT = new Set([...asked.lightVerbs, ...asked.lightWords]);
/** Those a noun has behind it: particles, the copula with its endings, a suffix ("들", "님"). */
const BEHIND = /^(?:J|E|VCP|XSN)/;
/** Letters that can be hung on a name, at the most: "에서는", "이에요". */
const HUNG_MOST = 3;
/** Plain nouns to hang them on, one that ends in a consonant and one that ends in a vowel: a name may be no word of the analyzer's. */
const [CLOSED, OPEN] = ['사람', '나무'];
const closes = (syllable: string) => (syllable.charCodeAt(0) - 0xac00) % 28 > 0;
const hung = new Map<string, boolean>();

interface Tagged {
  detail?: {
    tokenizer?: { tokens?: Array<{ token?: string; start_offset: number; end_offset: number; rightPOS?: string }> };
  };
}

/** The words of a question, each as it is heard in it. Where the analyzer is away, each is what it is. */
export async function hear(question: string): Promise<Map<string, Heard>> {
  const words = [...new Set(wordsOf(question))];
  const out = new Map<string, Heard>();
  const other = words.filter((w) => !HANGUL.test(w));
  const korean = words.filter((w) => HANGUL.test(w));
  const [plainer] = await Promise.all([rootsOf(other), korean.length ? hearKorean(words, korean, out) : null]);
  for (const w of other) {
    const said = w.replace(/['’]s$/i, '');
    const stems = [said, plainer.get(said.toLowerCase()) ?? said].filter((x) => x !== w);
    out.set(w, { stems: [...new Set(stems)], asking: joins(said) });
  }
  // "책임자" asks for whoever heads a unit: what is left of it without its ending ("책임") is a grade in some companies.
  for (const [w, h] of out) {
    const at = [w, ...h.stems].findIndex(asksHead);
    if (at >= 0) out.set(w, { ...h, stems: h.stems.slice(0, at) });
  }
  return out;
}

const roots = new Map<string, string>();
/** English words as a dictionary has them ("managers": manager, "sales": sales), by the engine's KStem (Krovetz, 1993). */
async function rootsOf(words: readonly string[]): Promise<ReadonlyMap<string, string>> {
  const ask = [...new Set(words.map((w) => w.replace(/['’]s$/i, '').toLowerCase()))].filter(
    (w) => /^[a-z]{4,}$/.test(w) && !roots.has(w),
  );
  if (!ask.length) return roots;
  if (roots.size > KNOWN_MOST) roots.clear();
  try {
    const r = await os<Analyzed>('POST', '/_analyze', {
      tokenizer: 'whitespace',
      filter: [{ type: 'stemmer', language: 'light_english' }],
      text: ask.join(' '),
    });
    r.tokens?.forEach((t, i) => {
      if (ask[i]) roots.set(ask[i], t.token);
    });
  } catch (e) {
    log.warn('the words of a question could not be told by their roots', { error: errorMessage(e) });
  }
  return roots;
}

async function hearKorean(words: readonly string[], korean: readonly string[], out: Map<string, Heard>): Promise<void> {
  // Behind a letter or a figure either will do: "L6가", "B2은".
  const ends = (w: string) =>
    Array.from({ length: Math.min(HUNG_MOST, w.length - 1) }, (_, i) => {
      const stem = w.slice(0, w.length - i - 1);
      const last = stem.at(-1)!;
      const nouns = HANGUL.test(last) ? [closes(last) ? CLOSED : OPEN] : [CLOSED, OPEN];
      return { stem, on: nouns.map((n) => n + w.slice(stem.length)) };
    });
  const ask = [...new Set(korean.flatMap((w) => ends(w).flatMap((x) => x.on)))].filter((x) => !hung.has(x));
  try {
    const lines = [words.join(' '), ...ask];
    const r = await os<Tagged>('POST', '/_analyze', {
      tokenizer: { type: 'nori_tokenizer', decompound_mode: 'discard', discard_punctuation: true },
      text: lines.join(BETWEEN),
      explain: true,
      attributes: ['rightPOS'],
    });
    const tokens = r.detail?.tokenizer?.tokens ?? [];
    const within = (from: number, to: number) => tokens.filter((t) => t.start_offset >= from && t.end_offset <= to);
    let at = lines[0]!.length + BETWEEN.length;
    for (const x of ask) {
      const [noun, ...behind] = within(at, at + x.length);
      hung.set(
        x,
        noun?.end_offset === at + CLOSED.length &&
          !!behind.length &&
          behind.every((t) => BEHIND.test(t.rightPOS ?? '')),
      );
      at += x.length + BETWEEN.length;
    }
    at = 0;
    for (const w of words) {
      const own = within(at, at + w.length);
      at += w.length + 1;
      if (korean.includes(w))
        out.set(w, {
          stems: ends(w).flatMap((x) => (x.on.some((o) => hung.get(o)) ? [x.stem] : [])),
          asking: own.length > 0 && own.every((t) => !NAMING.test(t.rightPOS ?? 'UNKNOWN')),
          does: own.flatMap((t) => (t.token && VERB.test(t.rightPOS ?? '') ? [t.token] : [])),
          tells: own.some((t) => TELLING.test(t.rightPOS ?? '') && !LIGHT.has(t.token ?? '')),
        });
    }
  } catch (e) {
    log.warn('a question could not be taken apart', { error: errorMessage(e) });
  }
}
