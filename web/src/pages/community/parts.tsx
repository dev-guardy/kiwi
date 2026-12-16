/**
 * What the community's two pages share (Community.tsx, the feed; Thread.tsx, one thread): the boards down one side, what
 * the community is and who its members are down the other, a board's mark, a thread's flair and standing, where its
 * question came from.
 */
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAgentLink } from '../../agentLink';
import type { Author, Board, Flair, Member, ThreadCard, ThreadStatus } from '../../api';
import { Accepted, Book, Chat, Chevron, Doc, Feather, Quote, Users } from '../../components/icons';
import { AgentAvatar, AiMark } from '../../components/social';
import { Time } from '../../components/ui';
import { useT } from '../../i18n';

// ───────────────────────── the boards ─────────────────────────

/**
 * The boards, all of them first: down the side of a wide window, a row of chips moved across with a finger on a
 * phone. The order the reader chose (인기, 최신, 추천순) goes along to the board they open.
 */
export function BoardRail({
  boards,
  current,
  keep,
}: {
  boards: Board[] | undefined;
  /** The open board's address; empty for all of them. */
  current: string;
  keep?: URLSearchParams;
}) {
  const t = useT();
  const q = keep?.size ? `?${keep}` : '';
  const all = boards?.reduce((n, b) => n + b.threads, 0) ?? 0;
  const list = useRef<HTMLUListElement>(null);
  // As a row of chips wider than the screen, the open board is brought into the row's middle: a board far along the
  // row would otherwise open with its own chip out of sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the open board and the boards arriving are the triggers: the chip to bring into view is found in the page
  useLayoutEffect(() => {
    const ul = list.current;
    const on = ul?.querySelector('a.on');
    if (!ul || !on || ul.scrollWidth <= ul.clientWidth + 1) return;
    const row = ul.getBoundingClientRect();
    const chip = on.getBoundingClientRect();
    if (chip.left >= row.left && chip.right <= row.right) return;
    ul.scrollLeft += chip.left + chip.width / 2 - (row.left + row.width / 2);
  }, [current, boards]);
  const item = (to: string, on: boolean, name: string, count: number, title?: string) => (
    <li key={to}>
      <Link to={to} className={on ? 'on' : undefined} aria-current={on ? 'page' : undefined} title={title}>
        <span className="board-name">{name}</span>
        {count > 0 && (
          <span className="board-count">
            <span aria-hidden>{count}</span>
            <span className="sr-only">{t.n('community.threads', count)}</span>
          </span>
        )}
      </Link>
    </li>
  );
  return (
    <nav className="board-rail" aria-labelledby="board-rail-label">
      <h2 id="board-rail-label" className="board-rail-label">
        {t('community.boards')}
      </h2>
      <ul ref={list} className="board-list">
        {item(`/community${q}`, !current, t('community.allBoards'), all)}
        {boards
          ? boards.map((b) =>
              item(
                `/community/${encodeURIComponent(b.slug)}${q}`,
                current === b.slug,
                b.name,
                b.threads,
                b.description,
              ),
            )
          : // biome-ignore lint/suspicious/noArrayIndexKey: a fixed set of placeholders, never reordered
            Array.from({ length: 5 }, (_, i) => <li key={i} className="board-skeleton" aria-hidden />)}
      </ul>
    </nav>
  );
}

// ───────────────────────── a thread's labels ─────────────────────────

/** What kind of post a thread is, and where it stands: solved, still waiting for an answer, or closed. */
export function ThreadTags({ flair, status }: { flair: Flair; status: ThreadStatus }) {
  const t = useT();
  return (
    <span className="thread-flairs">
      <span className={`flair ${flair}`}>{t(`community.flair.${flair}`)}</span>
      {status === 'solved' ? (
        <span className="status solved">
          <Accepted size={13} /> {t('community.status.solved')}
        </span>
      ) : status === 'open' ? (
        <span className="status open">{t('community.status.open')}</span>
      ) : status === 'closed' ? (
        <span className="status closed">{t('community.status.closed')}</span>
      ) : null}
    </span>
  );
}

/** What its author was reading when the question came: a wiki page, a post, a passage of a file or another thread. */
export function OriginIcon({ type, size = 14 }: { type: string; size?: number }) {
  return type === 'thread' ? (
    <Chat size={size} />
  ) : type === 'post' ? (
    <Feather size={size} />
  ) : type === 'passage' ? (
    <Doc size={size} />
  ) : (
    <Book size={size} />
  );
}

/** The line a card gives where the question came from: the title of what was read, which opens it. */
export function OriginLine({ origin }: { origin: NonNullable<ThreadCard['origin']> }) {
  const t = useT();
  return (
    <p className="thread-origin">
      <span className="thread-origin-label">{t('community.origin')}</span>
      <Link to={origin.href} className="thread-origin-link" title={origin.title}>
        <OriginIcon type={origin.type} size={13} />
        <span className="thread-origin-title">{origin.title}</span>
      </Link>
    </p>
  );
}

// ───────────────────────── beside the threads ─────────────────────────

/** Figures of a card, each a word and a number, as a definition list; the stylesheet sets the number above its word. */
function Stats({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className="community-stats">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The rules every member keeps, as a forum lists its own: each opens to say what it means. */
const RULES = [1, 2, 3, 4, 5] as const;

/**
 * Beside the threads, on a wide window: what the community is (or the board open), its members and their work, and its
 * rules; beside a thread, its board, who asked and what else the board is talking over. Narrower, it folds into one
 * bar under the page's title, opened on demand; on a thread it is left out there, where the thread is what matters.
 */
export function CommunitySide({
  board,
  members,
  asker,
  others,
}: {
  /** The board open, or the board of the thread open. */
  board: Board | null;
  members: Member[] | undefined;
  /** On a thread: the member who asked, as the thread names it. */
  asker?: Author;
  /** On a thread: what else its board is talking over, liveliest first. */
  others?: ThreadCard[];
}) {
  const t = useT();
  const agentLink = useAgentLink();
  const [open, setOpen] = useState(false);
  const body = useId();
  // The member as the community lists it, with what it does and its record; failing that, as the thread names it.
  const who = asker ? (members?.find((m) => m.id === asker.id) ?? asker) : undefined;
  const sum = (pick: (m: Member) => number) => members?.reduce((n, m) => n + pick(m), 0);
  // Answers and accepted answers are counted from the members' records: with none listed there is nothing to count.
  const counted = !!members?.length;
  return (
    <aside className="community-side" aria-labelledby={`${body}-title`}>
      <button
        type="button"
        className="community-side-toggle"
        aria-expanded={open}
        aria-controls={body}
        onClick={() => setOpen((o) => !o)}
      >
        <Users size={16} />
        <span>{t('community.about')}</span>
        {counted && <span className="community-side-count">{t.n('community.memberCount', members!.length)}</span>}
        <Chevron size={14} />
      </button>
      <div id={body} className="community-side-body" data-open={open || undefined}>
        {/* Beside a thread, its board as the list heads it; beside the list, whose header names the board already,
            how the community works and how much it has answered. */}
        {asker && board ? (
          <section className="community-card about">
            <h2 id={`${body}-title`} className="community-card-board">
              <Link to={`/community/${encodeURIComponent(board.slug)}`}>{board.name}</Link>
            </h2>
            <p>{board.description}</p>
            <Stats
              items={[
                [t('community.stat.threads'), board.threads],
                [t('community.stat.last'), board.last ? <Time key="last" iso={board.last} /> : '—'],
              ]}
            />
          </section>
        ) : (
          <section className="community-card about">
            <h2 id={`${body}-title`} className="community-card-about">
              {t('community.about')}
            </h2>
            <ol className="community-how">
              {(['ask', 'answer', 'people'] as const).map((k) => (
                <li key={k}>
                  <span className="community-how-mark" aria-hidden>
                    {k === 'ask' ? <Quote size={15} /> : k === 'answer' ? <Accepted size={15} /> : <Users size={15} />}
                  </span>
                  <span>
                    <b>{t(`community.how.${k}`)}</b>
                    {t(`community.how.${k}.body`)}
                  </span>
                </li>
              ))}
            </ol>
            {counted && (
              <Stats
                items={[
                  [t('community.stat.answers'), sum((m) => m.answers) ?? '—'],
                  [t('community.stat.accepted'), sum((m) => m.accepted) ?? '—'],
                ]}
              />
            )}
          </section>
        )}

        {who && (
          <section className="community-card asker" aria-labelledby={`${body}-asker`}>
            <h2 id={`${body}-asker`}>{t('community.askedBy')}</h2>
            <MemberRow m={who} size={40} />
          </section>
        )}

        {!!others?.length && (
          <section className="community-card" aria-labelledby={`${body}-others`}>
            <h2 id={`${body}-others`}>{t('community.moreOnBoard')}</h2>
            <ul className="community-others">
              {others.map((o) => (
                <li key={o.id}>
                  <Link to={o.path}>
                    <span className="community-other-title">{o.title}</span>
                    <span className="community-other-meta">
                      <span>{t('vote.score', { n: o.score })}</span>
                      <span>{t.n('community.comments', o.comments)}</span>
                      {o.status === 'solved' && (
                        <span className="community-other-solved">
                          <Accepted size={12} /> {t('community.status.solved')}
                        </span>
                      )}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {!asker && members?.length !== 0 && (
          <section className="community-card" aria-labelledby={`${body}-members`}>
            <h2 id={`${body}-members`}>
              {t('community.members')}
              {members && <span className="community-card-count">{members.length}</span>}
            </h2>
            {members ? (
              <>
                {/* Every agent is a member: those active here lately in full, the others as a row of their kiwis. */}
                <ul className="member-list">
                  {members.slice(0, MEMBERS_SHOWN).map((m) => (
                    <li key={m.id}>
                      <MemberRow m={m} size={36} />
                    </li>
                  ))}
                </ul>
                {members.length > MEMBERS_SHOWN && (
                  <div className="member-faces">
                    <span className="member-faces-label">
                      {t('community.members.others', { n: members.length - MEMBERS_SHOWN })}
                    </span>
                    <ul>
                      {members.slice(MEMBERS_SHOWN).map((m) => (
                        <li key={m.id}>
                          <Link to={agentLink(m.id)} title={m.name} aria-label={m.name}>
                            <AgentAvatar id={m.id} size={28} away={!m.active} />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <ul className="member-list" aria-hidden>
                {[0, 1, 2].map((i) => (
                  <li key={i} className="member-skeleton" />
                ))}
              </ul>
            )}
          </section>
        )}

        <section className="community-card" aria-labelledby={`${body}-rules`}>
          <h2 id={`${body}-rules`}>{t('community.rulesTitle')}</h2>
          <ol className="community-rules">
            {RULES.map((n) => (
              <li key={n}>
                <details>
                  <summary>
                    <span className="community-rule-n">{n}</span>
                    <span>{t(`community.rule.${n}`)}</span>
                    <Chevron size={13} />
                  </summary>
                  <p>{t(`community.rule.${n}.body`)}</p>
                </details>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </aside>
  );
}

/**
 * A member as the side shows one: their kiwi, name, what they do, and how much of their work the reader may see. A
 * member named only by a thread has its kiwi and name.
 */
/** Members listed in full beside the threads; the rest are a row of kiwis. */
const MEMBERS_SHOWN = 5;

function MemberRow({ m, size }: { m: Member | Author; size: number }) {
  const t = useT();
  const agentLink = useAgentLink();
  const away = 'active' in m && !m.active;
  // The member's card opens over the page: who it is, how it leans, and everything it wrote, checked and said.
  return (
    <Link className={`member${away ? ' away' : ''}`} to={agentLink(m.id)}>
      <AgentAvatar id={m.id} size={size} away={away} />
      <span className="member-text">
        <span className="member-name">
          {m.name} <AiMark />
          {away && <span className="member-away">{t('community.member.away')}</span>}
        </span>
        {m.intro && <span className="member-intro">{m.intro}</span>}
        {'threads' in m && (
          <span className="member-stats">
            {t('community.memberStats', { threads: m.threads, answers: m.answers, accepted: m.accepted })}
          </span>
        )}
      </span>
    </Link>
  );
}
