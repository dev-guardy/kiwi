/**
 * The names a question asks about, spelled in the answer as they are in the question.
 *
 * A small model copies a name it has read thirty times and gets one syllable of it wrong: of 145 answers that named one
 * company nine had it misspelt, and a reader who sees the name of what they asked about wrong believes none of the rest.
 * A word of the answer that is one letter off a word of the question, somewhere inside it, and that neither the question
 * nor any passage has, is that word.
 */

/** Shorter words are too often another word ("인상", "인하"). */
const LEAST = 4;
/** What a Korean word may carry after the name: "의", "에서". */
const PARTICLE_MOST = 2;
const WORD = /[\p{L}\p{N}]+/gu;
const LETTERS_LEFT = /[\p{L}\p{N}]+$/u;

const plain = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

/** Whether two words of one length are the same but for one letter, neither the first nor the last. */
function oneOff(a: string, b: string): boolean {
  const [x, y] = [[...a.toLowerCase()], [...b.toLowerCase()]];
  const at = x.flatMap((c, i) => (c === y[i] ? [] : [i]));
  return x.length === y.length && at.length === 1 && at[0]! > 0 && at[0]! < x.length - 1 && !/\d/.test(x[at[0]!]!);
}

/** Puts a word right by the question it answers; the word itself where nothing is wrong with it. Pure. */
export function spellingOf(question: string, passages: string[]): (word: string) => string {
  const names = new Set<string>();
  for (const [w] of question.matchAll(WORD)) {
    const letters = [...w];
    for (let cut = 0; cut <= PARTICLE_MOST; cut++)
      if (letters.length - cut >= LEAST && /\p{L}/u.test(w)) names.add(letters.slice(0, letters.length - cut).join(''));
  }
  const byLength = [...names].sort((a, b) => b.length - a.length);
  let known: string | undefined;
  return (word) => {
    for (const name of byLength) {
      const said = [...word].slice(0, [...name].length).join('');
      if (!oneOff(said, name)) continue;
      known ??= plain([question, ...passages].join(' '));
      if (!known.includes(plain(said))) return name + word.slice(said.length);
    }
    return word;
  };
}

/** Text as it arrives, passed on a whole word at a time. */
export class Spelled {
  private held = '';

  constructor(
    private readonly right: (word: string) => string,
    private readonly show: (text: string) => void,
  ) {}

  push(text: string): void {
    const all = this.held + text;
    this.held = LETTERS_LEFT.exec(all)?.[0] ?? '';
    this.pass(all.slice(0, all.length - this.held.length));
  }

  end(): void {
    this.pass(this.held);
    this.held = '';
  }

  private pass(text: string): void {
    if (text) this.show(text.replace(WORD, this.right));
  }
}
