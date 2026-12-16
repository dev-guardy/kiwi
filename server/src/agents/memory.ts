/**
 * An agent's working memory: typed entries, each with where it came from (agent_memory, 030).
 *
 * Memory saves work and carries lessons; it is never evidence. Nothing here is shown to a model as
 * a source, cited, or used to decide what a page says:
 *
 *   - `checked` lets a reviewer skip a counter-evidence search it made already, with nothing
 *     found, when no document has arrived or changed since. It never stands in for a passage.
 *   - `rejected` tells the writer which sentences a review or a person took out, and why, as an
 *     editor's instruction (prompts.writer.instructions says such instructions are no basis for
 *     a fact). The claims' words are kept; the passages they cited are not.
 *   - `hypothesis`, `unfinished`, `recheck` are notes for the agent's own next look.
 *
 * Every entry carries the permission of what it speaks of, and is shown only to those who may read
 * that (api/editors.ts). Entries older than the profile's retention, or past its count, are deleted.
 */

import { prompts } from '../content/index.ts';
import { sql } from '../db.ts';
import type { MemoryPolicy } from './profiles.ts';

export type MemoryKind = 'checked' | 'hypothesis' | 'unfinished' | 'rejected' | 'recheck';

export interface MemoryEntry {
  profile_id: string;
  kind: MemoryKind;
  topic_id?: string | null;
  proposal_id?: string | null;
  claim_key?: string | null;
  segment_ids?: string[];
  document_ids?: string[];
  note?: string;
  data?: Record<string, unknown>;
  source: 'review' | 'person' | 'write' | 'discover' | 'organise';
  task_id?: string | null;
  required_audiences: string[];
  level: number;
}

/** The longest a note may be: a reason, not a copy of anything. */
const NOTE_MAX = 300;

export async function remember(entries: MemoryEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const rows = entries.map((e) => ({
    profile_id: e.profile_id,
    kind: e.kind,
    topic_id: e.topic_id ?? null,
    proposal_id: e.proposal_id ?? null,
    claim_key: e.claim_key ?? null,
    segment_ids: e.segment_ids ?? [],
    document_ids: e.document_ids ?? [],
    note: (e.note ?? '').slice(0, NOTE_MAX),
    data: sql.json((e.data ?? {}) as never),
    source: e.source,
    task_id: e.task_id ?? null,
    required_audiences: e.required_audiences,
    level: e.level,
  }));
  await sql`insert into agent_memory ${sql(rows)}`;
}

/**
 * Claims this agent searched for counter-evidence and found none, still good: no document its
 * search could reach has been added or changed since (documents.updated_at). Keys only.
 */
export async function searchedClean(profileId: string, claimKeys: string[]): Promise<Set<string>> {
  if (claimKeys.length === 0) return new Set();
  const rows = await sql<{ claim_key: string }[]>`
    select m.claim_key from agent_memory m
    where m.profile_id = ${profileId} and m.kind = 'checked' and m.claim_key = any(${claimKeys}) and m.resolved_at is null
      and (m.data->>'found')::int = 0
      and not exists (select 1 from documents d where d.updated_at > m.created_at)`;
  return new Set(rows.map((r) => r.claim_key));
}

/** Claim keys a review of this page settled before (taken out, narrowed, or written with both conditions). */
export async function settledBefore(topicId: string): Promise<Set<string>> {
  const rows = await sql<{ claim_key: string }[]>`
    select distinct claim_key from agent_memory
    where topic_id = ${topicId} and kind = 'rejected' and source = 'review' and claim_key is not null and resolved_at is null`;
  return new Set(rows.map((r) => r.claim_key));
}

/** One note for the writer: the reason, and the sentence, as an instruction. Pure. */
export const notesLine = (why: string, claim: string | null): string =>
  prompts.writer.rejected(why, claim ? [claim] : []);

/** Delete entries past the profile's retention and count. Returns how many went. */
export async function trimMemory(profileId: string, policy: MemoryPolicy): Promise<number> {
  const old =
    await sql`delete from agent_memory where profile_id = ${profileId} and created_at < now() - make_interval(days => ${policy.retainDays}) returning id`;
  const over = await sql`
    delete from agent_memory where id in (
      select id from agent_memory where profile_id = ${profileId} order by id desc offset ${policy.maxEntries})
    returning id`;
  return old.length + over.length;
}

export async function resetMemory(profileId: string): Promise<number> {
  return (await sql`delete from agent_memory where profile_id = ${profileId} returning id`).length;
}
