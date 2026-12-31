/**
 * The name in a translated title. A wiki shows a source titled in letters its readers do not read by what the title says
 * in their language (glossed.ts), and a small model that has not met a name writes one it has: 별빛도서관 became "Seongbuk
 * Library", another library altogether. How Korean is read is known to the code (util/aloud.ts), so a word that looks like
 * a Korean name and is not heard in the title is asked about by itself, and put right with the letters it is read with.
 * Told beforehand how every title is read, the model spelled out its plain words too.
 */
import { prompts } from '../content/index.ts';
import { chat, extractJson } from '../llm/client.ts';
import { heardIn, koreanAloud, unheardNames } from '../util/aloud.ts';
import { errorMessage, log } from '../util/log.ts';

export interface TitleName {
  /** The title as printed, or the file's name where there is none. */
  title: string;
  translated: string;
  /** The opening of the source: a translation may say whose a document is where the title says only what kind it is. */
  opening: string;
  purpose: string;
  taskId?: string | number;
}

/** A name in the translation, and what the title has in its place. */
export interface Named {
  word: string;
  /** The word of the title, copied. */
  from: string;
  /** How that is read. */
  read: string;
}

/**
 * The words said to be `is`, a name of something else ("other") or the title's own ("name"): only of the words asked
 * about, and only for a part of the title. Pure.
 */
export function namesSaid(
  is: 'other' | 'name',
  translated: string,
  title: string,
  asked: string[],
  said: unknown,
): Named[] {
  const words = (said as { words?: unknown } | null)?.words;
  const out: Named[] = [];
  for (const w of Array.isArray(words) ? (words as Partial<Record<'word' | 'from' | 'is', unknown>>[]) : []) {
    if (w?.is !== is || typeof w.word !== 'string' || typeof w.from !== 'string') continue;
    const word = w.word.trim();
    const from = w.from.trim();
    const read = koreanAloud(from);
    if (!read || from === title.trim() || !title.includes(from)) continue;
    if (translated.includes(word) && asked.some((a) => word.includes(a))) out.push({ word, from, read });
  }
  return out;
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The translation put right as the model wrote it, where it did no more: the wrong names are gone, what is new is heard in
 * the title, and of the other words one at most is missing (a name told by its meaning as well). Otherwise the names are
 * exchanged where they stand. Pure.
 */
export function putRight(translated: string, title: string, wrong: Named[], said: unknown): string {
  const exchanged = wrong.reduce((t, w) => t.replace(w.word, () => w.read), translated);
  const written = (said as { title?: unknown } | null)?.title;
  if (typeof written !== 'string' || !written.trim()) return exchanged;
  const before = wordsOf(wrong.reduce((t, w) => t.replace(w.word, ' '), translated));
  const after = wordsOf(written);
  const added = after.filter((w) => !before.includes(w));
  const lost = before.filter((w) => !after.includes(w));
  return added.length > 0 && added.every((w) => heardIn(w, title)) && lost.length < 2 ? written.trim() : exchanged;
}

/** The translation as it stands, or put right; what was spent on asking. A question that fails leaves it as it is. */
export async function titleWithItsNames(input: TitleName): Promise<{ translated: string; cost: number }> {
  const { title, translated } = input;
  const asked = unheardNames(translated, title, input.opening);
  let cost = 0;
  if (!asked.length) return { translated, cost };
  const ask = async (user: string) => {
    const { system } = prompts.profile.titleNames;
    const { purpose, taskId } = input;
    const res = await chat({ purpose, system, user, json: true, maxTokens: 400, temperature: 0, taskId });
    cost += res.cost;
    return extractJson(res.text);
  };
  try {
    const { user, same, right } = prompts.profile.titleNames;
    const said = await ask(user(title, translated, asked));
    const wrong = namesSaid('other', translated, title, asked, said);
    // Said to be the title's own though it does not sound so: Hyundai is, and Seongnam for 별빛 was said to be as well.
    // Asked about by itself it is told apart.
    for (const n of namesSaid('name', translated, title, asked, said)) {
      const answer = (await ask(same(n.from, n.read, n.word))) as { is?: unknown } | null;
      if (answer?.is === 'another') wrong.push(n);
    }
    if (!wrong.length) return { translated, cost };
    return { translated: putRight(translated, title, wrong, await ask(right(title, translated, wrong))), cost };
  } catch (e) {
    log.warn('the names of a translated title were not checked', { error: errorMessage(e).slice(0, 200) });
    return { translated, cost };
  }
}
