/**
 * The language of a text in Latin letters, by the small words no sentence of it does without.
 *
 * Letters tell Korean, Japanese, Russian and Arabic from each other (scriptOf in text.ts), and say nothing of German
 * beside English. Two things are read by it: how a text writes its numbers (notation.ts), and whether a page's lines can
 * be compared with their source word by word (compile/write/carried.ts). Words that are English ones too, whatever
 * they mean, are in no other list. Pure.
 */
import { config } from '../config.ts';
import { scriptOf } from './text.ts';

const SMALL_WORDS: Record<string, string> = {
  en: 'the of and to is for that with are be by this from or at was were it as have has not which will their',
  de: 'der die das und ist nicht mit für von den dem des ein eine einer eines wird werden auf im zu bei nach sind oder als auch durch zum zur aus dass sich',
  fr: 'le la les du et est dans pour que qui une sur aux avec sont par ce cette ces ou dont être au il elle nous vous pas',
  es: 'el la los las del y es para por con una su se más como lo al sus esta este que son ha en',
  it: 'il la gli della del di che per è sono nel alla dei delle con una si le da al dal nella anche questo',
  pt: 'os da do em um uma não dos das ao são com para que por se na no mais como pela pelo ou é',
  nl: 'het een van voor niet zijn wordt op aan de en met dat te bij ook worden naar door uit',
  sv: 'och att det som är av till ett för på den med inte har ska kan eller om från',
  da: 'og at det som er af til et på den med ikke har skal kan eller fra blir bliver ved',
  fi: 'ja ei että ovat tai se kun niin sekä voi myös jos sen',
  pl: 'nie się jest oraz przez dla od na z w do lub są że jak po co który które',
  cs: 'je se na v z že do pro jsou podle nebo jako který které po při být ve',
  hu: 'az és hogy egy nem is meg vagy van ezt volt csak ha mint',
  ro: 'și este în la de cu pe din pentru sunt care sau prin nu ce mai ale',
  tr: 've bir bu için ile olan olarak da de daha veya gibi kadar her',
  id: 'yang dan untuk dengan dari pada ini di ke dalam tidak adalah atau akan oleh',
  vi: 'và của là có cho trong được các một không với những này đã khi người',
};
const OF = new Map<string, string[]>();
for (const [tongue, words] of Object.entries(SMALL_WORDS))
  for (const w of words.split(' ')) OF.set(w, [...(OF.get(w) ?? []), tongue]);

/** Small words found that a language is told by, at the least; and how many of the most a second one has to have beside it. */
const LEAST = 2;
const BESIDE = 0.75;
/** So much of a text tells its language. */
const LOOKED_AT = 20_000;

/** The languages a text may be in: one as a rule, two that share their small words where it is short, none it can be told by. */
export function tonguesOf(text: string): string[] {
  const found = new Map<string, number>();
  for (const w of text
    .slice(0, LOOKED_AT)
    .toLowerCase()
    .match(/\p{Script=Latin}+/gu) ?? [])
    for (const tongue of OF.get(w) ?? []) found.set(tongue, (found.get(tongue) ?? 0) + 1);
  const most = Math.max(0, ...found.values());
  return most < LEAST ? [] : [...found].filter(([, n]) => n >= most * BESIDE).map(([tongue]) => tongue);
}

/** A Korean text has this share of its letters in Hangul, however many foreign names and terms are in it. */
const KOREAN = 0.1;

/** Whether a text is surely in another language than the one the wiki is written in. */
export function notOurs(text: string, own: 'en' | 'ko' = config.contentLang): boolean {
  const looked = text.slice(0, LOOKED_AT);
  if (own === 'ko') {
    const letters = looked.match(/\p{L}/gu)?.length ?? 0;
    return letters > 0 && (looked.match(/\p{Script=Hangul}/gu)?.length ?? 0) < letters * KOREAN;
  }
  const script = scriptOf(looked);
  if (script && script !== 'latin') return true;
  const tongues = tonguesOf(looked);
  return tongues.length > 0 && !tongues.includes('en');
}

/**
 * Whether a name is in letters the wiki's readers do not read as a rule: they can neither tell what it says nor type it.
 * Latin ones are read everywhere, whatever the language.
 */
export function unreadable(name: string, own: 'en' | 'ko' = config.contentLang): boolean {
  const script = scriptOf(name);
  return !!script && script !== 'latin' && !(own === 'ko' && script === 'hangul');
}

/** Whether two texts are surely in different languages. */
export function otherTongue(a: string, b: string): boolean {
  const [one, two] = [tonguesOf(a), tonguesOf(b)];
  return one.length > 0 && two.length > 0 && !one.some((t) => two.includes(t));
}
