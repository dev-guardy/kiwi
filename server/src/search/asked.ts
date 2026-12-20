/**
 * What a query asks about, apart from how it asks. Pure.
 *
 * People type questions: "이종현 누구야", "합참의장이 누구인가요", "현재 국방부 장관 알려줘". Matched word for word,
 * the words that ask ("누구야" is 누구 + 이 + 야 to the analyzer) count as much as the name: a roster that names
 * 이종현 and says nothing of 누구 then holds half the words, under the share the lexical search asks for, while any
 * text with 누구 and the copula 이 holds as many. So the lexical search is given the words that say what is asked
 * about (`keyWords`); the meaning search and the cross-encoder keep the question whole, whose intent (who, when,
 * how many) is theirs to weigh.
 *
 * For the character pairs (`.bigram`, `.joined`), a particle at the end of a word is cut as well (`bare`):
 * "진영승은" gives 진영|영승|승은, and the last pair is in no roster. The cut is made where a word is long enough to
 * have one (three syllables or more, two left), so a short noun is never cut, and only in the pairs, where a cut that
 * was a noun's own syllable after all ("전문가" → "전문") loses one pair and the words themselves still count whole.
 */

/** Words that ask, with the endings a question ends them with: who, what, when, where, how, why, which, how much. */
const ASKING =
  /^(?:누구|누가|무엇|뭐|뭔|뭘|무슨|언제|어디|어떻게|어떤|어느|왜|얼마|몇)(?:야|예요|에요|이야|이에요|인가요|인가|인지|입니까|일까요|일까|이죠|죠|지|요|니|냐|나요|가요|나|든|든지|에|에서|서|를|을|가|이|는|은|도|라도|부터|까지|로|으로|이나|인데)?[?？!.]*$/;
/** Asking someone to tell, show or find: "알려줘", "알려 주세요", "설명해 줄래". */
const ASKING_TO =
  /(?:알려|가르쳐|말해|설명해|보여|찾아|정리해|요약해|확인해)\s?(?:줘요|줘|주세요|줄래요|줄래|주라|주십시오|봐요|봐)/g;
/** Words of a request or of talk, and the "now" of a question about who or what is current (its date is the search's). */
const TALK = new Set([
  '좀',
  '혹시',
  '그럼',
  '그러면',
  '궁금해',
  '궁금해요',
  '궁금합니다',
  '부탁해',
  '부탁해요',
  '부탁합니다',
  '해줘',
  '대해',
  '대해서',
  '대하여',
  '관해',
  '관해서',
  '관하여',
  '있어',
  '있나요',
  '있니',
  '있습니까',
  '있는지',
  '돼',
  '되나요',
  '됩니까',
  '되는지',
  '이야',
  '야',
  '요',
  '현재',
  '지금',
  '요즘',
  '오늘',
  '현재의',
  // English, where a question is asked in it.
  'who',
  'whom',
  'what',
  'when',
  'where',
  'which',
  'how',
  'why',
  'is',
  'are',
  'was',
  'were',
  'the',
  'a',
  'an',
  'of',
  'tell',
  'me',
  'about',
  'please',
  'current',
  'currently',
  'now',
  'today',
]);

/** Particles a noun takes at its end, longest first; "님" and "씨" too, which follow a name or a post. */
const PARTICLES = [
  '에게서',
  '으로서',
  '으로써',
  '께서는',
  '에서는',
  '이라고',
  '이라는',
  '께서',
  '에서',
  '에게',
  '한테',
  '으로',
  '이랑',
  '처럼',
  '까지',
  '부터',
  '마다',
  '보다',
  '이나',
  '이란',
  '이야',
  '이고',
  '이며',
  '님은',
  '님이',
  '님의',
  '님께',
  '은',
  '는',
  '이',
  '가',
  '을',
  '를',
  '의',
  '에',
  '와',
  '과',
  '도',
  '만',
  '로',
  '님',
  '씨',
  '야',
];
const HANGUL_WORD = /^[가-힣]+$/;

/** A word without the particle at its end, where it is long enough to have one; else the word. */
export function bare(word: string): string {
  if (!HANGUL_WORD.test(word) || word.length < 3) return word;
  for (const p of PARTICLES)
    if (word.endsWith(p) && word.length - p.length >= 2) return word.slice(0, word.length - p.length);
  return word;
}

/** A word that asks at its end, typed without a space: "합참의장누구야" → "합참의장". */
const ASKED_AT_END =
  /^(.{2,}?)(?:누구|누가|무엇|뭐|언제|어디|얼마)(?:야|예요|에요|이야|이에요|인가요|인가|인지|입니까|일까요|일까|이죠|죠|지|요|니|냐|나요|가요)?$/;

/** The words of a query that say what it asks about; empty when every word only asks. */
export function keyWords(query: string): string {
  const words = query
    .replace(ASKING_TO, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/[?？!]+$/, ''))
    // A word that ends in Hangul, digits inside it or not ("제22보병사단장누구야").
    .map((w) => (/[가-힣]$/.test(w) ? (w.match(ASKED_AT_END)?.[1] ?? w) : w))
    .filter(Boolean);
  return words
    .filter((w) => !ASKING.test(w) && !TALK.has(w.toLowerCase()))
    .join(' ')
    .trim();
}

/** The query as the character pairs read it: its key words, each without its particle. */
export function gramsOf(query: string): string {
  const key = keyWords(query) || query;
  return key.split(/\s+/).filter(Boolean).map(bare).join(' ');
}
