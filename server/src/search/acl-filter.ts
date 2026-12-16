import type { Viewer } from '../auth/acl.ts';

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

/** Stable key for caches that must never be shared across permission sets. */
export function viewerScope(viewer: Viewer): string {
  return `${[...viewer.audiences].sort().join(',')}@${viewer.clearance}`;
}
