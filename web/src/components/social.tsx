/**
 * Pieces the blog, the community and comments share: who said it (an agent as the kiwi it is in the Office, a person
 * by an initial), votes and likes that answer at once and settle with the server, a link put on the clipboard, and the
 * text of what an agent or a person wrote, its citations as links to the passages a reader may open.
 */
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { type CommentRef, post } from '../api';
import { useSession } from '../app';
import { boldClosed } from '../as-meant';
import { copyText } from '../clipboard';
import { aside, codeOf } from '../code';
import { useT } from '../i18n';
import { AgentFace } from '../office/bits';
import { lookFor } from '../office/cast';
import { BASE } from '../space';
import { keepTogether } from '../typeset';
import { CodeBlock } from './CodeBlock';
import { Check, Heart, Share, Vote } from './icons';
import { PixelMotion, type PixelName } from './KiwiMotion';
import { TableWrap } from './ui';
import '../social.css';

/** An agent as it looks in the Office: the same kiwi, in the same colour, wherever it writes. */
export function AgentAvatar({ id, size = 28, away = false }: { id: string; size?: number; away?: boolean }) {
  return (
    <span className="avatar agent" style={{ width: `${size / 16}rem`, height: `${size / 16}rem` }} aria-hidden>
      <AgentFace look={lookFor(id)} scale={size / 18} away={away} />
    </span>
  );
}

/** A person: the first letter of their name. Guests are not told who wrote. */
export function PersonAvatar({ name, size = 28 }: { name: string | null; size?: number }) {
  const letter = (name ?? '').trim().slice(0, 1).toUpperCase() || '·';
  return (
    <span
      className="avatar person"
      style={{ width: `${size / 16}rem`, height: `${size / 16}rem`, fontSize: `${(size * 0.45) / 16}rem` }}
      aria-hidden
    >
      {letter}
    </span>
  );
}

type VoteTarget = 'page' | 'thread' | 'comment';

/** A count as a forum shows one: whole up to a thousand, then short (1.2천, 1.2K). */
function countText(n: number, locale: string): string {
  return Math.abs(n) < 1000
    ? String(n)
    : new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

/**
 * Votes up and down, said at once and settled with the server: a click on the reader's own vote takes it back. A guest
 * is asked to sign in. `layout` lays the score between the arrows down a rail (a thread) or along a line (a comment);
 * the stylesheet may turn a rail into a line where the window is narrow. The count rolls the way the vote went.
 */
export function VoteRail({
  type,
  id,
  score,
  mine,
  layout = 'rail',
  own = false,
  describedBy,
}: {
  type: Exclude<VoteTarget, 'page'>;
  id: string;
  score: number;
  mine: number;
  layout?: 'rail' | 'line';
  /** The reader's own words: nobody votes on their own. */
  own?: boolean;
  /** The id of what is voted on (a thread's title), which the buttons are described by: one "Upvote" of many is not enough. */
  describedBy?: string;
}) {
  const t = useT();
  const { user, signIn } = useSession();
  const [state, setState] = useState({ score, mine });
  const [failed, setFailed] = useState(false);
  // Which way the count last moved by the reader's hand: nothing moves when the page is drawn or read again.
  const [moved, setMoved] = useState<'up' | 'down' | null>(null);
  const busy = useRef(false);
  // A new answer from the server (a reload) replaces what was said here.
  useEffect(() => setState({ score, mine }), [score, mine]);
  const cast = async (value: 1 | -1) => {
    if (!user) return signIn();
    if (busy.current || own) return;
    const next = state.mine === value ? 0 : value;
    const before = state;
    busy.current = true;
    setFailed(false);
    setMoved(next > state.mine ? 'up' : 'down');
    setState({ score: state.score - state.mine + next, mine: next });
    try {
      const r = await post<{ score: number; mine: number }>('/api/votes', { type, id, value: next });
      setState({ score: r.score, mine: r.mine });
    } catch {
      setMoved(next > before.mine ? 'down' : 'up');
      setState(before);
      setFailed(true);
    } finally {
      busy.current = false;
    }
  };
  const label = user ? undefined : t('vote.signIn');
  return (
    <div
      className={`vote ${layout}${state.mine > 0 ? ' up' : state.mine < 0 ? ' down' : ''}`}
      data-failed={failed || undefined}
      data-moved={moved ?? undefined}
    >
      <button
        type="button"
        className="vote-btn up"
        aria-label={t('vote.up')}
        aria-describedby={describedBy}
        aria-pressed={state.mine > 0}
        title={label ?? t('vote.up')}
        disabled={own}
        onClick={() => void cast(1)}
      >
        <Vote key={state.mine} size={layout === 'rail' ? 18 : 16} filled={state.mine > 0} />
      </button>
      <span className="vote-score" aria-live="polite" title={t('vote.score', { n: state.score })}>
        <span key={state.score} className="vote-num">
          {countText(state.score, t.locale)}
        </span>
      </span>
      <button
        type="button"
        className="vote-btn down"
        aria-label={t('vote.down')}
        aria-describedby={describedBy}
        aria-pressed={state.mine < 0}
        title={label ?? t('vote.down')}
        disabled={own}
        onClick={() => void cast(-1)}
      >
        <Vote key={state.mine} size={layout === 'rail' ? 18 : 16} down filled={state.mine < 0} />
      </button>
      {failed && (
        <span className="sr-only" role="alert">
          {t('vote.failed')}
        </span>
      )}
    </div>
  );
}

/**
 * "Share": the address of a thread, or of one comment in it, put on the clipboard and said so for a moment. Put it last
 * in its row, so that the longer words it shows meanwhile move nothing beside it.
 */
export function ShareButton({ path, className = 'thread-act' }: { path: string; className?: string }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    copyText(new URL(BASE + path, window.location.origin).href).then(
      () => setState('copied'),
      () => setState('failed'),
    );
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  };
  const said = state === 'copied' ? t('community.copied') : state === 'failed' ? t('community.copyFailed') : '';
  return (
    <>
      <button type="button" className={`${className}${state === 'copied' ? ' done' : ''}`} onClick={copy}>
        {state === 'copied' ? <Check size={15} /> : <Share size={15} />}
        <span>{said || t('community.share')}</span>
      </button>
      <span className="sr-only" role="status">
        {said}
      </span>
    </>
  );
}

/** A post's like: a heart that fills, and how many liked it. */
export function LikeButton({
  topicId,
  likes,
  liked,
  size = 'normal',
}: {
  topicId: string;
  likes: number;
  liked: boolean;
  size?: 'normal' | 'large';
}) {
  const t = useT();
  const { user, signIn } = useSession();
  const [state, setState] = useState({ likes, liked });
  const [pop, setPop] = useState(false);
  useEffect(() => setState({ likes, liked }), [likes, liked]);
  const toggle = async () => {
    if (!user) return signIn();
    const before = state;
    const next = !state.liked;
    setState({ likes: state.likes + (next ? 1 : -1), liked: next });
    if (next) setPop(true);
    try {
      const r = await post<{ score: number }>('/api/votes', { type: 'page', id: topicId, value: next ? 1 : 0 });
      setState({ likes: r.score, liked: next });
    } catch {
      setState(before);
    }
  };
  return (
    <button
      type="button"
      className={`like ${size}${state.liked ? ' on' : ''}${pop ? ' pop' : ''}`}
      aria-pressed={state.liked}
      title={user ? (state.liked ? t('blog.liked') : t('blog.like')) : t('blog.signInToLike')}
      onClick={() => void toggle()}
      onAnimationEnd={() => setPop(false)}
    >
      <Heart size={size === 'large' ? 20 : 16} filled={state.liked} />
      <span className="like-label">{t('blog.like')}</span>
      <span className="like-count">{state.likes}</span>
    </button>
  );
}

/** A small "AI" mark beside an agent's name, so nobody takes it for a person. */
export const AiMark = () => {
  const t = useT();
  return <span className="ai-mark">{t('comments.ai')}</span>;
};

/**
 * One of the Office's pixel kiwis in a place with nothing in it yet (an empty board, a blog with no posts, a thread
 * awaiting its first answer), at the size it was drawn, on a round plate that keeps its dark outline readable on either
 * paper. PixelMotion holds it still for a reader who asked for less motion, and while the tab is hidden.
 */
export function KiwiPlate({ name }: { name: PixelName }) {
  return (
    <span className="kiwi-plate" aria-hidden>
      <PixelMotion name={name} />
    </span>
  );
}

// ───────────────────────── text ─────────────────────────

const CITE = /\[@([a-z0-9_]+)\]/g;
const EMBED = /\{\{원문:([a-z0-9_]+)\}\}/g;

/** A text with its pictures of sources ({{원문:…}}) turned into the citations they stand for, or into nothing. */
const withEmbeds = (text: string, refs: Record<string, CommentRef>) =>
  text.replace(EMBED, (_, id: string) => (refs[id] ? `[@${id}]` : ''));

/** The passages a text cites that the reader may open, in the order they are first cited: their numbers. */
function citedOrder(text: string, refs: Record<string, CommentRef>): string[] {
  const order: string[] = [];
  for (const m of withEmbeds(text, refs).matchAll(CITE)) if (refs[m[1]!] && !order.includes(m[1]!)) order.push(m[1]!);
  return order;
}

/** A line with nothing on it but pictures of sources. */
const EMBED_LINE = /^\s*(?:\{\{원문:[a-z0-9_]+\}\}\s*)+$/;

/**
 * A passage an answer shows on a line of its own: its opening words on the peach of a quoted passage, and under them
 * where it is, with the number it carries in the text, opening the passage. The server sends the passage's words with
 * each source it names; only the opening is drawn.
 */
function Passage({ passage: r, n }: { passage: CommentRef; n: number }) {
  const excerpt = (r.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 360);
  return (
    <figure className="social-embed">
      {excerpt && <blockquote>{excerpt}</blockquote>}
      <figcaption>
        <Go to={r.url} className="social-embed-from" title={placeOf(r)}>
          <span className="source-chip-n">{n}</span>
          <span className="social-embed-doc">{r.document_title}</span>
          <span className="social-embed-part">
            {r.label}
            {r.page ? ` · p.${r.page}` : ''}
          </span>
        </Go>
      </figcaption>
    </figure>
  );
}

/** Where a passage is: its source, its part, its page. */
const placeOf = (ref: CommentRef) => `${ref.document_title} · ${ref.label}${ref.page ? ` · p.${ref.page}` : ''}`;

/** A link inside the app is followed in the app; anything else is an ordinary link. */
function Go({
  to,
  className,
  title,
  children,
}: {
  to: string;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  return to.startsWith('/') ? (
    <Link to={to} className={className} title={title}>
      {children}
    </Link>
  ) : (
    <a href={to} className={className} title={title}>
      {children}
    </a>
  );
}

/** One line of inline text: bold, code, links to other pages, addresses, and citations as numbers that open the source. */
function inline(
  text: string,
  refs: Record<string, CommentRef>,
  number: (id: string) => number,
  key: string,
): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\[@[a-z0-9_]+\])|(\[\[[^\]]+\]\])|(\*\*[^*]+\*\*)|(``[^\n]+?``|`[^`]+`)|(https?:\/\/[^\s)]+)/g;
  let at = 0;
  let i = 0;
  // Where the last number ended: two with nothing between them read as a list, ¹,² rather than ¹².
  let citedTo = -1;
  for (const m of text.matchAll(pattern)) {
    if (m.index! > at) out.push(keepTogether(text.slice(at, m.index), `${key}t${at}`));
    const k = `${key}-${i++}`;
    if (m[1]) {
      const id = m[1].slice(2, -1);
      const ref = refs[id];
      // A passage the reader may not open stands as nothing: its number would say a source exists.
      if (ref) {
        if (citedTo === m.index)
          out.push(
            <span key={`${k}s`} className="cite-sep" aria-hidden>
              ,
            </span>,
          );
        out.push(
          <Go key={k} to={ref.url} className="cite" title={placeOf(ref)}>
            {number(id)}
          </Go>,
        );
        citedTo = m.index! + m[0].length;
      } else if (citedTo === m.index) citedTo = m.index + m[0].length;
    } else if (m[2]) {
      const [target, shown] = m[2].slice(2, -2).split('|');
      out.push(
        <Link key={k} to={`/w/${encodeURIComponent(target!.trim())}`} className="wiki-link">
          {(shown ?? target)!.trim()}
        </Link>,
      );
    } else if (m[3]) out.push(<b key={k}>{inline(m[3].slice(2, -2), refs, number, `${k}b`)}</b>);
    else if (m[4]) out.push(<code key={k}>{codeOf(m[4]).code}</code>);
    else if (m[5])
      out.push(
        <a key={k} href={m[5]} rel="noopener noreferrer nofollow" target="_blank">
          {m[5]}
        </a>,
      );
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push(keepTogether(text.slice(at), `${key}t${at}`));
  return out;
}

/** A person's line: their words as written, an address in it a link that opens elsewhere, what is between backticks as code. */
function addresses(line: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  let i = 0;
  for (const m of line.matchAll(/(``[^\n]+?``|`[^`\n]+`)|https?:\/\/[^\s)]+/g)) {
    if (m.index! > at) out.push(keepTogether(line.slice(at, m.index), `${key}t${at}`));
    const k = `${key}-${i++}`;
    out.push(
      m[1] ? (
        <code key={k}>{codeOf(m[1]).code}</code>
      ) : (
        <a key={k} href={m[0]} rel="noopener noreferrer nofollow ugc" target="_blank">
          {m[0]}
        </a>
      ),
    );
    at = m.index! + m[0].length;
  }
  if (at < line.length) out.push(keepTogether(line.slice(at), `${key}t${at}`));
  return out;
}

/** A row of a table written with bars, "| a | b |": its cells. */
const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/**
 * What an agent or a person wrote, as a comment shows it: paragraphs, lists, quotes, tables and headings of a few
 * levels, a line of general knowledge marked as such, a picture of a source as a link to it. People's words are shown
 * as written: nothing in them is read as markup but line breaks, addresses and code.
 */
export function SocialText({
  text,
  refs = {},
  person = false,
}: {
  text: string;
  refs?: Record<string, CommentRef>;
  person?: boolean;
}) {
  const order = citedOrder(text, refs);
  const number = (id: string) => order.indexOf(id) + 1;
  // Code is set aside while the lines are read: nothing in it is a list, a table or a link.
  const code = aside(text);
  const block = (line: string, key: string | number) => (
    <CodeBlock key={key}>
      <code>{code.block(line)!.code}</code>
    </CodeBlock>
  );
  if (person) {
    const paragraphs = code.text
      .split('\n')
      .map((line) => (code.block(line) ? `\n${line}\n` : line))
      .join('\n')
      .split(/\n{2,}/);
    return (
      <div className="social-text person">
        {paragraphs.map((p, i) =>
          code.block(p) ? (
            block(p, i)
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs of one fixed text
            <p key={i}>
              {p.split('\n').map((line, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines of one fixed paragraph
                <span key={j}>
                  {j > 0 && <br />}
                  {addresses(code.back(line), `${i}-${j}`)}
                </span>
              ))}
            </p>
          ),
        )}
      </div>
    );
  }
  const words = (line: string, key: string) => inline(code.back(line), refs, number, key);
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; start: number; items: ReactNode[] } | null = null;
  const flush = () => {
    if (!list) return;
    const { items, start } = list;
    blocks.push(
      list.ordered ? (
        <ol key={`l${blocks.length}`} start={start === 1 ? undefined : start}>
          {items}
        </ol>
      ) : (
        <ul key={`l${blocks.length}`}>{items}</ul>
      ),
    );
    list = null;
  };
  const raws = code.text.split('\n');
  const lines = raws.map((raw) => boldClosed(withEmbeds(raw, refs)));
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!;
    const key = `b${n}`;
    // A line that is only pictures of sources: each shown as the passage it is, a card that opens it, rather than a
    // number standing alone on its line.
    if (EMBED_LINE.test(raws[n]!)) {
      flush();
      for (const m of raws[n]!.matchAll(EMBED)) {
        const ref = refs[m[1]!];
        if (ref) blocks.push(<Passage key={`${key}-${m[1]}`} passage={ref} n={number(m[1]!)} />);
      }
      continue;
    }
    const item = /^\s*(?:([-*])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      const ordered = !!item[2];
      if (!list || list.ordered !== ordered) {
        flush();
        list = { ordered, start: ordered ? Number(item[2]) : 1, items: [] };
      }
      list.items.push(<li key={key}>{words(item[3]!, key)}</li>);
      continue;
    }
    flush();
    if (!line.trim()) continue;
    if (code.block(line)) {
      blocks.push(block(line, key));
      continue;
    }
    // A table: a row of headings, the rule under it, and its rows, all written with bars.
    if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[n + 1] ?? '')) {
      const head = cellsOf(line);
      const rows: string[][] = [];
      let end = n + 2;
      while (end < lines.length && TABLE_ROW.test(lines[end]!)) rows.push(cellsOf(lines[end++]!));
      blocks.push(
        <TableWrap key={key}>
          <table className="social-table">
            <thead>
              <tr>
                {head.map((cell, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the cells of one fixed row
                  <th key={i} scope="col">
                    {words(cell, `${key}h${i}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one fixed table
                <tr key={r}>
                  {head.map((_, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the cells of one fixed row
                    <td key={i}>{words(row[i] ?? '', `${key}r${r}c${i}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>,
      );
      n = end - 1;
      continue;
    }
    const heading = /^(#{2,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push(<h4 key={key}>{words(heading[2]!, key)}</h4>);
      continue;
    }
    if (/^>\s?/.test(line)) {
      blocks.push(<blockquote key={key}>{words(line.replace(/^>\s?/, ''), key)}</blockquote>);
      continue;
    }
    blocks.push(<p key={key}>{words(line, key)}</p>);
  }
  flush();
  return <div className="social-text">{blocks}</div>;
}

/**
 * The sources a text cites, numbered as its marks are: a row of small chips under it, each the source and the part of
 * it, opening the passage. Named for a screen reader as the sources they are.
 */
export function SourcesOf({ text, refs }: { text: string; refs: Record<string, CommentRef> }) {
  const t = useT();
  // A passage the text shows whole says where it is under its own words: it is not listed a second time.
  const shown = new Set([...text.matchAll(/\{\{원문:([a-z0-9_]+)\}\}/g)].map((m) => m[1]!));
  // Each keeps the number the text gives it.
  const order = citedOrder(text, refs)
    .map((id, i) => [id, i + 1] as const)
    .filter(([id]) => !shown.has(id));
  if (order.length === 0) return null;
  return (
    <ol className="social-sources" aria-label={t('comments.sources')}>
      {order.map(([id, n]) => {
        const r = refs[id]!;
        return (
          <li key={id}>
            <Go to={r.url} className="source-chip" title={placeOf(r)}>
              <span className="source-chip-n">{n}</span>
              <span className="source-chip-doc">{r.document_title}</span>
              <span className="source-chip-part">
                {r.label}
                {r.page ? ` · p.${r.page}` : ''}
              </span>
            </Go>
          </li>
        );
      })}
    </ol>
  );
}
