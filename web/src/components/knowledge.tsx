/**
 * The knowledge loop as a reader meets it (server: knowledge/): how a page stands against the sources in force, the
 * claims it is made of, and what changed in what KiWi knows.
 *
 * The state is one item of a page's facts line, a dot in its colour and its words (the server draws the same, so the
 * page does not move when the app takes it over: server/src/api/app-markup.ts, knowledgeHtml). It opens the claims:
 * each fact the page states, what it rests on, what new material did to it, where else it is stated.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAgentLink } from '../agentLink';
import { type ClaimView, type ContentStatus, get, type KnowledgeEvent } from '../api';
import { type Key, useT } from '../i18n';
import { useMedia } from '../pages/reading';
import { fmtDate } from '../util';
import { Chevron } from './icons';
import { Sheet } from './Sheet';
import { AgentAvatar } from './social';
import { KeepJoined, Time } from './ui';
import '../knowledge.css';

type T = ReturnType<typeof useT>;

/** The words of a state, as its item says them. */
export function stateWords(t: T, s: ContentStatus): string {
  switch (s.state) {
    case 'verified':
      return t('knowledge.state.verified');
    case 'reviewing':
      return t('knowledge.state.reviewing');
    case 'challenged':
      return s.open > 0
        ? t.n('knowledge.state.challenged', s.open)
        : t.n('knowledge.state.unresolved', s.unresolved || 1);
    case 'conflict':
      return t('knowledge.state.conflict');
    case 'scheduled':
      return t('knowledge.state.scheduled', { date: fmtDate(s.from) });
    case 'historical':
      return t('knowledge.state.historical');
    default:
      return '';
  }
}

/** What a state means, in a sentence: the claims panel's first line. */
function stateHint(t: T, s: ContentStatus): string {
  switch (s.state) {
    case 'verified':
      return t('knowledge.hint.verified', { date: fmtDate(s.checked_at) });
    case 'scheduled':
      return t('knowledge.hint.scheduled', { date: fmtDate(s.from) });
    case null:
      return '';
    default:
      return t(`knowledge.hint.${s.state}` as Key);
  }
}

/** A page's state as one item of its facts line; it opens the page's claims. Nothing while its claims are unread. */
export function KnowledgeState({ status, onOpen }: { status: ContentStatus | null | undefined; onOpen: () => void }) {
  const t = useT();
  if (!status?.state) return null;
  return (
    <button
      type="button"
      className="item knowledge-state"
      data-state={status.state}
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      <span className="knowledge-dot" aria-hidden="true" />
      <span>{stateWords(t, status)}</span>
    </button>
  );
}

/** A claim's status as a small chip. */
function ClaimStatus({ status }: { status: string }) {
  const t = useT();
  return (
    <span className="claim-status" data-status={status}>
      {t(`knowledge.claim.status.${status}` as Key)}
    </span>
  );
}

/** Where else a claim is stated, as far as the reader may read: "위키 4개 · 블로그 2개". */
function elsewhereWords(t: T, e: ClaimView['elsewhere']): string {
  return [
    e.pages ? t.n('knowledge.claim.pages', e.pages) : '',
    e.posts ? t.n('knowledge.claim.posts', e.posts) : '',
    e.answers ? t.n('knowledge.claim.answers', e.answers) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** One claim: what it says, when and to whom it applies, what it rests on and what new material did to it. */
function Claim({ c }: { c: ClaimView }) {
  const t = useT();
  const when = [
    c.scope ? t('knowledge.claim.scope', { scope: c.scope }) : '',
    c.valid_from ? t('knowledge.claim.from', { date: fmtDate(c.valid_from) }) : '',
    c.valid_until ? t('knowledge.claim.until', { date: fmtDate(c.valid_until) }) : '',
  ].filter(Boolean);
  const elsewhere = elsewhereWords(t, c.elsewhere);
  return (
    <li className="claim" data-status={c.status}>
      <div className="claim-head">
        <ClaimStatus status={c.status} />
        <p className="claim-statement">{c.statement}</p>
      </div>
      {when.length > 0 && <p className="claim-when">{when.join(' · ')}</p>}
      {c.sources.length > 0 && (
        <ul className="claim-sources">
          {c.sources.map((s) => (
            <li key={`${s.segment_id}:${s.relation}`} data-relation={s.relation}>
              <span className="claim-relation">{t(`knowledge.relation.${s.relation}` as Key)}</span>
              <Link to={`/d/${s.document_id}#${s.segment_id}`}>
                <KeepJoined text={s.title} />
                {s.label && s.label !== s.title && <span className="claim-label"> · {s.label}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {c.challenges.length > 0 && (
        <ul className="claim-challenges">
          {c.challenges.map((ch) => (
            <li key={ch.id} data-status={ch.status}>
              <span className="claim-relation">{t(`knowledge.raised.${ch.relation}` as Key)}</span>
              <span>
                {ch.status === 'settled' && ch.resolution
                  ? t('knowledge.challenge.settled', { how: t(`knowledge.resolution.${ch.resolution}` as Key) })
                  : t(`knowledge.challenge.${ch.status}` as Key)}
              </span>
              <Time iso={ch.created_at} className="claim-when-raised" />
            </li>
          ))}
        </ul>
      )}
      {elsewhere && <p className="claim-elsewhere">{t('knowledge.claim.elsewhere', { list: elsewhere })}</p>}
    </li>
  );
}

/** The claims of a piece of content, in a sheet: at the side on a wide screen, from the bottom on a phone. */
export function ClaimsPanel({
  type,
  id,
  status,
  open,
  onClose,
}: {
  type: 'page' | 'post' | 'answer';
  id: string;
  status: ContentStatus | null | undefined;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const phone = useMedia('(max-width: 640px)');
  const [claims, setClaims] = useState<ClaimView[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    setFailed(false);
    get<{ claims: ClaimView[] }>(`/api/knowledge/claims?type=${type}&id=${encodeURIComponent(id)}`, ctl.signal)
      .then((r) => setClaims(r.claims))
      .catch((e) => {
        if (!ctl.signal.aborted) setFailed(true);
        void e;
      });
    return () => ctl.abort();
  }, [open, type, id]);
  const hint = status ? stateHint(t, status) : '';
  return (
    <Sheet
      open={open}
      onClose={onClose}
      side={phone ? 'bottom' : 'right'}
      modal
      label={t('knowledge.panel.title')}
      className="claims-sheet"
      title={
        <>
          {t('knowledge.panel.title')}
          {/* The number alone, as every sheet's head counts what it holds. */}
          {claims && claims.length > 0 && <span className="count">{claims.length}</span>}
        </>
      }
    >
      {status?.state && (
        <p className="claims-state" data-state={status.state}>
          <span className="knowledge-dot" aria-hidden="true" />
          <span>
            <b>{stateWords(t, status)}</b>
            {hint && <span className="claims-hint">{hint}</span>}
          </span>
        </p>
      )}
      <p className="claims-lead">{t('knowledge.panel.lead')}</p>
      {failed ? (
        <p className="claims-empty">{t('knowledge.panel.failed')}</p>
      ) : claims === null ? (
        <ul className="claims claims-loading" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <li key={i} className="claim skeleton" />
          ))}
        </ul>
      ) : claims.length === 0 ? (
        <p className="claims-empty">{t('knowledge.panel.empty')}</p>
      ) : (
        <ul className="claims">
          {claims.map((c) => (
            <Claim key={c.id} c={c} />
          ))}
        </ul>
      )}
    </Sheet>
  );
}

/** One line of the feed, as its record says it. */
function eventWords(t: T, e: KnowledgeEvent): { lead: string; text: string } {
  const who = e.agent?.name ?? '';
  switch (e.kind) {
    case 'arrived':
      return {
        lead: '',
        text: e.stats?.again
          ? t('knowledge.event.again', { title: e.title, n: e.stats.claims })
          : e.stats?.claims
            ? t('knowledge.event.arrived', { title: e.title, n: e.stats.claims })
            : t('knowledge.event.arrivedNone', { title: e.title }),
      };
    case 'challenged':
      return {
        lead: who,
        text:
          e.relation === 'exception'
            ? t('knowledge.event.exception')
            : (e.age_days ?? 0) > 0
              ? t('knowledge.event.challenged', { days: e.age_days! })
              : t('knowledge.event.challengedToday'),
      };
    case 'debating':
      return { lead: '', text: t('knowledge.event.debating', { n: e.agents ?? 2 }) };
    case 'settled':
      return {
        lead: who,
        text: t(
          `knowledge.event.settled.${e.decision === 'revise' ? 'revised' : e.decision === 'schedule' ? 'scheduled' : e.decision === 'scope' ? 'scoped' : e.decision === 'keep' ? 'kept' : 'unresolved'}` as Key,
        ),
      };
    case 'carried': {
      const n = (e.counts?.pages ?? 0) + (e.counts?.posts ?? 0) + (e.counts?.answers ?? 0);
      return { lead: who, text: t('knowledge.event.carried', { n }) };
    }
    case 'revisited':
      return { lead: who, text: t('knowledge.event.revisited', { days: e.days ?? 0 }) };
  }
}

/** What changed in what KiWi knows: the first page's feed. */
export function KnowledgeFeed({ events }: { events: KnowledgeEvent[] | null }) {
  const t = useT();
  const agentLink = useAgentLink();
  if (events === null)
    return (
      <ol className="knowledge-feed" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <li key={i} className="knowledge-event skeleton" />
        ))}
      </ol>
    );
  if (events.length === 0) return <p className="knowledge-feed-empty">{t('knowledge.feed.empty')}</p>;
  return (
    <ol className="knowledge-feed">
      {events.map((e) => {
        const words = eventWords(t, e);
        return (
          <li key={e.key} className="knowledge-event" data-kind={e.kind}>
            {e.agent ? (
              // The agent's face opens its card over the page (app.tsx, AgentSheetHost).
              <Link
                className="knowledge-event-face"
                to={agentLink(e.agent.id)}
                aria-label={t('office.agent.open', { name: e.agent.name })}
              >
                <AgentAvatar id={e.agent.id} size={28} />
              </Link>
            ) : (
              <span className="knowledge-event-face" aria-hidden="true">
                <span className={`knowledge-event-mark ${e.kind}`} />
              </span>
            )}
            <Link to={e.path} className="knowledge-event-body">
              <span className="knowledge-event-text">
                {words.lead && <b>{words.lead}</b>}
                {words.lead && ' · '}
                {words.text}
              </span>
              {e.kind !== 'arrived' && (
                <span className="knowledge-event-on">
                  <KeepJoined text={e.title} />
                  {e.source && (
                    <span className="knowledge-event-source"> · {t('knowledge.event.from', { source: e.source })}</span>
                  )}
                </span>
              )}
            </Link>
            <Time iso={e.at} className="knowledge-event-at" />
            <span className="knowledge-event-go" aria-hidden="true">
              <Chevron size={14} />
            </span>
          </li>
        );
      })}
    </ol>
  );
}
