/*
 * The administrator console. `unit.*` are the counters some languages put after a number
 * (Korean 명, 건, 편); English writes the bare number, so they are empty here.
 *
 * A source is what was uploaded or collected; a page is what the wiki wrote from sources
 * (docs/GLOSSARY.md). "Document" is not used for either. Runners are the slots work runs in;
 * agents are the editing identities.
 */
export const admin = {
  'admin.working': 'Working…',
  'admin.dis.status.acknowledged': 'Acknowledged',
  'admin.dis.status.resolved': 'Being resolved',
} as const;
