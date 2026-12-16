import { StrictMode, startTransition } from 'react';
import { createRoot } from 'react-dom/client';
import { intent } from './api';
import { Started } from './app';
import { applyTextSize } from './appearance';
import { activeLocale, loadWords } from './i18n';
import { ahead } from './routes';
import './styles.css';
// The line about the office on the front page is written by the server before the app loads: its look has to be here already.
import './office/marks.css';

applyTextSize();
// The page this window opened on: its file and its first read are asked for now, beside the
// app's own start, not after it.
const file = ahead(window.location.href);
// The interface's words, in the one language the page is shown in (i18n/index.tsx): nothing is drawn without them.
const words = loadWords(activeLocale());

// This file defines no component, so an edit that reaches it reloads the window rather than
// running it again: a second start would draw a second app into the same element.
function start(): void {
  // Opening the window is asking for the page: what it reads now is what the hand-over waits for, however long the start took.
  intent();
  // Drawn in slices (a transition), so that a long page arriving with its data does not hold the window still while it is drawn.
  startTransition(() =>
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <Started />
      </StrictMode>,
    ),
  );
}

// Drawn once the page's file is here, so that the first thing drawn is the page and not a
// gap where it will be (after which React would hold the page back, see routes.tsx). The
// file is a few kilobytes asked for a moment ago; on a line so slow that it is not here in
// time, the app starts without it and the page follows.
const LATEST_MS = 1500;
const pageFile = file ? Promise.race([file, new Promise((r) => setTimeout(r, LATEST_MS))]) : undefined;
// Words that could not be fetched still start the app, which then shows its keys: better than a blank window.
void Promise.all([words, pageFile]).then(start, start);
