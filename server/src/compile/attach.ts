/**
 * Where the passages a new edition brings go, asked a window at a time.
 *
 * Asked about all at once, a long document's answer did not fit one reply, and the same question asked again was cut at
 * the same place: 150,000 tokens read three times over, and the edition left unplanned. A window holds as many
 * passages as an answer has room to place, the next is told what the last made of the pages (the new ones with it, what
 * each carries by now), and one whose answer is cut all the same is asked in halves.
 */
import { TruncatedError } from '../llm/client.ts';
import { log } from '../util/log.ts';
import { normName } from '../util/text.ts';

/** Passages asked about at once. A new page's title and summary come with each passage placed on it: some 60 tokens a passage at most. */
export const ATTACH_AT_ONCE = 80;
/** Room for the answer. */
export const ATTACH_REPLY_MAX = 6000;
/** How many times a window whose answer was cut is halved before the plan fails. */
const HALVINGS = 4;

/** A page the passages can be put on: one there is, or one an earlier window proposed. */
export interface OpenPage {
  name: string;
  descriptor: string;
  tokens: number;
}
interface Placed {
  segment: number;
  /** Its place in the list of pages, from 1. */
  topic?: number;
  new?: { title: string; summary: string };
}
interface Concept {
  name: string;
  aliases: string[];
  segments: number[];
}
interface Answer<C, K> {
  assign: Placed[];
  concepts: C[];
  skip: K[];
}

/** Passages in order, in windows of at most so many passages and so many tokens. */
export function attachWindows<S extends { tokens: number }>(passages: S[], tokens: number): S[][] {
  const out: S[][] = [];
  let held = 0;
  for (const s of passages) {
    const last = out.at(-1);
    if (!last || last.length >= ATTACH_AT_ONCE || held + s.tokens > tokens) {
      out.push([s]);
      held = s.tokens;
    } else {
      last.push(s);
      held += s.tokens;
    }
  }
  return out;
}

export async function attachPassages<S extends { tokens: number }, C extends Concept, K>(o: {
  passages: S[];
  /** The number a passage is shown under. */
  numberOf: (s: S) => number;
  pages: OpenPage[];
  /** Tokens of passages one question may carry. */
  windowTokens: number;
  ask: (passages: S[], pages: OpenPage[]) => Promise<Answer<C, K>>;
}): Promise<Answer<C, K>> {
  const pages = o.pages.map((p) => ({ ...p }));
  const all: Answer<C, K> = { assign: [], concepts: [], skip: [] };
  const take = (win: S[], answer: Answer<C, K>) => {
    const tokensOf = new Map(win.map((s) => [o.numberOf(s), s.tokens]));
    // The list as this window was shown it: a page it proposes comes after, for the next.
    const shown = pages.length;
    const proposed = new Map(pages.slice(o.pages.length).map((p) => [normName(p.name), p]));
    for (const a of answer.assign) {
      const tokens = tokensOf.get(a.segment);
      if (tokens === undefined) continue;
      const page = a.topic && a.topic <= shown ? pages[a.topic - 1] : undefined;
      if (page) {
        page.tokens += tokens;
        all.assign.push(
          a.topic! <= o.pages.length
            ? { segment: a.segment, topic: a.topic }
            : { segment: a.segment, new: { title: page.name, summary: page.descriptor } },
        );
      } else if (a.new) {
        const key = normName(a.new.title);
        let fresh = proposed.get(key);
        if (!fresh) {
          fresh = { name: a.new.title.trim(), descriptor: a.new.summary.trim(), tokens: 0 };
          proposed.set(key, fresh);
          pages.push(fresh);
        }
        fresh.tokens += tokens;
        all.assign.push({ segment: a.segment, new: a.new });
      }
    }
    for (const c of answer.concepts) {
      const same = all.concepts.find((x) => normName(x.name) === normName(c.name));
      if (same) {
        same.segments.push(...c.segments);
        same.aliases.push(...c.aliases);
      } else all.concepts.push({ ...c, segments: [...c.segments], aliases: [...c.aliases] });
    }
    all.skip.push(...answer.skip);
  };
  const place = async (win: S[], depth: number): Promise<void> => {
    let answer: Answer<C, K>;
    try {
      answer = await o.ask(win, pages);
    } catch (e) {
      if (!(e instanceof TruncatedError) || win.length < 2 || depth >= HALVINGS) throw e;
      log.info('new passages were placed in halves: the answer did not fit one reply', { passages: win.length });
      const half = Math.ceil(win.length / 2);
      await place(win.slice(0, half), depth + 1);
      await place(win.slice(half), depth + 1);
      return;
    }
    take(win, answer);
  };
  for (const win of attachWindows(o.passages, o.windowTokens)) await place(win, 0);
  return all;
}
