import { spaceAudience, type Viewer } from '../auth/acl.ts';

/**
 * The permission test as engine filters. A document is visible when every one of
 * its required audiences is in the viewer's set (`terms_set` with the document's
 * own count as the minimum) and its level does not exceed the viewer's clearance.
 * Applied inside every query, including vector search, so nothing the viewer may
 * not see is ever scored, counted or returned.
 */
export function aclFilters(viewer: Viewer): unknown[] {
  if (viewer.audiences.length === 0) return [{ match_none: {} }];
  return [
    { terms_set: { required_audiences: { terms: viewer.audiences, minimum_should_match_field: 'required_count' } } },
    { range: { level: { lte: viewer.clearance } } },
  ];
}

/**
 * For the agents, who look for sources with no reader in mind: what is in this space alone, and what is in any space
 * (to be left out where the wiki's own is looked for).
 */
export const ofSpace = (spaceId: string) => ({ term: { required_audiences: spaceAudience(spaceId) } });
export const OF_ANY_SPACE = { prefix: { required_audiences: spaceAudience('') } };

/** Stable key for caches that must never be shared across permission sets. */
export function viewerScope(viewer: Viewer): string {
  return `${[...viewer.audiences].sort().join(',')}@${viewer.clearance}`;
}
