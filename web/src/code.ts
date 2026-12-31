/**
 * Code in a text: what stands between backticks, and the lines between fences. It is shown as it was written, so
 * nothing that is read out of a text or put into it (links, citations, dashes) looks inside. Without that a page about
 * notes said that a link is written `Three laws of motion`: the brackets around it had been taken for a link.
 * (server/src/util/code.ts does the same where a text is written and first sent; keep the two in step.)
 */
const BLOCK = /^[ \t]*(`{3,}|~{3,})[^\n]*\n(?:[^\n]*\n)*?[ \t]*\1[`~]*[ \t]*$/gm;
const SPAN = /(?<!`)(`{1,2})(?!`)([^\n]*?[^`\n])\1(?!`)/g;
const TOKEN = /\uE010(\d+)\uE011/g;

export interface Aside {
  /** The text with a token in place of each piece of code; a block is a line of one token. */
  text: string;
  /** The pieces as they were written, with their backticks or fences. */
  held: string[];
  /** The pieces put back into a text that has the tokens. `as` says what each becomes. */
  back: (text: string, as?: (code: string) => string) => string;
  /** The block a line keeps the place of, taken apart; null for any other line. */
  block: (line: string) => Code | null;
}

/** A piece of code: its words without backticks or fences, whether it stood on lines of its own, and its language. */
export interface Code {
  code: string;
  block: boolean;
  lang: string;
}

/** A text with its code set aside, or its blocks alone. One that has tokens already keeps them: these are numbered on from them. Pure. */
export function aside(text: string, what: 'all' | 'blocks' = 'all'): Aside {
  const held: string[] = [];
  const from = Math.max(-1, ...[...text.matchAll(TOKEN)].map((m) => Number(m[1]))) + 1;
  const at = (i: string | undefined) => held[Number(i ?? -1) - from];
  const hold = (code: string) => `\uE010${from + held.push(code) - 1}\uE011`;
  const blocks = /```|~~~/.test(text) ? text.replace(BLOCK, hold) : text;
  return {
    text: what === 'blocks' ? blocks : blocks.replace(SPAN, hold),
    held,
    back: (t, as = (code) => code) =>
      t.replace(TOKEN, (token, i: string) => {
        const code = at(i);
        return code === undefined ? token : as(code);
      }),
    block: (line) => {
      const code = codeOf(at(/^\s*\uE010(\d+)\uE011\s*$/.exec(line)?.[1]) ?? '');
      return code.block ? code : null;
    },
  };
}

/** A held piece taken apart: the words between its backticks, or a block's lines and the language its fence names. Pure. */
export function codeOf(held: string): Code {
  const block = /^([ \t]*)(?:`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n?[ \t]*(?:`{3,}|~{3,})[ \t]*$/.exec(held);
  if (block) {
    // Under the words of an item a block is set in as its fence is.
    const lines = block[3]!.split('\n').map((l) => l.slice(Math.min(block[1]!.length, /^[ \t]*/.exec(l)![0].length)));
    return { code: lines.join('\n'), block: true, lang: /^[\w+#-]+/.exec(block[2]!.trim())?.[0] ?? '' };
  }
  const words = held.replace(/^`+|`+$/g, '');
  // One space inside each end belongs to the backticks, as Markdown has it.
  return { code: /^ .*\S.* $/.test(words) ? words.slice(1, -1) : words, block: false, lang: '' };
}

/** A text cut short inside a block of code, with the block ended where the text ends. Pure. */
export function closed(text: string): string {
  let open = '';
  for (const line of text.split('\n')) {
    const mark = /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1];
    if (!mark) continue;
    if (!open) open = mark;
    else if (mark.startsWith(open) && line.trim() === mark) open = '';
  }
  return open ? `${text}\n${open}` : text;
}
