/**
 * Keeping a voice. An agent that speaks 해요체 does not slip into 합니다체, and one that writes "~다" slips into neither:
 * a reader takes a register that changes from sentence to sentence for text pasted together, which it then is.
 *
 * Models drift toward the register of what they read (a regulation's "~하여야 한다", a manual's "~합니다"). Code finds
 * the sentences that drifted; a model is asked to change their endings and nothing else; and code holds it to that:
 * the same words up to the ending, the same citations, links and figures. A sentence it changed otherwise keeps its
 * own words. Nothing is asked when nothing drifted, and quotations, tables and headings are never touched: a quoted
 * passage keeps the words of its source.
 */
import { z } from 'zod';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { MARKER, sentencesOf } from './sentences.ts';

/** The sentences one call puts right, at the most. */
const AT_ONCE = 40;
/** How far from its end a sentence may change: an ending, not a clause. */
const ENDING_CHARS = 14;

/** A sentence's last words, its marks set aside: citations, emphasis, closing quotes and brackets. */
const endOf = (sentence: string) =>
  sentence
    .replace(/\[@[a-z0-9_]+\]/g, '')
    .replace(/\{\{[^}]*\}\}/g, '')
    .replace(/[\s*_`'"’”」』)）\]:：]+$/u, '')
    .trim();

const FORMAL = /([가-힣])(?:니다|니까)[.!?…]*$/;
/** "~합니다", "~입니까": what stands before the ending closes on ㅂ. "아니다" and "지니다" do not, and are plain. */
const formal = (end: string): boolean => ((FORMAL.exec(end)?.[1] ?? '가').charCodeAt(0) - 0xac00) % 28 === 17;
/** A statement or an invitation in "~다" writing: 있다, 한다, 물어보자. A question or an exclamation is left as it is. */
const PLAIN = /(?:다|(?:[하보두쓰말]|(?<=[ 다])[가주]|(?:챙|남|넘|맡|옮)기|(?:버|기다)리|지키)자)[.]*$/;
// A polite statement; not a noun that ends so (필요, 중요, 주요, 수요, 개요, 강요, 소요).
const POLITE = /(?<![필중주수개강소])요[.!…]*$/u;

/**
 * Whether a sentence leaves its voice: a formal ending ("~합니다", "~입니까") anywhere but in "~다" writing's own, and,
 * for "~다" writing, a polite statement ("~해요."). Only Korean endings are weighed. Pure.
 */
export function drifts(sentence: string, voice: string): boolean {
  // A sentence that ends inside quotation marks ends with the words it quotes, which are not the writer's to change.
  if (/['"’”」』]\s*[.!?…]*\s*(?:\[@[a-z0-9_]+\])*\s*$/.test(sentence.trim())) return false;
  const end = endOf(sentence);
  if (!/[가-힣]$/.test(end.replace(/[.!?…]+$/, ''))) return false;
  if (voice === 'plain') return formal(end) || POLITE.test(end);
  if (voice === 'warm' || voice === 'witty') return formal(end) || PLAIN.test(end);
  return false;
}

const marksOf = (s: string) => [...s.matchAll(/\[@[a-z0-9_]+\]|\[\[[^\]]+\]\]|\{\{[^}]*\}\}/g)].map((m) => m[0]);
const bare = (s: string) => s.replace(/\[@[a-z0-9_]+\]/g, '').trim();

/** Whether `after` is `before` with only its ending changed: the same marks and figures, the same words up to it. Pure. */
export function onlyEndingChanged(before: string, after: string): boolean {
  if (marksOf(before).join() !== marksOf(after).join()) return false;
  if (before.replace(/\D/g, '') !== after.replace(/\D/g, '')) return false;
  const a = bare(before);
  const b = bare(after);
  if (a === b) return false;
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  return a.length - p <= ENDING_CHARS && b.length - p <= ENDING_CHARS;
}

const Restyled = z.object({ sentences: z.array(z.string()).default([]) });

/** A sentence, and before it the words in bold that were said as one of their own: "**The office decides.** Until then …" */
const BOLD_FIRST = /^(\*\*[^*]+[.!?]\*\*(?:\s*\[@[a-z0-9_]+\])*)\s+(\S[\s\S]*)$/;
/** One that leads by a colon to words it quotes: "답변은 이렇게 끝맺는다: “따라서 …”". */
const QUOTES_AFTER = /^([^"“'‘:：]*[가-힣][:：])\s+(["“'‘「『][\s\S]*)$/;
const parts = (sentence: string): string[] =>
  (BOLD_FIRST.exec(sentence) ?? QUOTES_AFTER.exec(sentence))?.slice(1) ?? [sentence];

/**
 * A text with the sentences that left `voice` put back in it, and how many were. `taskId` names the call for its cost.
 * A call that fails leaves the text as it was.
 */
export async function keepVoice(
  text: string,
  voice: string,
  taskId: string,
): Promise<{ text: string; restyled: number }> {
  const lines = text.split('\n');
  const split = lines.map((line) => {
    if (!line.trim() || /^\s*(?:#|>|\||\{\{|\uE010)/.test(line)) return null;
    const prefix = MARKER.exec(line)?.[1] ?? '';
    return { prefix, sentences: sentencesOf(line.slice(prefix.length)).flatMap(parts) };
  });
  const found: Array<{ line: number; index: number; sentence: string }> = [];
  split.forEach((s, line) => {
    s?.sentences.forEach((sentence, index) => {
      if (drifts(sentence, voice)) found.push({ line, index, sentence });
    });
  });
  if (found.length === 0) return { text, restyled: 0 };
  const asked = found.slice(0, AT_ONCE);
  const v = prompts.social.voice;
  let reply: z.infer<typeof Restyled>;
  try {
    reply = await chatJson(
      {
        purpose: 'social.voice',
        taskId,
        maxTokens: Math.min(4000, 200 + asked.reduce((n, f) => n + f.sentence.length, 0) * 2),
        temperature: 0,
        system: v.system(voice),
        user: v.user(asked.map((f) => f.sentence)),
      },
      Restyled,
    );
  } catch (e) {
    log.warn('voice: not restyled', { error: errorMessage(e) });
    return { text, restyled: 0 };
  }
  let restyled = 0;
  asked.forEach((f, k) => {
    const next = reply.sentences[k]?.trim();
    if (!next || !onlyEndingChanged(f.sentence, next) || drifts(next, voice)) return;
    split[f.line]!.sentences[f.index] = next;
    restyled++;
  });
  if (restyled === 0) return { text, restyled };
  const out = lines.map((line, i) => {
    const s = split[i];
    return s && found.some((f) => f.line === i) ? s.prefix + s.sentences.join(' ') : line;
  });
  return { text: out.join('\n'), restyled };
}
