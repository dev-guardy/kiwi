import { useEffect, useState } from 'react';

/**
 * How long after the last keystroke a filter box is acted on: long enough that a word
 * typed at ordinary speed asks the server once, short enough to feel immediate.
 */
export const TYPING_PAUSE_MS = 250;

/**
 * What has been typed, as far as it can be looked for: without the space around it, and
 * without the Korean syllable still being put together at the end (a lone consonant or
 * vowel). No name contains one, so asking for it would only flash "nothing matches"
 * between two keystrokes.
 */
export const typedSoFar = (text: string): string => text.trim().replace(/[\u3131-\u3163]+$/, '');

/** The value once it has stopped changing for that long. */
export function useSettled<T>(value: T, pause = TYPING_PAUSE_MS): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), pause);
    return () => clearTimeout(timer);
  }, [value, pause]);
  return settled;
}
