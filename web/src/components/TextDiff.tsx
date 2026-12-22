/**
 * Two versions of a text drawn against each other: a page's two revisions (History.tsx) and a
 * source's two versions (Compare.tsx), aligned by compare-text.ts. On a wide screen the old is on
 * the left and the new on the right; on a phone one column, the removed struck through where it
 * stood. Only what changed is painted, and a change of a kind the text shows is named beside its
 * sentence. Long unchanged stretches are folded and open on a click.
 *
 * Also the older line-by-line pieces a proposal is reviewed with (Review.tsx): `readable`,
 * `shortened` and `ChangedPair`.
 */
import { diffWordsWithSpace } from 'diff';
import { Fragment, type ReactNode, useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Segment } from '../api';
import {
  type BlockDiff,
  type Kind,
  type Row,
  rowsOf,
  type SectionDiff,
  type SentenceDiff,
  stretches,
  type Token,
} from '../compare-text';
import { type Key, type Translate, useT } from '../i18n';
import { useMedia } from '../pages/reading';
import { passageName, sourcedName, unitOfFormat } from '../passage';
import { stripMarkup } from '../util';
import { Badge } from './ui';

/** The bold line that names a passage shown whole, above it (server: compile/write/build.ts); `quote` names it already. */
const NAME_OF_QUOTE = /^\*\*[^*\n]+\*\*[ \t]*\n+(?=\{\{원문:[a-z0-9_]+\}\})/gm;

/** A page's stored text as a reader reads it, one line per line. `quote` says what stands where a passage is shown whole. */
export function readable(text: string, quote: (id: string) => string): string {
  return stripMarkup(
    text.replace(NAME_OF_QUOTE, '').replace(/\{\{원문:([a-z0-9_]+)\}\}/g, (_, id: string) => quote(id)),
  )
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .split('\n')
    .filter((l) => !/^\s*\|?\s*:?-{2,}[\s|:-]*$/.test(l))
    .map((l) => {
      const h = /^#{2,4}\s+(.*)$/.exec(l);
      if (h) return `▍${h[1]}`;
      return /^\s*\|.*\|\s*$/.test(l)
        ? l
            .trim()
            .replace(/^\|\s*|\s*\|$/g, '')
            .split(/\s*\|\s*/)
            .filter(Boolean)
            .join('  │  ')
        : l;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
}

/** A long run of unchanged text, shortened to its ends. */
export const shortened = (text: string) =>
  text.length > 600 ? `${text.slice(0, 220).trimEnd()}\n  ⋯\n${text.slice(-220).trimStart()}` : text;

/** Word-level difference between two texts, as old-side and new-side fragments. */
function WordDiff({ before, after, side }: { before: string; after: string; side: 'old' | 'new' }) {
  const parts = useMemo(() => diffWordsWithSpace(before, after), [before, after]);
  return (
    <>
      {parts.map((p, i) => {
        if (p.added)
          return side === 'new' ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one word comparison, in order; they hold no state
            <ins key={i} className="d">
              {p.value}
            </ins>
          ) : null;
        if (p.removed)
          return side === 'old' ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one word comparison, in order; they hold no state
            <del key={i} className="d">
              {p.value}
            </del>
          ) : null;
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one word comparison, in order; they hold no state
        return <span key={i}>{p.value}</span>;
      })}
    </>
  );
}

/** One changed pair, word by word: the old above, the new below. Either may be empty. */
export function ChangedPair({ before, after }: { before: string; after: string }) {
  if (!before) return <div className="diff-line add">{after}</div>;
  if (!after) return <div className="diff-line del">{before}</div>;
  return (
    <>
      <div className="diff-line del">
        <WordDiff before={before} after={after} side="old" />
      </div>
      <div className="diff-line add">
        <WordDiff before={before} after={after} side="new" />
      </div>
    </>
  );
}

// ───────── two versions compared ─────────

/** How a comparison draws citation marks: one number per passage for both versions, and the passage it is. */
export interface Cites {
  number: (id: string) => number | undefined;
  segment: (id: string) => Segment | undefined;
}

/** Narrower than this, the two versions are one column (the stylesheet's phone width). */
export const useOneColumn = () => useMedia('(max-width: 640px)');

/** Which version a cell shows: the old, the new, or (one column) both in one. */
type Side = 'old' | 'new' | 'one';

const KIND_KEY: Record<Kind, Key> = {
  citeGone: 'diff.kind.citeGone',
  number: 'diff.kind.number',
  citeRenewed: 'diff.kind.citeRenewed',
  citeNew: 'diff.kind.citeNew',
  moved: 'diff.kind.moved',
  format: 'diff.kind.format',
};

/** The heads of the two columns: what each version is, old first. */
export function DiffHeads({ old, new: now, one }: { old: ReactNode; new: ReactNode; one: boolean }) {
  return (
    <div className={`td-heads${one ? ' one' : ''}`}>
      <div className="td-head">{old}</div>
      <div className="td-head">{now}</div>
    </div>
  );
}

const unit = (s: Segment) => unitOfFormat(s.doc_format);

/** A citation mark: its number in this comparison, leading to the passage, named on hover. */
function CiteMark({ id, cites, next }: { id: string; cites?: Cites; next: boolean }) {
  const t = useT();
  const n = cites?.number(id);
  const seg = cites?.segment(id);
  const name = seg ? sourcedName(t, seg.doc_title, seg, unit(seg)) : undefined;
  const label = n ? (name ? t('article.citeLabel', { n, label: name }) : t('article.cite', { n })) : (name ?? '');
  // The word joiner keeps the numeral on the line of the word before it, as on the page.
  return (
    <>
      {next && (
        <span className="cite-sep" aria-hidden="true">
          {'\u2060,\u2060'}
        </span>
      )}
      {'\u2060'}
      {seg ? (
        <Link className="cite" to={`/d/${seg.document_id}#${seg.at ?? id}`} title={name} aria-label={label}>
          {n ?? '·'}
        </Link>
      ) : (
        <span className="cite" title={label || undefined}>
          {n ?? '·'}
        </span>
      )}
    </>
  );
}

/**
 * Tokens as text, citations as marks, pushed onto `out`. Each piece is known by its place in `out`:
 * the pieces of one sentence, in order, holding no state. `state` carries over from run to run, so
 * that two marks side by side get their comma.
 */
function draw(tokens: Token[], cites: Cites | undefined, t: Translate, state: { cite: boolean }): ReactNode[] {
  const out: ReactNode[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push(text);
    text = '';
  };
  for (const x of tokens) {
    if (x.k === 'cite') {
      flush();
      out.push(<CiteMark key={out.length} id={x.t} cites={cites} next={state.cite} />);
      state.cite = true;
      continue;
    }
    if (x.k !== 'space') state.cite = false;
    if (x.k === 'quote') {
      flush();
      const seg = cites?.segment(x.t);
      out.push(
        <span key={out.length} className="td-quote">
          {t('diff.quote', { name: seg ? passageName(t, seg, unit(seg), seg.doc_title) : t('passage.unnamed') })}
        </span>,
      );
    } else if (x.k === 'rule') {
      flush();
      out.push(
        <span key={out.length} className="td-rule">
          {x.t}
        </span>,
      );
    } else text += x.t;
  }
  flush();
  return out;
}

/** What a sentence ends with that is only space: drawn outside its paint and after its labels. */
function trailing(tokens: Token[]): [Token[], string] {
  let end = tokens.length;
  while (end > 0 && tokens[end - 1]!.k === 'space') end--;
  return [tokens.slice(0, end), end < tokens.length ? ' ' : ''];
}

/** The labels of a change, on the side they belong to: the moved on both, the rest with the new text. */
function Tags({ kinds, gone, side, cites }: { kinds: Kind[]; gone: string[]; side: Side; cites?: Cites }) {
  const t = useT();
  const shown = kinds.filter((k) => side !== 'old' || k === 'moved');
  if (!shown.length) return null;
  const names = gone
    .map((id) => cites?.segment(id))
    .filter((s): s is Segment => !!s)
    .map((s) => passageName(t, s, unit(s), s.doc_title));
  return (
    <TagGroup>
      {shown.map((k) => (
        <Badge key={k} tone={k === 'citeGone' ? 'del' : null} className="td-tag">
          {k === 'citeGone' && names.length
            ? t('diff.kind.citeGoneNamed', { names: [...new Set(names)].join(', ') })
            : t(KIND_KEY[k])}
        </Badge>
      ))}
    </TagGroup>
  );
}

/**
 * Labels as one group joined to the last word before them: a line never ends with a sentence and
 * starts with its labels, which would read as the labels of the sentence after.
 */
function TagGroup({ children }: { children: ReactNode }) {
  return (
    <>
      {'\u2060'}
      <span className="td-tags">{children}</span>
    </>
  );
}

/** One sentence on one side: the unchanged as it is, the removed and the added painted, its labels after it. */
function SentenceView({
  s,
  side,
  cites,
  whole,
}: {
  s: SentenceDiff;
  side: Side;
  cites?: Cites;
  /** The paragraph's own labels say it (it moved as a whole): none of the sentence's. */
  whole: boolean;
}) {
  const t = useT();
  if ((side === 'old' && s.op === 'ins') || (side === 'new' && s.op === 'del')) return null;
  const moved = s.kinds.includes('moved');
  const runs = s.runs.filter((r) => r.op === 'same' || side === 'one' || (side === 'old') === (r.op === 'del'));
  const state = { cite: false };
  // Each run is known by its place in the sentence: the runs of one sentence, in order, holding no state.
  const out: ReactNode[] = [];
  let tail = '';
  for (const [at, r] of runs.entries()) {
    const [body, space] = at === runs.length - 1 ? trailing(r.tokens) : [r.tokens, ''];
    tail = space;
    const drawn = draw(body, cites, t, state);
    if (r.op === 'same' || (moved && r.op === 'ins')) out.push(<Fragment key={at}>{drawn}</Fragment>);
    else if (moved)
      // Moved, not removed: where it was it is struck quietly; where it went it reads as the rest.
      out.push(
        <s key={at} className="td-away">
          {drawn}
        </s>,
      );
    else if (r.op === 'del')
      out.push(
        <del key={at}>
          <span className="sr-only">{t('diff.removed')}</span>
          {drawn}
        </del>,
      );
    else
      out.push(
        <ins key={at}>
          <span className="sr-only">{t('diff.added')}</span>
          {drawn}
        </ins>,
      );
  }
  return (
    <>
      {out}
      {!whole && <Tags kinds={s.kinds} gone={s.gone} side={side} cites={cites} />}
      {tail}
    </>
  );
}

/** A heading, paragraph, list item or table row on one side, with the labels said of it as a whole. */
function BlockView({ d, side, cites, extra }: { d: BlockDiff; side: Side; cites?: Cites; extra?: ReactNode }) {
  const block = side === 'old' ? d.old : side === 'new' ? d.new : (d.new ?? d.old);
  if (!block) return null;
  const whole = d.kinds.includes('moved');
  return (
    <div className={`td-b ${block.kind}`}>
      {block.kind === 'item' && <span className="td-bullet">{/^\d/.test(block.mark) ? block.mark : '•'}</span>}
      {d.sentences.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the sentences of one paragraph in order; they hold no state
        <SentenceView key={i} s={s} side={side} cites={cites} whole={whole} />
      ))}
      <Tags kinds={d.kinds} gone={[]} side={side} cites={cites} />
      {extra}
    </div>
  );
}

/** One row: a section's heading or one of its paragraphs, in two cells or one. */
function RowView({ row, section, one, cites }: { row: Row; section: SectionDiff; one: boolean; cites?: Cites }) {
  const t = useT();
  const sides: Side[] = one ? ['one'] : ['old', 'new'];
  const state = row.changed ? (row.d?.op ?? 'edit') : 'same';
  const cell = (side: Side) => {
    if (!row.d)
      // A part with no heading of its own: the lead, or the title.
      return <div className="td-part">{t(section.part === 'title' ? 'review.titleChange' : 'edit.lead')}</div>;
    const whole = row.heading && (section.op === 'ins' || section.op === 'del') && !row.d.kinds.includes('moved');
    return (
      <BlockView
        d={row.d}
        side={side}
        cites={cites}
        extra={
          whole && (side === 'one' || (side === 'new') === (section.op === 'ins')) ? (
            <TagGroup>
              <Badge tone={section.op === 'ins' ? 'ok' : 'del'} className="td-tag">
                {t(section.op === 'ins' ? 'diff.tag.added' : 'diff.tag.removed')}
              </Badge>
            </TagGroup>
          ) : null
        }
      />
    );
  };
  return (
    <div className={`td-row ${state}${row.heading ? ' hd' : ''}`}>
      {sides.map((side) => (
        <div key={side} className="td-cell">
          {cell(side)}
        </div>
      ))}
    </div>
  );
}

/**
 * The comparison: rows of the two versions, side by side or in one column, with unchanged
 * stretches folded (`paragraphs`: around each change; `sections`: whole unchanged sections; `none`).
 * Give it a `key` that changes with the two versions, so that what was opened closes again.
 */
export function Comparison({
  sections,
  cites,
  fold,
  one,
  count,
}: {
  sections: SectionDiff[];
  cites?: Cites;
  fold: 'paragraphs' | 'sections' | 'none';
  one: boolean;
  /** What a fold counts: a page's paragraphs or a source's passages. */
  count: 'paragraphs' | 'passages';
}) {
  const t = useT();
  const rows = useMemo(() => rowsOf(sections), [sections]);
  const parts = useMemo(() => stretches(rows, fold), [rows, fold]);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const [opened, setOpened] = useState<number | null>(null);
  // What a fold opened is where the keyboard goes next, in place of the button that is gone; it
  // opens where the button was, so the page does not move.
  const arrive = useCallback((el: HTMLDivElement | null) => el?.focus({ preventScroll: true }), []);
  return (
    <div className={`td-doc${one ? ' one' : ''}`}>
      {parts.map((p) => {
        if (p.folded && !open.has(p.at))
          return (
            <button
              key={p.at}
              type="button"
              className="td-fold"
              aria-expanded={false}
              onClick={() => {
                setOpen(new Set(open).add(p.at));
                setOpened(p.at);
              }}
            >
              {t.n(count === 'passages' ? 'diff.foldPassages' : 'diff.fold', p.count)}
            </button>
          );
        const drawn = p.rows.map((r, k) => (
          <RowView
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are known by their place in a comparison that does not change while it is shown
            key={p.at + k}
            row={r}
            section={sections[r.section]!}
            one={one}
            cites={cites}
          />
        ));
        return p.at === opened ? (
          <div key={p.at} className="td-opened" tabIndex={-1} ref={arrive}>
            {drawn}
          </div>
        ) : (
          <Fragment key={p.at}>{drawn}</Fragment>
        );
      })}
    </div>
  );
}
