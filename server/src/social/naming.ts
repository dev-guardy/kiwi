/**
 * What a post is called, once it is written. A plan names a post before anything of it is known, and a model naming
 * things in a list names them all alike: of 79 posts of one wiki 70 were called by a question, most of them "X, may one
 * Y?", and half of those in another began with "Master". The line under the title was held to nothing at all, and one in
 * nine said what its post did not.
 *
 * So the name is taken from the text that stands, in one of a few ways dealt by the code (as a post's way of setting out
 * is, blog.ts), and what it gives out is looked for in the text again. A name that is not held by it, or that a page has,
 * is asked for once more; after that the post keeps the one it was planned under, over a line that holds.
 */
import { z } from 'zod';
import { config } from '../config.ts';
import { prompts } from '../content/index.ts';
import { chatJson } from '../llm/client.ts';
import { withoutDashes } from '../util/dashes.ts';
import { sha256 } from '../util/ids.ts';
import { errorMessage, log } from '../util/log.ts';
import { normName } from '../util/text.ts';
import { plainOf } from './ground.ts';

/** The ways of naming (the content pack's `naming.ways`), as often as each stands here. */
const WAYS = ['tells', 'thing', 'tells', 'asks', 'tells'] as const;
export type Way = (typeof WAYS)[number];

/** The most letters of a title and of the line under it, in the content language. */
const MOST = config.contentLang === 'ko' ? { title: 40, dek: 70 } : { title: 75, dek: 120 };
/** How often a name is asked for. */
const TIMES = 3;
/** How much of a text it is named from. */
const TEXT_CHARS = 9000;

const Named = z.object({ title: z.string().default(''), dek: z.string().default('') });
const Judged = z.object({ is: z.string().catch('').default('') });

/** How a post is named, dealt by the name it was planned under: asked for again it is named the same way. Pure. */
export const wayOf = (planned: string): Way =>
  WAYS[Number.parseInt(sha256(`name ${planned}`).slice(0, 8), 16) % WAYS.length]!;

/**
 * Whether a title is of the way asked for, in one piece: no colon, brackets or dash that joins a headline to its
 * explanation, and in Korean no comma that sets a word before its question ("관사, 계속 살아도 될까?"). Pure.
 */
export function wellNamed(title: string, way: Way, ko = config.contentLang === 'ko'): boolean {
  if (title.length < 4 || title.length > (ko ? 40 : 75)) return false;
  if (/[?？]$/.test(title) !== (way === 'asks')) return false;
  if (/[:：()（）—–]/.test(title.replace(/\d[:：]\d/g, ''))) return false;
  if (!ko) return true;
  // "…를 설명하는 글", "… 절차 안내" names the post, not what it tells.
  if (/(?:\s글|안내|정리|소개|가이드)$/.test(title)) return false;
  // Nouns strung together without a space are a heading of a form, not a name anybody would say; a statement has its
  // verb at the end, and what names a thing ends on the noun, not on "when one does it".
  if (/[,，]\s/.test(title) || /[가-힣]{11}/.test(title)) return false;
  return way === 'tells' ? /[다요]$/.test(title) : way === 'thing' ? !/(?:다|요|때|지)$/.test(title) : true;
}

/** Whether the line under a title tells something: not the title again, not what the post does. Pure. */
export const tellsMore = (title: string, dek: string): boolean =>
  !!dek && normName(dek) !== normName(title) && !prompts.social.naming.ofItself.test(dek);

/** Whether the text says what a line over it gives out: twice asked before it is held not to. */
export async function saidBy(text: string, line: string, taskId: string): Promise<boolean> {
  const p = prompts.social.naming;
  for (const temperature of [0, 0.4]) {
    const { is } = await chatJson(
      { purpose: 'social.naming', taskId, maxTokens: 1500, temperature, system: p.held, user: p.line(text, line) },
      Judged,
    );
    if (!/adds/i.test(is)) return true;
  }
  return false;
}

/**
 * A title and the line under it for a written post. `free` tells whether a title is nobody else's yet; `deks` are the
 * lines there are, the first that the text bears out standing where no new name does. `answered` tells whether the post
 * answers a question it would be called by.
 */
export async function namedFrom(
  body: string,
  planned: { title: string; deks: readonly string[] },
  o: { taskId: string; free: (title: string) => boolean; answered?: (question: string) => Promise<boolean> },
): Promise<{ title: string; dek: string }> {
  const p = prompts.social.naming;
  const text = plainOf(body).slice(0, TEXT_CHARS);
  const way = wayOf(planned.title);
  try {
    for (let i = 0; i < TIMES; i++) {
      const reply = await chatJson(
        {
          purpose: 'social.naming',
          taskId: o.taskId,
          maxTokens: 500,
          temperature: 0.3 + i * 0.3,
          system: p.name(p.ways[way]!, MOST),
          user: p.text(text),
        },
        Named,
      );
      const title = withoutDashes(reply.title.trim()).replace(/(?<![.])[.。]$/, '');
      const dek = withoutDashes(reply.dek.trim());
      if (!wellNamed(title, way) || dek.length > MOST.dek * 1.5 || !tellsMore(title, dek)) continue;
      if (!o.free(title)) continue;
      if (!(await saidBy(text, `${title}\n${dek}`, o.taskId))) continue;
      if (way === 'asks' && o.answered && !(await o.answered(title))) continue;
      return { title, dek };
    }
    for (const dek of planned.deks)
      if (tellsMore(planned.title, dek) && (await saidBy(text, dek, o.taskId))) return { title: planned.title, dek };
    return { title: planned.title, dek: '' };
  } catch (e) {
    log.warn('a post not named from its text', { error: errorMessage(e) });
    return { title: planned.title, dek: planned.deks.find((d) => tellsMore(planned.title, d)) ?? '' };
  }
}
