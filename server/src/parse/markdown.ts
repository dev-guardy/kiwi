/**
 * Markdown, read as what it says and not as what it is typed with: "**①** 연차는 `15일`" is "① 연차는 15일". Its marks stood
 * in the passages as letters, so that a table was lines of bars, a bold paragraph number no paragraph, and a word in
 * bold another word than the one searched for.
 *
 * It is made into HTML (micromark) and read as a page is (parse/html.ts), but for what a page does not keep: a line that
 * ends where its writer ended it stays a line, an item keeps its own number, a link says where it leads, a picture kept
 * elsewhere is told by its words, and the fields set above the text (a date, an author) are read.
 */
import { micromark } from 'micromark';
import { gfmFootnote, gfmFootnoteHtml } from 'micromark-extension-gfm-footnote';
import { gfmTable, gfmTableHtml } from 'micromark-extension-gfm-table';
import { opensItem } from '../segment/grammar.ts';
import { outsideCode } from '../util/code.ts';
import { decodeText, splitLines } from './encoding.ts';
import { decodeHtmlEntities, htmlLines, warningsOf } from './html.ts';
import { withFences } from './indented.ts';
import { mathIn } from './tex-math.ts';
import type { Line, ParsedFile } from './types.ts';

/** The fields set above the text, between two lines of dashes. */
const FRONT = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const FIELD = /^([\p{L}\p{N}_ .-]{1,40}):[ \t]*(.*)$/u;
const TITLED = /^(?:title|제목)$/i;
/** What a field tells the program that shows the text: its looks and its address, nothing about what is written. */
const OF_THE_PAGE = /^(?:css_?class(?:es)?|layout|permalink|slug|banner|cover)$/i;
const FENCE = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*(\S?)/;
/** The same where it opens a block, which an item of a list may do with its first words ("- ```sh"). */
const FENCE_OPENS = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})/;
/** A line this wide (a letter of Hangul counts two) was broken by an editor's margin, not by its writer. */
const WRAPPED = 60;
/** A line as long as a clause: shorter ones, one under the other, are a list. */
const CLAUSE = 40;
/** What one note calls another by, in editors that link notes: "[[출장 규정|규정]]", "![[도면.png]]". */
const NOTE_LINK = /(`+)(?:(?!\1).)+\1|(!?)\[\[([^[\]|\n]+)(?:\|([^[\]\n]+))?\]\]/g;
/** What a site generator puts its own parts in with: "{{< note >}}", "{{< tooltip text="등대" id="lamp" >}}", "{{% tab %}}". */
const SHORTCODE = /\{\{\s*(?:<|%)\s*(\/?)\s*([\w.-]+)\s*([^{}]*?)\s*\/?\s*(?:>|%)\s*\}\}/g;
/** One of those broken over lines, and a link whose words are ("[Paper" / "lamps](lamps.md)"). */
const BROKEN_PART = /\{\{\s*(?:<|%)[^{}]{0,400}?(?:>|%)\s*\}\}|(?<=\[[^[\]\n]{1,200})\n(?=[^[\]\n]{0,200}\]\()/g;
/** The words a part shows are in one of these, or else what it names stands for them ("term_id="mooring-line""). */
const SHOWN = /\b(?:text|title|name|caption|label|alt)\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const NAMES = /\b\w*id\s*=\s*"([\p{L}\p{N}_ -]+)"/u;
/** The note a link leads to and the heading in it, as the editor shows them: "온실#물 주기" is "온실 > 물 주기", "#물 주기" its own heading. */
const partsOf = (to: string): string => {
  const parts = to.split('#').filter((x) => x.trim() && !x.startsWith('^'));
  return parts.length ? parts.map((x) => x.trim()).join(' > ') : to;
};
const shownIn = (told: string): string | undefined => {
  const shown = SHOWN.exec(told);
  return shown ? (shown[1] ?? shown[2]) : undefined;
};
const shownBy = (told: string): string => shownIn(told) ?? NAMES.exec(told)?.[1]?.replace(/[-_]/g, ' ') ?? '';
/** What a site is told of a heading or a block, and no reader: its anchor, its class ("## Pausing a lamp {#pausing}", "{: .note}"). */
const ATTRIBUTES = /(?<=^\s*#{1,6}\s.*\S)\s*\{:?\s*[#.][^{}\n]*\}\s*$|^\s*\{:\s*[#.\w][^{}\n]*\}\s*$/;
/**
 * What an editor of notes keeps for itself and shows no reader: a remark between two and two percent signs, within a line
 * or over several, and the name another note finds a paragraph by (" ^4f2a1c" at its end).
 */
const REMARK = /(`+)(?:(?!\1).)+\1|%%[^%\n]+%%/g;
const REMARK_OPENS = /^\s*%%\s*$/;
const NAMED_BLOCK = /(?:^|(?<=\S)\s+)\^(?=[\w-]*[\d-])[\w-]{4,}\s*$/;
/** The kind set before a callout: "> [!note] 제목". */
const CALLOUT = /^(\s*(?:>\s*)+)\[!\w+\][+-]?\s*/;
/** Bold, but in what is quoted as code. */
const BOLD = /(`+)(?:(?!\1).)+\1|(?<!\\)\*\*(?=[^\s*])([^*`\n]*?[^\s*])\*\*/g;
const GENERIC_ALT = /^(?:그림|사진|이미지|image|img|picture|photo|untitled)?\s*[\d.]*(?:\.\w{2,4})?$/i;

const width = (s: string) =>
  [...s].reduce((n, c) => n + (/[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uff60]/.test(c) ? 2 : 1), 0);

/**
 * The fields above the text as lines ("시행일: 2026-10-02"), the title apart. A field that lists things with fields of
 * their own ("첨부파일: - 번호: 1, 제목: …") is a line for each of them, without where each can be fetched.
 */
function fieldsOf(front: string): { title?: string; lines: Line[] } {
  const lines: Line[] = [];
  let title: string | undefined;
  let name = '';
  let listed: string[] = [];
  /** Whether the field's lines are one text broken over them ("설명: >"). */
  let folded = false;
  let inside: string[] | undefined;
  const endItem = () => {
    if (inside?.length) lines.push({ text: `${name}: ${inside.join(', ')}` });
    inside = undefined;
  };
  const endField = () => {
    endItem();
    if (name && listed.length) lines.push({ text: `${name}: ${listed.join(folded ? ' ' : ', ')}` });
    listed = [];
  };
  const bare = (v: string) =>
    v
      .trim()
      // What follows a mark of its own is said to whoever keeps the file, and a switch says nothing about what is written.
      .replace(/(?:^|\s+)#\s.*$/, '')
      .replace(/^(?:true|false)$/i, '')
      .replace(/^(["'])(.*)\1$/, '$2')
      .replace(/^\[(.*)\]$/, '$1')
      .replace(/^[|>][+-]?$/, '')
      .trim();
  for (const raw of front.split('\n')) {
    if (/^\s*#(?:\s|$)/.test(raw)) continue;
    const top = /^\S/.test(raw) && !/^-\s/.test(raw) ? FIELD.exec(raw) : null;
    if (top) {
      endField();
      const value = bare(top[2]!);
      name = top[1]!.trim();
      folded = /^[|>][+-]?\s*$/.test(top[2]!.trim());
      if (OF_THE_PAGE.test(name)) name = '';
      else if (!TITLED.test(name)) listed = value ? [value] : [];
      else [title, name] = [value || undefined, ''];
      continue;
    }
    const [, dash, rest] = /^\s*(-\s+)?(.*?)\s*$/.exec(raw)!;
    if (dash) endItem();
    if (!rest || !name) continue;
    const field = FIELD.exec(rest);
    if (!field) listed.push(bare(rest));
    else {
      inside ??= [];
      const value = bare(field[2]!);
      if (value && !/^https?:/.test(value)) inside.push(`${field[1]!.trim()} ${value}`);
    }
  }
  endField();
  return { ...(title ? { title } : {}), lines };
}

/** A line that opens something of its own: an item, a heading, a row, a quote, a picture, markup of a page. */
const OPENS = /^\s*(?:[-*+]\s|\d{1,9}[.)]\s|#{1,6}\s|\||>|<|!\[|\[[^\]]+\]:)/;
/** What a word may stand in where a line begins with it: bold, code, a link. */
const BEFORE_WORD = /^[\s*_`[("'“‘]*/;

/**
 * The lines that go on in the next because their paragraph was broken as its writer went along, at a clause or before a
 * link ("A lamp's status is a" / "[LampStatus](…)" / "object, which has a phase"): a line of it other than the first
 * begins with a small letter, so its line ends mean nothing. Lines under one that announces them are a list, and short
 * ones are ("준비물" / "usb 케이블"): the line that goes on so is as long as a clause.
 */
function brokenAnywhere(lines: readonly string[]): Set<number> {
  const out = new Set<number>();
  for (let from = 0; from < lines.length; ) {
    let to = from + 1;
    while (
      lines[from]!.trim() &&
      to < lines.length &&
      lines[to]!.trim() &&
      !OPENS.test(lines[to]!) &&
      !FENCE_OPENS.test(lines[to]!)
    )
      to++;
    const words = lines
      .slice(from, to)
      .map((l) => l.replace(SHORTCODE, (_, _c, _p, told: string) => shownBy(told)).replace(OPENS, ''))
      .map((l) => l.replace(BEFORE_WORD, ''));
    const goesOn = (line: string) => !/[:：]\s*$/.test(line);
    const broken = words.some(
      (w, i) => i > 0 && /^\p{Ll}/u.test(w) && goesOn(words[i - 1]!) && !/[.。!?]\s*$/.test(words[i - 1]!),
    );
    // Under the mark of an item they are the item's own words, whatever it begins with.
    const begins = /^[^\p{Ll}]/u.test(words[0]!) || /^\s*(?:[-*+]|\d{1,9}[.)])\s/.test(lines[from]!);
    if (broken && begins && words.some((w) => width(w) >= CLAUSE))
      for (let i = from; i < to - 1; i++) if (goesOn(lines[i]!)) out.add(i);
    from = to;
  }
  return out;
}

/** The text with its lines ended where their writer ended them, and with what other editors add said in plain Markdown. */
function plainMarkdown(text: string): string {
  const lines = outsideCode(text, (words) =>
    words.replace(BROKEN_PART, (part) => part.replace(/[ \t]*\n[ \t]*/g, ' ')),
  ).split('\n');
  const broken = brokenAnywhere(lines);
  let fence: string | undefined;
  let remark = false;
  return lines
    .map((line, i) => {
      if (fence) {
        const [, f, told] = FENCE.exec(line) ?? [];
        // One that names a language opens a block and closes none.
        if (f && f[0] === fence[0] && f.length >= fence.length && !told) fence = undefined;
        return line;
      }
      fence = FENCE_OPENS.exec(line)?.[1];
      // Right under the words of an item, a block loses the ends of its lines (micromark): an empty line between them.
      if (fence) return FENCE.test(line) && lines[i - 1]?.trim() ? `${/^(?:\s*>)*/.exec(line)![0]}\n${line}` : line;
      if (REMARK_OPENS.test(line) && (remark || lines.slice(i + 1).some((l) => REMARK_OPENS.test(l)))) {
        remark = !remark;
        return '';
      }
      if (remark) return '';
      const said = line
        .replace(ATTRIBUTES, '')
        .replace(REMARK, (m, code?: string) => (code ? m : ''))
        .replace(NAMED_BLOCK, '')
        .replace(CALLOUT, '$1')
        .replace(SHORTCODE, (m, closes: string, _part: string, told: string, at: number) => {
          if (closes) return '';
          // In a sentence, what it names is what it shows; alone on its line it only opens a part of the page.
          const alone = line.trim() === m.trim() || !/\p{L}/u.test(line.slice(0, at) + line.slice(at + m.length));
          return alone ? (shownIn(told) ?? '') : shownBy(told);
        })
        // What is quoted as code shows how a link is typed, and is none.
        .replace(NOTE_LINK, (m, code?: string, picture?: string, to?: string, shown?: string) =>
          code ? m : picture ? '' : (shown ?? partsOf(to!)),
        )
        .replace(/(`+)(?:(?!\1).)+\1|==(?=\S)([^=\n]+?)(?<=\S)==/g, (m, _tick, marked?: string) => marked ?? m)
        .replace(/<\/img>/gi, '')
        // "**국가(정부)**는": before a letter, a mark after a bracket does not end what is bold.
        .replace(BOLD, (m, _tick, shown: string | undefined) => shown ?? m)
        // "2*3*4" multiplies, and "1)" is another number than "1.", which is all a list would keep of it.
        .replace(/(?<=\d)\*(?=\d)/g, '\\*')
        .replace(/^((?:\s*>)*\s*(?:[-*+]\s+)?\d{1,9})\)(?=\s)/, '$1\\)');
      const next = lines[i + 1];
      if (!said.trim() || !next?.trim()) return said;
      const goesOn =
        broken.has(i) ||
        (width(said.trimEnd()) >= WRAPPED && !/[.。:;!?)\]]\s*$/.test(said) && !opensItem(next.replace(/\\/g, '')));
      return goesOn ? said : `${said.trimEnd()}  `;
    })
    .join('\n');
}

/** What stands between dollar signs in a line, or over several between two and two, as text; and nothing in what is quoted as code. */
function withFormulas(text: string): string {
  if (!/\$|\\[([]/.test(text)) return text;
  const out: string[] = [];
  let kept: string[] = [];
  const flush = () => {
    if (!kept.length) return;
    out.push(
      kept
        .join('\n')
        .split(/(`+[^`\n]*`+)/)
        .map((part, i) =>
          i % 2
            ? part
            : mathIn(part, (said, own) => {
                const shown = said.replace(/[*_`[\]|]/g, '\\$&').replace(/</g, '&lt;');
                return own ? `\n\n${shown}\n\n` : shown;
              }),
        )
        .join(''),
    );
    kept = [];
  };
  let fence: string | undefined;
  for (const line of text.split('\n')) {
    const f = FENCE.exec(line)?.[1];
    const opens = fence ? undefined : FENCE_OPENS.exec(line)?.[1];
    if (opens) {
      flush();
      fence = opens;
      out.push(line);
    } else if (fence) {
      if (f && f[0] === fence[0] && f.length >= fence.length) fence = undefined;
      out.push(line);
    } else kept.push(line);
  }
  flush();
  return out.join('\n');
}

/** A picture kept in the text itself, under the name the text shows it by, or where it is shown. */
const KEPT_PICTURE = /^(\[[^\]\n]+\]:[ \t]*)(data:image\/\S+)[ \t]*$|(\]\()(data:image\/[^\s)]+)(?=\))/gm;

/** Links with where they lead, and pictures kept elsewhere by their words. */
const said = (html: string): string =>
  html
    .replace(/<img src="(?!data:)[^"]*" alt="([^"]*)"[^>]*>/g, (_m, alt: string) =>
      GENERIC_ALT.test(decodeHtmlEntities(alt).trim()) ? '' : alt,
    )
    .replace(/<a href="((?:https?|mailto):[^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (m, to: string, shown: string) =>
      shown.includes(to.replace(/^mailto:/, '')) ? m : `${shown} (${to.replace(/^mailto:/, '')})`,
    )
    .replace(/<a [^>]*data-footnote-backref[^>]*>[\s\S]*?<\/a>/g, '')
    .replace(/<sup><a [^>]*data-footnote-ref[^>]*>(\d+)<\/a><\/sup>/g, '[$1]')
    .replace(/<section data-footnotes[\s\S]*<\/section>/, (notes) => {
      let n = 0;
      return notes.replace(/<li id="[^"]*">\s*<p>/g, () => `<li><p>[${++n}] `).replace(/<\/?ol>/g, '');
    });

export async function parseMarkdown(data: Uint8Array): Promise<ParsedFile> {
  // Pictures stand aside while the text is read: letter by letter, a photograph takes longer than all the rest.
  const pictures: string[] = [];
  const text = splitLines(decodeText(data).replace(/^\uFEFF/, ''))
    .join('\n')
    .replace(KEPT_PICTURE, (_m, label?: string, named?: string, opens?: string, shown?: string) => {
      pictures.push(named ?? shown!);
      return `${label ?? opens}data:,${pictures.length - 1}`;
    });
  const front = FRONT.exec(text);
  const fields = front ? fieldsOf(front[1]!) : undefined;
  const html = micromark(plainMarkdown(withFormulas(withFences(fields ? text.slice(front![0].length) : text))), {
    allowDangerousHtml: true,
    allowDangerousProtocol: true,
    // Lines set in by four spaces are as often the items of an item: those that are a program have their fences (indented.ts).
    extensions: [gfmTable(), gfmFootnote(), { disable: { null: ['codeIndented'] } }],
    htmlExtensions: [gfmTableHtml(), gfmFootnoteHtml({ label: ' ', backLabel: '' })],
  });
  const r = await htmlLines(
    said(html).replace(/(<img src=")data:,(\d+)(?=")/g, (_m, tag: string, n: string) => tag + pictures[Number(n)]),
    { ordinal: '.' },
  );
  // Several headings of the first order, and none at the top, are the parts of a note.
  const titled = r.lines[0]?.heading === 1 || r.lines.filter((l) => l.heading === 1).length === 1;
  return {
    format: 'md',
    lines: [...(fields?.lines ?? []), ...r.lines],
    titleHint: fields?.title ?? (titled ? r.titleHint : undefined),
    ...warningsOf(r),
  };
}
