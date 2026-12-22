import { type ComponentType, createElement, lazy, type ReactElement, useState } from 'react';

export interface Loader {
  (): Promise<unknown>;
  /** The file has arrived. */
  done?: boolean;
}

/**
 * A component whose file is fetched when it is first wanted (a page, a viewer of files): asked for once, however many
 * times it is wanted. Once the file is here the component is drawn directly. `lazy` alone would suspend for a moment
 * even then, and React holds back for 300 ms whatever follows a fallback it has shown: a page whose code and data were
 * both fetched ahead would still arrive late.
 */
export function onDemand<P extends object>(
  load: () => Promise<ComponentType<P>>,
): { load: Loader; Page: (props: P) => ReactElement } {
  let asked: Promise<{ default: ComponentType<P> }> | undefined;
  let Here: ComponentType<P> | undefined;
  const once = () =>
    (asked ??= load().then(
      (Page) => {
        Here = Page;
        file.done = true;
        return { default: Page };
      },
      (error: unknown) => {
        // A file that failed to arrive (the line dropped) is asked for again the next time.
        asked = undefined;
        throw error;
      },
    ));
  const file: Loader = once;
  const Waited = lazy(once);
  // Chosen when the component is put in the window and kept while it stays there, so it is never taken out and put back.
  // biome-ignore lint/correctness/noComponentHookFactories: onDemand() is called once for each file when a module loads, never in a render; each needs a component type of its own, so that going to another page draws that page afresh
  const Page = (props: P) => createElement(useState(() => (Here ?? Waited) as ComponentType<P>)[0], props);
  return { load: file, Page };
}
