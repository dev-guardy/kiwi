/**
 * A recording, played where it is read. What was said in it is written down with the moment each paragraph began
 * (server parse/transcribe.ts); a page written from it cites the paragraph, and the moment opens the recording there, so
 * that a name or a number a machine may have misheard is checked by listening.
 */
import { type ReactNode, type RefObject, useCallback, useRef, useState } from 'react';
import { useT } from '../i18n';

/** The moment a paragraph of a transcript opens with: "[4:05] …", "[1:02:03] …". */
const MOMENT = /^\[((?:\d+:)?\d{1,2}:\d\d)\]\s*/;
const secondsOf = (moment: string) => moment.split(':').reduce((sum, n) => sum * 60 + Number(n), 0);

/** The seconds at which the passage's words were said: its first moment, or the last one before `words` where it holds them. */
export function momentOf(passage: string, words?: string): number | undefined {
  const lines = passage.split('\n');
  const wanted = words?.replace(/\s+/g, ' ').trim();
  let last: number | undefined;
  for (const line of lines) {
    const m = MOMENT.exec(line);
    if (m && (last === undefined || wanted)) last = secondsOf(m[1]!);
    if (!wanted ? last !== undefined : line.replace(/\s+/g, ' ').includes(wanted)) break;
  }
  return last;
}

/** The seconds at which each paragraph of a passage begins, in order. */
export const momentsIn = (text: string): number[] => text.split('\n').flatMap((line) => momentOf(line) ?? []);

export interface Playing {
  media: RefObject<HTMLMediaElement | null>;
  /** The moment of the paragraph being said, while it plays. */
  now: number | undefined;
  heard: () => void;
  play: (from: number) => void;
}

/** A player and the moments that move it: `moments` are the seconds each paragraph begins at, in order. */
export function usePlaying(moments: readonly number[]): Playing {
  const media = useRef<HTMLMediaElement | null>(null);
  const [now, setNow] = useState<number>();
  const heard = useCallback(() => {
    const at = media.current;
    if (at) setNow(at.paused ? undefined : moments.findLast((m) => m <= at.currentTime + 0.2));
  }, [moments]);
  const play = useCallback((from: number) => {
    const at = media.current;
    if (!at) return;
    at.currentTime = from;
    // Refused where the browser cannot play the file: the player itself says so (onError).
    void at.play().catch(() => undefined);
  }, []);
  return { media, now, heard, play };
}

/** The recording's own player, cued to where it is read from. A kind this browser does not play leaves its text. */
export function RecordingPlayer({
  src,
  title,
  video,
  from,
  playing,
  compact,
}: {
  src: string;
  title: string;
  video: boolean;
  from?: number | undefined;
  playing: Playing;
  compact?: boolean;
}) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="reader-note">{t('recording.unplayable')}</p>;
  const props = {
    // Only what is needed to show its length is fetched before it is played.
    src: from ? `${src}#t=${from}` : src,
    controls: true,
    preload: 'metadata' as const,
    'aria-label': title,
    onTimeUpdate: playing.heard,
    onPause: playing.heard,
    onError: () => setFailed(true),
  };
  const ref = (el: HTMLMediaElement | null) => {
    playing.media.current = el;
  };
  return (
    <div className={compact ? 'recording compact' : 'recording'} data-video={video ? '' : undefined}>
      {/* What is said stands beside it in writing, under its moments. */}
      {video ? <video {...props} ref={ref} playsInline /> : <audio {...props} ref={ref} />}
    </div>
  );
}

/** A line of a transcript with its moment as a button that plays from there; other lines, and the rest of it, as `mark` draws them. */
export function withMoments(
  { now, play }: Pick<Playing, 'now' | 'play'>,
  label: (moment: string) => string,
  mark?: (s: string) => ReactNode,
) {
  return (line: string): ReactNode => {
    const m = MOMENT.exec(line);
    const words = m ? line.slice(m[0].length) : line;
    const drawn = mark ? mark(words) : words;
    if (!m) return drawn;
    const at = secondsOf(m[1]!);
    return (
      <>
        <button
          type="button"
          className="moment"
          onClick={() => play(at)}
          aria-label={label(m[1]!)}
          aria-current={now === at ? 'time' : undefined}
        >
          {m[1]}
        </button>{' '}
        {drawn}
      </>
    );
  };
}
