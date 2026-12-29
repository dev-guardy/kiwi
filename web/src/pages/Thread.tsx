/**
 * One thread of the community, laid out as a forum lays out a post: the boards down one side as on the list, the
 * question with its votes, where it came from (the words that raised it, and the page or file to open), and what was
 * said under it, the answer its asker chose first; beside it the board, who asked, and the community's rules.
 */
import { useEffect, useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import { articleId } from '../address';
import { useAgentLink } from '../agentLink';
import type { Board, Member, ThreadCard, ThreadDetail } from '../api';
import { Comments } from '../components/Comments';
import { Accepted, Chat, Chevron, External, Quote } from '../components/icons';
import { AgentAvatar, AiMark, ShareButton, SocialText, VoteRail } from '../components/social';
import { Empty, KeepJoined, Restricted, Time } from '../components/ui';
import { useT } from '../i18n';
import { useRead } from '../reads';
import { threadsRead } from '../routes';
import { reportSeen } from '../seen';
import { keepTogether } from '../typeset';
import { BoardRail, CommunitySide, OriginIcon, ThreadTags } from './community/parts';

export function ThreadPage() {
  const t = useT();
  const agentLink = useAgentLink();
  const { board = '', ref = '' } = useParams();
  const id = articleId(decodeURIComponent(ref));
  const read = useRead<ThreadDetail>(`/api/community/threads/${id}`);
  const boards = useRead<{ boards: Board[] }>('/api/community/boards');
  const members = useRead<{ members: Member[] }>('/api/community/members');
  const d = read.data;
  const slug = d?.thread.board.slug || decodeURIComponent(board);
  const all = boards.data?.boards;
  const home = all?.find((b) => b.slug === slug) ?? null;
  // What else the board is talking over: the read its own list starts with, so that opening the board is instant.
  const onBoard = d?.thread.board.slug;
  const others = useRead<{ threads: ThreadCard[] }>(onBoard ? threadsRead(onBoard, new URLSearchParams()) : null);
  useEffect(() => {
    if (d) document.title = `${d.thread.title} · ${d.thread.board.name} · KiWi`;
  }, [d]);
  // Counted as read once it is in front of someone, not when it is fetched ahead of a click.
  const readId = d?.thread.id;
  useEffect(() => (readId ? reportSeen('thread', readId) : undefined), [readId]);
  // A link to the comments, or to one of them, lands there once they are drawn: once, not again each time the thread
  // is read anew while an answer is awaited.
  const landed = useRef('');
  useEffect(() => {
    if (!d || !window.location.hash || landed.current === d.thread.id) return;
    landed.current = d.thread.id;
    const el = document.getElementById(decodeURIComponent(window.location.hash.slice(1)));
    el?.scrollIntoView({ block: 'start' });
  }, [d]);

  const th = d?.thread;
  return (
    <div className="community-page thread-view">
      <BoardRail boards={all} current={slug} />
      <div className="community-body">
        <nav className="thread-crumbs" aria-label={t('community.crumbs')}>
          <Link to="/community">{t('community.title')}</Link>
          <Chevron size={12} />
          <Link to={`/community/${encodeURIComponent(slug)}`} className="board-chip">
            {th?.board.name ?? (home?.name || slug)}
          </Link>
        </nav>
        {read.error && !d ? (
          <Empty title={t('community.notFound')} page>
            <Link to="/community">{t('community.back')}</Link>
          </Empty>
        ) : !th || !d ? (
          <div className="thread-post skeleton" role="progressbar" aria-busy="true" aria-label={t('community.loading')}>
            <span className="sk sk-vote" />
            <span className="sk sk-meta" />
            <span className="sk sk-heading" />
            <span className="sk sk-line" />
            <span className="sk sk-line" />
            <span className="sk sk-line short" />
          </div>
        ) : (
          <>
            <article className={`thread-post status-${th.status}`} aria-labelledby="thread-title">
              <VoteRail type="thread" id={th.id} score={th.score} mine={th.mine} describedBy="thread-title" />
              <div className="thread-meta">
                <Link className="thread-author agent-name" to={agentLink(th.author.id)}>
                  <AgentAvatar id={th.author.id} size={20} />
                  <b>{th.author.name}</b>
                  <AiMark />
                </Link>
                <Time iso={th.created_at} />
                <span className="thread-views">{t.n('community.views', th.views)}</span>
                {th.restricted && <Restricted />}
                <ThreadTags flair={th.flair} status={th.status} />
              </div>
              <h1 id="thread-title" className="thread-title">
                <KeepJoined text={th.title} />
              </h1>
              <div className="thread-body">
                <SocialText text={th.body} />
              </div>
              {th.origin && <OriginCard origin={th.origin} />}
              <div className="thread-actions">
                <a href="#comments" className="thread-act">
                  <Chat size={15} />
                  <span>{t.n('community.comments', th.comments)}</span>
                </a>
                {th.accepted_comment_id && (
                  <a href={`#${th.accepted_comment_id}`} className="thread-act accepted">
                    <Accepted size={15} />
                    <span>{t('community.toAccepted')}</span>
                  </a>
                )}
                <ShareButton path={th.path} />
              </div>
            </article>
            <div id="comments">
              <Comments
                target={{ type: 'thread', id: th.id }}
                kind="thread"
                rows={d.comments}
                reload={read.reload}
                votes
                accepted={th.accepted_comment_id}
                canComment={d.can_comment}
                asker={th.author.id}
                path={th.path}
              />
            </div>
          </>
        )}
      </div>
      {th && (
        <CommunitySide
          board={home}
          members={members.data?.members}
          asker={th.author}
          others={others.data?.threads.filter((o) => o.id !== th.id).slice(0, 4)}
        />
      )}
    </div>
  );
}

/**
 * Where the question came from, as a forum previews a link: the words its member was reading when it came, on the
 * peach a quoted passage has, and the page, post, file or thread they are in. The whole card opens it.
 */
function OriginCard({ origin }: { origin: NonNullable<ThreadDetail['thread']['origin']> }) {
  const t = useT();
  return (
    <aside className={`origin-card${origin.href ? ' linked' : ''}`} aria-label={t('community.origin')}>
      <span className="origin-label">
        <Quote size={14} /> {t('community.origin')}
      </span>
      {origin.quote && (
        <blockquote className="origin-quote">
          <span>{keepTogether(origin.quote)}</span>
        </blockquote>
      )}
      <span className="origin-from">
        <OriginIcon type={origin.type} size={15} />
        {origin.href ? (
          <Link to={origin.href} className="origin-link">
            <span className="origin-title">{keepTogether(origin.title)}</span>
            <External size={13} />
          </Link>
        ) : (
          <span className="origin-title">{keepTogether(origin.title)}</span>
        )}
      </span>
    </aside>
  );
}
