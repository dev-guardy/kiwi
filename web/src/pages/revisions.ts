import type { Tone } from '../components/ui';
import type { Key } from '../i18n/locales/en';

/** What kind of revision it was, and how its chip is tinted. */
export const REVISION_KIND: Record<string, [Key, Tone | '']> = {
  create: ['history.kind_create', 'ok'],
  source_revision: ['history.kind_source_revision', 'warn'],
  update: ['history.kind_update', ''],
  repair: ['history.kind_repair', ''],
  manual: ['history.kind_manual', ''],
  edit: ['history.kind_edit', 'accent'],
  revert: ['history.kind_revert', 'accent'],
  // Only the "In detail" lines that lead to other pages were written again; no model wrote anything (server compile/detail.ts).
  links: ['history.kind_links', ''],
};

/**
 * Notes that only say the page was written again, with no reason: older revisions carry them
 * (the server has given a reason since). They repeat the badge, so the line shows the badge alone.
 */
const BARE_NOTES = new Set(['다시 작성', 'Rewritten']);

/**
 * What the note adds to the badge beside it: the writer's notes begin with what the badge already
 * says ("갱신: …"), and a bare "다시 작성" says nothing the badge does not.
 */
export function noteBesides(note: string | null | undefined, label: string): string {
  const raw = (note ?? '').trim();
  if (!raw || raw === label || BARE_NOTES.has(raw)) return '';
  return raw.startsWith(`${label}: `) ? raw.slice(label.length + 2) : raw;
}
