/**
 * Korean as it is read, in Latin letters (the Revised Romanization): "별빛도서관" is Byeolbitdoseogwan.
 *
 * A wiki in English calls a source by what its title says, and a name in it by how it sounds. A small model that has not
 * met the name writes one it has: a library called 별빛 became "Seongbuk Library". Shown how the words are read, it has
 * nothing to guess. Syllables are joined as they are spoken (Jongno, Silla, Gungnip); an ㄴ put between two words is not
 * known here, nor is how a family writes its own name. Pure.
 */
const FIRST = 0xac00;
const INITIAL = 'g kk n d tt r m b pp s ss  j jj ch k t p h'.split(' ');
const VOWEL = 'a ae ya yae eo e yeo ye o wa wae oe yo u wo we wi yu eu ui i'.split(' ');
/** A final consonant: how it closes a syllable, and what of it goes over to the next one where that begins with a vowel. */
const FINAL: ReadonlyArray<readonly [closes: string, stays: string, goes: string]> = [
  ['', '', ''],
  ['k', '', 'g'],
  ['k', '', 'kk'],
  ['k', 'k', 's'],
  ['n', '', 'n'],
  ['n', 'n', 'j'],
  ['n', '', 'n'],
  ['t', '', 'd'],
  ['l', '', 'r'],
  ['k', 'l', 'g'],
  ['m', 'l', 'm'],
  ['l', 'l', 'b'],
  ['l', 'l', 's'],
  ['l', 'l', 't'],
  ['p', 'l', 'p'],
  ['l', '', 'r'],
  ['m', '', 'm'],
  ['p', '', 'b'],
  ['p', 'p', 's'],
  ['t', '', 's'],
  ['t', '', 'ss'],
  ['ng', 'ng', ''],
  ['t', '', 'j'],
  ['t', '', 'ch'],
  ['k', '', 'k'],
  ['t', '', 't'],
  ['p', '', 'p'],
  ['t', '', ''],
];
/** A stop before a nasal is one itself: 국립 is Gungnip. */
const NASAL: Record<string, string> = { k: 'ng', t: 'n', p: 'm' };

const HANGUL_RUN = /[가-힣]+/gu;

/** One word of Hangul as it is read, in small letters. */
function wordAloud(word: string): string {
  const syllables = [...word].map((c) => {
    const at = c.codePointAt(0)! - FIRST;
    return { initial: INITIAL[Math.floor(at / 588)]!, vowel: VOWEL[Math.floor((at % 588) / 28)]!, final: at % 28 };
  });
  let out = '';
  let over: string | undefined;
  for (const [i, s] of syllables.entries()) {
    out += (over ?? s.initial) + s.vowel;
    over = undefined;
    const next = syllables[i + 1];
    let [closes, stays, goes] = FINAL[s.final]!;
    if (next && !next.initial && s.final) {
      out += stays;
      over = goes;
      continue;
    }
    if (next?.initial === 'r') {
      // ㄹ after ㄹ or ㄴ is said double; after any other consonant it is an ㄴ, and what comes before a nasal.
      if (closes === 'l' || closes === 'n') {
        closes = 'l';
        over = 'l';
      } else if (closes) {
        closes = NASAL[closes] ?? closes;
        over = 'n';
      }
    } else if (next?.initial === 'n' && closes === 'l') over = 'l';
    else if (next && 'nm'.includes(next.initial)) closes = NASAL[closes] ?? closes;
    out += closes;
  }
  return out;
}

/** A text with its words of Hangul as they are read, each with a capital; undefined where it has none. */
export function koreanAloud(text: string): string | undefined {
  const read = text.normalize('NFC').replace(HANGUL_RUN, (w) => wordAloud(w).replace(/^./, (c) => c.toUpperCase()));
  return read === text.normalize('NFC') ? undefined : read;
}

const SYLLABLE =
  '(?:kk|tt|pp|ss|jj|ch|[gndrlmbsjktph])?(?:yeo|yae|wae|eui|ae|ya|eo|ye|wa|oe|yo|wo|we|wi|yu|eu|ui|a|e|o|u|i)(?:ng|[kntlmp])?';
const KOREAN_LOOKING = new RegExp(`^(?:${SYLLABLE}){2,}$`);

/** The fewest letters to change for `word` to stand somewhere in `text`. */
function changesToFind(word: string, text: string): number {
  let row = new Array<number>(text.length + 1).fill(0);
  for (const [i, c] of [...word].entries()) {
    const next = [i + 1];
    for (let j = 1; j <= text.length; j++)
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (c === text[j - 1] ? 0 : 1));
    row = next;
  }
  return Math.min(...row);
}

const lettersOf = (text: string) => (koreanAloud(text) ?? '').toLowerCase().replace(/[^a-z]/g, '');

/** Whether a word in Latin letters is heard in a Korean text. A name spelled its own way (Samsung, Pusan) is near enough. */
export function heardIn(word: string, text: string, changed = 0.3): boolean {
  const read = lettersOf(text);
  return read !== '' && changesToFind(word.toLowerCase(), read) <= word.length * changed;
}

/**
 * The words of a translated title that are written as Korean names are and are not heard in the Korean one: "Seongnam" for
 * 별빛도서관. The opening of the text may have the name where the title does not; a long text has something like almost any
 * word, so there it must be the word but for a letter. An English word can look like a name (Union, Meeting): what is
 * found here is asked about, not struck out.
 */
export function unheardNames(translated: string, title: string, opening = ''): string[] {
  if (!koreanAloud(title)) return [];
  const words = translated.match(/\b[A-Z][a-z]{4,}\b/g) ?? [];
  return [...new Set(words)].filter(
    (w) => KOREAN_LOOKING.test(w.toLowerCase()) && !heardIn(w, title) && !heardIn(w, opening, 0.15),
  );
}
