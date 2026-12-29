/**
 * Sources titled in letters the wiki's readers do not read. Such a one is shown by what its title says in their
 * language, with the title itself after it: "Akashi Kaikyo Bridge (明石海峡大橋)". In a list of sources nobody could tell one
 * Arabic, Thai or Japanese title from another, or ask for it; and the bridge had a second page beside its source's own,
 * under the name the wiki knew it by. By either name it is the same source.
 */
import { sql } from '../db.ts';
import { asPageTitle } from '../util/text.ts';
import { unreadable } from '../util/tongue.ts';
import type { StoredProfile } from './profile-check.ts';

/** What a source is shown under, by the title read from it and the profile of its edition. */
export function shownTitle(
  title: string | null,
  profile: Pick<StoredProfile, 'title_gloss'> | null | undefined,
): string | null {
  const gloss = profile?.title_gloss?.value;
  return title && gloss && unreadable(title) ? `${asPageTitle(gloss)} (${title})` : title;
}

export interface Glossed {
  id: string;
  title: string;
  space_id: string | null;
  /** The title as printed, and what it says. */
  names: string[];
}

/** The sources so shown now: not one a person has given a title. */
export async function glossedSources(): Promise<Glossed[]> {
  const rows = await sql<{ id: string; title: string; space_id: string | null; printed: string; gloss: string }[]>`
    select d.id, d.title, d.space_id, coalesce(v.title, '') as printed, p.profile->'title_gloss'->>'value' as gloss
    from documents d join document_versions v on v.id = d.current_version_id join document_profiles p on p.version_id = v.id
    where p.profile ? 'title_gloss' order by d.id`;
  return rows
    .map((r) => ({ id: r.id, title: r.title, space_id: r.space_id, names: [r.printed, r.gloss] }))
    .filter((r) => r.names.every((n) => n && r.title.includes(asPageTitle(n))));
}
