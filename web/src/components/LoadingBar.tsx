import { useEffect, useState, useSyncExternalStore } from 'react';
import { awaitedReads } from '../api';
import { useT } from '../i18n';
import { logoWaits } from './logoMotion';

/** A read that answers sooner than this shows nothing: a bar that flashes on every click is noise. */
const SHOW_AFTER_MS = 350;

/** The line along the top of the window while the page is waiting for the server. */
export function LoadingBar() {
  const t = useT();
  const waiting = useSyncExternalStore(awaitedReads.subscribe, awaitedReads.count) > 0;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setShown(false);
      return;
    }
    const timer = window.setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [waiting]);
  // The kiwi in the bar draws its line again and again while the page waits, finishing the stroke it is in.
  useEffect(() => logoWaits(shown), [shown]);
  return (
    <div
      className={`loading-bar${shown ? ' on' : ''}`}
      role="progressbar"
      aria-label={t('common.loadingLabel')}
      aria-hidden={!shown}
    />
  );
}
