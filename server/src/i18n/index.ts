/**
 * The language of what the server says.
 *
 * Most text on screen belongs to the web client. The server speaks where the words are
 * made from data only it holds: what an agent is doing (put together per viewer, so a
 * title is never inside a sentence written for someone else), search result labels, and
 * the reason a request was refused.
 *
 * Each request names its language: `?lang=` where a header cannot be set (an event
 * stream), otherwise `Accept-Language`. A deployment's DEFAULT_LOCALE answers those who
 * name none. This is the interface language only; the language pages are written in is
 * CONTENT_LANG.
 *
 * English defines the keys (en.ts); every other locale must supply exactly those, which
 * the compiler checks. The terms follow the glossary in web/src/i18n/locales/en/common.ts.
 */
import { config } from '../config.ts';
import { withParticle } from '../util/hangul.ts';
import { en, type Key } from './en.ts';
import { ko } from './ko.ts';

export type Locale = 'en' | 'ko';
export const LOCALES: readonly Locale[] = ['en', 'ko'];
export type Complete = Record<Key, string>;
export type { Key };
/** The stem of a counted pair: "office.fact.pictures" for …_one and …_other. */
export type Counted = { [K in Key]: K extends `${infer Stem}_other` ? Stem : never }[Key];

const DICTIONARIES: Record<Locale, Complete> = { en, ko };

export const isLocale = (v: unknown): v is Locale => v === 'en' || v === 'ko';

export type Vars = Record<string, string | number>;

/**
 * `{name}` is the value; `{name:을/를}` is the value and the Korean particle its ending takes. A mark that
 * closes a quotation goes between the two: `「{name:」을/를}`.
 */
const SLOT = /\{(\w+)(?::([」』”’]?)([^{}/]+)\/([^{}/]+))?\}/g;

function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(SLOT, (whole, name: string, mark?: string, afterConsonant?: string, afterVowel?: string) => {
    if (!(name in vars)) return whole;
    const value = String(vars[name]);
    return afterConsonant && afterVowel ? withParticle(value + mark, afterConsonant, afterVowel) : value;
  });
}

export interface Translate {
  (key: Key, vars?: Vars): string;
  /** A count: `<key>_one` for exactly one where the language has it, `<key>_other` otherwise. `{n}` is the count. */
  n(key: string, count: number, vars?: Vars): string;
  /** Whether there is text for this key: for keys built from data ("office.fact." + name). */
  has(key: string): key is Key;
  locale: Locale;
}

function build(locale: Locale): Translate {
  const dict: Record<string, string | undefined> = DICTIONARIES[locale];
  const source: Record<string, string | undefined> = en;
  const number = new Intl.NumberFormat(locale);
  const t = ((key: Key, vars?: Vars) => fill(dict[key] ?? source[key] ?? key, vars)) as Translate;
  t.n = (key, count, vars) =>
    fill((count === 1 ? dict[`${key}_one`] : undefined) ?? dict[`${key}_other`] ?? source[`${key}_other`] ?? key, {
      n: number.format(count),
      ...vars,
    });
  t.has = (key): key is Key => key in source;
  t.locale = locale;
  return t;
}

const TRANSLATORS: Record<Locale, Translate> = { en: build('en'), ko: build('ko') };

export const translator = (locale: Locale): Translate => TRANSLATORS[locale];

/** What a deployment shows to someone who has not said. */
export const defaultLocale = (): Locale => (isLocale(config.defaultLocale) ? config.defaultLocale : 'en');

/**
 * The language a request asks for. `explicit` is a `lang` parameter; `header` is
 * Accept-Language, read in the order of its weights ("ko-KR,ko;q=0.9,en;q=0.8").
 */
export function localeOf(header: string | null | undefined, explicit?: string | null): Locale {
  const named = explicit?.trim().toLowerCase().split('-')[0];
  if (isLocale(named)) return named;
  if (header) {
    const wanted = header
      .split(',')
      .map((part, order) => {
        const [tag = '', ...params] = part.trim().split(';');
        const q = params.map((p) => /^\s*q=([0-9.]+)\s*$/.exec(p)?.[1]).find(Boolean);
        return { lang: tag.trim().toLowerCase().split('-')[0], q: q === undefined ? 1 : Number(q) || 0, order };
      })
      .filter((w) => w.q > 0)
      .sort((a, b) => b.q - a.q || a.order - b.order);
    for (const w of wanted) if (isLocale(w.lang)) return w.lang;
  }
  return defaultLocale();
}
