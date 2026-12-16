/**
 * The app's router: the browser's history, with one thing added to what `BrowserRouter` does.
 *
 * Going to a page that is already here in full (its file loaded, its first read kept: see
 * routes.tsx) is handed to the browser as a view transition, a short cross-fade from the old
 * page to the new one. Going to a page that still has to be fetched is not: the old page stays
 * until the new one's file has arrived, the change is made at once and the loading bar says
 * what is going on, because a fade into an empty page would be motion with nothing to show for
 * it. Back and Forward are never faded: the page is put back as it was, at once.
 *
 * react-router can do view transitions itself only through its data router, which is a fifth
 * as much code again as the rest of it for this one use; this is `BrowserRouter` as it is
 * written there (same history, same state), in a few lines.
 */
import { type ReactNode, startTransition, useLayoutEffect, useRef, useState } from 'react';
import { UNSAFE_createBrowserHistory as createBrowserHistory, Router } from 'react-router-dom';
import { crossFade } from './motion';
import { here } from './routes';

export function AppRouter({ children }: { children: ReactNode }) {
  const [history] = useState(() => createBrowserHistory({ v5Compat: true }));
  const [state, setState] = useState({ action: history.action, location: history.location });
  const at = useRef(state.location.pathname);
  useLayoutEffect(
    () =>
      history.listen((update) => {
        const next = { action: update.action, location: update.location };
        const from = at.current;
        at.current = next.location.pathname;
        if (
          next.action === 'PUSH' &&
          next.location.pathname !== from &&
          here(`${next.location.pathname}${next.location.search}`)
        )
          crossFade(() => {
            // A second navigation can arrive while the browser takes its snapshot.
            if (history.location.key === next.location.key) setState(next);
          });
        else startTransition(() => setState(next));
      }),
    [history],
  );
  return (
    <Router location={state.location} navigationType={state.action} navigator={history}>
      {children}
    </Router>
  );
}
