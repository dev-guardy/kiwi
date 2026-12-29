import {
  type AgentState,
  type AgentVerb,
  counted,
  documentSubject,
  type Fact,
  logDone,
  report,
  type Subject,
  versionSubject,
} from '../agents/activity.ts';
import { trialTask } from '../agents/trial.ts';
import { discoverTask } from '../compile/editorial.ts';
import { patrolTask } from '../compile/patrol.ts';
import { planTask } from '../compile/plan.ts';
import { unnameTask } from '../compile/unnamed.ts';
import { writeTask } from '../compile/write/task.ts';
import { fileTask } from '../drive/librarian.ts';
import { linkTask } from '../ingest/link-task.ts';
import { parseTask } from '../ingest/parse-task.ts';
import { profileTask, relateTask } from '../ingest/profile-task.ts';
import { claimsTask } from '../knowledge/claims.ts';
import { challengeTask } from '../knowledge/debate.ts';
import { reconsiderTask } from '../knowledge/reconsider.ts';
import { revisitTask } from '../knowledge/revisit.ts';
import { peopleTask } from '../people/task.ts';
import { recordsTask } from '../records/task.ts';
import { themesTask } from '../records/themes.ts';
import { organiseTask } from '../review/organise.ts';
import { reviewTask } from '../review/task.ts';
import { indexDocument } from '../search/indexer.ts';
import { reindexTask } from '../search/rebuild.ts';
import { postTask } from '../social/blog.ts';
import { replyTask } from '../social/comments.ts';
import { visitTask } from '../social/community.ts';
import { fetchTask, runTask } from '../web/intake.ts';
import { type Handler, Worker } from './queue.ts';

/**
 * What each kind of task says about itself when it starts and when it is done. The
 * finer steps (looking at pictures, verifying line by line) are said from inside.
 */
const SAY: Record<
  string,
  | {
      state: AgentState;
      verb: AgentVerb;
      subject: (p: Record<string, unknown>) => Promise<Subject | null>;
      facts: (r: Record<string, unknown>) => Fact[];
    }
  | undefined
> = {
  parse: {
    state: 'reading',
    verb: 'read',
    subject: (p) => versionSubject(String(p.versionId)),
    facts: (r) => {
      const f = r.figures as { pictures?: number; slides?: number } | undefined;
      return [...counted('segments', r.segments), ...counted('pictures', f?.pictures), ...counted('slides', f?.slides)];
    },
  },
  link: {
    state: 'linking',
    verb: 'linked',
    subject: (p) => versionSubject(String(p.versionId)),
    facts: (r) => [[r.alternateOf ? 'alternate' : r.created ? 'created' : r.becameCurrent ? 'current' : 'archived']],
  },
  plan: {
    state: 'planning',
    verb: 'planned',
    subject: (p) => documentSubject(String(p.documentId)),
    facts: (r) => [
      ...counted('topics', r.newTopics),
      ...counted('concepts', r.concepts),
      ...counted('queued', r.queued),
    ],
  },
  index_document: {
    state: 'indexing',
    verb: 'indexed',
    subject: (p) => documentSubject(String(p.documentId)),
    facts: () => [],
  },
  patrol: {
    state: 'patrolling',
    verb: 'patrolled',
    subject: async () => null,
    facts: (r) => {
      const refresh = r.refresh as { queued?: number } | number | undefined;
      const found = [
        ...counted('requeued', r.requeued),
        ...counted('refreshed', typeof refresh === 'number' ? refresh : refresh?.queued),
        ...counted('disagreements', r.disagreements),
      ];
      return found.length ? found : [['clear']];
    },
  },
};

function saying(kind: string, handler: Handler): Handler {
  const say = SAY[kind];
  if (!say) return handler;
  return async (payload, task) => {
    const subject = await say.subject(payload).catch(() => null);
    report(say.state, { subject });
    const result = await handler(payload, task);
    const r = (result ?? {}) as Record<string, unknown>;
    // The task may have learned the subject's real name and id (an upload becomes a document).
    if (!r.skipped) {
      // Work an administrator ordered says so in the log.
      const ordered: Fact[] = task.ordered_by ? [['ordered']] : [];
      logDone(say.verb, {
        subject: (await say.subject(payload).catch(() => null)) ?? subject,
        facts: [...ordered, ...say.facts(r)],
      });
    }
    return result;
  };
}

/**
 * Build a worker with every task kind this process can run.
 *
 * The patrol reschedules itself for ever, so only the long-running worker takes it:
 * a command that runs "until the queue is empty" would never finish.
 */
export function buildWorker(
  concurrency?: number,
  only?: string[],
  opts: { patrol?: boolean; seats?: boolean } = {},
): Worker {
  const w = new Worker(concurrency, { seats: opts.seats });
  const all: Record<string, Handler> = {
    parse: parseTask,
    link: linkTask,
    // A source's profile read again (a backfill, a better prompt), and its relations with other sources (ingest/profile-task.ts).
    profile: profileTask,
    relate: relateTask,
    // The cases a source reports, and the names they are counted by (records/).
    records: recordsTask,
    // Who works where and who does what (people/).
    people: peopleTask,
    themes: themesTask,
    index_document: (p) => indexDocument(String(p.documentId)),
    // Everything indexed again, for vectors it did not have (search/rebuild.ts).
    reindex: reindexTask,
    plan: planTask,
    // The write task names the page itself: one task may write several variants for different readers.
    write: writeTask,
    // A round of looking for pages across documents, queued by the patrol in quiet time (compile/editorial.ts).
    discover: discoverTask,
    // Web intake (web/intake.ts): a web source's run queues its pages; each page is fetched on its own, politely.
    web_run: runTask,
    fetch: fetchTask,
    // Another perspective's review of an important change before it is published, an organiser's round, a trial of agents side by side (review/, agents/trial.ts).
    review: reviewTask,
    organise: organiseTask,
    // Sources that arrived with no place, filed into a collection's folders (drive/librarian.ts).
    file: fileTask,
    // A blogger's post or a post brought up to date, a member's visit to the community, the answer to a comment (social/).
    post: postTask,
    visit: visitTask,
    reply: replyTask,
    // The knowledge loop (knowledge/): content read for its claims, new material read against them, a turn in a
    // challenge, an old question answered with new material.
    claims: claimsTask,
    reconsider: reconsiderTask,
    challenge: challengeTask,
    revisit: revisitTask,
    // Pages, posts and talk that name a source which is no longer shown (compile/unnamed.ts).
    unname: unnameTask,
    trial: trialTask,
    ...(opts.patrol ? { patrol: patrolTask } : {}),
  };
  for (const [kind, handler] of Object.entries(all)) {
    if (!only || only.includes(kind)) w.on(kind, saying(kind, handler));
  }
  return w;
}
