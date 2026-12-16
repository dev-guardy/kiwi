/**
 * Doing something every so often, but only while somebody can see it.
 *
 * A tab in the background has no reader: asking the server on its behalf every few seconds is
 * load on the server and battery on the device for nothing. The timer stops when the tab is
 * hidden; when it is shown again, a turn that was missed is taken at once, so what comes back
 * to the front is current.
 */
export function every(ms: number, run: () => void): () => void {
  let timer = 0;
  let due = 0;
  const tick = () => {
    due = Date.now() + ms;
    run();
  };
  const start = () => {
    if (timer) return;
    if (Date.now() >= due) tick();
    timer = window.setInterval(tick, ms);
  };
  const stop = () => {
    window.clearInterval(timer);
    timer = 0;
  };
  const onChange = () => (document.hidden ? stop() : start());
  // The first turn is a period away, as with a plain interval.
  due = Date.now() + ms;
  if (!document.hidden) timer = window.setInterval(tick, ms);
  document.addEventListener('visibilitychange', onChange);
  return () => {
    stop();
    document.removeEventListener('visibilitychange', onChange);
  };
}
