import { diffWordsWithSpace } from 'diff';
import {
  createContext,
  Fragment,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Markdown from 'react-markdown';
import { Link } from 'react-router-dom';
import remarkGfm from 'remark-gfm';
import type { Amendment, Article, HumanLine, Segment } from '../api';
import { remarkAsMeant } from '../as-meant';
import { aside } from '../code';
import { type Key, useT } from '../i18n';
import { usePresence } from '../motion';
import { passageName, sourcedName, unitOfFormat } from '../passage';
import { PICTURE, pictureSources } from '../pictures';
import { rehypeKeepTogether } from '../unparted';
import { fmtDate, normName, slug, stripMarkup } from '../util';
import { CodeBlock } from './CodeBlock';
import { Alert, Chevron, Pencil } from './icons';
import { headingsIn, numberHeadings, type OutlineItem, setFolded, useFoldContext } from './Outline';
import { HeadingLock } from './SectionLocks';
import { CellPicture, Figure, holdsMoreThanName, SegText } from './SegText';
import { SourceRef } from './SourceRef';
import { TableWrap } from './ui';

/**
 * Renders the stored article text. Three notations are turned into elements:
 *   [@seg]          a numbered citation; hover shows the source, click opens it
 *   {{원문:seg}}     the source text itself, taken from the database
 *   [[제목|표시]]    a link to another article, live only if the reader may open it
 *   {{개정:am}} {{신설:am}}   a mark beside a line that changed with its source; it opens what changed
 *   {{삭제:am}}      a line that was removed with its source, shown struck through
 *   {{계산:1,824-1,639}}  after a number: the number is a calculation from figures the sentence cites
 * Lines a person edited get a quiet mark in the margin; it is not part of the stored text.
 *
 * Every citation mark is numbered by where it stands in the stored text (`summary + "\n" + body`,
 * from 0), because that is how the editors say which words of a passage support which sentence
 * (`quotes`) and what kind of claim a sentence is (`claims`). The number rides on the mark through
 * the transformations below as "[@seg__3]", and a mark that stands for several sentences (repeated
 * citations shown once) carries all of theirs: "[@seg__3_4_5]".
 */

export interface CiteApi {
  numberOf: (id: string) => number | undefined;
  segment: (id: string) => Segment | undefined;
  /** A mark pointed at with a mouse or reached with the keyboard (`el`), or left (null). */
  onHover: (id: string | null, el: HTMLElement | null, marks?: number[]) => void;
  /** `marks`: the positions in the stored text of the citation marks this one stands for. */
  onOpen: (id: string, marks?: number[]) => void;
  /** A mark tapped with a finger or a pen, where the page shows its card first; without it a tap opens it. */
  onTap?: (id: string, marks: number[], el: HTMLElement) => void;
  /** Said beside a mark whose sentence is a forecast or a view (whose, and when), or the AI's own comparison. */
  attribution?: (id: string, marks: number[]) => ReactNode;
}

/** "[@seg]" → "[@seg__<n>]", numbering marks from `from` in order of appearance. */
export function numberMarks(text: string, from = 0): string {
  let n = from;
  return text.replace(/\[@([a-z0-9_]+?)\]/g, (_, id: string) => `[@${id}__${n++}]`);
}

/** How many citation marks a stored text has. */
export const countMarks = (text: string): number => text.match(/\[@[a-z0-9_]+\]/g)?.length ?? 0;

/** A numbered mark's segment id and the positions it stands for. */
export function splitMark(token: string): { id: string; marks: number[] } {
  const at = token.indexOf('__');
  if (at < 0) return { id: token, marks: [] };
  return {
    id: token.slice(0, at),
    marks: token
      .slice(at + 2)
      .split('_')
      .filter(Boolean)
      .map(Number),
  };
}

/** Numbers citations in order of first appearance. */
export function citationOrder(...texts: string[]): string[] {
  const seen = new Set<string>();
  for (const t of texts)
    for (const m of t.matchAll(/\[@([a-z0-9_]+)\]|\{\{원문:([a-z0-9_]+)\}\}/g)) seen.add((m[1] ?? m[2])!);
  return [...seen];
}

/**
 * The columns of a table that held nothing but marks ("근거"), once the marks went up to its head: an empty column under
 * a heading reads as something missing. Lines are the head, the rule and the rows.
 */
function withoutMarkColumns(table: string[], rows: readonly string[]): string[] {
  const cells = (row: string) =>
    row
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|');
  const before = rows.map(cells);
  const width = cells(table[1]!).length;
  if (![table[0]!, ...rows].every((r) => cells(r).length === width)) return table;
  const only = (c: string) => c.includes('[@') && !c.replace(/\[@[a-z0-9_]+\]/g, '').trim();
  const gone = Array.from({ length: width }, (_, c) => before.every((r) => only(r[c]!)));
  if (!gone.includes(true) || !gone.includes(false)) return table;
  return table.map(
    (row) =>
      `|${cells(row)
        .filter((_, c) => !gone[c])
        .join('|')}|`,
  );
}

/**
 * A table whose rows all rest on exactly the same sources, and each on them alone, carries the marks once, at the end
 * of its head: the same mark at the end of every row ("공사 39기¹", "육사 47기¹", …) says nothing the one mark does not,
 * and reads as if each row had a note of its own. A row that cites anything else keeps every mark where it was.
 */
export function collapseTableCitations(text: string): string {
  if (!text.includes('|')) return text;
  const lines = text.split('\n');
  const marksOf = (row: string) => [...row.matchAll(/\[@([a-z0-9_]+)\]/g)].map((m) => splitMark(m[1]!));
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i]!.trimStart().startsWith('|') || !TABLE_RULE.test(lines[i + 1]!) || !lines[i + 1]!.includes('|'))
      continue;
    let end = i + 2;
    while (end < lines.length && lines[end]!.trimStart().startsWith('|')) end++;
    const body = lines.slice(i + 2, end);
    const keys = body.map((r) => [...new Set(marksOf(r).map((m) => m.id))].sort().join(' '));
    if (body.length >= 2 && keys[0] && keys.every((k) => k === keys[0]) && marksOf(lines[i]!).length === 0) {
      const carried = new Map<string, number[]>();
      for (const r of body) for (const m of marksOf(r)) carried.set(m.id, [...(carried.get(m.id) ?? []), ...m.marks]);
      const run = [...carried].map(([id, marks]) => `[@${id}${marks.length ? `__${marks.join('_')}` : ''}]`).join('');
      const kept = withoutMarkColumns(lines.slice(i, end), body);
      for (const [k, row] of kept.entries()) lines[i + k] = k < 2 ? row : row.replace(/[ \t]*\[@[a-z0-9_]+\]/g, '');
      lines[i] = lines[i]!.replace(/\s*\|\s*$/, ` ${run} |`);
    }
    i = end - 1;
  }
  return lines.join('\n');
}

/**
 * Sentences in a row that rest on exactly the same sources carry the mark once, after the last of
 * them, as a footnote at the end of a run of text covers that run. The stored text keeps a mark
 * on every sentence (the Markdown and agent views show them all); this is only how a page reads.
 * A paragraph is one line; table rows are left alone, since each cell stands by itself.
 */
export function collapseRepeatedCitations(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (line.trimStart().startsWith('|')) return line;
      const parts = line.split(/((?:\[@[a-z0-9_]+\])+)/);
      if (parts.length < 5) return line;
      const marks = (group: string) => [...group.matchAll(/\[@([a-z0-9_]+)\]/g)].map((m) => splitMark(m[1]!));
      const key = (group: string) =>
        marks(group)
          .map((m) => m.id)
          .sort()
          .join(' ');
      for (let i = 1; i + 2 < parts.length; i += 2) {
        if (key(parts[i]!) !== key(parts[i + 2]!)) continue;
        // The mark that stays stands for the sentences of the one that goes as well.
        const carried = new Map(marks(parts[i]!).map((m) => [m.id, m.marks]));
        parts[i + 2] = marks(parts[i + 2]!)
          .map((m) => {
            const all = [...(carried.get(m.id) ?? []), ...m.marks];
            return `[@${m.id}${all.length ? `__${all.join('_')}` : ''}]`;
          })
          .join('');
        parts[i] = '';
      }
      return parts.join('');
    })
    .join('\n');
}

// A citation written before the full stop ("…한다[@a].") is moved behind it, the way
// footnote marks sit in Korean prose; otherwise the mark pushes the stop away from its sentence.
// Marks side by side are drawn in the order of their numbers (¹,³ rather than ³,¹). A mark hugs
// the word before it (but not a list marker), and one that follows another is written "[+]" so
// that it is drawn after a comma: ¹,² rather than ¹². The server writes pages for readers without
// scripts the same way (server/src/api/seo.ts, placeMarks): keep the two in step.
const toMarkdown = (text: string, marks?: Marks, numberOf?: CiteApi['numberOf']) => {
  const code = aside(text);
  // A bar in a table's cell divides it, in code as well, unless it is written "\\|".
  const inCell = (held: string) => held.replace(/(?<!\\)\|/g, '\\|');
  return marked(code.text, marks, numberOf)
    .split('\n')
    .map((line) => code.back(line, line.trimStart().startsWith('|') ? inCell : undefined))
    .join('\n');
};

const marked = (text: string, marks?: Marks, numberOf?: CiteApi['numberOf']) =>
  inNumberOrder(
    collapseRepeatedCitations(
      amendmentMarks(collapseTableCitations(withTableHeads(text)), marks).replace(
        /((?:[ \t]*\[@[a-z0-9_]+\])+)[ \t]*([.,])(?=\s|$|\|)/gm,
        (_, cites: string, stop: string) => `${stop}${cites.replace(/[ \t]+/g, '')}`,
      ),
    ),
    numberOf,
  )
    .replace(/([^\s|])(?<!^[ \t]*(?:\d{1,3}[.)]|[-*+>#]+))[ \t]+(?=\[@[a-z0-9_]+\])/gm, '$1')
    .replace(
      CALC,
      (_, number: string, formula: string) =>
        `[${number}](calc:${encodeURIComponent(formula.trim()).replace(/\(/g, '%28').replace(/\)/g, '%29')})`,
    )
    .replace(CALC_LEFT, '')
    // A picture a table cell of a cited passage held, where the page copied its token (pictures.ts).
    .replace(PICTURE, (_, picture: string) => `[pic](pic:${picture.toLowerCase()})`)
    .replace(/\[@([a-z0-9_]+)\]/g, (_, id: string) => `[c](cite:${id})`)
    .replace(/(?<=\(cite:[a-z0-9_]+\))\[c\]\(cite:/g, '[+](cite:')
    .replace(
      /\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g,
      (_, target: string, display?: string) =>
        `[${(display ?? target).replace(/[[\]]/g, '')}](wiki:${encodeURIComponent(target.trim())})`,
    );

/** The row that divides a table's head from its body: "|---|:---:|". */
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/**
 * A table written without its head (a dividing row with no row above it) is no table to Markdown,
 * and would be shown as rows of bars. It is given an empty head of as many columns, so that its
 * rows read as the table they are.
 */
function withTableHeads(text: string): string {
  if (!text.includes('---')) return text;
  const lines = text.split('\n');
  let changed = false;
  const out = lines.flatMap((line, i) => {
    if (!TABLE_RULE.test(line) || !line.includes('|')) return [line];
    if (lines[i - 1]?.includes('|')) return [line];
    const columns = line
      .replace(/^\s*\|/, '')
      .replace(/\|\s*$/, '')
      .split('|').length;
    changed = true;
    return [`|${' |'.repeat(columns)}`, line];
  });
  return changed ? out.join('\n') : text;
}

/** Each run of marks reordered by citation number; marks with no number keep their place at the end. */
function inNumberOrder(text: string, numberOf?: CiteApi['numberOf']): string {
  if (!numberOf) return text;
  return text.replace(/(?:\[@[a-z0-9_]+\])+/g, (run) => {
    const each = run.match(/\[@[a-z0-9_]+\]/g)!;
    if (each.length < 2) return run;
    const n = (mark: string) => numberOf(splitMark(mark.slice(2, -1)).id) ?? Infinity;
    return [...each].sort((a, b) => n(a) - n(b)).join('');
  });
}

/**
 * A computed number: "185억 원{{계산:1,824-1,639}}". The number before the mark (with its unit: up
 * to a few letters, and one more short word after a space) becomes the link text; a mark with no
 * number before it is dropped, never shown as it is stored.
 */
const CALC =
  /([+\-−]?\d[\d,.]*(?:[^\s\d{}[\]()|*_]{0,4})(?: [^\s\d{}[\]()|*_]{1,2}(?=\{\{계산:))?)\{\{계산:([^}]+)\}\}/g;
const CALC_LEFT = /\{\{계산:[^}]*\}\}/g;

/** A number the page worked out from figures in its sources: marked, with the working on hover and for screen readers. */
function Computed({ formula, children }: { formula: string; children: ReactNode }) {
  const t = useT();
  const shown = formula
    .replace(/\*/g, '×')
    .replace(/\//g, '÷')
    .replace(/\s*([+\-−×÷])\s*/g, ' $1 ');
  return (
    <span className="calc" title={t('article.calc.hint', { formula: shown })}>
      {children}
      <span className="sr-only"> ({t('article.calc', { formula: shown })})</span>
    </span>
  );
}

/** Amendments by id, with the present wording of each amended line; null when the reader turned the marks off. */
type Marks = Map<string, Amendment & { after?: string }> | null;
const MarksContext = createContext<Marks>(null);

const MARK = /\{\{(개정|신설|삭제):([a-z0-9_]+)\}\}/g;
const TOMBSTONE = /^(\s*(?:(?:[-*+]|\d{1,2}[.)])\s+)?)\{\{삭제:([a-z0-9_]+)\}\}\s*$/;
const readable = (line: string) =>
  stripMarkup(line)
    .replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, '')
    .replace(/[*_`]/g, '')
    .trim();

function amendmentMarks(text: string, marks: Marks | undefined): string {
  if (!MARK.test(text)) return text;
  MARK.lastIndex = 0;
  return text
    .split('\n')
    .flatMap((line) => {
      const gone = TOMBSTONE.exec(line);
      if (gone) {
        const a = marks?.get(gone[2]!);
        // Tildes would end the strike-through early.
        return a?.before ? [`${gone[1]}~~${readable(a.before).replace(/~/g, '∼')}~~ [am](am:${a.id})`] : [];
      }
      return [line.replace(MARK, (_, kind: string, id: string) => (marks?.has(id) ? `[${kind}](am:${id})` : ''))];
    })
    .join('\n');
}

const HumanContext = createContext<HumanLine[]>([]);

/** Which cited passage holds each picture a page's tables show (pictures.ts). */
const PicturesContext = createContext<Map<string, string>>(new Map());

/** A picture in a page's table, from the cited passage that holds it; none when no passage the reader may see does. */
function PagePicture({ picture }: { picture: string }) {
  const sources = useContext(PicturesContext);
  return <CellPicture segment={sources.get(picture)} picture={picture} />;
}

/**
 * Put a marker at the end of each line a person edited. Only lines that are drawn as
 * a paragraph or a list item take one: a heading is a link target and a table row has
 * no margin of its own.
 */
function humanMarks(body: string, human: HumanLine[] | undefined): string {
  if (!human?.length) return body;
  const lines = body.split('\n');
  human.forEach((h, i) => {
    const line = lines[h.line];
    if (!line?.trim() || /^\s*(?:#{1,6}\s|\||>|\{\{원문:)/.test(line) || TOMBSTONE.test(line)) return;
    lines[h.line] = `${line.trimEnd()} [e](hu:${i})`;
  });
  return lines.join('\n');
}

function HumanMark({ index }: { index: number }) {
  const t = useT();
  const h = useContext(HumanContext)[index];
  if (!h) return null;
  const label = t(h.stale ? 'edit.line_stale' : 'edit.line_by', { name: h.by ?? t('people.editor'), seq: h.seq });
  return (
    <span className={`hu ${h.stale ? 'stale' : ''}`} role="img" aria-label={label} title={label}>
      {h.stale ? <Alert size={12} /> : <Pencil size={12} />}
    </span>
  );
}

const WORD: Record<Amendment['kind'], Key> = {
  modified: 'article.mark.modified',
  removed: 'article.mark.removed',
  added: 'article.mark.added',
};
const NOTE: Record<Amendment['kind'], Key> = {
  modified: 'article.mark.note.modified',
  removed: 'article.mark.note.removed',
  added: 'article.mark.note.added',
};

/** "[Amended Feb 4, 2026]" beside a line. Hover or click shows the clause, the edition and the earlier wording. */
function AmendMark({ id }: { id: string }) {
  const t = useT();
  const a = useContext(MarksContext)?.get(id);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [pinned, setPinned] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const show = () => {
    const r = button.current?.getBoundingClientRect();
    if (r) setAt({ x: Math.max(12, Math.min(r.left, window.innerWidth - 412)), y: r.bottom + 6 });
  };
  const hide = () => {
    setAt(null);
    setPinned(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: hide only calls state setters; it is a new function each render, and the scroll listener need not be put back for it
  useEffect(() => {
    if (!at) return;
    const away = () => hide();
    window.addEventListener('scroll', away, { passive: true, capture: true });
    return () => window.removeEventListener('scroll', away, { capture: true });
  }, [at]);
  const lastAt = useRef(at);
  if (at) lastAt.current = at;
  const { shown, leaving } = usePresence(!!at);
  const where = at ?? lastAt.current;
  if (!a) return null;
  // A sentence added for new material, rather than for a clause a new version introduced, is worded apart.
  const fresh = a.kind === 'added' && a.why !== 'revision';
  const word = t(fresh ? 'article.mark.addedNew' : WORD[a.kind]);
  const date = a.date ? fmtDate(a.date) : '';
  const parts = a.kind === 'modified' && a.before && a.after ? diffWordsWithSpace(readable(a.before), a.after) : null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hovering the mark or its pop-up keeps the pop-up open; the badge inside is the button that opens it from the keyboard
    <span className={`amend ${a.kind}`} onMouseEnter={show} onMouseLeave={() => !pinned && setAt(null)}>
      <button
        ref={button}
        type="button"
        className="amend-badge"
        aria-expanded={!!at}
        aria-label={
          date
            ? t('article.mark.labelDated', { word, date, label: a.label })
            : t('article.mark.label', { word, label: a.label })
        }
        onClick={() => {
          if (pinned) hide();
          else {
            show();
            setPinned(true);
          }
        }}
        onBlur={(e) => !e.currentTarget.parentElement?.contains(e.relatedTarget as Node) && hide()}
      >
        {date ? t('article.mark.badgeDated', { word, date }) : t('article.mark.badge', { word })}
      </button>
      {shown && where && (
        <span
          className="amend-pop"
          role="tooltip"
          style={{ left: where.x, top: where.y }}
          data-leaving={leaving || undefined}
        >
          <span className="hd">
            {a.document_title} {a.label}
            {a.rule_no ? ` · ${a.rule_no}` : ''}
          </span>
          {parts ? (
            <span className="tx">
              {parts.map((p, i) =>
                p.added ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one amendment's word comparison, in order; they hold no state
                  <ins key={i}>{p.value}</ins>
                ) : p.removed ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one amendment's word comparison, in order; they hold no state
                  <del key={i}>{p.value}</del>
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one amendment's word comparison, in order; they hold no state
                  <Fragment key={i}>{p.value}</Fragment>
                ),
              )}
            </span>
          ) : (
            <span className="tx note">{t(fresh ? 'article.mark.note.addedNew' : NOTE[a.kind])}</span>
          )}
          {a.changes_article_id && (
            <Link className="more" to={`/a/${a.changes_article_id}`}>
              {t('article.mark.more')}
            </Link>
          )}
        </span>
      )}
    </span>
  );
}

/**
 * The kind of pointer that last pressed a citation: a click that a finger made is a tap, which a
 * wiki page answers with the citation's card rather than the citations list.
 */
let lastPointer = '';

/** A citation mark. `on` marks the one whose source is open; in running text the page sets that on the element itself. */
export function Cite({
  id: token,
  api,
  on = false,
  next = false,
}: {
  id: string;
  api: CiteApi;
  on?: boolean;
  next?: boolean;
}) {
  const t = useT();
  const { id, marks } = splitMark(token);
  const n = api.numberOf(id);
  const seg = api.segment(id);
  if (!n) return null;
  const said = marks.length > 0 ? api.attribution?.(id, marks) : null;
  // A link to the passage, opened beside the page. Not a button: a button lays out as one
  // unbreakable box that a line may break before, so a numeral could start the next line alone.
  // The word joiner keeps it on the line of the word it follows.
  return (
    <>
      {next && (
        <span className="cite-sep" aria-hidden="true">
          {'\u2060,\u2060'}
        </span>
      )}
      {'\u2060'}
      <a
        href={seg ? `/d/${seg.document_id}#${seg.at ?? id}` : `#${id}`}
        className={`cite ${on ? 'on' : ''} ${seg && !seg.current ? 'old' : ''}`}
        aria-label={
          seg
            ? t('article.citeLabel', { n, label: sourcedName(t, seg.doc_title, seg, unitOfFormat(seg.doc_format)) })
            : t('article.cite', { n })
        }
        data-cite={id}
        data-marks={marks.length ? marks.join(' ') : undefined}
        // Only a mouse hovers: a finger that touches a mark also "enters" it, and its card comes with the tap.
        onPointerEnter={(e) => e.pointerType === 'mouse' && api.onHover(id, e.currentTarget, marks)}
        onPointerLeave={(e) => e.pointerType === 'mouse' && api.onHover(null, null)}
        onPointerDown={(e) => {
          lastPointer = e.pointerType;
        }}
        onFocus={(e) => api.onHover(id, e.currentTarget, marks)}
        onBlur={() => api.onHover(null, null)}
        onClick={(e) => {
          // A new tab or window gets the passage in its source; a plain click opens it here.
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          // Enter on a focused mark is a click with no pointer (detail 0): it opens the citation, as a mouse does.
          const by = e.detail === 0 ? 'keyboard' : (e.nativeEvent as PointerEvent).pointerType || lastPointer;
          if ((by === 'touch' || by === 'pen') && api.onTap) api.onTap(id, marks, e.currentTarget);
          else api.onOpen(id, marks);
        }}
      >
        {/* The numeral on its own: a page that sets its citations in brackets draws its line under the number alone. */}
        <span className="cite-n">{n}</span>
      </a>
      {said}
    </>
  );
}

/**
 * A run of Markdown. Parsing it is the costly part of drawing an article, so it is done again
 * only when the text, the links it may resolve or the citation numbering change: not when a
 * source is opened or the pointer moves.
 */
const Chunk = memo(function Chunk({
  text,
  article,
  api,
  inline,
}: {
  text: string;
  article: Pick<Article, 'links'>;
  api: CiteApi;
  inline?: boolean;
}) {
  const marks = useContext(MarksContext);
  return (
    <Markdown
      // Only ~~double tildes~~ strike through. A single tilde is ordinary text in the sources: Korean
      // writes ranges with it ("5~10조원", "3~5년"), and two of those in a line must not strike the words between.
      remarkPlugins={[[remarkGfm, { singleTilde: false }], remarkAsMeant]}
      // A word and the middle dot after it on one line: no line starts with the dot (typeset.tsx).
      rehypePlugins={[rehypeKeepTogether]}
      urlTransform={(url) => url}
      components={{
        a({ href, children }) {
          if (href?.startsWith('cite:')) return <Cite id={href.slice(5)} api={api} next={plain(children) === '+'} />;
          if (href?.startsWith('calc:'))
            return <Computed formula={decodeURIComponent(href.slice(5))}>{children}</Computed>;
          if (href?.startsWith('am:')) return <AmendMark id={href.slice(3)} />;
          if (href?.startsWith('pic:')) return <PagePicture picture={href.slice(4)} />;
          if (href?.startsWith('hu:')) return <HumanMark index={Number(href.slice(3))} />;
          if (href?.startsWith('wiki:')) {
            const hit = article.links[normName(decodeURIComponent(href.slice(5)))];
            return hit ? (
              <Link className="wikilink" to={`/a/${hit.id}`}>
                {children}
              </Link>
            ) : (
              children
            );
          }
          // People write pages too: only an ordinary web or mail address becomes a link.
          if (!href || !/^(?:https?:\/\/|mailto:)/i.test(href)) return <>{children}</>;
          return (
            <a href={href} target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          );
        },
        h2: ({ children }) => (
          <Heading as="h2" id={slug(plain(children))}>
            {children}
          </Heading>
        ),
        h3: ({ children }) => (
          <Heading as="h3" id={slug(plain(children))}>
            {children}
          </Heading>
        ),
        h4: ({ children }) => (
          <Heading as="h4" id={slug(plain(children))}>
            {children}
          </Heading>
        ),
        table: ({ children }) => (
          <TableWrap>
            <table>{children}</table>
          </TableWrap>
        ),
        td: ({ children }) => (
          <td className={plain(children).trim() === '〃' ? 'ditto' : onlyCites(children) ? 'cite-cell' : undefined}>
            {children}
          </td>
        ),
        p: ({ children }) => (inline ? children : <p>{children}</p>),
        pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
        del: ({ children }) => <del className="struck">{children}</del>,
        img: () => null,
      }}
    >
      {toMarkdown(text, marks, api.numberOf)}
    </Markdown>
  );
});

/**
 * A section heading that can be pointed at: the mark beside it is a link to the section,
 * and following it puts the section's address in the address bar and on the clipboard.
 */
function Heading({ as: Tag, id, children }: { as: 'h2' | 'h3' | 'h4'; id: string; children: ReactNode }) {
  if (!id) return <Tag>{children}</Tag>;
  return (
    <Tag id={id}>
      {children}
      {/* For those who may edit: the section's lock against automatic editing (SectionLocks.tsx). */}
      <HeadingLock id={id} heading={plain(children)} />
      <SectionLink id={id} />
    </Tag>
  );
}

/** The mark beside a heading that is a link to its section, and puts the address on the clipboard. */
function SectionLink({ id }: { id: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <a
      className={`h-link${copied ? ' copied' : ''}`}
      href={`#${id}`}
      aria-label={t('article.sectionLink')}
      title={copied ? t('article.sectionLink.copied') : t('article.sectionLink')}
      onClick={() => {
        const address = `${window.location.origin}${window.location.pathname}${window.location.search}#${encodeURIComponent(id)}`;
        // Not available on plain http or without permission; the address bar has it either way.
        void navigator.clipboard?.writeText(address).then(
          () => setCopied(true),
          () => {},
        );
      }}
    >
      {copied ? '✓' : '#'}
    </a>
  );
}

function plain(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(plain).join('');
  const el = node as { props?: { children?: ReactNode; href?: string; id?: string } };
  // Citation chips contribute nothing to the text of a heading or a cell.
  if (/^(?:cite|am|hu):/.test(el.props?.href ?? '')) return '';
  // A computed number reads as the number.
  return plain(el.props?.children);
}

function onlyCites(node: ReactNode): boolean {
  const list = (Array.isArray(node) ? node : [node]).filter((n) => !(typeof n === 'string' && !n.trim()));
  return (
    list.length > 0 &&
    list.every(
      (n) =>
        typeof n === 'object' &&
        n !== null &&
        'props' in n &&
        !!(n as { props: { href?: string } }).props.href?.startsWith('cite:'),
    )
  );
}

/** The lead paragraph: its marks are the first of the page's (see numberMarks). */
export const Inline = ({ text, article, api }: { text: string; article: Pick<Article, 'links'>; api: CiteApi }) => {
  // A passage quoted whole belongs in the body: in a paragraph its token would be shown as written.
  const numbered = useMemo(() => numberMarks(text.replace(/\{\{원문:[^{}]*\}\}[ \t]*/g, '')), [text]);
  return <Chunk text={numbered} article={article} api={api} inline />;
};

const EMPTY: HumanLine[] = [];

/**
 * Whether a passage is a listing (an index, a table of contents) rather than text: runs of dot leaders between its
 * entries and the pages they are on make up much of it ("건축물에 ········ 33-197"), or an entry and its pages stand
 * among words scattered one or two to a line, an index read out of its columns.
 */
export function listingLike(text: string): boolean {
  const leaders = text.match(/[·.…‥ㆍ]{6,}/g) ?? [];
  if (leaders.length === 0) return false;
  // Leaders make up much of it: a fifth with two or more entries, a third with one.
  const dots = leaders.reduce((n, l) => n + l.length, 0);
  if (dots >= text.replace(/\s+/g, '').length * (leaders.length >= 2 ? 0.2 : 0.3)) return true;
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length >= 6 && lines.filter((l) => [...l].length <= 6).length >= lines.length * 0.5;
}

/**
 * A passage quoted word for word: its citation, then a button that shows or hides the text. Not a
 * <details>: its <summary> is a control, and the citation in it would be a link inside a control.
 * A long passage starts closed; finding a word in the page opens it (hidden="until-found").
 */
function Verbatim({ seg, api, tag }: { seg: Segment; api: CiteApi; tag: string }) {
  const t = useT();
  // An index or a table of contents (entries, dot leaders, the pages they are on) is not text to read: it starts
  // closed, and says what it is.
  const listing = useMemo(() => listingLike(seg.text), [seg.text]);
  const [open, setOpen] = useState(!listing && seg.text.length < 900);
  const body = useRef<HTMLDivElement>(null);
  const id = useId();
  // Set by hand: React would write hidden="" for any value, and the browser opens it on a match.
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    if (open) el.removeAttribute('hidden');
    else el.setAttribute('hidden', 'until-found');
    const found = () => setOpen(true);
    el.addEventListener('beforematch', found);
    return () => el.removeEventListener('beforematch', found);
  }, [open]);
  return (
    <div className={open ? 'verbatim open' : 'verbatim'}>
      <div className="verbatim-head">
        <Cite id={seg.id} api={api} />
        <button
          type="button"
          className="verbatim-toggle"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="verbatim-what">
            <span className="verbatim-name">{passageName(t, seg, unitOfFormat(seg.doc_format), seg.doc_title)}</span>
            <span className="tag">{listing ? t('article.verbatim.listing') : tag}</span>
          </span>
          <Chevron size={14} />
        </button>
      </div>
      <div className="verbatim-body" id={id} ref={body}>
        <SegText text={seg.text} label={seg.label} id={seg.id} />
      </div>
    </div>
  );
}

/**
 * A body split around its verbatim blocks (Markdown, a passage's id, Markdown, …), each piece named
 * by the passage it is or follows. A passage then keeps what it holds (open or closed) when the text
 * around it changes, as with a newer revision or a draft being written; one quoted twice is told
 * apart by how many times it came before.
 */
function namedParts(pieces: string[]): Array<{ key: string; text: string; passage: boolean }> {
  const quoted = new Map<string, number>();
  let after = 'start';
  return pieces.map((text, n) => {
    if (n % 2 === 0) return { key: `text after ${after}`, text, passage: false };
    const times = quoted.get(text) ?? 0;
    quoted.set(text, times + 1);
    after = `${text} ${times}`;
    return { key: after, text, passage: true };
  });
}

/**
 * Text before a quoted passage, less a line that names the passage alone ("**2.1 Bay**", as pages
 * written before 2026-12 have it): the passage's box names it, with the page it is on.
 */
function withoutNameOf(text: string, seg: Segment | undefined): string {
  if (!seg?.label) return text;
  const lines = text.replace(/\s+$/, '').split('\n');
  const named = /^\*\*([^*\n]+)\*\*$/.exec(lines.at(-1)?.trim() ?? '')?.[1];
  const same = (a: string) => a.replace(/\s+/g, ' ').trim().toLowerCase();
  return named && same(named) === same(seg.label) ? lines.slice(0, -1).join('\n') : text;
}

/** A verbatim token that names no passage (written outside the format): never shown as written. */
const STRAY_EMBED = /\{\{원문:(?![a-z0-9_]+\}\})[^{}]*\}\}/g;
/** A verbatim block: a line that is a passage's token and nothing else. */
const VERBATIM_LINE = /^\{\{원문:([a-z0-9_]+)\}\}\s*$/m;

/**
 * A run of the body: its Markdown, and the passages it quotes word for word, each drawn as what it
 * is. Drawn again only when its own text changes, not when a section around it folds.
 */
const Pieces = memo(function Pieces({ text, article, api }: { text: string; article: Article; api: CiteApi }) {
  const t = useT();
  // Verbatim blocks stand on their own line; everything between them is Markdown.
  const parts = useMemo(() => namedParts(text.split(VERBATIM_LINE)), [text]);
  return (
    <>
      {parts.map(({ key, text: written, passage }, n) => {
        if (!passage) {
          const next = parts[n + 1];
          const md = next ? withoutNameOf(written, api.segment(next.text)) : written;
          return md.trim() ? <Chunk key={key} text={md} article={article} api={api} /> : <Fragment key={key} />;
        }
        const seg = api.segment(written);
        if (!seg) return <Fragment key={key} />;
        // A figure is shown, not quoted: the picture itself, and under it where it comes from.
        if (seg.media)
          return (
            <div className="article-figure" key={key}>
              <Figure id={seg.id} media={seg.media} text={seg.text} compact />
              <div className="figure-source">
                <Cite id={seg.id} api={api} />
                <SourceRef source={seg.doc_title} s={seg} unit={unitOfFormat(seg.doc_format)} />
              </div>
            </div>
          );
        // A passage that is its own heading and nothing else has nothing to show (pages written before 2026-12 quoted some).
        if (!holdsMoreThanName(seg)) return <Fragment key={key} />;
        // A clause of a document that has been amended is quoted as the edition in force has it, and says so: it is a quotation, not a comparison.
        const src = article.sources.find((d) => d.id === seg.document_id);
        const edition =
          seg.current && src && src.versions > 1 ? [src.issued, src.rule_no].filter(Boolean).join(' ') : null;
        return (
          <Verbatim
            key={key}
            seg={seg}
            api={api}
            tag={
              edition === null
                ? t('article.verbatim')
                : edition
                  ? t('article.verbatim.edition', { edition })
                  : t('article.verbatim.inForce')
            }
          />
        );
      })}
    </>
  );
});

/** A section of a numbered page: its heading, what stands under it, and the sections under that. */
interface BodySection {
  item: OutlineItem;
  text: string;
  children: BodySection[];
}

/**
 * A body divided at its headings (the same headings and numbers as the page's outline: Outline.tsx),
 * with what stands before the first heading.
 */
function sectionsOf(text: string): { before: string; sections: BodySection[] } {
  const lines = text.split('\n');
  const found = headingsIn(lines);
  const items = numberHeadings(found);
  const sections: BodySection[] = [];
  const open: BodySection[] = [];
  found.forEach((h, i) => {
    const node: BodySection = {
      item: items[i]!,
      text: lines.slice(h.at + 1, found[i + 1]?.at ?? lines.length).join('\n'),
      children: [],
    };
    open.length = node.item.depth - 1;
    (open.at(-1)?.children ?? sections).push(node);
    open.push(node);
  });
  return { before: lines.slice(0, found[0]?.at ?? lines.length).join('\n'), sections };
}

/**
 * A numbered section, as an encyclopedia sets one: "2.1. 제목" over its text. Where the page lets
 * the reader fold (FoldContext), the heading is the control that folds it: the whole line answers,
 * and the arrow at its end says which way it stands.
 */
function Section({ node, article, api }: { node: BodySection; article: Article; api: CiteApi }) {
  const folds = useFoldContext();
  const { id, text, number, depth } = node.item;
  const folded = !!folds?.closed.has(id);
  const animate = !!folds?.animate;
  const Tag = depth === 1 ? 'h2' : depth === 2 ? 'h3' : 'h4';
  const body = useRef<HTMLDivElement>(null);
  const drawn = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: folded is the trigger; whether the change is drawn moving is read as it stands when it happens
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const moving = drawn.current && animate;
    drawn.current = true;
    return setFolded(el, folded, moving);
  }, [folded]);
  // Find in page opens a folded section where it finds the words (hidden="until-found"). The section
  // is open at once, before the browser scrolls to them, and the page counts it open.
  const reveal = folds?.reveal;
  useEffect(() => {
    const el = body.current;
    if (!el || !reveal) return;
    const found = () => {
      setFolded(el, false, false);
      reveal([id]);
    };
    el.addEventListener('beforematch', found);
    return () => el.removeEventListener('beforematch', found);
  }, [reveal, id]);
  return (
    <section className="sect" data-sect={id} data-folded={folded || undefined}>
      <Tag id={id} className="sect-head">
        {folds ? (
          <button
            type="button"
            className="sect-toggle"
            aria-expanded={!folded}
            aria-controls={`sb-${id}`}
            onClick={() => folds.toggle(id)}
          >
            <span className="sect-num">{number}.</span> <span className="sect-text">{text}</span>
          </button>
        ) : (
          <span className="sect-title">
            <span className="sect-num">{number}.</span> <span className="sect-text">{text}</span>
          </span>
        )}
        <span className="sect-tools">
          {/* For those who may edit: the section's lock against automatic editing (SectionLocks.tsx). */}
          <HeadingLock id={id} heading={text} />
          <SectionLink id={id} />
        </span>
        {folds && (
          <span className="sect-chev" aria-hidden="true">
            <Chevron size={16} />
          </span>
        )}
      </Tag>
      <div className="sect-body" id={`sb-${id}`} ref={body}>
        <div className="sect-in">
          <Pieces text={node.text} article={article} api={api} />
          {node.children.map((child) => (
            <Section key={child.item.id} node={child} article={article} api={api} />
          ))}
        </div>
      </div>
    </section>
  );
}

// What an amendment took out or put in is drawn only when asked for (the article page's switch): by
// default the text reads as it stands now, here and in every preview of it.
export const ArticleBody = memo(function ArticleBody({
  article,
  api,
  showAmendments = false,
  sections: divided = false,
}: {
  article: Article;
  api: CiteApi;
  showAmendments?: boolean;
  /** Divide the text at its headings into numbered sections, as a page of the wiki is set. */
  sections?: boolean;
}) {
  // Marks are numbered after the lead's (stored text is `summary + "\n" + body`).
  const text = useMemo(
    () => humanMarks(numberMarks(article.body.replace(STRAY_EMBED, ''), countMarks(article.summary)), article.human),
    [article.body, article.summary, article.human],
  );
  const split = useMemo(() => (divided ? sectionsOf(text) : null), [text, divided]);
  const marks = useMemo(() => {
    if (!showAmendments || !article.amendments?.length) return null;
    const after = new Map<string, string>();
    for (const line of article.body.split('\n')) for (const m of line.matchAll(MARK)) after.set(m[2]!, readable(line));
    return new Map(article.amendments.map((a) => [a.id, { ...a, after: after.get(a.id) }]));
  }, [article.amendments, article.body, showAmendments]);
  const pictures = useMemo(() => pictureSources(article.segments ?? []), [article.segments]);
  return (
    <MarksContext.Provider value={marks}>
      <PicturesContext.Provider value={pictures}>
        <HumanContext.Provider value={article.human ?? EMPTY}>
          {split ? (
            <div className="prose numbered">
              <Pieces text={split.before} article={article} api={api} />
              {split.sections.map((s) => (
                <Section key={s.item.id} node={s} article={article} api={api} />
              ))}
            </div>
          ) : (
            <div className="prose">
              <Pieces text={text} article={article} api={api} />
            </div>
          )}
        </HumanContext.Provider>
      </PicturesContext.Provider>
    </MarksContext.Provider>
  );
});
