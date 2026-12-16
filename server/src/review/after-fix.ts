/**
 * What a proposal records about its own words, brought up to date after a review changed them
 * (review/task.ts).
 *
 * Approving publishes the proposal's stored links and meta with its text (compile/approve.ts).
 * Left as the writer stored them, a fix that took a sentence out would publish a link to a page
 * the text no longer names, an amendment trail whose mark is gone, an earlier clause nothing cites,
 * or a line credited to a person that a reviewer rewrote.
 *
 * Only what follows from the words is derived again, the way the writer derives it
 * (compile/write/publish.ts) and the way publishing part of a proposal does (approve.ts, partOf). The rest
 * of the record (aliases, questions, categories, the agent that wrote it) is about the page, not
 * its sentences, and is kept.
 */
import { type HumanRecord, standing, standingStale } from '../compile/human.ts';
import { citedIds, extractLinks, markIds } from '../compile/markup.ts';
import { normName } from '../util/text.ts';

export interface Link {
  target: string;
  display?: string;
  topicId?: string | null;
}

type Meta = HumanRecord & { amendments?: Array<{ id: string }>; earlier?: string[] } & Record<string, unknown>;

export function afterFix(
  before: { summary: string; links: Link[]; meta: Record<string, unknown> | null },
  text: { summary: string; body: string },
): { links: Link[]; meta: Record<string, unknown> } {
  // A name the writer had resolved to a page keeps it; one the fix brought in is left to the links pass
  // (compile/links.ts), as the writer leaves a name it was not offered.
  const known = new Map(before.links.map((l) => [normName(l.target), l.topicId ?? null]));
  const links = [...new Map(extractLinks(text.body).map((l) => [normName(l.target), l])).entries()].map(
    ([norm, l]) => ({ ...l, topicId: known.get(norm) ?? null }),
  );

  const m = (before.meta ?? {}) as Meta;
  const { human: _h, human_stale: _s, amendments: _a, earlier: _e, ...rest } = m;
  const live = new Set(markIds(text.body));
  const cited = new Set(citedIds(`${text.summary}\n${text.body}`));
  // The lead stays a person's only while it reads as they wrote it.
  const kept = m.human
    ? {
        human: {
          lines: m.human.lines,
          ...(m.human.summary && text.summary === before.summary ? { summary: m.human.summary } : {}),
        },
      }
    : undefined;
  const human = standing(kept, text.body);
  const stale = standingStale(m.human_stale, human);
  const earlier = (m.earlier ?? []).filter((id) => cited.has(id));
  return {
    links,
    meta: {
      ...rest,
      ...(m.amendments ? { amendments: m.amendments.filter((a) => live.has(a.id)) } : {}),
      ...(earlier.length ? { earlier } : {}),
      ...(human ? { human } : {}),
      ...(stale.length ? { human_stale: stale } : {}),
    },
  };
}
