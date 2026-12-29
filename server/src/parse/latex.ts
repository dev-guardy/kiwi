/**
 * LaTeX, read as what the paper says once it is set: its commands are carried over to Markdown, which is read as any
 * other (parse/markdown.ts). The numbers a reader sees and the file does not hold (of a section, a figure, an equation,
 * a work cited) are counted as LaTeX counts them, so that "see Section 3.2" and "[14]" lead somewhere. A paper in
 * several files is put together before it gets here (ingest/together.ts).
 *
 * It is no TeX: a command nobody here knows is left out, and what stands in its braces is kept.
 */
import { decodeText, splitLines } from './encoding.ts';
import { parseMarkdown } from './markdown.ts';
import { argumentAt, mathText, withinBegin } from './tex-math.ts';
import type { ParsedFile } from './types.ts';

const SECTIONS = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
/** Sections deeper than this have no number in print. */
const NUMBERED_TO = 4;
const MATH = /^(?:equation|align|gather|multline|eqnarray|displaymath|math|flalign|alignat|split)$/;
const CODE = /^(?:verbatim|Verbatim|lstlisting|minted|alltt)$/;
const LISTS = /^(?:itemize|enumerate|description|compactitem|compactenum|inparaenum)$/;
const TABLES = /^(?:tabular|tabularx|tabulary|longtable|supertabular|array)$/;
/** Environments nobody reads: drawings given as programs, and what is set aside. */
const UNREAD = /^(?:tikzpicture|pgfpicture|comment|picture|filecontents|CCSXML)$/;
/** Commands with so much in braces after them that is told to the program, and to no reader. */
const TOLD: Record<string, number> = Object.fromEntries(
  [
    'documentclass usepackage vspace hspace bibliographystyle pagestyle thispagestyle input include graphicspath label nocite hypersetup pagenumbering addcontentsline:3 setlength:2 addtolength:2 setcounter:2 addtocounter:2 includepdf definecolor:3 color rule:2 fontsize:2 renewcommand:2 providecommand:2 DeclareMathOperator:2 newtheorem:2 theoremstyle hyphenation selectlanguage pageref index vskip markboth:2 captionsetup lstset cmidrule cline phantom hphantom vphantom raisebox:1 resizebox:2 scalebox:1 rotatebox:1 textcolor:1 colorbox:1 cellcolor rowcolor columncolor linespread',
  ]
    .join(' ')
    .split(/\s+/)
    .map((w) => {
      const [name, n] = w.split(':');
      return [name!, n === undefined ? 1 : Number(n)];
    }),
);
const FACES: Record<string, string> = { textbf: '**', emph: '*', textit: '*', textsl: '*' };
const LETTERS: Record<string, string> = {
  ss: 'ß',
  ae: 'æ',
  AE: 'Æ',
  oe: 'œ',
  OE: 'Œ',
  aa: 'å',
  AA: 'Å',
  o: 'ø',
  O: 'Ø',
  l: 'ł',
  L: 'Ł',
  i: 'ı',
  j: 'ȷ',
  dh: 'ð',
  th: 'þ',
  S: '§',
  P: '¶',
  dag: '†',
  ddag: '‡',
  copyright: '©',
  pounds: '£',
  textregistered: '®',
  texttrademark: '™',
  texteuro: '€',
  textdegree: '°',
  ldots: '…',
  dots: '…',
  textellipsis: '…',
  textbackslash: '\\\\',
  textasciitilde: '~',
  textasciicircum: '^',
  textbar: '|',
  textless: '&lt;',
  textgreater: '>',
  textendash: '–',
  textemdash: '—',
  textbullet: '•',
  textperiodcentered: '·',
  textquotedblleft: '“',
  textquotedblright: '”',
  textquoteleft: '‘',
  textquoteright: '’',
  textmu: 'μ',
  textsection: '§',
  LaTeX: 'LaTeX',
  LaTeXe: 'LaTeX',
  TeX: 'TeX',
  BibTeX: 'BibTeX',
  XeTeX: 'XeTeX',
  checkmark: '✓',
  slash: '/',
  ie: 'i.e.',
  eg: 'e.g.',
};
const ACCENTS: Record<string, string> = {
  "'": '\u0301',
  '`': '\u0300',
  '^': '\u0302',
  '"': '\u0308',
  '~': '\u0303',
  '=': '\u0304',
  '.': '\u0307',
  c: '\u0327',
  v: '\u030c',
  u: '\u0306',
  H: '\u030b',
  k: '\u0328',
  r: '\u030a',
  d: '\u0323',
  b: '\u0331',
};
/** Kinds of thing a reference names in words ("Figure 3"), by the counter they are counted with. */
const CALLED: Record<string, string> = { figure: 'Figure', table: 'Table', equation: 'Equation', section: 'Section' };
/** Steps of commands made of commands before a file is taken for one that never ends. */
const STEPS = 20_000;
const DEEPEST = 80;
/** Stands for what is known only once the whole is read: the number of what a label is on. */
const REF = /\u0001([^\u0001\u0002]*)\u0002([^\u0001\u0002]*)\u0001/g;

interface Macro {
  args: number;
  first?: string;
  body: string;
}

/** The lines without what follows a "%", which is said to whoever writes the file. */
const withoutComments = (text: string): string =>
  splitLines(text)
    .map((l) => {
      const said = /^((?:[^%\\]|\\.|\\$)*)%/.exec(l);
      // A line that is a comment alone is no line; one that ends in a "%" goes on in the next without a space.
      return said ? (said[1]!.trim() ? { text: said[1]!, joins: true } : undefined) : { text: l, joins: false };
    })
    .reduce((out, l) => (l ? out + l.text + (l.joins ? '' : '\n') : out), '');

class Reader {
  private readonly macros = new Map<string, Macro>();
  private readonly numbers = new Map<string, number>();
  private readonly labels = new Map<string, { number: string; kind: string }>();
  private readonly works = new Map<string, string>();
  private readonly notes: string[] = [];
  /** Theorems, lemmas and the like, by their environment: what each is called, and what it is counted with. */
  private readonly stated = new Map<string, { called: string; by: string }>();
  private readonly told = { title: '', author: '', date: '' };
  private last = { number: '', kind: 'section' };
  private chapters = false;
  private appendix = false;
  private steps = 0;

  read(source: string): { text: string; title?: string } {
    const at = source.search(/\\begin\s*\{document\}/);
    const head = at < 0 ? '' : source.slice(0, at);
    this.chapters = /\\chapter\b/.test(source);
    this.define(head);
    for (const key of ['title', 'author', 'date'] as const) this.tell(key, source);
    let body = at < 0 ? source : withinBegin(source, source.indexOf('}', at) + 1, 'document').inner.text;
    this.define(body);
    // Works are numbered as the list at the end numbers them, and cited before it.
    let n = 0;
    for (const m of body.matchAll(/\\bibitem\s*(?:\[(?:[^[\]]|\[[^\]]*\]|\{[^{}]*\})*\])?\s*\{([^{}]+)\}/g))
      this.works.set(m[1]!.trim(), String(++n));
    body = this.render(body, 0);
    const front = [
      this.told.title && `# ${this.told.title}`,
      this.told.author && this.told.author,
      /\d/.test(this.told.date) && this.told.date,
    ].filter(Boolean);
    const text = [...front, body, ...this.notes.map((t, i) => `[^${i + 1}]: ${t}`)]
      .join('\n\n')
      .replace(REF, (_m, key: string, how: string) => this.reference(key, how))
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n');
    return { text, ...(this.told.title ? { title: this.told.title } : {}) };
  }

  private tell(key: 'title' | 'author' | 'date', source: string): void {
    const m = new RegExp(String.raw`\\${key}\s*(?:\[[^\]]*\]\s*)?(?=\{)`).exec(source);
    if (!m) return;
    const said = argumentAt(source, m.index + m[0].length).text;
    this.told[key] = this.render(
      said.replace(/\\(?:and|And|AND)\b/g, ', ').replace(/\\\\/g, key === 'title' ? ' ' : ', '),
      1,
    )
      .replace(/\s+/g, ' ')
      // The marks that tie a name to its institute.
      .replace(key === 'author' ? /(?<!\[)\^(?:\([^)]*\)|\\?\S)/g : /$^/, '')
      .replace(/(?:\s*,\s*)+/g, ', ')
      .replace(/^[\s,]+|[\s,]+$/g, '')
      .trim();
  }

  /** The commands a file makes for itself. */
  private define(text: string): void {
    const made =
      /\\(?:re)?(?:new|provide)command\*?\s*\{?\s*\\([a-zA-Z]+)\s*\}?\s*(?:\[(\d)\])?\s*(?:\[([^\]]*)\])?\s*(?=\{)|\\def\s*\\([a-zA-Z]+)\s*((?:#\d)*)\s*(?=\{)|\\DeclareMathOperator\*?\s*\{\s*\\([a-zA-Z]+)\s*\}\s*(?=\{)/g;
    for (const m of text.matchAll(made)) {
      const body = argumentAt(text, m.index + m[0].length).text;
      const name = m[1] ?? m[4] ?? m[6]!;
      // One that stands for itself ("\renewcommand{\labelitemi}{…}") says nothing.
      if (body.includes(`\\${name}`)) continue;
      this.macros.set(name, {
        args: m[2] ? Number(m[2]) : m[5] ? m[5].length / 2 : 0,
        ...(m[3] === undefined ? {} : { first: m[3] }),
        body: m[6] ? `\\operatorname{${body}}` : body,
      });
    }
    for (const m of text.matchAll(/\\newtheorem\*?\s*\{([^{}]+)\}\s*(?:\[([^\]]*)\])?\s*\{([^{}]+)\}/g))
      this.stated.set(m[1]!, { called: m[3]!, by: m[2] ?? m[1]! });
  }

  private count(kind: string): number {
    const n = (this.numbers.get(kind) ?? 0) + 1;
    this.numbers.set(kind, n);
    return n;
  }

  private reference(key: string, how: string): string {
    const found = key.split(',').map((k) => this.labels.get(k.trim()));
    const said = found.map((f) => f?.number || '?').join(', ');
    if (how === 'eq') return `(${said})`;
    if (how === 'named') {
      const kind = found[0]?.kind ?? 'section';
      return `${this.stated.get(kind)?.called ?? CALLED[kind] ?? 'Section'} ${said}`;
    }
    return said;
  }

  private cite(keys: string, note: string): string {
    const said = keys.split(',').map((k) => this.works.get(k.trim()) ?? k.trim());
    return `\\[${said.join(', ')}${note ? `, ${note}` : ''}\\]`;
  }

  /** A formula with the file's own commands put in it. */
  private formula(tex: string): string {
    const inner = tex.replace(/\\label\s*\{([^{}]*)\}/g, (_m, key: string) => {
      this.labels.set(key.trim(), { ...this.last });
      return '';
    });
    return mathText(this.expanded(inner)).replace(/([*_`<])/g, (c) => (c === '<' ? '&lt;' : `\\${c}`));
  }

  private expanded(tex: string): string {
    let out = tex;
    for (let round = 0; round < 8; round++) {
      let any = false;
      const next: string[] = [];
      let from = 0;
      for (const m of out.matchAll(/\\([a-zA-Z]+)/g)) {
        const macro = this.macros.get(m[1]!);
        if (!macro || m.index < from || ++this.steps > STEPS) continue;
        const { text, end } = this.filled(macro, out, m.index + m[0].length);
        // A command before a letter ends there: what is put in its place does not run into it.
        next.push(out.slice(from, m.index), `{${text}}`);
        from = end;
        any = true;
      }
      if (!any) break;
      out = next.join('') + out.slice(from);
      if (out.length > tex.length * 50 + 100_000) break;
    }
    return out;
  }

  private filled(macro: Macro, s: string, at: number): { text: string; end: number } {
    const given: string[] = [];
    let end = at;
    if (macro.first !== undefined) {
      const m = /^\s*\[([^\]]*)\]/.exec(s.slice(end));
      given.push(m ? m[1]! : macro.first);
      if (m) end += m[0].length;
    }
    while (given.length < macro.args) {
      const a = argumentAt(s, end);
      given.push(a.text);
      end = a.end;
    }
    return { text: macro.body.replace(/#(\d)/g, (_m, n: string) => given[Number(n) - 1] ?? ''), end };
  }

  /** A run of the file as Markdown. */
  private render(s: string, depth: number): string {
    if (depth > DEEPEST) return '';
    let out = '';
    let i = 0;
    const arg = (): string => {
      const a = argumentAt(s, i);
      i = a.end;
      return a.text;
    };
    const option = (): string | undefined => {
      const m = /^\s*\[((?:[^[\]{}]|\{(?:[^{}]|\{[^{}]*\})*\}|\[[^\]]*\])*)\]/.exec(s.slice(i, i + 4000));
      if (!m) return undefined;
      i += m[0].length;
      return m[1]!;
    };
    const inner = (text: string) => this.render(text, depth + 1);
    const line = (text: string) =>
      inner(text)
        .replace(/\s*\n\s*/g, ' ')
        .trim();
    while (i < s.length) {
      const c = s[i]!;
      if (/\s/.test(c)) {
        const run = /^\s+/.exec(s.slice(i))![0];
        out += (run.match(/\n/g)?.length ?? 0) > 1 ? '\n\n' : ' ';
        i += run.length;
        continue;
      }
      if (c === '$') {
        const own = s[i + 1] === '$';
        const mark = own ? '$$' : '$';
        let end = s.indexOf(mark, i + mark.length);
        while (end > 0 && s[end - 1] === '\\') end = s.indexOf(mark, end + 1);
        if (end < 0) end = s.length;
        const said = this.formula(s.slice(i + mark.length, end));
        out += own ? `\n\n${said}\n\n` : said;
        i = end + mark.length;
        continue;
      }
      if (c === '{' || c === '}') {
        i++;
        continue;
      }
      if (c !== '\\') {
        const two = s.slice(i, i + 3);
        const [put, n] = two.startsWith('---')
          ? ['—', 3]
          : two.startsWith('--')
            ? ['–', 2]
            : two.startsWith('``')
              ? ['“', 2]
              : two.startsWith("''")
                ? ['”', 2]
                : c === '~'
                  ? [' ', 1]
                  : c === '`'
                    ? ['‘', 1]
                    : c === '&'
                      ? [' ', 1]
                      : [/[*_#<]/.test(c) ? (c === '<' ? '&lt;' : `\\${c}`) : c, 1];
        out += put;
        i += n;
        continue;
      }
      const name = /^\\([a-zA-Z@]+|[\s\S])/.exec(s.slice(i, i + 60))?.[1];
      if (!name) break;
      i += name.length + 1;
      const word = /^[a-zA-Z@]+$/.test(name);
      if (word && s[i] === '*') i++;
      if (!word) {
        if (name === '\\') {
          option();
          out += '\n';
        } else if (name === '(' || name === '[') {
          const close = s.indexOf(name === '(' ? '\\)' : '\\]', i);
          const said = this.formula(s.slice(i, close < 0 ? s.length : close));
          out += name === '(' ? said : `\n\n${said}\n\n`;
          i = close < 0 ? s.length : close + 2;
        } else if (ACCENTS[name] && name !== '-') {
          const on = arg().replace(/^\\([ij])$/, '$1');
          out += (on ? `${on[0]}${ACCENTS[name]}${on.slice(1)}` : '').normalize('NFC');
        } else if (/[,;: ]/.test(name)) out += ' ';
        else if (/[!/@-]/.test(name)) continue;
        else out += /[_#*]/.test(name) ? `\\${name}` : name;
        continue;
      }
      const macro = this.macros.get(name);
      if (macro && ++this.steps < STEPS) {
        const { text, end } = this.filled(macro, s, i);
        i = end;
        out += inner(text);
        continue;
      }
      const letter = LETTERS[name];
      if (letter !== undefined) {
        // The space after a command ends it, and is none of the text's.
        out += letter;
        if (s.startsWith('{}', i)) i += 2;
        else while (s[i] === ' ') i++;
        continue;
      }
      if (ACCENTS[name] && name.length === 1) {
        const on = arg().replace(/^\\([ij])$/, '$1');
        out += (on ? `${on[0]}${ACCENTS[name]}${on.slice(1)}` : '').normalize('NFC');
        continue;
      }
      if (SECTIONS.includes(name)) {
        option();
        const starred = s[i - 1] === '*';
        out += this.heading(name, line(arg()), starred);
        continue;
      }
      if (FACES[name]) {
        const said = line(arg());
        out += said && !/[*]/.test(said) ? `${FACES[name]}${said}${FACES[name]}` : said;
        continue;
      }
      if (/cite/i.test(name) && name !== 'nocite') {
        const first = option();
        const second = option();
        out += this.cite(arg(), line(second ?? first ?? ''));
        continue;
      }
      switch (name) {
        case 'begin':
          out += this.environment(arg(), s, i, depth, (end) => {
            i = end;
          });
          break;
        case 'end':
          arg();
          break;
        case 'label':
          this.labels.set(arg().trim(), { ...this.last });
          break;
        case 'ref':
        case 'eqref':
        case 'autoref':
        case 'cref':
        case 'Cref':
        case 'nameref':
        case 'vref':
          out += `\u0001${arg()}\u0002${name === 'eqref' ? 'eq' : name === 'ref' || name === 'vref' ? '' : 'named'}\u0001`;
          break;
        case 'href': {
          const to = arg();
          out += `[${line(arg())}](${to.replace(/\\([%#&_])/g, '$1')})`;
          break;
        }
        case 'url':
        case 'path':
        case 'nolinkurl':
          out += arg().replace(/\\([%#&_~])/g, '$1');
          break;
        case 'footnote':
        case 'footnotetext':
        case 'thanks':
          option();
          this.notes.push(line(arg()));
          out += `[^${this.notes.length}]`;
          break;
        case 'texttt':
        case 'code':
        case 'lstinline':
          if (name === 'lstinline') option();
          out += `\`${line(arg())
            .replace(/\\([_#*])/g, '$1')
            .replace(/&lt;/g, '<')
            .replace(/`/g, "'")}\``;
          break;
        case 'verb': {
          const mark = s[i]!;
          const end = s.indexOf(mark, i + 1);
          out += `\`${s.slice(i + 1, end < 0 ? s.length : end)}\``;
          i = end < 0 ? s.length : end + 1;
          break;
        }
        case 'includegraphics': {
          option();
          const to = arg().trim();
          if (to.startsWith('data:')) out += `\n\n![](${to})\n\n`;
          break;
        }
        case 'caption': {
          option();
          out += `\n\n${this.last.number ? `${CALLED[this.last.kind] ?? ''} ${this.last.number}: `.trimStart() : ''}${line(arg())}\n\n`;
          break;
        }
        case 'appendix':
          this.appendix = true;
          this.numbers.set(this.chapters ? 'chapter' : 'section', 0);
          break;
        case 'par':
          out += '\n\n';
          break;
        case 'newline':
        case 'linebreak':
          out += '\n';
          break;
        case 'quad':
        case 'qquad':
        case 'enspace':
        case 'hfill':
          out += ' ';
          break;
        case 'title':
        case 'author':
        case 'date':
          // Told above the text already.
          option();
          arg();
          break;
        case 'newcommand':
          arg();
          option();
          option();
          arg();
          break;
        case 'def':
          i = argumentAt(s, i).end;
          i += /^(?:#\d)*/.exec(s.slice(i))![0].length;
          arg();
          break;
        case 'multicolumn':
        case 'multirow':
          arg();
          if (name === 'multirow') option();
          arg();
          out += line(arg());
          break;
        case 'item':
          option();
          out += '\n';
          break;
        default:
          for (let n = TOLD[name] ?? 0; n > 0; n--) {
            option();
            arg();
          }
          option();
      }
    }
    return out;
  }

  private heading(name: string, title: string, starred: boolean): string {
    const at = SECTIONS.indexOf(name);
    const top = this.chapters ? 1 : 2;
    const level = Math.max(1, at - top + 2) + (this.told.title ? 0 : -1);
    let number = '';
    if (!starred && at > 0 && at <= NUMBERED_TO && at >= top) {
      const n = this.count(name);
      for (const deeper of SECTIONS.slice(at + 1)) this.numbers.set(deeper, 0);
      number = SECTIONS.slice(top, at)
        .map((k) => this.said(k, this.numbers.get(k) ?? 0, k === SECTIONS[top]))
        .concat(this.said(name, n, at === top))
        .join('.');
      this.last = { number, kind: 'section' };
    }
    return `\n\n${'#'.repeat(Math.min(6, Math.max(1, level + 1)))} ${number ? `${number} ` : ''}${title}\n\n`;
  }

  private said = (_kind: string, n: number, top: boolean): string =>
    top && this.appendix ? String.fromCharCode(64 + Math.min(26, Math.max(1, n))) : String(n);

  private environment(raw: string, s: string, at: number, depth: number, done: (end: number) => void): string {
    const name = raw.trim().replace(/\*$/, '');
    const { inner, end } = withinBegin(s, at, name);
    done(end);
    const text = inner.text;
    const inside = (t: string) => this.render(t, depth + 1);
    if (UNREAD.test(name)) return '';
    if (CODE.test(name)) {
      const body = text.replace(/^\s*\[[^\]]*\]/, '').replace(name === 'minted' ? /^\s*\{[^}]*\}/ : /^$/, '');
      return `\n\n\`\`\`\`\n${body.replace(/^\n|\n\s*$/g, '')}\n\`\`\`\`\n\n`;
    }
    if (MATH.test(name)) {
      const kept = this.last;
      const numbered = !raw.trim().endsWith('*') && !/^(?:displaymath|math|split)$/.test(name);
      if (numbered) this.last = { number: String(this.count('equation')), kind: 'equation' };
      const body = name === 'alignat' ? text.slice(argumentAt(text, 0).end) : text;
      const said = this.formula(body);
      const number = numbered ? `   (${this.last.number})` : '';
      this.last = kept;
      return name === 'math' ? said : `\n\n${said}${number}\n\n`;
    }
    if (LISTS.test(name)) return this.list(text, name, depth);
    if (TABLES.test(name)) return this.table(text, name, depth);
    if (/^(?:figure|table|wrapfigure|wraptable|sidewaystable|sidewaysfigure|algorithm)$/.test(name)) {
      const kept = this.last;
      const kind = /table/.test(name) ? 'table' : name === 'algorithm' ? 'algorithm' : 'figure';
      if (/\\caption(?!of|setup)/.test(text)) this.last = { number: String(this.count(kind)), kind };
      let body = text.replace(/^\s*\[[^\]]*\]/, '');
      if (name.startsWith('wrap')) body = body.replace(/^(?:\s*\{[^}]*\}){1,2}/, '');
      const said = inside(body);
      this.last = kept;
      return `\n\n${said.trim()}\n\n`;
    }
    if (name === 'thebibliography') {
      const items = text
        .slice(argumentAt(text, 0).end)
        .split(/\\bibitem\b/)
        .slice(1);
      const said = items.map((item, k) => {
        const own = item.replace(/^\s*(?:\[(?:[^[\]]|\[[^\]]*\]|\{[^{}]*\})*\])?\s*\{[^{}]*\}/, '');
        return `\\[${k + 1}\\] ${inside(own.replace(/\\newblock\b/g, ' '))
          .replace(/\s+/g, ' ')
          .trim()}`;
      });
      return `\n\n## References\n\n${said.join('\n\n')}\n\n`;
    }
    if (name === 'abstract') return `\n\n## Abstract\n\n${inside(text).trim()}\n\n`;
    if (/^(?:quote|quotation|verse)$/.test(name))
      return `\n\n${inside(text)
        .trim()
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n')}\n\n`;
    const stated = this.stated.get(name);
    if (stated || name === 'proof') {
      const own = /^\s*\[((?:[^[\]]|\[[^\]]*\])*)\]/.exec(text);
      const body = own ? text.slice(own[0].length) : text;
      const called = own ? ` (${inside(own[1]!).trim()})` : '';
      if (!stated) return `\n\n*Proof${called}.* ${inside(body).trim()}\n\n`;
      const kept = this.last;
      this.last = { number: String(this.count(stated.by)), kind: name };
      const said = `\n\n**${stated.called} ${this.last.number}${called}.** ${inside(body).trim()}\n\n`;
      this.last = kept;
      return said;
    }
    // One that only sets how its text is drawn: what it is told in brackets and braces before the text is left out.
    const told = /^(?:minipage|tabbing|multicols|adjustbox|spacing|threeparttable|subfigure|subtable)$/.test(name)
      ? text.replace(/^\s*(?:\[[^\]]*\]\s*)*(?:\{[^{}]*\})?/, '')
      : text;
    return `\n\n${inside(told).trim()}\n\n`;
  }

  /** The items of a list, each with what is under it set in. */
  private list(text: string, name: string, depth: number): string {
    const items: Array<{ mark?: string; text: string }> = [];
    // Items of the lists within are theirs.
    const marks =
      /\\(begin|end)\s*\{(?:itemize|enumerate|description|compactitem|compactenum|inparaenum)\*?\}|\\item\b\s*(?:\[((?:[^[\]]|\{[^}]*\})*)\])?/g;
    let level = 0;
    let from = -1;
    let mark: string | undefined;
    const close = (to: number) => {
      if (from >= 0) items.push({ ...(mark === undefined ? {} : { mark }), text: text.slice(from, to) });
    };
    for (const m of text.matchAll(marks)) {
      if (m[1]) level += m[1] === 'begin' ? 1 : -1;
      else if (!level) {
        close(m.index);
        from = m.index + m[0].length;
        mark = m[2];
      }
    }
    close(text.length);
    const ordered = /enum/.test(name);
    const said = items.map((item, k) => {
      const body = this.render(item.text, depth + 1)
        .trim()
        .replace(/\n{2,}/g, '\n')
        .split('\n')
        .filter((l) => l.trim());
      const own = item.mark === undefined ? '' : this.render(item.mark, depth + 1).trim();
      const sign = ordered && item.mark === undefined ? `${k + 1}.` : '-';
      const first = `${sign} ${own && !/^[-–—•*\\\s]*$/.test(own) ? `**${own.replace(/\*+/g, '')}** ` : ''}${body[0] ?? ''}`;
      return [first, ...body.slice(1).map((l) => `    ${l}`)].join('\n');
    });
    return `\n\n${said.join('\n')}\n\n`;
  }

  /** The rows of a table, a cell over several columns said in each. */
  private table(text: string, name: string, depth: number): string {
    let body = text.replace(/^\s*\[[^\]]*\]/, '');
    if (/^tabular[xy]$/.test(name)) body = body.slice(argumentAt(body, 0).end);
    body = body.slice(argumentAt(body, 0).end);
    const rows: string[][] = [];
    /** Cells said again below by a cell over several rows. */
    const held = new Map<number, { left: number; text: string }>();
    for (const raw of splitAt(body, '\\\\')) {
      const row = raw
        .replace(/^\s*\[[^\]]*\]/, '')
        .replace(
          /\\(?:hline|toprule|midrule|bottomrule|endhead|endfirsthead|endfoot|endlastfoot|addlinespace)\b(?:\[[^\]]*\])?/g,
          ' ',
        )
        .replace(/\\(?:cline|cmidrule)\s*(?:\([^)]*\))?\s*\{[^}]*\}/g, ' ')
        .replace(/\\caption(?:\[[^\]]*\])?\s*(?=\{)/g, '\\caption');
      if (!row.trim()) continue;
      const cells: string[] = [];
      for (const cell of splitAt(row, '&')) {
        const over = /\\multicolumn\s*\{(\d+)\}/.exec(cell);
        const down = /\\multirow\s*(?:\[[^\]]*\])?\s*\{(\d+)\}/.exec(cell);
        const said = this.render(cell, depth + 1)
          .replace(/\s*\n\s*/g, ' ')
          .replace(/\|/g, '\\|')
          .trim();
        const col = cells.length;
        const above = held.get(col);
        if (above && !said) {
          cells.push(above.text);
          if (--above.left <= 0) held.delete(col);
          continue;
        }
        if (down) held.set(col, { left: Number(down[1]) - 1, text: said });
        for (let n = 0; n < (over ? Math.min(40, Number(over[1])) : 1); n++) cells.push(said);
      }
      if (cells.some(Boolean)) rows.push(cells);
    }
    if (!rows.length) return '';
    const width = Math.max(...rows.map((r) => r.length));
    const line = (r: string[]) => `| ${Array.from({ length: width }, (_, k) => r[k] ?? '').join(' | ')} |`;
    return `\n\n${line(rows[0]!)}\n|${' --- |'.repeat(width)}\n${rows.slice(1).map(line).join('\n')}\n\n`;
  }
}

/** A text cut at a mark, but not where it stands within braces or in a part of its own. */
function splitAt(text: string, mark: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (!depth && text.startsWith(mark, i)) {
      out.push(text.slice(from, i));
      i += mark.length - 1;
      from = i + 1;
    } else if (text[i] === '\\') {
      const env = /^\\(begin|end)\s*\{/.exec(text.slice(i, i + 12))?.[1];
      if (env) depth += env === 'begin' ? 1 : -1;
      i++;
    } else if (text[i] === '{') depth++;
    else if (text[i] === '}') depth = Math.max(0, depth - 1);
  }
  out.push(text.slice(from));
  return out;
}

/** The lines of a paper, a paragraph on a line of its own: how the file breaks them says nothing. */
export const texToMarkdown = (source: string): { text: string; title?: string } =>
  new Reader().read(withoutComments(source));

export async function parseTex(data: Uint8Array): Promise<ParsedFile> {
  const { text, title } = texToMarkdown(decodeText(data).replace(/^\uFEFF/, ''));
  const parsed = await parseMarkdown(new TextEncoder().encode(text));
  return { ...parsed, format: 'tex', ...(title ? { titleHint: title.replace(/[*\\]/g, '') } : {}) };
}
