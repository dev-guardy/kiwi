/**
 * How a name sounds, so that one written in Hangul is known as the same name written in Latin letters.
 *
 * A report in English writes of "Helios" and "GRX", and somebody asks in Korean what "헬리오스" or "지알엑스" sold. The two
 * share no letter, and of questions that named what they ask about so, 74% found the passage that answers them, against 98%
 * with the name in the letters of the source. A model that searches by meaning knows how the largest companies are called in
 * both; the wiki is about the others.
 *
 * Korean writes a foreign word by its sound, a syllable to each consonant. So a name is read as its consonants, those that
 * are written alike under one sign (r and l, b and p and f and v), with the vowels between them, which are compared
 * loosely: "a" is ㅏ, ㅐ, ㅔ or ㅓ. An abbreviation is spelled by the names of its letters (지, 알, 엑스). Pure.
 */

/** The consonants of a word, each a sign for those that sound alike in the other script, and the vowels before and after them. */
export interface Sound {
  /** L r·l, P b·p·f·v, T t·d, K k·g·c·q, S s·z·j·ch·sh, N n·ng, M m. An h is not written. */
  key: string;
  /** What stands before the first consonant and after each: one more than there are consonants. */
  vowels: string[];
  /** After how many of its consonants an h is said: it has no sign of its own, for half of them are silent. */
  breath: number[];
  /** Of each consonant, "+" where it is a hard one (ㅋ, k), "-" a soft one (ㄱ, g), "?" where that is not told. */
  force: string;
}

const ONSET = 'KKNTTLMPPSS-SSSKTP-';
const ONSET_FORCE = '-??-???-???????+++?';
/** The consonants a syllable ends in, in the order of their code points; the first of a pair is the one that is said. */
const CODA = '-KKKNNNTLKMPLLPLMPPTTNTTKTP-';
/** Every vowel by the ones it may stand for: ㅑ as ㅏ, ㅘ as ㅗ or ㅏ. ㅡ is only there to carry a consonant. */
const NUCLEUS = [
  'a',
  'e',
  'a',
  'e',
  'v',
  'e',
  'v',
  'e',
  'o',
  'oa',
  'oe',
  'oe',
  'o',
  'u',
  'uv',
  'ue',
  'ui',
  'u',
  '',
  'i',
  'i',
];

/** How a word written in Hangul sounds; undefined for one with anything else in it. */
export function soundOfHangul(word: string): Sound | undefined {
  let key = '';
  const vowels = [''];
  const breath: number[] = [];
  let force = '';
  for (const ch of word) {
    const at = ch.charCodeAt(0) - 0xac00;
    if (at < 0 || at > 11171) return undefined;
    const onset = ONSET[Math.floor(at / 588)]!;
    const coda = CODA[at % 28]!;
    if (ch.normalize('NFD')[0] === 'ᄒ') breath.push(key.length);
    // "플랫폼", "밸런스": the l that ends one syllable and begins the next is one.
    if (onset !== '-' && !(onset === 'L' && key.endsWith('L') && vowels.at(-1) === '|')) {
      key += onset;
      force += ONSET_FORCE[Math.floor(at / 588)]!;
      vowels.push('');
    }
    vowels[vowels.length - 1] = vowels.at(-1)!.replace('|', '') + NUCLEUS[Math.floor((at % 588) / 28)]!;
    if (coda !== '-') {
      key += coda;
      force += '?';
      vowels.push('|');
    }
  }
  return { key, vowels: vowels.map((v) => v.replace('|', '')), breath, force };
}

/** What letters are said as, the longest first; an upper-case letter is a sign, a lower-case one a vowel, nothing is not said. */
const SAID: Array<[RegExp, string]> = [
  [/^kn/, 'N'],
  [/^wr/, 'L'],
  [/^ps/, 'S'],
  [/^x/, 'S'],
];
const WITHIN: Array<[RegExp, string | string[]]> = [
  [/^tch/, 'S'],
  [/^sch/, 'S'],
  [/^ch/, ['S', 'K']],
  [/^sh/, 'S'],
  [/^ph/, 'P'],
  [/^th/, ['T', 'S']],
  [/^gh(?=t|s|$)/, ''],
  [/^ck/, 'K'],
  [/^dg(?=[ei])/, 'S'],
  [/^t(?=i[ao])/, 'S'],
  [/^tz/, 'S'],
  [/^ts/, 'S'],
  [/^sc(?=[eiy])/, 'S'],
  [/^ng(?![aeiouy])/, 'N'],
  [/^(?:ll|rr|rl)/, 'L'],
  // An r after a vowel is written only where a vowel follows it: "Partner" is 파트너.
  [/^r(?![aeiouy])/, 'r'],
  [/^[lr]/, 'L'],
  [/^(?:bb|pp|ff|[bpfv])/, 'P'],
  [/^(?:tt|dd|[td])/, 'T'],
  [/^c(?=[eiy])/, 'S'],
  [/^g(?=[eiy])/, ['S', 'K']],
  [/^x/, 'KS'],
  [/^(?:cc|kk|gg|[ckgq])/, 'K'],
  [/^(?:ss|zz|[szj])/, 'S'],
  [/^mm?/, 'M'],
  [/^nn?/, 'N'],
  [/^[hw]/, ''],
  [/^[aeiouy]/, 'v'],
];
/** Korean writes a hard consonant and a soft one apart, all but the hissing ones: "클라우드" is no "Growth". */
const forceOf = (sign: string, said: string): string =>
  !'KPT'.includes(sign) || said.startsWith('th') ? '?' : /^[bdgv]/.test(said) ? '-' : '+';
/** Ways of saying one word, at the most: "ch" and "g" are said in two. */
const WAYS_MOST = 4;

/** How a word written in Latin letters may sound; nothing for one with other marks in it. */
export function soundsOfLatin(word: string): Sound[] {
  const w = word
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s'’-]+/g, '');
  if (!/^[a-z]+$/.test(w)) return [];
  let ways: Sound[] = [{ key: '', vowels: [''], breath: [], force: '' }];
  for (let i = 0; i < w.length; ) {
    const rest = w.slice(i);
    const [rule, said] = [...(i === 0 ? SAID : []), ...WITHIN].find(([r]) => r.test(rest))!;
    const length = rule.exec(rest)![0].length;
    const last = w[i - 1] ?? '';
    const next: Sound[] = [];
    if (rest[0] === 'h') ways = ways.map((way) => ({ ...way, breath: [...way.breath, way.key.length] }));
    for (const way of ways)
      for (const as of [said].flat()) {
        if (as === 'v') next.push({ ...way, vowels: [...way.vowels.slice(0, -1), way.vowels.at(-1)! + rest[0]] });
        // An r at the end of a syllable is not said; after a consonant it is.
        else if (as === 'r')
          next.push(
            /[aeiouy]/.test(last)
              ? way
              : { ...way, key: `${way.key}L`, force: `${way.force}?`, vowels: [...way.vowels, ''] },
          );
        else
          next.push({
            ...way,
            key: way.key + as,
            force: way.force + [...as].map((sign, k) => (k ? '?' : forceOf(sign, rest))).join(''),
            vowels: [...way.vowels, ...[...as].map(() => '')],
          });
      }
    ways = [...new Map(next.map((x) => [x.key, x])).values()].slice(0, WAYS_MOST);
    i += length;
  }
  return ways;
}

/** The vowels of Hangul a Latin one is written as; and those of two of them written together ("oo", "ou", "au"). */
const AS_HANGUL: Record<string, string> = { a: 'aev', e: 'eiv', i: 'iv', o: 'oav', u: 'uv', y: 'i' };
const TOGETHER: Array<[RegExp, string]> = [
  [/oo|ou/, 'u'],
  [/au/, 'o'],
];
/** The names of these letters begin with ㅔ, and so does a word that begins with one before another consonant: "Nvita" is 엔비타. */
const LETTER_FIRST = /^[NMLSP]$/;

/** Whether the vowels between two consonants may be the same ones. A vowel of Latin letters may be silent, one of Hangul is not. */
function alike(hangul: string, latin: string): boolean {
  if (!latin) return !hangul;
  if (!hangul) return /^[eou]$/.test(latin);
  const as = [...latin].map((l) => AS_HANGUL[l]).join('') + TOGETHER.map(([r, v]) => (r.test(latin) ? v : '')).join('');
  return [...hangul].some((h) => as.includes(h));
}

/** With fewer consonants than this, an h among them, a word sounds like too many others. */
const LEAST = 3;
export const tellsEnough = (s: Sound): boolean => s.key.length + s.breath.length >= LEAST;
/** From this many on, one of the vowels may differ, or one be hard where the other is soft; and how alike they are at least. */
const SURE = 5;
const ALIKE = 0.5;

/** What each vowel is written as most often: of two names that may both be meant, the one nearer to that is. */
const FIRST: Record<string, string> = { a: 'ae', e: 'ei', i: 'i', o: 'o', u: 'uv', y: 'i' };
const apart = (hangul: string, latin: string): number =>
  Math.abs(hangul.length - latin.length) +
  [...latin].filter((l, i) => hangul[i] && !FIRST[l]!.includes(hangul[i]!)).length;

/**
 * How alike a word in Hangul and one in Latin letters sound, for the nearest of several to be taken; 0 where they are two
 * words. An h that Hangul writes has to be there: "헬리오스" is no "Alias".
 */
export function soundAlike(hangul: Sound, latin: Sound): number {
  if (hangul.key !== latin.key || !tellsEnough(hangul)) return 0;
  if (hangul.breath.some((i) => !latin.breath.includes(i))) return 0;
  const off = hangul.vowels.filter(
    (v, i) =>
      !alike(v, latin.vowels[i]!) && !(i === 0 && v === 'e' && !latin.vowels[0] && LETTER_FIRST.test(latin.key[0]!)),
  ).length;
  const hard = [...hangul.force].filter((f, i) => f !== '?' && latin.force[i] !== '?' && f !== latin.force[i]).length;
  if (off + hard > (hangul.key.length >= SURE ? 1 : 0)) return 0;
  const like = 1 / (1 + off + hard + hangul.vowels.reduce((n, v, i) => n + apart(v, latin.vowels[i]!), 0) / 6);
  return like >= ALIKE ? like : 0;
}

/** Whether two words in Hangul are one foreign word spelled in two ways: 테크노스, 테크노즈. */
export const spelledAlike = (a: Sound, b: Sound): boolean =>
  a.key.length > LEAST && a.key === b.key && a.vowels.join('.') === b.vowels.join('.');

/**
 * Syllables hardly any word of Korean's own has: a word with some of them is written by the sound of a foreign one, and only
 * such a word is looked for under another spelling. By its consonants alone "생산" is as good as "Sensing".
 */
const FOREIGN = new Set(
  '스트프레크플브링테카콜베션블퍼케밸랩엔슬팅페윈널빌슈딩벡셀메섹셔컴퓨컨롤릴티랭멘컬웨핑폰뉴벨럿즈픽셉센램롭휠펠샤킨톰템젠롯젝헥랜콱퀴텔켓셋몬펄빅랙덱벅칵핏뱅딘홉밍델렐퀸헤롬샌엘헬콥풋캠믹봇릿잭렉톤팬킷틸튜톨펫탭턴첼윌폴콤콘켄캐캡캣챗칩팩팝펜핀핸햄넥닉닝닌넬넷낸냅댄덴뎀딜딥렌렘렛룩룸룹릭맥멜멤뮤벳벤뷰셰쇼숍슨싱썬앤앱웹윙쥬칸캔켈쿠쿼퀄퀀큐클킹드니론틱',
);
const FOREIGN_SHARE = 1 / 4;
/** Of 드, which verbs have as well: "만드는", "알려드립니다". */
const OWN_ENDING = /드(?=[는시세려러립렸])/g;

/**
 * Whether a word in Hangul looks to be a foreign one written by its sound. One of three consonants needs two such
 * syllables: "반드시" has one, and sounds like "Pounds".
 */
export function writtenBySound(word: string, sound = soundOfHangul(word)): boolean {
  const letters = [...word];
  const foreign = [...word.replace(OWN_ENDING, '')].filter((c) => FOREIGN.has(c)).length;
  return !!sound && foreign >= (sound.key.length > LEAST ? 1 : 2) && foreign >= letters.length * FOREIGN_SHARE;
}

/** Letters by the names Korean calls them. */
const LETTERS: Record<string, string> = {
  에이치: 'H',
  에이취: 'H',
  더블유: 'W',
  더블류: 'W',
  에이: 'A',
  에프: 'F',
  제이: 'J',
  케이: 'K',
  에스: 'S',
  브이: 'V',
  엑스: 'X',
  와이: 'Y',
  제트: 'Z',
  아이: 'I',
  아르: 'R',
  비: 'B',
  씨: 'C',
  시: 'C',
  디: 'D',
  이: 'E',
  지: 'G',
  엘: 'L',
  엠: 'M',
  엔: 'N',
  오: 'O',
  피: 'P',
  큐: 'Q',
  알: 'R',
  티: 'T',
  유: 'U',
};
/** Those that are hardly anything but a letter: "유지" is no "UG", and "이유" no "EU". */
const ONLY_LETTERS = /에이치|에이취|더블[유류]|에이|에프|제이|케이|에스|브이|엑스|와이|제트|엘|엠|엔|큐/;
const NAMES = Object.keys(LETTERS).sort((a, b) => b.length - a.length);

/** The letters a word is spelled out as from its beginning, with what is left of it, the most letters first. */
function* spelledFrom(word: string): Generator<{ letters: string; rest: string }> {
  for (const name of NAMES)
    if (word.startsWith(name)) {
      const rest = word.slice(name.length);
      if (rest) for (const more of spelledFrom(rest)) yield { letters: LETTERS[name]! + more.letters, rest: more.rest };
      yield { letters: LETTERS[name]!, rest };
    }
}

/** An abbreviation spelled out in Hangul, as its letters ("지알엑스": GRX); undefined for any other word. */
export function lettersOf(word: string): string | undefined {
  if (!ONLY_LETTERS.test(word)) return undefined;
  for (const { letters, rest } of spelledFrom(word)) if (!rest && letters.length > 1) return letters;
  return undefined;
}

/**
 * What it may be an abbreviation of, the most letters first: the word itself, or its beginning where a name of two syllables
 * at least goes on ("지알엑스상사" is GRX and 상사). A beginning of two syllables is one only
 * where no other word begins so: "엔지니어" is no NG.
 */
export function lettersFirst(word: string): Array<{ letters: string; said: string }> {
  if (!ONLY_LETTERS.test(word)) return [];
  const out = new Map<string, { letters: string; said: string }>();
  for (const { letters, rest } of spelledFrom(word)) {
    const said = word.slice(0, word.length - rest.length);
    const whole = !rest || (rest.length > 1 && (said.length > 2 || /^[엘엠]/.test(said)));
    if (letters.length > 1 && whole && ONLY_LETTERS.test(said) && !out.has(said)) out.set(said, { letters, said });
  }
  return [...out.values()];
}
