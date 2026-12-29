/**
 * Files that lie together and are one document between them: a note and the pictures it shows, a page a browser saved
 * and the folder it put beside it, a paper written in several files.
 *
 * Taken in one by one, a folder of notes was as many sources as it has screenshots, each picture a page of its own that
 * nobody could place, and the note said "as shown below" over nothing. So what belongs into another file is put there,
 * in the way that file's own format has for it, and is no source of its own. What no file refers to stays what it was.
 *
 * It is one set of rules for an archive (ingest/together.ts), a watched folder (ingest/watch.ts) and a folder dropped on
 * the upload page (web/src/pages/upload/gather.ts, which imports this file), so that a note is the same bytes, and the
 * same source, whichever way it came. Nothing here reads a file or knows where one is kept: whoever calls says. Pure.
 */

export interface Packed {
  /** Where it lies among the others: "notes/boiler/2026-12.md". */
  path: string;
  size: number;
}

export interface Whole<T> {
  /** The file's text, with a place for each picture (`filled`). */
  text: string;
  pictures: T[];
  /** What is part of it and no file of its own any more; the pictures among it. */
  used: T[];
}

export interface Reads<T> {
  /** The text of a file; undefined where it is none. */
  textOf: (file: T) => string | undefined;
  /** Whether it is a picture a document can hold. */
  isPicture: (file: T) => boolean;
  /** Bytes a file may have when all is in it. */
  most: number;
}

const NOTE = /\.(?:md|markdown)$/i;
const PAGE = /\.(?:html?|xhtml|shtml)$/i;
const PAPER = /\.(?:tex|ltx)$/i;
/** Whether other files may belong into this one, by its name. */
export const holdsOthers = (path: string): boolean => NOTE.test(path) || PAGE.test(path) || PAPER.test(path);

/** Letters for bytes take a third more. */
const weightOf = (size: number) => Math.ceil(size * 1.35);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
const called = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const place = (n: number) => `\u0001${n}\u0001`;

/** The text with each picture in its place. */
export const filled = (text: string, uris: readonly string[]): string =>
  text.replace(/\u0001(\d+)\u0001/g, (_m, n: string) => uris[Number(n)] ?? '');

/** The files that lie together, for what one of them calls another by. */
export class Shelf<T extends Packed> {
  private readonly byPath = new Map<string, T>();
  private readonly byName = new Map<string, T[]>();

  constructor(readonly files: readonly T[]) {
    for (const f of files) {
      const key = f.path.normalize('NFC').toLowerCase();
      this.byPath.set(key, f);
      const name = called(key);
      const same = this.byName.get(name);
      if (same) same.push(f);
      else this.byName.set(name, [f]);
    }
  }

  /**
   * The file `from` means by `to`: the one there on the way from its own folder, or from the top; else the only one
   * whose path ends so, since a site keeps "/img/chart.png" under a folder of its own. `anywhere`: its name alone will do,
   * the one nearest the top where there are several, as editors that link notes look it up.
   */
  find(from: string, to: string, anywhere = false): T | undefined {
    let asked = to.replace(/[?#].*$/, '').replace(/\\/g, '/');
    try {
      asked = decodeURIComponent(asked);
    } catch {
      // A name with a per cent sign of its own.
    }
    asked = asked.trim().normalize('NFC').toLowerCase();
    if (!asked || /^(?:[a-z][a-z\d+.-]*:|\/\/)/.test(asked)) return undefined;
    const along = (base: string) => {
      const steps: string[] = [];
      for (const s of `${base}${asked}`.split('/')) {
        if (s === '..') steps.pop();
        else if (s && s !== '.') steps.push(s);
      }
      return this.byPath.get(steps.join('/'));
    };
    const here = folderOf(from).normalize('NFC').toLowerCase();
    const there = (asked.startsWith('/') ? undefined : along(here)) ?? along('');
    if (there) return there;
    const same = this.byName.get(called(asked)) ?? [];
    const tail = `/${asked.replace(/^(?:\.{0,2}\/)+/, '')}`;
    const ending = same.filter((f) => `/${f.path.normalize('NFC').toLowerCase()}`.endsWith(tail));
    if (ending.length === 1) return ending[0];
    return anywhere ? [...same].sort((a, b) => a.path.length - b.path.length)[0] : undefined;
  }
}

/** A file with what belongs into it, where anything does. */
export function wholeOf<T extends Packed>(file: T, shelf: Shelf<T>, reads: Reads<T>): Whole<T> | undefined {
  const paper = PAPER.test(file.path);
  if (!holdsOthers(file.path)) return undefined;
  const text = reads.textOf(file);
  if (text === undefined) return undefined;
  if (paper) return paperOf(file, text, shelf, reads);
  const whole = PAGE.test(file.path) ? pageOf(file, text, shelf, reads) : noteOf(file, text, shelf, reads);
  return whole.used.length ? whole : undefined;
}

/** The files as they are taken in: each once, with what belongs into it, and without what is part of another. */
export function packed<T extends Packed>(files: readonly T[], reads: Reads<T>): Array<{ file: T; whole?: Whole<T> }> {
  if (files.length < 2) return files.map((file) => ({ file }));
  const shelf = new Shelf(files);
  const wholes = new Map<T, Whole<T>>();
  const used = new Set<T>();
  for (const file of files) {
    const whole = wholeOf(file, shelf, reads);
    if (!whole) continue;
    wholes.set(file, whole);
    for (const part of whole.used) used.add(part);
  }
  return files.flatMap((file) => {
    if (used.has(file)) return [];
    const whole = wholes.get(file);
    return [whole ? { file, whole } : { file }];
  });
}

/* ───────────────────────── pictures in a note, or in a page ───────────────────────── */

const FENCE = /^\s*(?:>\s*)*(`{3,}|~{3,})/;
/** "![[drawing.png|300]]", "![The hall](img/hall.png "from the door")", "<img src="img/hall.png">". */
const SHOWN =
  /!\[\[([^[\]|#^\n]+)(?:[#^][^[\]|\n]*)?(?:\|([^[\]\n]*))?\]\]|!\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|((?:[^()\s]|\([^()\s]*\))+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)|(<img\b[^>]*?\bsrc\s*=\s*)(?:"([^"]+)"|'([^']+)')/gi;

/** The pictures put in a file so far, each once, as long as there is room. */
class Pictures<T extends Packed> {
  readonly list: T[] = [];
  private room: number;

  constructor(
    private readonly file: T,
    private readonly shelf: Shelf<T>,
    private readonly reads: Reads<T>,
  ) {
    this.room = reads.most - file.size;
  }

  at(to: string, anywhere = false): number {
    const f = this.shelf.find(this.file.path, to, anywhere);
    return f && f !== this.file && this.reads.isPicture(f) ? this.put(f) : -1;
  }

  put(f: T): number {
    const there = this.list.indexOf(f);
    if (there >= 0) return there;
    const weight = weightOf(f.size);
    if (weight > this.room) return -1;
    this.room -= weight;
    return this.list.push(f) - 1;
  }

  takes(bytes: number): boolean {
    if (bytes > this.room) return false;
    this.room -= bytes;
    return true;
  }
}

/** The names of the pictures a text shows, wherever they lie: what it would be another file with. */
export const shownIn = (text: string): Set<string> =>
  new Set(
    [...text.matchAll(SHOWN), ...text.matchAll(FIGURE)].map((m) => {
      const to = (m[1] && !m[1].startsWith('\\') ? m[1] : (m[4] ?? m[5] ?? m[7] ?? m[8] ?? m[2] ?? '')).replace(
        /[?#].*$/,
        '',
      );
      try {
        return called(decodeURIComponent(to)).trim().normalize('NFC').toLowerCase();
      } catch {
        return called(to).trim().normalize('NFC').toLowerCase();
      }
    }),
  );

/** Each picture a text shows, by `say`: where it stands among those put in, and the words with it. */
const put = <T extends Packed>(text: string, pictures: Pictures<T>, say: (n: number, words: string) => string) =>
  text.replace(
    SHOWN,
    (
      all,
      linked?: string,
      alias?: string,
      alt?: string,
      inAngles?: string,
      plain?: string,
      tag?: string,
      quoted?: string,
      single?: string,
    ) => {
      const n = pictures.at(linked ?? inAngles ?? plain ?? quoted ?? single ?? '', linked !== undefined);
      if (n < 0) return all;
      if (tag) return `${tag}"${place(n)}"`;
      // A number after a link sets the picture's width.
      return say(n, alt ?? (alias && !/^\s*\d+(?:x\d+)?\s*$/.test(alias) ? alias : ''));
    },
  );

function noteOf<T extends Packed>(file: T, text: string, shelf: Shelf<T>, reads: Reads<T>): Whole<T> {
  const pictures = new Pictures(file, shelf, reads);
  // The note stays a note to read: a picture stands in it by its name, and what it is made of is at the end.
  const labels: string[] = [];
  const labelled = (n: number) => {
    if (labels[n] === undefined) {
      let label = called(pictures.list[n]!.path).replace(/[[\]\\]/g, ' ');
      while (labels.includes(label)) label = `${label}'`;
      labels[n] = label;
    }
    return labels[n]!;
  };
  let fence: string | undefined;
  const lines = text.split('\n').map((line) => {
    const mark = FENCE.exec(line)?.[1];
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
      fence = fence ? undefined : mark;
      return line;
    }
    if (fence) return line;
    // What is quoted as code shows how a picture is put in, and puts none in.
    return line
      .split(/(`+[^`\n]*`+)/)
      .map((part, i) => (i % 2 ? part : put(part, pictures, (n, words) => `![${words}][${labelled(n)}]`)))
      .join('');
  });
  const kept = labels.map((label, n) => `[${label}]: ${place(n)}`).filter(Boolean);
  return {
    text: kept.length ? `${lines.join('\n').trimEnd()}\n\n${kept.join('\n')}\n` : lines.join('\n'),
    pictures: pictures.list,
    used: pictures.list,
  };
}

function pageOf<T extends Packed>(file: T, text: string, shelf: Shelf<T>, reads: Reads<T>): Whole<T> {
  const pictures = new Pictures(file, shelf, reads);
  const said = put(text, pictures, (n, words) => `![${words}](${place(n)})`);
  // What a browser puts beside a page it saves: its programs, its styles, and pictures it does not show.
  const beside = `${file.path.replace(/\.[^./]+$/, '')}_files/`;
  const parts = shelf.files.filter((f) => f.path.startsWith(beside) && !pictures.list.includes(f));
  return { text: said, pictures: pictures.list, used: [...pictures.list, ...parts] };
}

/* ───────────────────────── a paper written in several files ───────────────────────── */

const PART = /\\(?:input|include|subfile)\s*\{([^{}\n]+)\}|\\input\s+([\w./-]+)/g;
const FIGURE = /(\\includegraphics\s*(?:\[[^\]]*\])?\s*)\{([^{}\n]+)\}/g;
const DRAWN = ['', '.png', '.jpg', '.jpeg', '.pdf', '.eps', '.svg'];
/** Styles, lists of works, and what the program writes for itself. */
const MADE_WITH =
  /\.(?:sty|cls|clo|bst|bib|bbl|bcf|blg|aux|log|out|toc|lof|lot|fls|fdb_latexmk|synctex|eps|ps|tikz|pgf|pdf_tex)$|(?:^|\/)Makefile$/i;
/** A part read in a part read in a part: a paper is not nested deeper. */
const PART_DEPTH = 5;
const isPaper = (text: string | undefined) => !!text && /\\begin\s*\{document\}/.test(text);

/** Whether a file is a part of a paper that lies above it or beside it, and nothing to read by itself. */
export const isPart = <T extends Packed>(file: T, shelf: Shelf<T>, reads: Reads<T>): boolean =>
  PAPER.test(file.path) &&
  !isPaper(reads.textOf(file)) &&
  shelf.files.some(
    (f) => f !== file && PAPER.test(f.path) && file.path.startsWith(folderOf(f.path)) && isPaper(reads.textOf(f)),
  );

function paperOf<T extends Packed>(main: T, own: string, shelf: Shelf<T>, reads: Reads<T>): Whole<T> | undefined {
  if (!isPaper(own)) return undefined;
  const pictures = new Pictures(main, shelf, reads);
  const used = new Set<T>();
  const read = (text: string, depth: number): string =>
    text
      .split('\n')
      .map((line) => {
        // Not in what follows a "%".
        const said = /^((?:[^%\\]|\\.)*)(%.*)?$/.exec(line);
        if (!said) return line;
        const whole = said[1]!
          .replace(PART, (all, braced?: string, bare?: string) => {
            const to = (braced ?? bare)!.trim();
            const part = shelf.find(main.path, `${to}.tex`) ?? shelf.find(main.path, to);
            if (!part || part === main || depth >= PART_DEPTH) return all;
            const inside = reads.textOf(part);
            if (inside === undefined || !pictures.takes(part.size)) return all;
            used.add(part);
            return `\n${read(inside, depth + 1)}\n`;
          })
          .replace(FIGURE, (all, before: string, to: string) => {
            const drawn = DRAWN.map((ext) => shelf.find(main.path, to.trim() + ext)).find(Boolean);
            if (!drawn) return all;
            used.add(drawn);
            // One drawn as a page of its own is told by its caption.
            const n = reads.isPicture(drawn) ? pictures.put(drawn) : -1;
            return n < 0 ? all : `${before}{${place(n)}}`;
          });
        return whole + (said[2] ?? '');
      })
      .join('\n');
  let text = read(own, 0);
  // The list of the works it cites, as the program that makes it left it beside the paper.
  const works = /\\bibliography\s*\{/.test(text)
    ? shelf.find(main.path, called(main.path).replace(PAPER, '.bbl'))
    : undefined;
  const list = works && reads.textOf(works);
  if (works && list !== undefined) {
    text = text.replace(/\\bibliography\s*\{[^{}]*\}/, () => `\n${list}\n`);
    used.add(works);
  }
  // What the paper is made with, and what was left out of it: a part it no longer reads in, a drawing it does not show.
  const under = folderOf(main.path);
  for (const f of shelf.files)
    if (
      f !== main &&
      f.path.startsWith(under) &&
      (MADE_WITH.test(f.path) || reads.isPicture(f) || (PAPER.test(f.path) && !isPaper(reads.textOf(f))))
    )
      used.add(f);
  return used.size ? { text, pictures: pictures.list, used: [...used] } : undefined;
}
