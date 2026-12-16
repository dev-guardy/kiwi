/**
 * Who reviews an important change: an agent of another perspective than the author's.
 *
 * Among the active agents allowed to review, not the author, and whose scope takes in the
 * change's documents, the one whose dispositions suit the need best (agents/params.ts,
 * reviewFit): looking for counter-evidence for new syntheses and disagreements, careful checking
 * for removals, many changes and changed attributions. An agent at work now is preferred to one
 * resting (out of hours, over its daily limit); a paused one is never asked. With nobody to ask,
 * the change follows the publishing policy without an agent's review (review/gate.ts).
 */

import { spendToday } from '../agents/current.ts';
import { restingWhy } from '../agents/dispatch.ts';
import { reviewFit } from '../agents/params.ts';
import type { Profile } from '../agents/profiles.ts';
import { scopedDocuments, unscoped } from '../agents/scope.ts';
import { allAgents } from '../agents/store.ts';

/** Pure: the reviewer among `agents`, or null. `inScope` says whether an agent's scope takes in the change. */
export function pickReviewer(
  agents: Profile[],
  o: {
    authorId: string | null;
    need: 'counter' | 'verify';
    inScope: (p: Profile) => boolean;
    resting: (p: Profile) => boolean;
  },
): Profile | null {
  const able = agents.filter(
    (a) => a.status === 'active' && a.roles.includes('review') && a.id !== o.authorId && o.inScope(a),
  );
  if (able.length === 0) return null;
  const rank = (a: Profile) => [o.resting(a) ? 1 : 0, -reviewFit(a.dispositions)[o.need]] as const;
  return [...able].sort((x, y) => {
    const [rx, fx] = rank(x);
    const [ry, fy] = rank(y);
    return rx - ry || fx - fy || x.id.localeCompare(y.id);
  })[0]!;
}

export async function chooseReviewer(o: {
  authorId: string | null;
  need: 'counter' | 'verify';
  documentIds: string[];
  exclude?: string[];
}): Promise<Profile | null> {
  const agents = (await allAgents()).filter((a) => !o.exclude?.includes(a.id));
  const spend = await spendToday();
  const now = new Date();
  const covered = new Map<string, boolean>();
  for (const a of agents) {
    if (unscoped(a.scope)) covered.set(a.id, true);
    // In scope when its scope takes in at least one of the documents: a reviewer reads what it can.
    else covered.set(a.id, (await scopedDocuments(a.scope, o.documentIds)).length > 0);
  }
  return pickReviewer(agents, {
    authorId: o.authorId,
    need: o.need,
    inScope: (a) => covered.get(a.id) ?? false,
    resting: (a) => restingWhy(a, now, spend.get(a.id)) !== null,
  });
}
