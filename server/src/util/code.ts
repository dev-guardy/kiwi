/**
 * Code in a text: what stands between backticks, and the lines between fences. It is shown as it was written, so
 * nothing that is read out of a text or put into it (links, citations, dashes) looks inside. Without that a page about
 * notes said that a link is written `Three laws of motion`: the brackets around it had been taken for a link.
 * (web/src/code.ts does the same where a page is drawn; keep the two in step.)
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

/** A line that begins a block of code, or keeps the place of one set aside. */
export const BLOCK_LINE = /^\s*(?:`{3,}|~{3,}|\uE010\d+\uE011\s*$)/;

/** What `change` makes of a text, its code left as it is. Pure. */
export function outsideCode(text: string, change: (text: string) => string): string {
  const code = aside(text);
  return code.back(change(code.text));
}

/**
 * Markup typed out: a link or an embed ("[[Notes]]", "![[plan.png]]", "[Notes](Notes.md)", where an address on the web
 * is a link), words struck through, marked or left as a remark ("~~old~~", "==new==", "%%later%%"), the mark of a note
 * ("[^1]"). Bold is not among them: a plain text file may be written with it, and a page may mean it.
 */
const TYPED =
  /!?\[\[[^[\]\n]+\]\]|!?\[[^[\]\n]+\]\((?!https?:|mailto:)[^()\s]*\)|(~~|==|%%)(?=[^\s~=%])[^~=%|\n]*(?<=\S)\1|\[\^[\w-]+\]/g;
/** What opens a line of its own, typed out in a cell: a task ("- [ ]"), a callout ("> [!note]"), a fence, a block's name. */
const TYPED_CELL = /^(?:[-*+] \[[ xX]\]|> ?\[![\w-]+\]|`{3,}|~{3,}|\^[\w-]+|#{2,6}|>)$/;

/**
 * A text with the markup its sources show as an example set between backticks. A guide to a notes program writes
 * "[[Three laws]]" to say how a link is typed; copied into a page as it stands, that is a link to a page there is not,
 * and the brackets it was about are lost. Pure.
 */
export function examplesAsCode(text: string, sources: readonly string[]): string {
  const showing = sources.filter((s) => /\[\[|\]\(|~~|==|%%|\[\^/.test(s));
  if (!showing.length) return text;
  const shown = (typed: string) => showing.some((s) => s.includes(typed));
  return outsideCode(text, (words) =>
    words
      .replace(TYPED, (typed) => (shown(typed) ? `\`${typed}\`` : typed))
      // Beside such examples a table lists the marks that open a line, which no reader takes for examples alone.
      .replace(/^\|.*\|[^|\n]*$/gm, (row) =>
        row.replace(/(?<=\| *)[^|\s][^|]*?(?= *\|)/g, (cell) => {
          if (!TYPED_CELL.test(cell) || !shown(`| ${cell} |`)) return cell;
          return cell.startsWith('`') ? `\`\` ${cell} \`\`` : `\`${cell}\``;
        }),
      ),
  );
}

/** Words of a script that no code is written in: "`인사 규정`" is a name set off, not a thing to type. */
const NAME = /^[\p{sc=Hangul}\p{sc=Han}\p{sc=Hira}\p{sc=Kana}ー「」『』《》·ㆍ ]+$/u;

/** A text whose names stand without backticks, where no source writes them as code (a button, a folder's name). Pure. */
export const namesNotCode = (text: string, sources: readonly string[]): string =>
  // Every piece of code is read, so that what stands between two of them is not taken for one.
  text.replace(/(`+)([^`\n]+)\1(?!`)/g, (whole, _, name: string) =>
    NAME.test(name) && !sources.some((s) => s.includes(whole)) ? name : whole,
  );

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

/** A block of code among the lines of a text: its opening fence, and where it begins and ends, both fences with it. */
export interface Fenced {
  opens: string;
  from: number;
  to: number;
}

/** For each line of a text the block of code it stands in, if any. Pure. */
export function fencesOf(lines: readonly string[]): Array<Fenced | undefined> {
  const out = new Array<Fenced | undefined>(lines.length).fill(undefined);
  for (let i = 0; i < lines.length; i++) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(lines[i]!)?.[1];
    if (!mark) continue;
    const to = lines.findIndex((l, k) => k > i && l.trim().startsWith(mark) && !l.trim().replaceAll(mark[0]!, ''));
    if (to < 0) continue;
    out.fill({ opens: lines[i]!, from: i, to }, i, to + 1);
    i = to;
  }
  return out;
}

/**
 * What goes above and below the lines from `from` up to `to` (not included) when they are taken out of a text: the fences
 * of the code they were cut in, without which the rest of a program reads as prose. Pure.
 */
export function fencesAround(
  lines: readonly string[],
  from: number,
  to: number,
  code = fencesOf(lines),
): { above?: string; below?: string } {
  const [first, last] = [code[from], code[to - 1]];
  return {
    ...(first && first.from < from ? { above: first.opens } : {}),
    ...(last && last.to >= to ? { below: lines[last.to]! } : {}),
  };
}
