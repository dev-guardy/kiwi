import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAgentLink } from '../agentLink';
import {
  ApiError,
  type Article,
  type ArticleSource,
  get,
  type HistoryProposal,
  post,
  type RejectCode,
  type Revision,
} from '../api';
import { useSession } from '../app';
import { copyText } from '../clipboard';
import { citationOrder, comparePages, compareTitles, differs } from '../compare-text';
import { ProposalBadge, rejectLabel } from '../components/ai';
import { type Cites, Comparison, DiffHeads, useOneColumn } from '../components/TextDiff';
import { Badge, Empty, SectionLabel, SkeletonRows, Time } from '../components/ui';
import { useBackdrop } from '../gestures';
import { Rich, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { Sliding, useModal as useModalDialog } from '../motion';
import { useRead } from '../reads';
import { fmtDateTime, fmtDelta, fmtNum } from '../util';
import { noteBesides, REVISION_KIND } from './revisions';
import '../review.css';
import '../editing.css';

/** The usual reasons for undoing the agents' work: those for turning a proposal down (server compile/proposals.ts REJECT_CODES). */
const REVERT_CODES: RejectCode[] = ['inaccurate', 'unsupported', 'out_of_scope', 'worse', 'premature', 'other'];

type By = 'all' | 'people' | 'ai';
const FILTERS: Array<[By, Key]> = [
  ['all', 'history.filter_all'],
  ['people', 'history.filter_people'],
  ['ai', 'history.filter_ai'],
];

/** "+123" or "−8": how much a revision added to or took from the text. */
function Delta({ r }: { r: Revision }) {
  const t = useT();
  const title = t('history.size_title', { chars: fmtNum(r.chars) });
  if (r.delta === null || r.delta === undefined)
    return (
      <span className="hist-size" title={title}>
        {fmtNum(r.chars)}
      </span>
    );
  const sign = r.delta > 0 ? 'plus' : r.delta < 0 ? 'minus' : '';
  return (
    <span className={`hist-size ${sign}`} title={title}>
      {fmtDelta(r.delta)}
    </span>
  );
}

/**
 * Every revision of a page, newest first: who saved it, when, how much it changed and
 * why, with the things one does to a revision beside it. People's edits and the writer's
 * are in one list, told apart by the author.
 */
export function HistoryPage() {
  const { id = '' } = useParams();
  const t = useT();
  const agentLink = useAgentLink();
  const { canEdit } = useSession();
  const [params, setParams] = useSearchParams();
  const by: By = params.get('by') === 'people' ? 'people' : params.get('by') === 'ai' ? 'ai' : 'all';
  const {
    data,
    error,
    reload: load,
  } = useRead<{ title: string; short_title?: string; revisions: Revision[]; proposals?: HistoryProposal[] }>(
    `/api/articles/${id}/history`,
  );
  const [viewing, setViewing] = useState<number | null>(null);
  const [reverting, setReverting] = useState<number | null>(null);

  // The name the page goes by in its source; never its stored title cut at a "/" (server views.ts shortTitle).
  const short = data ? (data.short_title ?? data.title) : '';
  useEffect(() => {
    if (short) document.title = `${short} · ${t('history.title')} · KiWi`;
  }, [short, t]);

  const shown = useMemo(
    () => (data?.revisions ?? []).filter((r) => by === 'all' || (by === 'people') === (r.author_type === 'user')),
    [data, by],
  );
  if (error && !data)
    return (
      <div className="page wide hist-page">
        {error.status === 404 || error.status === 403 ? (
          <Empty alert title={t('article.missing.title')}>
            {t('article.missing.body')}
          </Empty>
        ) : (
          <Empty
            alert
            title={t('error.request')}
            action={
              <button type="button" className="btn" onClick={() => void load()}>
                {t('common.retry')}
              </button>
            }
          />
        )}
      </div>
    );
  if (!data)
    return (
      <div className="page wide hist-page" role="progressbar" aria-busy="true" aria-label={t('common.loadingLabel')}>
        <div className="article-head">
          <div className="skeleton hist-wait-crumb" />
        </div>
        <div className="hist-head">
          <div className="skeleton hist-wait-title" />
        </div>
        <SkeletonRows rows={8} />
      </div>
    );
  // The revision before each one, in the whole history: what "compare" compares with.
  const before = new Map(data.revisions.map((r, i) => [r.seq, data.revisions[i + 1]?.seq]));

  return (
    <div className="page wide hist-page">
      <div className="article-head">
        <div className="crumb">
          <Link to={`/a/${id}`}>{short}</Link>
        </div>
      </div>
      <div className="hist-head">
        <h1>{t('history.title')}</h1>
        <span className="hist-count">{t.n('history.count', data.revisions.length)}</span>
        <Sliding className="hist-filter" role="group" aria-label={t('history.filter')}>
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={by === value}
              onClick={() => by !== value && setParams(value === 'all' ? {} : { by: value }, { replace: true })}
            >
              {t(label)}
            </button>
          ))}
        </Sliding>
      </div>

      {by !== 'people' && (data.proposals?.length ?? 0) > 0 && (
        <>
          <Proposals id={id} proposals={data.proposals!} />
          {/* With proposals above, the revisions are named too: two lists, each under its own label. */}
          <SectionLabel id={`hist-revisions-${id}`}>{t('history.revisions')}</SectionLabel>
        </>
      )}

      <ol
        className="hist"
        aria-labelledby={by !== 'people' && (data.proposals?.length ?? 0) > 0 ? `hist-revisions-${id}` : undefined}
      >
        {shown.map((r) => {
          const kind = REVISION_KIND[r.change_kind] ?? REVISION_KIND.update!;
          const prev = before.get(r.seq);
          const person = r.author_type === 'user';
          const note = noteBesides(r.note, t(kind[0]));
          // A person by name; an agent by its profile's name now (and the one it wrote under, on hover), opening its card;
          // before profiles, "AI".
          const who = person ? (r.author_name ?? t('people.editor')) : (r.agent?.name ?? t('edit.ai'));
          const agentId = !person ? r.agent?.id : null;
          return (
            <li key={r.seq} className={r.is_current ? 'current' : ''}>
              <span className="hist-rev">
                <Link to={r.is_current ? `/a/${id}` : `/a/${id}?seq=${r.seq}`}>r{r.seq}</Link>
              </span>
              <Time iso={r.created_at} mode="datetime" className="hist-time" />
              <span
                className="hist-author"
                title={r.agent?.then ? `${who} · ${t('history.agentThen', { name: r.agent.then })}` : who}
              >
                {agentId ? (
                  <Link className="agent-name" to={agentLink(agentId)}>
                    {who}
                  </Link>
                ) : (
                  who
                )}
                {!person && r.agent && <Badge className="hist-ai">{t('edit.ai')}</Badge>}
                {(r.approved_by_name || r.approved_at) && (
                  <span
                    className="hist-approved"
                    title={`${t(r.approved_partial ? 'history.approvedByPart' : 'history.approvedBy', { name: r.approved_by_name ?? t('people.editor') })}${r.approved_at ? ` · ${fmtDateTime(r.approved_at)}` : ''}`}
                  >
                    {t(r.approved_partial ? 'history.approvedByPart' : 'history.approvedBy', {
                      name: r.approved_by_name ?? t('people.editor'),
                    })}
                  </span>
                )}
                {r.settled && (
                  <span
                    className="hist-approved"
                    title={`${t('history.settled.title')} · ${fmtDateTime(r.settled.at)}`}
                  >
                    {r.settled.taken ? t('history.settledTaken', { n: r.settled.taken }) : t('history.settled')}
                  </span>
                )}
              </span>
              <Delta r={r} />
              <span className="hist-note">
                <Badge tone={kind[1]}>{t(kind[0])}</Badge>
                {r.is_current && <Badge>{t('history.current')}</Badge>}
                {note && (
                  <span className="text" title={note}>
                    {note}
                  </span>
                )}
                {r.undo && (
                  // The reason is in the note; this says what the agents keep from it.
                  <span className="hist-undo">
                    {r.undo.lifted
                      ? t('history.undo.lifted', {
                          seq: r.undo.lifted.seq ?? '?',
                          name: r.undo.lifted.by_name ?? t('people.editor'),
                        })
                      : t(r.undo.standing ? 'history.undo.standing' : 'history.undo.lapsed')}
                  </span>
                )}
              </span>
              <span className="hist-actions">
                <Link to={r.is_current ? `/a/${id}` : `/a/${id}?seq=${r.seq}`}>{t('history.view')}</Link>
                <button type="button" onClick={() => setViewing(r.seq)}>
                  {t('history.source')}
                </button>
                {prev !== undefined && (
                  <Link to={`/a/${id}/diff?from=${prev}&to=${r.seq}`}>{t('history.compare')}</Link>
                )}
                {canEdit && !r.is_current && (
                  <button type="button" onClick={() => setReverting(r.seq)}>
                    {t('history.revert')}
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      {shown.length === 0 && <Empty title={t('history.empty')} />}

      {viewing !== null && <SourceView id={id} seq={viewing} onClose={() => setViewing(null)} />}
      {reverting !== null && (
        <RevertDialog
          id={id}
          seq={reverting}
          // Undoing the agents' work asks why: they are told, and keep from making the same change again.
          undoesAgents={data.revisions.some((r) => r.seq > reverting && r.author_type !== 'user')}
          onClose={(done) => {
            setReverting(null);
            if (done) void load();
          }}
        />
      )}
    </div>
  );
}

/**
 * What the agents proposed for the page and nobody has published: the one waiting for review, and
 * those people turned down with their reasons. Above the revisions, since they are not (yet) any.
 */
function Proposals({ id, proposals }: { id: string; proposals: HistoryProposal[] }) {
  const t = useT();
  return (
    <section className="hist-proposals" aria-labelledby={`hist-proposals-${id}`}>
      <SectionLabel id={`hist-proposals-${id}`}>{t('history.proposals')}</SectionLabel>
      <ul>
        {proposals.map((p) => {
          const why = [p.decision_code ? rejectLabel(t, p.decision_code) : '', p.decision_note]
            .filter(Boolean)
            .join(' — ');
          return (
            <li key={p.id}>
              <ProposalBadge status={p.status} stale={p.stale} held={!!p.hold} />
              <Time iso={p.created_at} mode="datetime" className="hist-time" />
              <span className="hist-prop-main">
                <span className="hist-prop-by">
                  {p.author_name ?? t('edit.ai')} {p.author_name && <Badge className="hist-ai">{t('edit.ai')}</Badge>}
                  {p.base_seq !== null && (
                    <span className="hist-prop-base">{t('review.against', { seq: p.base_seq })}</span>
                  )}
                </span>
                {p.note && <span className="hist-prop-note">{p.note}</span>}
                {p.status === 'rejected' && (
                  <span className="hist-prop-why">
                    <Rich
                      text={t('history.proposal.decided', { when: '<when></when>' })}
                      vars={{ name: p.decided_by_name ?? t('people.editor') }}
                      parts={{ when: () => <Time iso={p.decided_at} /> }}
                    />
                    {why && <q>{why}</q>}
                  </span>
                )}
                {p.hold?.note && <span className="hist-prop-why">{p.hold.note}</span>}
              </span>
              <span className="hist-actions">
                <Link to={`/review/${p.id}`}>
                  {t(p.status === 'pending' ? 'history.proposal.review' : 'history.proposal.view')}
                </Link>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A dialog that is open for as long as it is mounted. Escape and a click on the dimmed page close it. */
function useModal(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useModalDialog(ref);
  return {
    ref,
    onCancel: (e: { preventDefault: () => void }) => {
      e.preventDefault();
      onClose();
    },
    ...useBackdrop(onClose),
  };
}

/** The text of a revision as its editor would see it, with who wrote each line a person wrote. */
function SourceView({ id, seq, onClose }: { id: string; seq: number; onClose: () => void }) {
  const t = useT();
  const modal = useModal(onClose);
  const [src, setSrc] = useState<ArticleSource | null>(null);
  const [copied, setCopied] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once for each revision; onClose is a new function on every render of the owner, and listing it would ask again each time
  useEffect(() => {
    get<ArticleSource>(`/api/articles/${id}/source?seq=${seq}`)
      .then(setSrc)
      .catch(() => onClose());
  }, [id, seq]);
  const text = src ? `${src.summary}\n\n${src.body}` : '';
  // The lead and a blank line come before the body in what is shown.
  const who = useMemo(() => new Map((src?.human ?? []).map((h) => [h.line + 2, h])), [src]);
  const blame = who.size > 0;
  return (
    <dialog {...modal} className="confirm source-view" aria-label={t('history.source_title', { seq })}>
      <div className="source-head">
        <h2>{t('history.source_title', { seq })}</h2>
        <button
          type="button"
          className="btn small"
          disabled={!src}
          onClick={() => {
            void copyText(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            });
          }}
        >
          {copied ? t('history.copied') : t('history.copy')}
        </button>
        <button
          type="button"
          className="btn small"
          onClick={onClose}
          // biome-ignore lint/a11y/noAutofocus: the dialog the person has just opened starts on its Close button
          autoFocus
        >
          {t('history.close')}
        </button>
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the text scrolls inside the dialog; focusable so that it can be scrolled from the keyboard */}
      <div className={`source-text${blame ? ' blame' : ''}`} tabIndex={0}>
        {src ? (
          text.split('\n').map((line, i) => {
            const h = who.get(i);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a line is known by its number, which is shown beside it
              <div key={i} className={h ? 'mine' : ''}>
                {blame && <span className="by">{h ? `${h.by ?? t('people.editor')} r${h.seq}` : ''}</span>}
                <span className="no">{i + 1}</span>
                <span className="tx">{line || ' '}</span>
              </div>
            );
          })
        ) : (
          <div className="skeleton source-wait" />
        )}
      </div>
    </dialog>
  );
}

function RevertDialog({
  id,
  seq,
  undoesAgents,
  onClose,
}: {
  id: string;
  seq: number;
  undoesAgents: boolean;
  onClose: (done: boolean) => void;
}) {
  const t = useT();
  const modal = useModal(() => onClose(false));
  const [code, setCode] = useState<RejectCode | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Words are needed with "another reason", and when the agents' work is undone and nothing was picked.
  const needsWords = code === 'other' || (undoesAgents && !code);
  const revert = async () => {
    if (needsWords && !reason.trim()) return setError(t('history.revert_needed'));
    setBusy(true);
    setError('');
    try {
      await post(`/api/articles/${id}/revert`, { seq, reason: reason.trim(), ...(code ? { code } : {}) });
      onClose(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <dialog {...modal} className="confirm" aria-labelledby={`revert-${seq}`}>
      <h2 id={`revert-${seq}`}>{t('history.revert_title', { seq })}</h2>
      <p>{t('history.revert_body', { seq })}</p>
      <fieldset className="revert-reasons">
        <legend>{t('history.revert_why')}</legend>
        {REVERT_CODES.map((c) => (
          <label key={c}>
            <input
              type="radio"
              name={`revert-why-${seq}`}
              checked={code === c}
              onChange={() => {
                setCode(c);
                setError('');
              }}
            />
            {rejectLabel(t, c)}
          </label>
        ))}
      </fieldset>
      <label className="field">
        <span>{t(needsWords ? 'history.revert_note' : 'history.revert_note_optional')}</span>
        <input
          type="text"
          value={reason}
          maxLength={160}
          aria-invalid={!!error || undefined}
          onChange={(e) => {
            setReason(e.target.value);
            setError('');
          }}
          onKeyDown={(e) => e.key === 'Enter' && !busy && void revert()}
        />
      </label>
      {undoesAgents && <p className="revert-memo">{t('history.revert_memo')}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          className="btn"
          onClick={() => onClose(false)}
          disabled={busy}
          // biome-ignore lint/a11y/noAutofocus: the dialog the person has just opened starts on its harmless choice
          autoFocus
        >
          {t('edit.cancel')}
        </button>
        <button type="button" className="btn primary" onClick={() => void revert()} disabled={busy}>
          {t('history.revert_confirm')}
        </button>
      </div>
    </dialog>
  );
}

/** A revision's text as it is stored: its lead, a blank line, its body. */
const stored = (a: Article) => `${a.summary}\n\n${a.body}`;

/** One column's head: which revision, who saved it and when, what it says it changed, and the way on. */
function RevisionHead({ id, a, entry, nav }: { id: string; a: Article; entry?: Revision; nav: ReactNode }) {
  const t = useT();
  const r = a.revision;
  const agentLink = useAgentLink();
  const who = r.author_type === 'user' ? (r.author_name ?? t('people.editor')) : (entry?.agent?.name ?? t('edit.ai'));
  const agentId = r.author_type !== 'user' ? entry?.agent?.id : null;
  const kind = REVISION_KIND[r.change_kind] ?? REVISION_KIND.update!;
  const note = noteBesides(r.note, t(kind[0]));
  return (
    <>
      <div className="td-head-line">
        <Link
          className="td-rev"
          to={r.is_current ? `/a/${id}` : `/a/${id}?seq=${r.seq}`}
          title={t('history.diff.view', { seq: r.seq })}
        >
          r{r.seq}
        </Link>
        <span className="td-who">
          {agentId ? (
            <Link className="agent-name" to={agentLink(agentId)}>
              {who}
            </Link>
          ) : (
            who
          )}
          {r.author_type !== 'user' && entry?.agent && <Badge className="hist-ai">{t('edit.ai')}</Badge>}
        </span>
        <Time iso={r.created_at} mode="datetime" />
        {r.is_current && <Badge>{t('history.current')}</Badge>}
      </div>
      <p className="td-note" title={note || undefined}>
        <Badge tone={kind[1]}>{t(kind[0])}</Badge> {note}
      </p>
      {nav}
    </>
  );
}

/**
 * Two revisions of a page compared (compare-text.ts): section by section, then sentence by
 * sentence, with only the words that changed painted. The page's name is the title; the two
 * revisions head the columns, each a way to that revision, with the changes before and after.
 */
export function RevisionDiffPage() {
  const t = useT();
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const from = params.get('from');
  const to = params.get('to');
  const navigate = useNavigate();
  const one = useOneColumn();
  /** Asked with no revisions named and the page has only its first: nothing to compare yet. */
  const [single, setSingle] = useState(false);
  const [lost, setLost] = useState(false);
  useEffect(() => {
    setSingle(false);
    setLost(false);
    if (from && to) return;
    // An address without the two revisions (typed, or kept from elsewhere) compares the page's last change.
    void get<Article>(`/api/articles/${id}`)
      .then((a) => {
        const last = a.content_revision ?? null;
        if (last?.prev_seq) navigate(`/a/${id}/diff?from=${last.prev_seq}&to=${last.seq}`, { replace: true });
        else setSingle(true);
      })
      .catch(() => setLost(true));
  }, [id, from, to, navigate]);
  const older = useRead<Article>(from && to ? `/api/articles/${id}?seq=${from}` : null);
  const newer = useRead<Article>(from && to ? `/api/articles/${id}?seq=${to}` : null);
  // The whole history (the History page has usually just asked for it): the changes before and after, the agents' names.
  const { data: history } = useRead<{ revisions: Revision[] }>(`/api/articles/${id}/history`);
  const pair = useMemo(
    () => (older.data && newer.data ? ([older.data, newer.data] as const) : null),
    [older.data, newer.data],
  );
  const short = pair?.[1].short_title;
  useEffect(() => {
    if (short) document.title = `${short} · ${t('history.diff.title')} · KiWi`;
  }, [short, t]);
  const cites = useMemo((): Cites | null => {
    if (!pair) return null;
    const segments = new Map([...pair[0].segments, ...pair[1].segments].map((s) => [s.id, s]));
    // One number per passage for both revisions, in the order the newer one cites them, then the ones only the older cites.
    const number = new Map(citationOrder(stored(pair[1]), stored(pair[0])).map((sid, i) => [sid, i + 1]));
    return { number: (sid) => number.get(sid), segment: (sid) => segments.get(sid) };
  }, [pair]);
  const sections = useMemo(() => {
    if (!pair || !cites) return null;
    // A passage in a newer version of its source is the same passage: a citation moved to it is renewed, not lost.
    const passage = (sid: string) => {
      const s = cites.segment(sid);
      return s ? `${s.document_id}|${s.label}` : undefined;
    };
    const title = compareTitles(pair[0].title, pair[1].title);
    return [...(title ? [title] : []), ...comparePages(stored(pair[0]), stored(pair[1]), passage)];
  }, [pair, cites]);

  if (lost || ((older.error || newer.error) && !pair))
    return (
      <div className="page page-narrow">
        <Empty alert page title={t('article.missing.title')}>
          {t('article.missing.body')}
        </Empty>
      </div>
    );
  if (single)
    return (
      <div className="page page-narrow">
        <Empty
          page
          title={t('history.compare.single')}
          action={
            <Link className="btn" to={`/a/${id}/history`}>
              {t('history.title')}
            </Link>
          }
        />
      </div>
    );
  if (!pair || !sections || !cites)
    return (
      <div className="page wide td-page" role="progressbar" aria-busy="true" aria-label={t('common.loadingLabel')}>
        <div className="skeleton cmp-wait-title" />
        <div className="skeleton td-wait-sub" />
        <div className="skeleton td-wait" />
      </div>
    );
  // The revisions next to these two in the history this reader may see, newest first.
  const seqs = (history?.revisions ?? []).map((r) => r.seq);
  const at = (seq: number) => seqs.indexOf(seq);
  const before = at(pair[0].revision.seq) >= 0 ? seqs[at(pair[0].revision.seq) + 1] : undefined;
  const after = at(pair[1].revision.seq) > 0 ? seqs[at(pair[1].revision.seq) - 1] : undefined;
  const entry = (seq: number) => history?.revisions.find((r) => r.seq === seq);
  return (
    <div className="page wide td-page">
      <h1>{pair[1].short_title}</h1>
      <p className="td-sub">
        <span>
          {t('history.diff.title')} · r{pair[0].revision.seq} → r{pair[1].revision.seq}
        </span>
        <Link className="td-all" to={`/a/${id}/history`}>
          {t('history.diff.all')}
        </Link>
      </p>
      <DiffHeads
        one={one}
        old={
          <RevisionHead
            id={id}
            a={pair[0]}
            entry={entry(pair[0].revision.seq)}
            nav={
              before !== undefined && (
                <Link className="td-nav" to={`/a/${id}/diff?from=${before}&to=${pair[0].revision.seq}`}>
                  {t('history.diff.older')}
                </Link>
              )
            }
          />
        }
        new={
          <RevisionHead
            id={id}
            a={pair[1]}
            entry={entry(pair[1].revision.seq)}
            nav={
              after !== undefined && (
                <Link className="td-nav" to={`/a/${id}/diff?from=${pair[1].revision.seq}&to=${after}`}>
                  {t('history.diff.newer')}
                </Link>
              )
            }
          />
        }
      />
      {differs(sections) ? (
        <Comparison
          key={`${pair[0].revision.id} ${pair[1].revision.id}`}
          sections={sections}
          cites={cites}
          fold="paragraphs"
          one={one}
          count="paragraphs"
        />
      ) : (
        <Empty title={t('history.diff_same')} />
      )}
    </div>
  );
}
