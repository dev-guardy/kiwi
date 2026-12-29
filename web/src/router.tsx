/**
 * The app's router: the browser's history, with one thing added to what `BrowserRouter` does.
 *
 * Going to a page that is already here in full (its file loaded, its first read kept: see
 * routes.tsx) is handed to the browser as a view transition: the bar stays, what is under it gives
 * way to the new page, and a title that was pressed becomes the title of the page (motion.tsx,
 * turnPage). Going to a page that still has to be fetched is not: the old page stays until the new one's file has arrived, the change is made at once and the loading bar says
 * what is going on, because a fade into an empty page would be motion with nothing to show for
 * it. Back and Forward are never faded: the page is put back as it was, at once.
 *
 * react-router can do view transitions itself only through its data router, which is a fifth
 * as much code again as the rest of it for this one use; this is `BrowserRouter` as it is
 * written there (same history, same state), in a few lines.
 */
import { type ReactNode, startTransition, useLayoutEffect, useRef, useState } from 'react';
import { UNSAFE_createBrowserHistory as createBrowserHistory, Router } from 'react-router-dom';
import { turnPage, usePressedLink } from './motion';
import { here, search } from './routes';
import { BASE, within } from './space';

export function AppRouter({ children }: { children: ReactNode }) {
  usePressedLink();
  const [history] = useState(() => createBrowserHistory({ v5Compat: true }));
  const [state, setState] = useState({ action: history.action, location: history.location });
  const at = useRef(state.location.pathname);
  useLayoutEffect(
    () =>
      history.listen((update) => {
        const next = { action: update.action, location: update.location };
        const from = at.current;
        at.current = next.location.pathname;
        const to = next.location.pathname;
        if (
          next.action === 'PUSH' &&
          to !== from &&
          // From the first page to the results the search field goes up into the bar, and the results come under it: by
          // the time it is there, they are too.
          (here(`${to}${next.location.search}`) ||
            (within(from) === '/' && within(to) === '/search' && !!search.load.done))
        )
          turnPage(() => {
            // A second navigation can arrive while the browser takes its snapshot.
            if (history.location.key === next.location.key) setState(next);
          });
        else startTransition(() => setState(next));
      }),
    [history],
  );
  return (
    <Router basename={BASE || '/'} location={state.location} navigationType={state.action} navigator={history}>
      {children}
    </Router>
  );
}
