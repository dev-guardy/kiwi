/**
 * Who may read what changed: a person's groups, clearance, role or account; a group or its
 * members; a collection's readers or level.
 *
 * Answers kept for a set of read rights (search results and suggestions, the choices a search
 * offers, the figures and lists of the front pages, sitemaps and llms.txt, the viewers of open sessions and the
 * guest) were worked out under the old rights. They are dropped at once, not when they expire.
 *
 * This clears the caches of this process only. Another API process keeps its own until they
 * expire (search: 2 minutes, front pages: 10, sitemaps: 10). The stack runs one API process.
 */
import { forgetGuestViewer } from '../auth/acl.ts';
import { forgetViewers } from '../auth/session.ts';
import { forgetSearchResults } from '../search/cache.ts';
import { forgetSearchChoices } from '../search/choices.ts';
import { forgetKept } from '../util/scoped.ts';
import { forgetSitemaps } from './seo.ts';

export function readRightsChanged(): void {
  forgetViewers();
  forgetGuestViewer();
  forgetSearchResults();
  forgetSearchChoices();
  forgetKept();
  forgetSitemaps();
}
