/**
 * A proposal, for the person who decides about it (server/src/api/review.ts).
 *
 * What it changes comes first: the text against the page as it is, cut into changes that can be
 * taken or left (approving in part), and the claims it adds and removes with what each cites.
 * Beside it: why it was written, from which versions of which sources, how its checks went,
 * what other perspectives said, and which other pages the change reaches.
 *
 * Decided proposals read the same way, without the controls: what was decided, by whom, and why.
 */
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Dialog, FormError, Notices, useNotify } from '../admin/ui';
import { ApiError, type ClaimView, type Hunk, type Proposal, type ProposalReview, post, type RejectCode } from '../api';
import { ProposalBadge, Reasons, rejectLabel } from '../components/ai';
import { Alert, Check, Chevron, Lock, Pause, Pencil } from '../components/icons';
import { ChangedPair, readable, shortened } from '../components/TextDiff';
import { Badge, Empty, SectionLabel, Time } from '../components/ui';
import { type Key, Rich, useT } from '../i18n';
import { Sliding } from '../motion';
import { useRead } from '../reads';
import { fmtDate, fmtNum, kindLabel } from '../util';
import '../admin.css';
import '../review.css';

type View = 'changes' | 'proposed' | 'current';
const REJECT_CODES: RejectCode[] = ['inaccurate', 'unsupported', 'out_of_scope', 'worse', 'premature', 'other'];

export function ReviewPage() {
  return (
    <Notices>
      <Review />
    </Notices>
  );
}

function Review() {
  const { id = '' } = useParams();
  const t = useT();
  const { data: p, error, reload } = useRead<Proposal>(`/api/proposals/${id}`);

  useEffect(() => {
    if (p) document.title = `${p.short_title} · ${t('review.title')} · KiWi`;
  }, [p, t]);

  if (error && !p)
    return (
      <div className="page wide review-page">
        {error.status === 404 || error.status === 403 ? (
          <Empty alert title={t('review.missing.title')}>
            {t('review.missing.body')}
          </Empty>
        ) : (
          <Empty
            alert
            title={t('error.request')}
            action={
              <button type="button" className="btn" onClick={() => void reload()}>
                {t('common.retry')}
              </button>
            }
          />
        )}
      </div>
    );
  if (!p) return <ReviewSkeleton />;
  return <Loaded key={p.id} p={p} reload={reload} />;
}

function ReviewSkeleton() {
  const t = useT();
  return (
    <div className="page wide review-page" role="progressbar" aria-busy="true" aria-label={t('common.loadingLabel')}>
      <div className="article-head">
        <div className="skeleton hist-wait-crumb" />
      </div>
      <div className="skeleton review-wait-title" />
      <div className="skeleton review-wait-line" />
      <div className="review-grid">
        <div className="skeleton source-wait" />
        <div className="review-rail">
          <div className="skeleton review-wait-line" />
          <div className="skeleton review-wait-line" />
        </div>
      </div>
    </div>
  );
}

/** The changes a person may take or leave: every changed hunk but the title of a new page. */
const choosable = (p: Proposal) => !!p.hunks && !!p.current && p.hunks.filter((h) => h.kind === 'change').length > 1;

function Loaded({ p, reload }: { p: Proposal; reload: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const changed = useMemo(() => (p.hunks ?? []).filter((h) => h.kind === 'change').map((h) => h.i), [p.hunks]);
  const [take, setTake] = useState<Set<number>>(() => new Set(changed));
  // A reloaded proposal (decided, or written again) starts with every change chosen again.
  useEffect(() => setTake(new Set(changed)), [changed]);
  const [view, setView] = useState<View>(p.current ? 'changes' : 'proposed');
  const quote = (id: string) => t('diff.quote', { name: p.quoted[id] ?? t('passage.unnamed') });
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState('');
  const [dialog, setDialog] = useState<'reject' | 'hold' | null>(null);

  const open = p.status === 'pending';
  const decide = open && p.can_review;
  const canPick = decide && !p.stale && choosable(p);
  const pageLink = p.article_id ? `/a/${p.article_id}` : null;
  const reverted = p.decision_code === 'reverted';

  const act = async (what: string, run: () => Promise<string>) => {
    if (busy) return;
    setBusy(what);
    setFailure('');
    try {
      notify(await run());
    } catch (e) {
      setFailure(e instanceof ApiError && e.message ? e.message : t('review.failed'));
    } finally {
      // Keep actions locked until the updated status is on screen.
      await reload();
      setBusy(null);
    }
  };
  const decided = async (text: string) => {
    setBusy('refresh');
    notify(text);
    await reload();
    setBusy(null);
  };
  const approve = () =>
    act('approve', async () => {
      const part = canPick && take.size < changed.length;
      const r = await post<{ seq: number; partial: boolean }>(
        `/api/proposals/${p.id}/approve`,
        part ? { take: [...take] } : {},
      );
      return t(r.partial ? 'review.done.approvedPart' : 'review.done.approved', { seq: r.seq });
    });
  const redo = () =>
    act('redo', async () => {
      await post(`/api/proposals/${p.id}/redo`);
      return t('review.done.redo');
    });
  const unhold = () =>
    act('hold', async () => {
      await post(`/api/proposals/${p.id}/hold`, { hold: false });
      return t('review.done.unheld');
    });

  const status = <ProposalBadge status={p.status} stale={p.stale} held={!!p.hold} reverted={reverted} />;

  return (
    <div className="page wide review-page">
      <div className="article-head">
        <div className="crumb">
          {pageLink ? <Link to={pageLink}>{p.short_title}</Link> : <span>{p.short_title}</span>}
          {pageLink && (
            <>
              <Chevron size={12} />
              <Link to={`${pageLink}/history`}>{t('history.title')}</Link>
            </>
          )}
        </div>
      </div>

      <header className="review-head">
        <p className="review-eyebrow">
          {status}
          <span>{t(p.current || p.base_seq !== null ? 'review.title' : 'review.titleNew')}</span>
          <span className="review-kind">{kindLabel(t, p.kind)}</span>
        </p>
        <h1>{p.short_title}</h1>
        <p className="sub">
          <Rich
            text={
              p.author_name ? t('review.by', { when: '<when></when>' }) : t('review.byAgent', { when: '<when></when>' })
            }
            vars={{ name: p.author_name ?? '' }}
            parts={{ when: () => <Time iso={p.created_at} mode="datetime" /> }}
          />
          {' · '}
          {p.base_seq !== null ? t('review.against', { seq: p.base_seq }) : t('review.againstNew')}
          {p.note && ` · ${p.note}`}
        </p>
      </header>

      <Banners p={p} />

      {decide && (
        <fieldset className="review-actions" aria-busy={!!busy} aria-label={t('review.title')}>
          {!p.stale ? (
            <>
              <button
                type="button"
                className="btn primary"
                disabled={!!busy || (canPick && take.size === 0)}
                onClick={() => void approve()}
              >
                <Check size={15} aria-hidden />{' '}
                {busy === 'approve'
                  ? t('review.working')
                  : canPick && take.size < changed.length
                    ? t('review.approvePart')
                    : t('review.approve')}
              </button>
              {pageLink && (
                <a
                  className="btn"
                  href={`${pageLink}/edit`}
                  target="_blank"
                  rel="noopener"
                  title={t('review.edit.hint')}
                >
                  <Pencil size={14} aria-hidden /> {t('review.edit')}
                </a>
              )}
            </>
          ) : (
            <button type="button" className="btn primary" disabled={!!busy} onClick={() => void redo()}>
              {busy === 'redo' ? t('review.working') : t('review.redo')}
            </button>
          )}
          {p.hold ? (
            <button type="button" className="btn" disabled={!!busy} onClick={() => void unhold()}>
              {busy === 'hold' ? t('review.working') : t('review.unhold')}
            </button>
          ) : (
            <button type="button" className="btn" disabled={!!busy} onClick={() => setDialog('hold')}>
              {t('review.hold')}
            </button>
          )}
          <button type="button" className="btn adm-danger-ghost" disabled={!!busy} onClick={() => setDialog('reject')}>
            {t('review.reject')}
          </button>
          {canPick && (
            <span className="review-taken" role="status">
              {t.n('review.taken', changed.length, { taken: fmtNum(take.size) })}
            </span>
          )}
        </fieldset>
      )}
      <FormError text={failure} />
      {canPick && <p className="adm-hint review-choose-hint">{t('review.approve.chooseHint')}</p>}

      <div className="review-grid">
        <div className="review-main">
          <Sliding className="segmented review-views" role="group" aria-label={t('review.tabs')}>
            {(
              [
                ['changes', 'review.tab.changes', !!p.hunks && !!p.current],
                ['proposed', 'review.tab.proposed', true],
                ['current', 'review.tab.current', !!p.current],
              ] as const
            )
              .filter(([, , shown]) => shown)
              .map(([v, label]) => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>
                  {t(label)}
                </button>
              ))}
          </Sliding>
          {!p.current && p.base_seq === null && <p className="adm-hint">{t('review.newPage')}</p>}
          {view === 'changes' && p.hunks && p.current ? (
            <Changes busy={!!busy} hunks={p.hunks} quote={quote} take={take} onTake={canPick ? setTake : null} />
          ) : view === 'current' && p.current ? (
            <PlainText {...p.current} quote={quote} />
          ) : (
            <PlainText {...p.proposed} quote={quote} />
          )}
          <Claims claims={p.claims} fresh={p.base_seq === null} />
        </div>

        <aside className="review-rail" aria-label={t('review.why')}>
          <section>
            <SectionLabel as="h2">{t('review.why')}</SectionLabel>
            <Reasons items={p.reasons.items} more={p.reasons.more} />
          </section>
          <section>
            <SectionLabel as="h2">{t('review.sources')}</SectionLabel>
            <Sources p={p} />
          </section>
          <section>
            <SectionLabel as="h2">{t('review.checks')}</SectionLabel>
            <ChecksView p={p} />
          </section>
          <section>
            <SectionLabel as="h2">{t('review.reviews')}</SectionLabel>
            <ReviewNotes review={p.review} />
          </section>
          <section>
            <SectionLabel as="h2">{t('review.impact')}</SectionLabel>
            <Impact p={p} />
          </section>
        </aside>
      </div>

      {dialog === 'reject' && <RejectDialog id={p.id} onClose={() => setDialog(null)} onDone={decided} />}
      {dialog === 'hold' && <HoldDialog id={p.id} onClose={() => setDialog(null)} onDone={decided} />}
    </div>
  );
}

/** What has been decided, and what stands in the way: one banner each, in the order they matter. */
function Banners({ p }: { p: Proposal }) {
  const t = useT();
  const out: ReactNode[] = [];
  const when = (iso: string | null) => () => <Time iso={iso} />;
  const banner = (key: string, tone: 'warn' | 'info' | 'ok', icon: ReactNode, body: ReactNode) =>
    out.push(
      <div key={key} className={`banner${tone === 'info' ? ' info' : tone === 'ok' ? ' review-ok' : ''}`}>
        {icon}
        <span>{body}</span>
      </div>,
    );
  if (p.status === 'approved' && p.approved_seq !== null && p.article_id)
    banner(
      'approved',
      'ok',
      <Check size={16} aria-hidden />,
      <Rich
        text={t(p.approved_partial ? 'review.banner.approvedPart' : 'review.banner.approved', {
          when: '<when></when>',
          seq: p.approved_seq,
        })}
        vars={{ name: p.decided_by_name ?? t('people.editor') }}
        parts={{ when: when(p.decided_at), a: (s) => <Link to={`/a/${p.article_id}?seq=${p.approved_seq}`}>{s}</Link> }}
      />,
    );
  if (p.status === 'rejected')
    banner(
      'rejected',
      'warn',
      <Alert size={16} aria-hidden />,
      <>
        {p.decision_code === 'reverted' ? (
          <Rich text={t('review.banner.reverted', { when: '<when></when>' })} parts={{ when: when(p.decided_at) }} />
        ) : (
          <Rich
            text={t('review.banner.rejected', { when: '<when></when>' })}
            vars={{ name: p.decided_by_name ?? t('people.editor') }}
            parts={{ when: when(p.decided_at) }}
          />
        )}
        {(p.decision_code || p.decision_note) && (
          <>
            {' '}
            <b>{t('review.reason')}:</b>{' '}
            {[p.decision_code ? rejectLabel(t, p.decision_code) : '', p.decision_note].filter(Boolean).join(' — ')}
          </>
        )}
      </>,
    );
  if (p.status === 'superseded')
    banner(
      'superseded',
      'info',
      <Alert size={16} aria-hidden />,
      <Rich text={t('review.banner.superseded', { when: '<when></when>' })} parts={{ when: when(p.decided_at) }} />,
    );
  if (p.status === 'outdated')
    banner(
      'outdated',
      'info',
      <Alert size={16} aria-hidden />,
      <Rich text={t('review.banner.outdated', { when: '<when></when>' })} parts={{ when: when(p.decided_at) }} />,
    );
  if (p.status === 'pending' && p.stale)
    banner('stale', 'warn', <Alert size={16} aria-hidden />, t('review.banner.stale', { base: p.base_seq ?? '—' }));
  if (p.status === 'pending' && p.hold)
    banner(
      'held',
      'warn',
      <Alert size={16} aria-hidden />,
      <>
        <Rich
          text={t('review.banner.held', { when: '<when></when>' })}
          vars={{ name: p.hold.by_name ?? t('people.editor') }}
          parts={{ when: when(p.hold.at) }}
        />
        {p.hold.note && <> “{p.hold.note}”</>}
      </>,
    );
  if (p.status === 'pending' && p.ai?.mode === 'locked')
    banner('locked', 'info', <Lock size={16} aria-hidden />, t('review.banner.locked'));
  if (p.status === 'pending' && p.ai?.paused)
    banner('paused', 'warn', <Pause size={16} aria-hidden />, t('review.banner.paused'));
  if (p.base_seq !== null && !p.current)
    banner('cannotRead', 'info', <Lock size={16} aria-hidden />, t('review.banner.cannotRead'));
  if (p.status === 'pending' && !p.can_review)
    banner('noRights', 'info', <Lock size={16} aria-hidden />, t('review.banner.noRights'));
  return out.length ? <div className="review-banners">{out}</div> : null;
}

/** A changed block as it reads, without blank lines: a blank line inside a tinted block reads as an empty line added or removed. */
const tight = (text: string, quote: (id: string) => string) =>
  readable(text, quote)
    .trim()
    .replace(/\n{2,}/g, '\n');

/** The text against the page, hunk by hunk; the changes can be taken or left when `onTake` is given. */
function Changes({
  busy,
  hunks,
  quote,
  take,
  onTake,
}: {
  busy: boolean;
  hunks: Hunk[];
  quote: (id: string) => string;
  take: Set<number>;
  onTake: ((next: Set<number>) => void) | null;
}) {
  const t = useT();
  const changes = hunks.filter((h) => h.kind === 'change');
  if (changes.length === 0) return <Empty title={t('review.noChanges')} />;
  const number = new Map(changes.map((h, k) => [h.i, k + 1]));
  const toggle = (i: number) => {
    if (!onTake) return;
    const next = new Set(take);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    onTake(next);
  };
  return (
    <div className="review-diff">
      {onTake && (
        <div className="review-pick-all">
          <button
            type="button"
            className="ai-link"
            disabled={busy || take.size === changes.length}
            onClick={() => onTake(new Set(changes.map((h) => h.i)))}
          >
            {t('review.takeAll')}
          </button>
          <button type="button" className="ai-link" disabled={busy || !take.size} onClick={() => onTake(new Set())}>
            {t('review.takeNone')}
          </button>
        </div>
      )}
      <div className="diff-doc">
        {hunks.map((h) => {
          if (h.kind === 'same') {
            // Unchanged text between changes, set like the changes: one line per paragraph, no blank lines.
            const text = tight(h.before, quote);
            if (!text || h.part === 'title') return null;
            return (
              <div key={h.i} className="diff-line same">
                {h.part === 'summary' && <span className="review-part">{t('review.lead')}</span>}
                {shortened(text)}
              </div>
            );
          }
          const n = number.get(h.i)!;
          const taken = take.has(h.i);
          return (
            <div key={h.i} className={`review-hunk${onTake && !taken ? ' left-out' : ''}`}>
              <div className="review-hunk-head">
                {onTake ? (
                  <label className="review-take">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={taken}
                      onChange={() => toggle(h.i)}
                      aria-label={t('review.takeNamed', { n })}
                    />
                    <span>{t('review.change', { n })}</span>
                  </label>
                ) : (
                  <span className="review-take">{t('review.change', { n })}</span>
                )}
                {h.part !== 'body' && (
                  <span className="review-part">{t(h.part === 'title' ? 'review.titleChange' : 'review.lead')}</span>
                )}
              </div>
              <ChangedPair
                before={h.part === 'title' ? h.before : tight(h.before, quote)}
                after={h.part === 'title' ? h.after : tight(h.after, quote)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A text as it reads, headings set apart. */
function PlainText({
  title,
  summary,
  body,
  quote,
}: {
  title: string;
  summary: string;
  body: string;
  quote: (id: string) => string;
}) {
  const t = useT();
  const blocks = blocksOf(readable(body, quote));
  return (
    <div className="review-text">
      <p className="review-text-title">
        <span className="review-part">{t('review.titleChange')}</span> {title}
      </p>
      <p className="review-text-lead">{readable(summary, quote)}</p>
      {blocks.map((b, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the blocks of one proposed text, in order; they hold no state
        <TextBlock key={i} b={b} />
      ))}
    </div>
  );
}

/** One block of a proposed text: a heading, a paragraph, or a list. */
function TextBlock({ b }: { b: Block }) {
  if (b.kind === 'h') return <h3>{b.text}</h3>;
  if (b.kind === 'p') return <p>{b.text}</p>;
  const items = b.items.map((item, k) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the items of one list, in order; they hold no state
    <li key={k}>{item}</li>
  ));
  return b.kind === 'ol' ? <ol>{items}</ol> : <ul>{items}</ul>;
}

type Block =
  | { kind: 'h'; text: string }
  | { kind: 'p'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] };

/** A proposed text's readable lines as blocks: headings, paragraphs, and a run of list items as one list. Pure. */
function blocksOf(text: string): Block[] {
  const out: Block[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    if (line.startsWith('▍')) {
      out.push({ kind: 'h', text: line.slice(1) });
      continue;
    }
    const item = /^\s*(?:([-*+])|\d{1,2}[.)])\s+(.*)$/.exec(line);
    if (item) {
      const kind = item[1] ? 'ul' : 'ol';
      const last = out[out.length - 1];
      if (last && (last.kind === 'ul' || last.kind === 'ol') && last.kind === kind) last.items.push(item[2]!);
      else out.push({ kind, items: [item[2]!] });
      continue;
    }
    out.push({ kind: 'p', text: line });
  }
  return out;
}

function ClaimItem({ c }: { c: ClaimView }) {
  const t = useT();
  const why = c.rejected_before
    ? [c.rejected_before.code ? rejectLabel(t, c.rejected_before.code) : '', c.rejected_before.note]
        .filter(Boolean)
        .join(' — ')
    : '';
  return (
    <li>
      <span className="review-claim">{c.text}</span>
      <span className="review-cites">
        {c.cites.length === 0 ? (
          <span className="ai-quiet">{t('review.claims.noCite')}</span>
        ) : (
          c.cites.map((s) =>
            s.restricted ? (
              <span key={s.segment_id} className="review-cite restricted">
                <Lock size={11} /> {t('review.sources.restricted')}
              </span>
            ) : (
              <Link
                key={s.segment_id}
                className="review-cite"
                to={`/d/${s.document_id}#${s.at ?? s.segment_id}`}
                title={s.current ? undefined : t('review.claims.outdated')}
              >
                {s.document_title} · {s.label}
                {!s.current && <span className="review-cite-old"> ({t('review.claims.outdated')})</span>}
              </Link>
            ),
          )
        )}
      </span>
      {c.rejected_before && (
        <span className="review-turned-down">
          <Badge tone="warn">{t('review.claims.turnedDown')}</Badge>{' '}
          <Rich
            text={
              why
                ? t('review.claims.turnedDownWhy', { when: '<when></when>' })
                : t('review.claims.turnedDownAt', { when: '<when></when>' })
            }
            vars={{ why }}
            parts={{ when: () => <Time iso={c.rejected_before!.at} /> }}
          />
        </span>
      )}
    </li>
  );
}

/** The claims the proposal adds and removes, each with what it cites. `fresh`: it is a page of its own, not a change of one. */
function Claims({ claims, fresh }: { claims: Proposal['claims']; fresh: boolean }) {
  const t = useT();
  if (!claims) return null;
  const none = claims.added.length === 0 && claims.removed.length === 0;
  return (
    <section className="review-claims" aria-labelledby="review-claims">
      <SectionLabel id="review-claims">{t('review.claims')}</SectionLabel>
      {none ? (
        <p className="ai-quiet">{t(fresh ? 'review.claims.noneNew' : 'review.claims.none')}</p>
      ) : (
        <div className="review-claim-cols">
          {(['added', 'removed'] as const).map((side) =>
            claims[side].length > 0 ? (
              <div key={side} className={`review-claim-col ${side}`}>
                <h3>
                  <span className="review-claim-mark" aria-hidden>
                    {side === 'added' ? '+' : '−'}
                  </span>
                  {t(side === 'added' ? 'review.claims.added' : 'review.claims.removed')}{' '}
                  <span className="review-count">{fmtNum(claims[side].length)}</span>
                </h3>
                <ul>
                  {claims[side].map((c, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: claims are sentences without an id, and one can be made twice; the lists are fixed for the proposal on screen, and a claim holds no state
                    <ClaimItem key={i} c={c} />
                  ))}
                </ul>
              </div>
            ) : null,
          )}
        </div>
      )}
      {claims.more > 0 && <p className="ai-quiet">{t.n('review.claims.more', claims.more)}</p>}
    </section>
  );
}

function Sources({ p }: { p: Proposal }) {
  const t = useT();
  if (p.sources.length === 0) return <p className="ai-quiet">{t('review.sources.none')}</p>;
  return (
    <ul className="review-sources">
      {p.sources.map((s, i) =>
        s.restricted ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a source the reader may not see comes without its id or name (server: ai-view.ts sourcesFor), so only its place tells it apart; the list is fixed for the proposal on screen
          <li key={i} className="restricted">
            <Lock size={13} aria-hidden /> {t('review.sources.restricted')}
          </li>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: sources the reader may not see come without an id, so the list is known by place throughout; it is fixed for the proposal on screen
          <li key={i}>
            <Link to={`/d/${s.document_id}${s.version_id ? `?version=${s.version_id}` : ''}`}>{s.title}</Link>
            <span className="review-source-meta">
              {s.version_seq !== null && t('review.sources.version', { n: s.version_seq })}
              {s.issued && ` · ${t('review.sources.issued', { date: fmtDate(s.issued) })}`}
            </span>
            {!s.current && <Badge tone="warn">{t('review.sources.newer')}</Badge>}
          </li>
        ),
      )}
    </ul>
  );
}

function ChecksView({ p }: { p: Proposal }) {
  const t = useT();
  const c = p.checks;
  const lines: Array<[string, ReactNode, boolean?]> = [];
  if (c.doubted) lines.push(['doubted', t('review.checks.doubted'), true]);
  if (c.verified?.failed) lines.push(['failed', t('review.checks.failed'), true]);
  lines.push([
    'verified',
    c.verified && c.verified.checked > 0
      ? t.n('review.checks.verified', c.verified.checked, {
          cited: fmtNum(c.verified.cited),
          fixed: fmtNum(c.verified.fixed),
          dropped: fmtNum(c.verified.dropped),
        })
      : t('review.checks.notVerified'),
  ]);
  if (c.coverage !== null) lines.push(['coverage', t('review.checks.coverage', { pct: Math.round(c.coverage * 100) })]);
  if (c.evidence !== null) lines.push(['evidence', t.n('review.checks.evidence', c.evidence)]);
  if (c.dropped.uncited > 0) lines.push(['uncited', t.n('review.checks.droppedUncited', c.dropped.uncited)]);
  if (c.dropped.numbers > 0) lines.push(['numbers', t.n('review.checks.droppedNumbers', c.dropped.numbers)]);
  if (c.amended) lines.push(['amended', t('review.checks.amended')]);
  return (
    <>
      <ul className="review-checks">
        {lines.map(([k, text, warn]) => (
          <li key={k} className={warn ? 'warn' : undefined}>
            {warn ? <Alert size={14} aria-hidden /> : <Check size={14} aria-hidden />}
            <span>{text}</span>
          </li>
        ))}
      </ul>
      {c.notes.length > 0 && (
        <details className="review-notes">
          <summary>{t('review.checks.notes', { n: c.notes.length })}</summary>
          <ul>
            {c.notes.map((n, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a check's notes have no id and can read alike; they are fixed for the proposal on screen
              <li key={i}>
                <Badge tone={n.verdict === 'drop' ? 'del' : n.verdict === 'fix' ? 'warn' : ''}>
                  {t(
                    `review.checks.verdict.${n.verdict === 'drop' || n.verdict === 'fix' ? n.verdict : 'cite'}` as Key,
                  )}
                </Badge>{' '}
                <span>{n.line}</span>
                {n.why && <small>{n.why}</small>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** What other perspectives said: open notes first. Filled in once structured reviews run. */
function ReviewNotes({ review }: { review: ProposalReview | null }) {
  const t = useT();
  if (!review) return <p className="ai-quiet">{t('review.reviews.none')}</p>;
  const open = review.items.filter((i) => !i.resolved);
  const items = [...open, ...review.items.filter((i) => i.resolved)];
  const outcomeKey = `review.reviews.outcome.${review.outcome}` as Key;
  return (
    <div className="review-reviews">
      <p>
        <Badge
          tone={
            review.outcome === 'passed'
              ? 'ok'
              : review.outcome === 'changes_applied'
                ? 'accent'
                : review.outcome === 'ask_person' || review.outcome === 'held'
                  ? 'warn'
                  : ''
          }
        >
          {t(outcomeKey) === outcomeKey ? review.outcome : t(outcomeKey)}
        </Badge>{' '}
        {open.length > 0
          ? t.n('review.reviews.open', open.length)
          : review.items.length > 0
            ? t('review.reviews.allResolved')
            : null}
      </p>
      {review.reviewer && (
        <p className="ai-quiet">
          {t('review.reviews.perspective', { name: review.reviewer.profile, version: review.reviewer.version })}
        </p>
      )}
      {review.independence && (review.independence.same_model || review.independence.same_sources) && (
        <p className="review-warn">
          <Alert size={14} aria-hidden /> {t('review.reviews.notIndependent')}
        </p>
      )}
      {review.stopped && (
        <p className="review-warn">
          <Alert size={14} aria-hidden />{' '}
          {t('review.reviews.stopped', { why: t(`review.reviews.stopped.${review.stopped}` as Key) })}
        </p>
      )}
      <ul>
        {items.map((i) => (
          <li key={i.id} className={i.resolved ? 'resolved' : 'open'}>
            <Badge tone={i.resolved ? '' : 'warn'}>
              {t(i.resolved ? 'review.reviews.resolved' : 'review.reviews.open')}
            </Badge>{' '}
            <b>{i.claim}</b>
            {i.counter && (
              <small>
                {t('review.reviews.counter')}: {i.counter}
              </small>
            )}
            {i.missing_condition && (
              <small>
                {t('review.reviews.missing')}: {i.missing_condition}
              </small>
            )}
            {i.suggestion && (
              <small>
                {t('review.reviews.suggestion')}: {i.suggestion}
              </small>
            )}
            {i.why && <small>{i.why}</small>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Impact({ p }: { p: Proposal }) {
  const t = useT();
  const groups = [
    ['linked', p.impact.linked_from],
    ['sharing', p.impact.shares_evidence],
  ] as const;
  if (groups.every(([, g]) => g.total === 0)) return <p className="ai-quiet">{t('review.impact.none')}</p>;
  return (
    <>
      {groups.map(([k, g]) =>
        g.total > 0 ? (
          <div key={k} className="review-impact">
            <h3>
              {t(k === 'linked' ? 'review.impact.linked' : 'review.impact.sharing')}{' '}
              <span className="review-count">{fmtNum(g.total)}</span>
            </h3>
            <ul>
              {g.pages.map((x) => (
                <li key={x.id}>
                  <Link to={`/a/${x.id}`}>{x.short_title}</Link>
                </li>
              ))}
              {g.total > g.pages.length && (
                <li className="ai-quiet">{t.n('review.impact.more', g.total - g.pages.length)}</li>
              )}
            </ul>
          </div>
        ) : null,
      )}
    </>
  );
}

function RejectDialog({
  id,
  onClose,
  onDone,
}: {
  id: string;
  onClose: () => void;
  onDone: (text: string) => Promise<void>;
}) {
  const t = useT();
  const [code, setCode] = useState<RejectCode | null>(null);
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const needWords = !code || code === 'other';
  const submit = async () => {
    // The button waits for words where they are needed; Enter in a field is held to the same.
    if (busy || (needWords && !words.trim())) return;
    setBusy(true);
    setError('');
    try {
      await post(`/api/proposals/${id}/reject`, { code, reason: words.trim() });
      onClose();
      await onDone(t('review.done.rejected'));
    } catch (e) {
      setError(e instanceof ApiError && e.message ? e.message : t('review.failed'));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={t('review.rejectDialog')}
      onClose={onClose}
      onSubmit={() => void submit()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn adm-danger" disabled={busy || (needWords && !words.trim())}>
            {busy ? t('review.working') : t('review.rejectDialog.confirm')}
          </button>
        </>
      }
    >
      <p className="adm-card-lead">{t('review.rejectDialog.lead')}</p>
      <fieldset className="adm-fieldset">
        <legend>{t('review.rejectDialog.why')}</legend>
        <div className="adm-radios review-reasons" role="radiogroup">
          {REJECT_CODES.map((c) => (
            <label key={c} className={`adm-radio${code === c ? ' on' : ''}`}>
              <input
                type="radio"
                name="reject-code"
                value={c}
                checked={code === c}
                onChange={() => setCode(c)}
                {...(c === REJECT_CODES[0] ? { 'data-autofocus': true } : {})}
              />
              <span>
                <b>{rejectLabel(t, c)}</b>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="adm-field">
        <label htmlFor="reject-words">
          {t(needWords ? 'review.rejectDialog.words' : 'review.rejectDialog.wordsOptional')}
        </label>
        <textarea
          id="reject-words"
          className="review-textarea"
          rows={3}
          maxLength={500}
          value={words}
          placeholder={t('review.rejectDialog.placeholder')}
          onChange={(e) => setWords(e.target.value)}
          aria-required={needWords}
        />
      </div>
      <FormError text={error} />
    </Dialog>
  );
}

function HoldDialog({
  id,
  onClose,
  onDone,
}: {
  id: string;
  onClose: () => void;
  onDone: (text: string) => Promise<void>;
}) {
  const t = useT();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await post(`/api/proposals/${id}/hold`, { note: note.trim() });
      onClose();
      await onDone(t('review.done.held'));
    } catch (e) {
      setError(e instanceof ApiError && e.message ? e.message : t('review.failed'));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={t('review.holdDialog')}
      onClose={onClose}
      onSubmit={() => void submit()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? t('review.working') : t('review.holdDialog.confirm')}
          </button>
        </>
      }
    >
      <p className="adm-card-lead">{t('review.holdDialog.lead')}</p>
      <div className="adm-field">
        <label htmlFor="hold-note">{t('review.holdDialog.note')}</label>
        <textarea
          id="hold-note"
          className="review-textarea"
          rows={2}
          maxLength={500}
          value={note}
          placeholder={t('review.holdDialog.placeholder')}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      <FormError text={error} />
    </Dialog>
  );
}
