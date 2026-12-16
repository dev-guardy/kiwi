/**
 * Where an agent's wording guidance applies.
 *
 * The style note is an administrator's free guidance on wording (agents/params.ts, writerStyle),
 * given to the writer for the pages the agent writes. An administrator may not shape what they may
 * not read (SECURITY.md), so the note is given only for a page the administrator who last set it
 * may read, by their read rights at the time. It is decided where a page's wording is chosen
 * (compile/write/task.ts): when the page is first written or written anew on request; a later rewrite
 * keeps the wording the page was written with. A note set by the install itself (the command line,
 * the demo: no person) applies wherever the agent writes, as its operator may read everything.
 */
import { canSee, type Guarded, loadViewer } from '../auth/acl.ts';
import { sql } from '../db.ts';

export async function withNoteFor<P extends { id: string; style_note: string }>(p: P, page: Guarded): Promise<P> {
  if (!p.style_note.trim()) return p;
  // Who set the note now in force: the last save that changed it, or that made the profile with it.
  const [set] = await sql<{ by_user: string | null }[]>`
    select by_user from editor_profile_history
    where profile_id = ${p.id} and (action in ('created', 'cloned', 'imported') or 'style_note' = any(changed))
    order by id desc limit 1`;
  // No record of who wrote it: not applied, rather than applied everywhere.
  if (!set) return { ...p, style_note: '' };
  if (!set.by_user) return p;
  const author = await loadViewer(set.by_user);
  return author && canSee(author, page) ? p : { ...p, style_note: '' };
}
