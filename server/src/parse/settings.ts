/**
 * Settings: YAML, TOML, INI and what programs call "conf". How far a line is set in says what it belongs to, so the file
 * is shown and read as it was written, as code is (types.ts, `code`). Read as prose it lost its indents, and a port of
 * one service was the port of any.
 *
 * It is cut where its writer began a new part: at a line that is not set in, with the remarks right above it. Small
 * parts go together, and a part is headed by the names it opens with.
 */
import { estimateTokens } from '../util/text.ts';
import { decodeText, splitLines } from './encoding.ts';
import { fenced } from './html.ts';
import type { Line, ParsedFile } from './types.ts';

/** Parts go together up to this many tokens: about what a passage holds. */
const TOGETHER = 500;
/** A heading names this many parts at the most; more are a list nobody looks anything up by. */
const NAMED = 3;
const REMARK = /^\s*(?:#|;|\/\/)/;
/** A line that only ends what is open above it: "}", "]", "...". */
const CLOSES = /^[\]})]+[,;]?\s*$|^\.\.\.\s*$/;
/** "[server]", "[[products]]", "services:", "port = 80", "listen 80;". */
const NAME = /^\[{1,2}\s*([^\]]+?)\s*\]{1,2}|^["']?([\p{L}\p{N}_./ -]*?[\p{L}\p{N}_])["']?\s*[:={]/u;

interface Part {
  name?: string;
  lines: string[];
}

/** The file's parts, each with the remarks that stand right above it. */
function partsIn(lines: readonly string[]): Part[] {
  const parts: Part[] = [];
  // Under a head in brackets, the lines that are not set in are its own.
  let headed = false;
  let remarks: string[] = [];
  for (const line of lines) {
    if (REMARK.test(line)) {
      remarks.push(line);
      continue;
    }
    const head = /^\[/.test(line) && !/^\[\s*$/.test(line);
    const opens = /^\S/.test(line) && !CLOSES.test(line) && (head || !headed || /^---/.test(line));
    if (opens || !parts.length) {
      const m = NAME.exec(line);
      const name = m?.[1] ?? m?.[2];
      parts.push({ ...(name ? { name } : {}), lines: [...remarks, line] });
      if (head) headed = true;
    } else parts.at(-1)!.lines.push(...remarks, line);
    remarks = [];
  }
  if (remarks.length) {
    if (parts.length) parts.at(-1)!.lines.push(...remarks);
    else parts.push({ lines: remarks });
  }
  return parts;
}

export function settingsLines(text: string): Line[] {
  const out: Line[] = [];
  let kept: Part[] = [];
  let tokens = 0;
  const flush = () => {
    const names = kept.flatMap((p) => (p.name ? [p.name] : []));
    const code = fenced(kept.flatMap((p) => p.lines).join('\n'));
    if (code) {
      if (names.length && names.length <= NAMED) out.push({ text: names.join(', '), heading: 2 });
      out.push({ text: code, code: true });
    }
    kept = [];
    tokens = 0;
  };
  for (const part of partsIn(splitLines(text))) {
    const n = estimateTokens(part.lines.join('\n'));
    if (kept.length && tokens + n > TOGETHER) flush();
    kept.push(part);
    tokens += n;
  }
  flush();
  return out;
}

export function parseSettings(data: Uint8Array): ParsedFile {
  return {
    format: 'settings',
    lines: settingsLines(decodeText(data).replace(/^\uFEFF/, '')),
    untitled: true,
    warnings: [],
  };
}
