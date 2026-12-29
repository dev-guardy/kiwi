/**
 * What was said in a recording, as the captions of it are kept: WebVTT, which meeting tools write, and SubRip.
 *
 * A caption holds what fits the screen for a few seconds, so a sentence is spread over several of them, each under two
 * times and a number. Read as text, every line was a scrap between figures. Here what one voice says without a break is
 * one paragraph, opened by the time it begins at (where to look in the recording) and by the name of who speaks, where
 * the file gives one.
 */
import { decodeText, splitLines } from './encoding.ts';
import type { Line, ParsedFile } from './types.ts';

const TIMES = /^((?:\d{1,3}:)?\d{1,2}:\d{2})[.,]\d{1,3}\s*-->\s*((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3})/;
/** Blocks of a WebVTT file that are no captions. */
const NOT_SAID = /^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/;
const VOICE = /<v(?:\.[^\s>]*)?\s+([^>]{1,80})>/;
/** "Rowan Pell: …": a name before what is said, as meeting tools put it in the caption itself. */
const NAMED = /^((?!\p{Ll})\p{L}[\p{L}\p{N}.'’()-]*(?:\s[\p{L}\p{N}.'’()-]+){0,4})\s?[:：]\s+(?=\S)/u;
/**
 * A paragraph ends at the end of a sentence once it is this long, in letters or in seconds, so that what is said late in a long speech is found
 * under its own time; and at a silence, of so many seconds where the voices have no names (another may have begun) and
 * longer where they have (one voice pauses as it thinks). Words set down without full stops, as captions made by a
 * machine are, end theirs at the longer silence, or when it is this many times as long.
 */
const LONG = 400;
const MINUTE = 45;
const SILENCE = 4;
const THINKING = 10;
const ENDLESS = 3;
const SENTENCE_END = /[.!?。？！…]["'”’)]*$/;

const seconds = (t: string): number =>
  t
    .replace(',', '.')
    .split(':')
    .reduce((n, part) => n * 60 + Number(part), 0);

/** Words said in one go, as a caption or a transcription service gives them. Seconds from the beginning. */
interface Caption {
  /** When, as the file writes it. */
  from: string;
  start: number;
  end: number;
  name?: string;
  text: string;
}

function captionsIn(lines: string[]): Caption[] {
  const out: Caption[] = [];
  for (let i = 0; i < lines.length; ) {
    const times = TIMES.exec(lines[i]!.trim());
    if (!times) {
      // A note or a style runs to the empty line after it.
      if (NOT_SAID.test(lines[i]!)) while (i < lines.length && lines[i]!.trim()) i++;
      i++;
      continue;
    }
    const said: string[] = [];
    for (i++; i < lines.length && lines[i]!.trim() && !TIMES.test(lines[i]!.trim()); i++) said.push(lines[i]!.trim());
    const raw = said.join(' ');
    const voice = VOICE.exec(raw)?.[1]?.trim();
    const text = raw
      .replace(/<[^>]{0,120}>|\{\\[^}]{0,40}\}/g, '')
      .replace(/&nbsp;|&lrm;|&rlm;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    const named = voice ? undefined : NAMED.exec(text);
    const name = voice ?? named?.[1];
    out.push({
      from: times[1]!,
      start: seconds(times[1]!),
      end: seconds(times[2]!),
      ...(name ? { name } : {}),
      text: named ? text.slice(named[0].length) : text,
    });
  }
  return out;
}

/**
 * What of a caption is new after the one before it: captions written as the words come say again what still stands on the
 * screen, all of it or its last line. Two words that meet by chance are no repeat.
 */
function newIn(before: string, text: string): string {
  if (before.endsWith(text)) return '';
  const words = text.split(' ');
  for (let n = words.length - 1; n >= 3; n--) {
    const again = words.slice(0, n).join(' ');
    if (before.endsWith(again) && /(?:^|\s)$/.test(before.slice(0, -again.length))) return words.slice(n).join(' ');
  }
  return text;
}

export const parseCaptions = (data: Uint8Array): ParsedFile => ({
  format: 'captions',
  lines: paragraphsOf(captionsIn(splitLines(decodeText(data).replace(/^\uFEFF/, '')))),
  warnings: [],
});

/** A moment of a recording as a player shows it: "4:05", "1:02:03". */
const clock = (t: number): string => {
  const s = Math.floor(t);
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return [...(h ? [h, String(m).padStart(2, '0')] : [m]), String(s % 60).padStart(2, '0')].join(':');
};

/** What a transcription service heard, set as captions are (parse/transcribe.ts). */
export const saidAloud = (said: ReadonlyArray<Omit<Caption, 'from'>>): Line[] =>
  paragraphsOf(said.map((s) => ({ ...s, from: clock(s.start) })));

function paragraphsOf(captions: readonly Caption[]): Line[] {
  // Names before a colon are speakers where they come again; once, they are the words of a sentence ("One thing: …").
  const times = new Map<string, number>();
  for (const c of captions) if (c.name) times.set(c.name, (times.get(c.name) ?? 0) + 1);
  const speaks = [...times.values()].some((n) => n > 1);
  const said: Caption[] = [];
  for (const c of captions) {
    const before = said.at(-1);
    // A caption without a name goes on with the voice above it.
    const same = before && (c.name === before.name || (speaks && !c.name));
    const silence = before ? c.start - before.end : 0;
    const ends =
      before &&
      (SENTENCE_END.test(before.text)
        ? silence > (before.name ? THINKING : SILENCE) ||
          before.text.length > LONG ||
          before.end - before.start > MINUTE
        : silence > THINKING || before.text.length > LONG * ENDLESS);
    if (before && same && !ends) {
      const more = newIn(before.text, c.text);
      if (more) before.text += ` ${more}`;
      before.end = c.end;
    } else said.push({ ...c, ...(same && before.name ? { name: before.name } : {}) });
  }
  return said.map((c) => ({ text: `[${c.from}] ${c.name ? `${c.name}: ` : ''}${c.text}` }));
}
