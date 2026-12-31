/**
 * The agents as people see them on any page: why they wrote something, in plain words; what a
 * page's mode is and where it comes from; the state of a proposal; and, on the article, the quiet
 * line a reader sees and the controls an editor or administrator uses (server/src/api/ai-view.ts).
 *
 * A source the reader may not read is never named: the server sends it as restricted, and it is
 * said to be "a restricted source".
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ApiError,
  type Article,
  type PageAi,
  type PageMode,
  type ProposalStatus,
  put,
  type ReasonView,
  type RejectCode,
} from '../api';
import { type Key, Rich, type Translate, useT } from '../i18n';
import { Sliding } from '../motion';
import { Clock, History as HistoryIcon, Lock } from './icons';
import { Badge, Time, type Tone } from './ui';
import '../review.css';

/** The first words of a reason: what happened. What it happened to follows (`Reason`). */
export function reasonHead(t: Translate, r: ReasonView): string {
  switch (r.type) {
    case 'evidence_added':
    case 'mention':
    case 'demand':
    case 'claims_held':
      return r.count !== null ? t.n(`ai.reason.${r.type}`, r.count) : t(`ai.reason.${r.type}` as Key);
    case 'patrol':
      return t(
        r.duty === 'review'
          ? 'ai.reason.patrol.review'
          : r.duty === 'refresh'
            ? 'ai.reason.patrol.refresh'
            : 'ai.reason.patrol',
      );
    case 'modified':
    case 'added':
    case 'removed':
    case 'replanned':
    case 'figure_read':
    case 'table_read':
    case 'code_read':
    case 'context':
    case 'memo':
    case 'source_removed':
    case 'merged':
    case 'folded':
    case 'instruction':
    case 'access':
    case 'ordered':
    case 'section_locked':
    case 'kept_back':
      return t(`ai.reason.${r.type}` as Key);
    case 'editorial':
      return t(r.dated ? 'ai.reason.editorial.dated' : 'ai.reason.editorial');
    default:
      return t('ai.reason.unknown');
  }
}

/** One reason: what happened, then the source and passage it happened to, when the reader may know them. */
export function Reason({ r }: { r: ReasonView }) {
  const t = useT();
  const where = r.document ? (
    <span className="ai-reason-where">
      <Link to={`/d/${r.document.id}`}>{r.document.title}</Link>
      {r.label && ` ${r.label}`}
    </span>
  ) : r.restricted ? (
    <span className="ai-reason-where restricted">
      <Lock size={12} aria-hidden /> {t('ai.reason.restricted')}
    </span>
  ) : r.name ? (
    <span className="ai-reason-where">{r.name}</span>
  ) : null;
  // An administrator can open the editorial decision behind it, in the AI editing tab.
  const head = r.decision ? <Link to={`/admin?tab=ai#ed-${r.decision}`}>{reasonHead(t, r)}</Link> : reasonHead(t, r);
  return (
    <span className="ai-reason">
      <span className="ai-reason-head">{head}</span>
      {where}
    </span>
  );
}

/** Reasons as a list, the first `limit` of them; the rest are counted. */
export function Reasons({
  items,
  more = 0,
  limit = Infinity,
  empty = true,
}: {
  items: ReasonView[];
  more?: number;
  limit?: number;
  empty?: boolean;
}) {
  const t = useT();
  const shown = items.slice(0, limit);
  const rest = more + Math.max(0, items.length - shown.length);
  if (shown.length === 0) return empty ? <p className="ai-quiet">{t('ai.reason.none')}</p> : null;
  return (
    <ul className="ai-reasons">
      {shown.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: reasons have no id and two can read alike; the list is drawn whole as given, and a row holds no state
        <li key={i}>
          <Reason r={r} />
        </li>
      ))}
      {rest > 0 && <li className="ai-quiet">{t.n('ai.reason.more', rest)}</li>}
    </ul>
  );
}

/** A mode's name; null is a page that follows its collections and the wiki. */
export const modeName = (t: Translate, mode: PageMode | null): string =>
  t(mode === null ? 'ai.mode.follow' : (`ai.mode.${mode}` as Key));

/** Where a page's mode comes from, said to a person who wonders why. */
export function ModeFrom({ ai }: { ai: PageAi }) {
  const t = useT();
  if (ai.from === 'page')
    return ai.mode_by_name ? (
      <Rich
        text={t('ai.from.page', { when: '<when></when>' })}
        vars={{ name: ai.mode_by_name }}
        parts={{ when: () => <Time iso={ai.mode_at} /> }}
      />
    ) : (
      <Rich
        text={t('ai.from.pageNoName', { when: '<when></when>' })}
        parts={{ when: () => <Time iso={ai.mode_at} /> }}
      />
    );
  return <>{t(ai.from === 'collection' ? 'ai.from.collection' : 'ai.from.global')}</>;
}

/** A reason a person gave for turning something down, in the interface language. */
export const rejectLabel = (t: Translate, code: RejectCode | 'reverted'): string => t(`ai.reject.${code}` as Key);

const STATUS: Record<ProposalStatus, [Key, Tone | '']> = {
  pending: ['review.status.pending', 'accent'],
  approved: ['review.status.approved', 'ok'],
  rejected: ['review.status.rejected', 'del'],
  superseded: ['review.status.superseded', ''],
  outdated: ['review.status.outdated', ''],
};

/** A proposal's state, in words and a tint: waiting (on hold, or written against an older revision), approved, turned down, set aside. */
export function ProposalBadge({
  status,
  stale = false,
  held = false,
  reverted = false,
}: {
  status: ProposalStatus;
  stale?: boolean;
  held?: boolean;
  reverted?: boolean;
}) {
  const t = useT();
  if (status === 'pending' && stale) return <Badge tone="warn">{t('review.status.stale')}</Badge>;
  if (status === 'pending' && held) return <Badge tone="warn">{t('review.status.held')}</Badge>;
  if (status === 'rejected' && reverted) return <Badge tone="del">{t('admin.ai.state.reverted')}</Badge>;
  const [label, tone] = STATUS[status];
  return <Badge tone={tone}>{t(label)}</Badge>;
}

/**
 * What a reader is told about the agents and this page, in a quiet line under its header: an update
 * waits for review, the page is locked (and how many source changes it has not taken), the agents are
 * paused while the page has an update to come. Nothing when none of these is so.
 */
export function AiLine({ article }: { article: Article }) {
  const t = useT();
  const ai = article.ai;
  if (!ai || !article.revision.is_current) return null;
  const lines = [];
  if (ai.pending)
    lines.push(
      <p className="ai-line" key="pending">
        <Clock size={14} aria-hidden />
        <span>
          {ai.can_review ? (
            <Rich
              text={t('ai.line.pendingReview')}
              parts={{ a: (s) => <Link to={`/review/${ai.pending!.id}`}>{s}</Link> }}
            />
          ) : (
            t('ai.line.pending')
          )}
        </span>
      </p>,
    );
  if (ai.mode === 'locked')
    lines.push(
      <p className="ai-line" key="locked">
        <Lock size={14} aria-hidden />
        <span>{ai.held > 0 ? t.n('ai.line.locked.held', ai.held) : t('ai.line.locked')}</span>
      </p>,
    );
  if (ai.paused && article.updating)
    lines.push(
      <p className="ai-line" key="paused">
        <Clock size={14} aria-hidden />
        <span>{t('ai.line.paused')}</span>
      </p>,
    );
  return lines.length ? <div className="ai-lines">{lines}</div> : null;
}

const MODES: Array<PageMode | null> = [null, 'auto', 'review', 'locked'];

/**
 * The editor's and administrator's part of the foot of a page: how the agents treat it and why,
 * the proposal waiting, and the way to the history to revert. Only an administrator changes the
 * mode; a change takes effect at once and can be undone from the same line.
 */
export function AiSection({ article, onChange }: { article: Article; onChange: () => void }) {
  const t = useT();
  const ai = article.ai;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<{ text: string; before: PageMode | null } | null>(null);
  if (!ai || !article.revision.is_current || !(ai.can_review || ai.can_set_mode)) return null;

  const choose = async (next: PageMode | null, undo = false) => {
    if (saving || next === ai.page_mode) return;
    const before = ai.page_mode;
    setSaving(true);
    setError('');
    try {
      const r = await put<{ released: number; ai: PageAi }>(`/api/articles/${article.id}/ai-mode`, { mode: next });
      const text =
        next === 'locked'
          ? t('ai.section.saved.locked')
          : r.released > 0
            ? t.n('ai.section.saved.released', r.released)
            : t('ai.section.saved', { mode: modeName(t, next) });
      // Undoing is itself a change, and is not offered to be undone.
      setSaved(undo ? null : { text, before });
      onChange();
    } catch (e) {
      setError(e instanceof ApiError && e.message ? e.message : t('ai.section.failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="ai-section" aria-labelledby={`ai-section-${article.id}`}>
      <h2 id={`ai-section-${article.id}`}>{t('ai.section')}</h2>
      {ai.can_set_mode ? (
        <>
          <Sliding className="segmented ai-modes" role="group" aria-label={t('ai.section.mode')}>
            {MODES.map((m) => (
              <button
                key={m ?? 'follow'}
                type="button"
                aria-pressed={ai.page_mode === m}
                disabled={saving}
                onClick={() => void choose(m)}
              >
                {m === 'locked' && <Lock size={13} aria-hidden />}
                {modeName(t, m)}
              </button>
            ))}
          </Sliding>
          <p className="ai-mode-note">
            <b>{modeName(t, ai.mode)}</b> · <ModeFrom ai={ai} />. {t(`ai.mode.${ai.mode}.note` as Key)}
          </p>
        </>
      ) : (
        <p className="ai-mode-note">
          {t('ai.section.now', { mode: modeName(t, ai.mode) })} <ModeFrom ai={ai} />.{' '}
          {t(`ai.mode.${ai.mode}.note` as Key)} <span className="ai-quiet">{t('ai.section.adminOnly')}</span>
        </p>
      )}
      <p className="ai-status" role="status">
        {saved && (
          <>
            {saved.text}{' '}
            <button type="button" className="ai-link" disabled={saving} onClick={() => void choose(saved.before, true)}>
              {t('ai.section.undo')}
            </button>
          </>
        )}
      </p>
      {error && (
        <p className="ai-error" role="alert">
          {error}
        </p>
      )}
      <div className="ai-actions">
        {ai.pending && (
          <span className="ai-pending">
            <Clock size={14} aria-hidden />
            {t(ai.pending.stale ? 'ai.section.pendingStale' : 'ai.section.pending')}
            {ai.can_review && (
              <Link className="btn small" to={`/review/${ai.pending.id}`}>
                {t('ai.section.review')}
              </Link>
            )}
          </span>
        )}
        <Link className="btn ghost small" to={`/a/${article.id}/history`}>
          <HistoryIcon size={14} aria-hidden /> {t('ai.section.history')}
        </Link>
      </div>
    </section>
  );
}
