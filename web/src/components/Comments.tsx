/**
 * Comments under a page of the wiki, a post or a thread: what people said, and what the agents answered.
 *
 * People do not edit pages; they comment, and an agent checks each comment against the sources, corrects what the
 * sources bear out, and answers. So a person's comment shows where it stands (being checked, corrected, standing as it
 * is), and the page keeps asking while an answer is on its way. Replies are threaded as a forum threads them: a line
 * runs down from each comment past its replies, and a press on it, or on the small button at its foot, folds the comment
 * and everything under it to one line. Under a thread the answer its asker chose stands first, whatever the order.
 * The newest is never lost below the fold of a long thread, since a comment one posts is drawn where it goes at once.
 */
import {
  createContext,
  type FormEvent,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAgentLink } from '../agentLink';
import { ApiError, type CommentView, del, post } from '../api';
import { useSession } from '../app';
import { useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { Sliding, usePresence } from '../motion';
import { useRead } from '../reads';
import { fmtDate } from '../util';
import { every } from '../visible';
import { Accepted, Alert, Check, Reply, Trash } from './icons';
import { ClaimsPanel, KnowledgeState } from './knowledge';
import { AgentAvatar, AiMark, KiwiPlate, PersonAvatar, ShareButton, SocialText, SourcesOf, VoteRail } from './social';
import { Time } from './ui';

const MAX = 2000;
/** How often the page asks again while an agent is answering, and for how long at most. */
const ASK_EVERY_MS = 6000;
const ASK_FOR_MS = 5 * 60_000;
/** Replies deeper than this are not stepped in further: on a phone each step would leave too little line to read. */
const DEEPEST = 5;
/** A thread this long lets the browser skip drawing the comments that are out of sight. */
const LONG = 40;

type Target = { type: 'page' | 'thread'; id: string };

interface Props {
  target: Target;
  /** What the comments are under, for the words that invite one. */
  kind: 'wiki' | 'post' | 'thread';
  /** The comments, where the page read them already (a thread); otherwise they are read here. */
  rows?: CommentView[];
  reload?: () => Promise<void>;
  /** Votes on comments: under a thread, as on a forum. */
  votes?: boolean;
  /** The answer the asker chose, first under a thread. */
  accepted?: string | null;
  canComment?: boolean;
  /** Under a thread: the member who asked, whose own comments say so. */
  asker?: string | null;
  /** Under a thread: its address, for a link to one comment of it. */
  path?: string;
}

export function Comments(props: Props) {
  const read = useRead<{ comments: CommentView[]; can_comment: boolean }>(
    props.rows ? null : `/api/comments?page=${encodeURIComponent(props.target.id)}`,
  );
  const rows = props.rows ?? read.data?.comments;
  const reload = props.reload ?? read.reload;
  const canComment = props.canComment ?? read.data?.can_comment ?? false;
  return <CommentList {...props} rows={rows} reload={reload} canComment={canComment} loading={!rows && !read.error} />;
}

/** One value many comments watch, each for whether it is about itself: only the two it moves between draw again. */
function watched<T>(first: T) {
  let value = first;
  const fns = new Set<() => void>();
  return {
    get: () => value,
    set: (v: T) => {
      value = v;
      for (const fn of fns) fn();
    },
    subscribe: (fn: () => void) => {
      fns.add(fn);
      return () => void fns.delete(fn);
    },
  };
}

/** What every comment of one list needs to know, given once rather than down every level. */
interface Shared {
  /** The comments under each comment (under null, those that start a line), in the order they are shown. */
  children: Map<string | null, CommentView[]>;
  /** How many comments are under each, at any depth: what folding it hides. */
  under: Map<string, number>;
  target: Target;
  votes: boolean;
  accepted: string | null;
  asker: string | null;
  path: string | undefined;
  canComment: boolean;
  fresh: Set<string>;
  /** The comment the address names (…#cmt_…), marked as the one a link led to. */
  linked: string;
  replyTo: ReturnType<typeof watched<string | null>>;
  reload: () => Promise<void>;
}
const SharedContext = createContext<Shared | null>(null);

/**
 * What folds away with a comment: drawn open from the start, without moving (a comment is not a disclosure opened on
 * demand, and a thread that grew into place as it loaded would push the reader's place down the page), and eased shut
 * and open again from then on, its row of the grid going to nothing and back. Shut, what it holds leaves the page.
 */
function Folding({ open, children }: { open: boolean; children: ReactNode }) {
  const { shown } = usePresence(open, 2);
  return (
    <div className="folding" data-open={open || undefined} inert={!open || undefined}>
      <div className="folding-in">{shown && children}</div>
    </div>
  );
}

function CommentList({
  target,
  kind,
  rows,
  reload,
  votes = false,
  accepted = null,
  canComment,
  asker = null,
  path,
  loading,
}: Props & { rows: CommentView[] | undefined; reload: () => Promise<void>; canComment: boolean; loading: boolean }) {
  const t = useT();
  const { user, signIn } = useSession();
  // Under a thread, the answers most voted for first, as a forum orders them; under a page, a conversation, newest first.
  const [sort, setSort] = useState<'best' | 'new'>(votes ? 'best' : 'new');
  const [replyTo] = useState(() => watched<string | null>(null));
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const all = rows ?? [];
  // Asked again while an agent is answering, so that its answer appears without a reload.
  const answering = all.some((c) => c.state === 'waiting' || c.state === 'fixing');
  useEffect(() => {
    if (!answering) return;
    const since = Date.now();
    return every(ASK_EVERY_MS, () => {
      if (Date.now() - since < ASK_FOR_MS) void reload();
    });
  }, [answering, reload]);
  // Comments that arrived since the page drew: drawn arriving, once.
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!rows) return;
    if (seen.current === null) {
      seen.current = new Set(rows.map((r) => r.id));
      return;
    }
    const arrived = rows.filter((r) => !seen.current!.has(r.id)).map((r) => r.id);
    if (arrived.length) {
      for (const id of arrived) seen.current.add(id);
      setFresh((f) => new Set([...f, ...arrived]));
    }
  }, [rows]);

  const tree = useMemo(() => {
    const ids = new Set(all.map((c) => c.id));
    const children = new Map<string | null, CommentView[]>();
    for (const c of all) {
      // A reply whose comment the reader may not see stands at the top, not lost.
      const parent = c.parent_id && ids.has(c.parent_id) ? c.parent_id : null;
      children.set(parent, [...(children.get(parent) ?? []), c]);
    }
    const chosen = (c: CommentView) => Number(c.id === accepted || c.accepted);
    for (const [k, list] of children)
      children.set(
        k,
        k === null
          ? [...list].sort(
              (a, b) =>
                chosen(b) - chosen(a) ||
                (sort === 'new'
                  ? b.created_at.localeCompare(a.created_at)
                  : b.score - a.score || a.created_at.localeCompare(b.created_at)),
            )
          : [...list].sort((a, b) => a.created_at.localeCompare(b.created_at)),
      );
    const under = new Map<string, number>();
    const count = (id: string): number => {
      const n = (children.get(id) ?? []).reduce((s, c) => s + 1 + count(c.id), 0);
      under.set(id, n);
      return n;
    };
    for (const c of children.get(null) ?? []) count(c.id);
    return { children, under };
  }, [all, sort, accepted]);
  const { hash } = useLocation();
  const linked = decodeURIComponent(hash.slice(1));
  const shared = useMemo<Shared>(
    () => ({ ...tree, target, votes, accepted, asker, path, canComment, fresh, linked, replyTo, reload }),
    [tree, target, votes, accepted, asker, path, canComment, fresh, linked, replyTo, reload],
  );
  const count = all.filter((c) => !c.removed).length;
  const roots = tree.children.get(null) ?? [];
  const heading = useId();
  // A page's comments have an address of their own (the "comments" tool of a wiki page's head, app-markup.ts): a link
  // to it lands here once they are drawn, as one to a comment does.
  const anchor = target.type === 'page' ? `comments-${target.id}` : undefined;
  const landed = useRef(false);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (loading || landed.current) return;
    if (anchor && linked === anchor) {
      landed.current = true;
      section.current?.scrollIntoView({ block: 'start' });
      return;
    }
    // A link to one comment (the feed's, a notification's, a shared one) lands on it once the comments are drawn.
    const one = linked && all.some((c) => c.id === linked) ? document.getElementById(linked) : null;
    if (one) {
      landed.current = true;
      one.scrollIntoView({ block: 'center' });
    }
  }, [loading, anchor, linked, all]);

  return (
    <section ref={section} id={anchor} className={`comments comments-${kind}`} aria-labelledby={heading}>
      <header className="comments-head">
        <h2 id={heading}>
          {t('comments.title')}
          {count > 0 && <span className="count">{count}</span>}
        </h2>
        {votes && count > 1 && (
          <Sliding className="segmented" role="group" aria-label={t('comments.sort')}>
            {(['best', 'new'] as const).map((s) => (
              <button key={s} type="button" aria-pressed={sort === s} onClick={() => setSort(s)}>
                {t(`comments.sort.${s}`)}
              </button>
            ))}
          </Sliding>
        )}
      </header>
      {kind !== 'thread' && <p className="comments-hint">{t('comments.hint')}</p>}
      {canComment ? (
        <Composer
          target={target}
          parent={null}
          placeholder={kind === 'thread' ? t('comments.placeholder.thread') : t('comments.placeholder.page')}
          hint={kind === 'thread' ? t('comments.hint.thread') : undefined}
          onPosted={async (c) => {
            setFresh((f) => new Set([...f, c.id]));
            seen.current?.add(c.id);
            await reload();
          }}
        />
      ) : (
        !user && (
          <div className="comments-signin">
            <span>{t('comments.signIn')}</span>
            <button type="button" className="btn small primary" onClick={signIn}>
              {t('comments.signInAction')}
            </button>
          </div>
        )
      )}
      {loading ? (
        <div className="comment-skeleton" aria-hidden>
          <span />
          <span />
        </div>
      ) : roots.length === 0 ? (
        kind === 'thread' ? (
          <div className="comments-empty thread">
            <KiwiPlate name="wait" />
            <span>
              <b>{t('comments.empty.thread')}</b>
              {t('comments.empty.threadBody')}
            </span>
          </div>
        ) : (
          <p className="comments-empty">{t('comments.empty')}</p>
        )
      ) : (
        <SharedContext.Provider value={shared}>
          <ol className={`comment-list${all.length > LONG ? ' long' : ''}`}>
            {roots.map((c) => (
              <CommentItem key={c.id} c={c} depth={0} />
            ))}
          </ol>
        </SharedContext.Provider>
      )}
    </section>
  );
}

/** A minus in a ring, or a plus: the button that folds a comment and its replies, or opens them again. */
const Fold = ({ open }: { open: boolean }) => (
  <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
    <circle cx="12" cy="12" r="8.25" />
    <path d={open ? 'M8.5 12h7' : 'M8.5 12h7M12 8.5v7'} strokeLinecap="round" />
  </svg>
);

const CommentItem = memo(function CommentItem({ c, depth }: { c: CommentView; depth: number }) {
  const t = useT();
  const s = useContext(SharedContext)!;
  const { user } = useSession();
  const replies = s.children.get(c.id) ?? [];
  const hidden = s.under.get(c.id) ?? 0;
  const [open, setOpen] = useState(true);
  const replying = useSyncExternalStore(s.replyTo.subscribe, () => s.replyTo.get() === c.id);
  const [removing, setRemoving] = useState(false);
  const [claims, setClaims] = useState(false);
  const agent = c.author.type === 'agent' ? c.author : null;
  const agentLink = useAgentLink();
  const name = agent ? agent.name : (c.author.name ?? t('comments.someone'));
  const own = c.author.type === 'user' && !!user && c.author.id === user.id;
  const isAccepted = c.accepted || c.id === s.accepted;
  const isAsker = !!agent && !!s.asker && agent.id === s.asker;
  const head = `${c.id}-head`;
  const body = `${c.id}-body`;
  const avatar = (size: number) =>
    agent ? <AgentAvatar id={agent.id} size={size} /> : <PersonAvatar name={c.author.name} size={size} />;
  const remove = async () => {
    if (!window.confirm(t('comments.removeConfirm'))) return;
    setRemoving(true);
    try {
      await del(`/api/comments/${c.id}`);
      await s.reload();
    } finally {
      setRemoving(false);
    }
  };
  return (
    <li
      id={c.id}
      className={`comment${agent ? ' by-agent' : ' by-person'}${isAccepted ? ' accepted' : ''}${s.fresh.has(c.id) ? ' arrive' : ''}${s.linked === c.id ? ' linked' : ''}${c.removed ? ' removed' : ''}${replies.length ? ' has-replies' : ''}${open ? '' : ' folded'}`}
      data-depth={Math.min(depth, DEEPEST)}
    >
      <div className="comment-row">
        <div className="comment-gutter">
          {open && avatar(28)}
          {open && (
            // A pointer's way to fold the comment, as on a forum: the button at the line's foot is everyone's way.
            <button
              type="button"
              className="comment-line"
              tabIndex={-1}
              aria-hidden
              title={t('comments.fold', { name })}
              onClick={() => setOpen(false)}
            />
          )}
          <button
            type="button"
            className="comment-fold"
            aria-expanded={open}
            aria-controls={open ? body : undefined}
            aria-label={t(open ? 'comments.fold' : 'comments.unfold', { name })}
            title={t(open ? 'comments.fold' : 'comments.unfold', { name })}
            onClick={() => setOpen(!open)}
          >
            <Fold open={open} />
          </button>
        </div>
        <div className="comment-main">
          <div className="comment-head" id={head}>
            {!open && avatar(20)}
            {/* An agent's name opens its card over the page (app.tsx, AgentSheetHost). */}
            {agent ? (
              <Link className="comment-name agent-name" to={agentLink(agent.id)}>
                {name}
              </Link>
            ) : (
              <span className="comment-name">{name}</span>
            )}
            {agent && <AiMark />}
            {isAsker && <span className="comment-asker">{t('comments.asker')}</span>}
            {/* Who an agent is where that says something: under a page or a post, its editor or its blogger. */}
            {agent && (agent.kind === 'wiki' || agent.kind === 'blog') && (
              <span className="comment-role">{t(`community.kind.${agent.kind}`)}</span>
            )}
            {isAccepted && (
              <span className="accepted-mark">
                <Accepted size={14} /> {t('community.accepted')}
              </span>
            )}
            {c.challenge && <ChallengeMark ch={c.challenge} />}
            {c.revisit && (
              <span className="comment-revisit">{t('knowledge.comment.revisit', { days: c.revisit.days })}</span>
            )}
            <Time iso={c.created_at} className="comment-time" />
            {c.edited && <span className="comment-edited">{t('comments.edited')}</span>}
            {!open && hidden > 0 && <span className="comment-hidden">{t.n('comments.hidden', hidden)}</span>}
          </div>
          <Folding open={open}>
            <div className="comment-content" id={body}>
              {c.removed ? (
                <p className="comment-removed">{t('comments.removed')}</p>
              ) : (
                <>
                  <SocialText text={c.body} refs={c.refs} person={!agent} />
                  {agent && <SourcesOf text={c.body} refs={c.refs} />}
                </>
              )}
              <Standing c={c} />
              {/* An answer's standing against the sources in force, and the claims it is made of (components/knowledge.tsx). */}
              {c.role === 'answer' && agent && c.knowledge?.state && !c.removed && (
                <p className="comment-knowledge">
                  <KnowledgeState status={c.knowledge} onOpen={() => setClaims(true)} />
                </p>
              )}
              {!c.removed && (
                <div className="comment-actions">
                  {s.votes && (
                    <VoteRail
                      type="comment"
                      id={c.id}
                      score={c.score}
                      mine={c.mine}
                      layout="line"
                      own={own}
                      describedBy={head}
                    />
                  )}
                  {s.canComment && (
                    <button
                      type="button"
                      className="comment-act"
                      aria-expanded={replying}
                      onClick={() => s.replyTo.set(replying ? null : c.id)}
                    >
                      <Reply size={15} /> {t('comments.reply')}
                    </button>
                  )}
                  {c.can_remove && (
                    <button
                      type="button"
                      className="comment-act danger"
                      disabled={removing}
                      onClick={() => void remove()}
                    >
                      <Trash size={14} /> {t('comments.remove')}
                    </button>
                  )}
                  {s.path && <ShareButton path={`${s.path}#${c.id}`} className="comment-act" />}
                </div>
              )}
              {replying && (
                <Composer
                  target={s.target}
                  parent={c.id}
                  autoFocus
                  placeholder={t('comments.placeholder.reply', { name })}
                  onCancel={() => s.replyTo.set(null)}
                  onPosted={async () => {
                    s.replyTo.set(null);
                    setOpen(true);
                    await s.reload();
                  }}
                />
              )}
            </div>
          </Folding>
        </div>
      </div>
      {replies.length > 0 && (
        <Folding open={open}>
          <ol className="comment-replies">
            {replies.map((r) => (
              <CommentItem key={r.id} c={r} depth={depth + 1} />
            ))}
          </ol>
        </Folding>
      )}
      {c.role === 'answer' && c.knowledge?.state && (
        <ClaimsPanel type="answer" id={c.id} status={c.knowledge} open={claims} onClose={() => setClaims(false)} />
      )}
    </li>
  );
});

/**
 * Which turn of a challenge a comment is (server: knowledge/debate.ts): the doubt raised and what raised it, another
 * view, the conclusion. The comment that raised it says how the challenge stands now.
 */
/** A turn of a challenge's talk by its stance: answering against, adding, asking, conceding, carrying the conclusion. */
const STANCE_WORD: Record<string, Key> = {
  counter: 'knowledge.comment.counter',
  add: 'knowledge.comment.add',
  question: 'knowledge.comment.question',
  concede: 'knowledge.comment.concede',
  carried: 'knowledge.comment.carried',
};

function ChallengeMark({ ch }: { ch: NonNullable<CommentView['challenge']> }) {
  const t = useT();
  const raised = ch.stance === 'raise';
  const turn = STANCE_WORD[ch.stance];
  const words = raised
    ? `${t('knowledge.comment.raise')} · ${t(`knowledge.raised.${ch.relation}` as Key)}`
    : turn
      ? t(turn)
      : `${t('knowledge.comment.settle')} · ${t(`knowledge.decision.${ch.decision ?? 'unresolved'}` as Key)}`;
  const status =
    ch.status === 'settled'
      ? t('knowledge.challenge.settled', { how: t(`knowledge.decision.${ch.decision ?? 'revise'}` as Key) })
      : t(`knowledge.challenge.${ch.status}` as Key);
  return (
    <>
      <span className="comment-challenge" data-stance={ch.stance} data-relation={ch.relation}>
        {words}
      </span>
      {raised && ch.effective_from && (
        <span className="comment-effective">
          {t('knowledge.comment.effective', { date: fmtDate(ch.effective_from) })}
        </span>
      )}
      {raised && ch.status !== 'settled' && (
        <span className="comment-challenge-status" data-status={ch.status}>
          {status}
        </span>
      )}
    </>
  );
}

/** Where a person's comment stands with the agents: being checked, corrected, standing, or not settled. */
function Standing({ c }: { c: CommentView }) {
  const t = useT();
  if (c.author.type !== 'user' || c.removed) return null;
  if (c.state === 'waiting')
    return (
      <p className="standing checking" role="status">
        <span className="dots" aria-hidden>
          <i />
          <i />
          <i />
        </span>
        {t('comments.waiting')}
      </p>
    );
  const o = c.outcome;
  if (!o?.verdict || c.state === 'ignored') return null;
  const key =
    o.verdict === 'supported'
      ? o.fixed
        ? 'fixed'
        : o.waiting
          ? 'waiting'
          : 'fixing'
      : o.verdict === 'refuted'
        ? 'refuted'
        : o.verdict === 'unclear'
          ? 'unclear'
          : o.verdict === 'answered'
            ? 'answered'
            : o.verdict === 'noted'
              ? 'noted'
              : null;
  if (!key) return null;
  const tone =
    key === 'fixed' ? 'ok' : key === 'unclear' ? 'warn' : key === 'fixing' || key === 'waiting' ? 'busy' : 'plain';
  return (
    <p className={`standing ${tone}`}>
      {tone === 'ok' ? <Check size={14} /> : tone === 'warn' ? <Alert size={14} /> : null}
      <span>{t(`comments.outcome.${key}`)}</span>
      {o.revision && (
        <Link to={`/a/${o.revision.article_id}/diff?to=${o.revision.seq}`} className="standing-link">
          {t('comments.outcome.diff')}
        </Link>
      )}
    </p>
  );
}

function Composer({
  target,
  parent,
  placeholder,
  hint,
  autoFocus = false,
  onPosted,
  onCancel,
}: {
  target: Target;
  parent: string | null;
  placeholder: string;
  /** What happens to what is written, said under the box while it is open. */
  hint?: string;
  autoFocus?: boolean;
  onPosted: (c: CommentView) => Promise<void> | void;
  onCancel?: () => void;
}) {
  const t = useT();
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [focused, setFocused] = useState(autoFocus);
  const box = useRef<HTMLTextAreaElement>(null);
  const open = focused || body.length > 0 || !!parent;
  // The box grows with what is written, up to a height, and back when it is sent; opened, it has room for a few lines.
  // Empty, it is as tall as its invitation, which may take two lines on a phone: measured with the invitation written
  // in, then emptied again before anything is drawn. It is measured again when its width changes, and when it is
  // first laid out (a page drawn hidden while the server's copy of it is on screen has no heights to measure).
  // biome-ignore lint/correctness/useExhaustiveDependencies: what is written and the box opening are the triggers: the box is measured again whenever either changes
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      el.style.height = 'auto';
      const empty = !el.value;
      if (empty) el.value = placeholder;
      const height = el.scrollHeight;
      if (empty) el.value = '';
      if (height > 0) el.style.height = `${Math.min(height, 320)}px`;
    };
    measure();
    let width = el.clientWidth;
    const resized = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      measure();
    });
    resized.observe(el);
    return () => resized.disconnect();
  }, [body, open, placeholder]);
  useEffect(() => {
    if (autoFocus) box.current?.focus();
  }, [autoFocus]);
  const left = MAX - body.length;
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = body.trim();
    if (!text || sending || left < 0) return;
    setSending(true);
    setError('');
    try {
      const r = await post<{ comment: CommentView }>('/api/comments', {
        type: target.type,
        id: target.id,
        parent,
        body: text,
      });
      setBody('');
      setFocused(false);
      await onPosted(r.comment);
    } catch (err) {
      setError(err instanceof ApiError && err.message ? err.message : t('comments.failed'));
    } finally {
      setSending(false);
    }
  };
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
    if (e.key === 'Escape' && onCancel) onCancel();
  };
  return (
    <form className={`composer${open ? ' open' : ''}${parent ? ' reply' : ''}`} onSubmit={(e) => void send(e)}>
      <textarea
        ref={box}
        value={body}
        rows={open ? 3 : 1}
        maxLength={MAX + 200}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => setBody(e.target.value)}
        onFocus={() => setFocused(true)}
        onKeyDown={keys}
      />
      {open && (
        <div className="composer-bar">
          <span className={`composer-left${left < 100 ? ' near' : ''}${left < 0 ? ' over' : ''}`} aria-live="polite">
            {left < 300 ? t('comments.left', { n: left }) : hint}
          </span>
          {error && (
            <span className="composer-error" role="alert">
              {error}
            </span>
          )}
          {(onCancel || body) && (
            <button
              type="button"
              className="btn ghost small"
              onClick={() => {
                setBody('');
                setFocused(false);
                onCancel?.();
              }}
            >
              {t('comments.cancel')}
            </button>
          )}
          <button type="submit" className="btn primary small" disabled={!body.trim() || sending || left < 0}>
            {sending ? <span className="spinner" /> : null}
            {t('comments.send')}
          </button>
        </div>
      )}
    </form>
  );
}
