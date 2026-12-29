/**
 * What the server does with a file after it has it: reading it, linking it to the versions of
 * the same source, planning the pages, writing them. Each file says which step it is at in
 * words (the bar beside it only repeats them), why it stopped when it did, and offers what can
 * be done about it: reading it again, or taking back an upload nothing has been made from.
 */
import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, del, type Pipeline, post } from '../../api';
import { Refresh, X } from '../../components/icons';
import { KiwiMotion } from '../../components/KiwiMotion';
import { Badge, Empty, SkeletonRows, Time } from '../../components/ui';
import { type Key, useT } from '../../i18n';
import { useModal } from '../../motion';
import { fmtBytes, fmtNum, taskLabel } from '../../util';
import { inFlight, lossName, STATE_TONE, stateName, troubled } from '../source/words';

export type PipelineFile = Pipeline['files'][number];

const STEPS = ['read', 'link', 'plan', 'write', 'done'] as const;
const PAGE = 25;

const message = (e: unknown, fallback: string) => (e instanceof ApiError && e.status ? e.message : fallback);

/** Still on its way through the steps. */
export const moving = (f: PipelineFile) => (f.stage >= 1 && f.stage < 5) || inFlight(f.state);
/** Stopped, or read only in part: someone should look. */
export const stuck = (f: PipelineFile) => f.stage < 0 || troubled(f.state);

/** Where a file is: the steps as a bar for the eye, and in words for everyone, with how the reading went when it went wrong. */
export function Steps({ f }: { f: PipelineFile }) {
  const t = useT();
  const stopped = f.stage < 0;
  const finished = f.stage >= 5;
  const at = stopped ? 0 : Math.max(0, Math.min(f.stage, 5) - 1);
  const step = t(`files.step.${STEPS[at]}` as Key);
  let text: string;
  if (stopped) text = t('files.steps.stopped');
  else if (finished)
    text = f.is_current && f.status !== 'alternate' ? t.n('files.steps.finished', f.articles) : t('files.step.done');
  else if (at === 0 && f.state) text = `${step} · ${stateName(t, f.state)}`;
  else if (at === 3 && f.dirty > 0) text = `${step} · ${t.n('files.pagesLeft', f.dirty)}`;
  else text = step;
  return (
    <span className="up-steps">
      <span className="up-bar" aria-hidden="true">
        {STEPS.map((s, i) => (
          <i key={s} className={finished || i < at ? 'done' : i === at ? (stopped ? 'stop' : 'now') : ''} />
        ))}
      </span>
      <span className="up-step-text">
        <StateBadge f={f} />
        <span>
          {!finished && !stopped && (
            <span className="sr-only">{t('files.steps.at', { n: at + 1, total: STEPS.length })} </span>
          )}
          {text}
        </span>
      </span>
    </span>
  );
}

/** The steps every file goes through, named once above the list. */
export function StepsLegend() {
  const t = useT();
  return (
    <ol className="up-legend" aria-label={t('files.steps')}>
      {STEPS.map((s) => (
        <li key={s}>{t(`files.step.${s}` as Key)}</li>
      ))}
    </ol>
  );
}

/** The state of the reading, when it is something a person should know: a part, a password, a format, a failure. */
function StateBadge({ f }: { f: Pick<PipelineFile, 'state'> }) {
  const t = useT();
  if (!f.state || !troubled(f.state)) return null;
  return <Badge tone={STATE_TONE[f.state]}>{stateName(t, f.state)}</Badge>;
}

/** Why the reading stopped or fell short, in words. */
export function reasonOf(t: ReturnType<typeof useT>, f: Pick<PipelineFile, 'state' | 'extraction' | 'error'>): string {
  if (!troubled(f.state) && !f.error) return '';
  const r = f.extraction?.reason;
  return r ? t('files.reason', { what: lossName(t, r) }) : (f.error ?? '');
}

type Show = 'all' | 'active' | 'problems';
const SHOWS: Show[] = ['all', 'active', 'problems'];

export function ProcessingList({ pipe, error, admin }: { pipe: Pipeline | undefined; error: boolean; admin: boolean }) {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const show: Show = SHOWS.find((s) => s === params.get('show')) ?? 'all';
  const setShow = (s: Show) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (s === 'all') next.delete('show');
        else next.set('show', s);
        return next;
      },
      { replace: true },
    );
  const files = pipe?.files ?? [];
  const counts = { all: files.length, active: files.filter(moving).length, problems: files.filter(stuck).length };
  const matching = show === 'active' ? files.filter(moving) : show === 'problems' ? files.filter(stuck) : files;
  // A page of rows at a time: the list holds up to two hundred files, most of them long done.
  const [count, setCount] = useState(PAGE);
  const shown = matching.slice(0, count);
  const queue = (pipe?.queue ?? []).filter((q) => q.status !== 'failed');
  const failedTasks = (pipe?.queue ?? []).filter((q) => q.status === 'failed').reduce((a, q) => a + q.n, 0);
  const perKind: Record<string, number> = {};
  for (const q of queue) perKind[q.kind] = (perKind[q.kind] ?? 0) + q.n;
  const byKind = Object.entries(perKind);

  return (
    <section className="up-section up-proc" aria-labelledby="up-proc-title">
      <div className="up-head">
        <h2 id="up-proc-title">{t('files.proc.title')}</h2>
        {pipe && files.length > 0 && (
          // biome-ignore lint/a11y/useSemanticElements: in Chromium a fieldset's contents do not fill its min-height, so the choices would sit 2px high in the track instead of centred
          <div className="segmented" role="group" aria-label={t('files.proc.filter')}>
            {SHOWS.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={show === s}
                onClick={() => {
                  setShow(s);
                  setCount(PAGE);
                }}
              >
                {t(`files.proc.filter.${s}` as Key)} <span className="up-n">{fmtNum(counts[s])}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="doc-note">{t('files.proc.hint')}</p>
      <StepsLegend />
      {pipe && (
        <p className="up-queue">
          {byKind.length ? (
            <>
              <KiwiMotion name="reading" />
              <span>{t('files.proc.work')}</span>
              {byKind.map(([k, n]) => (
                <span key={k} className="chip">
                  {taskLabel(t, k)} {fmtNum(n)}
                </span>
              ))}
            </>
          ) : (
            <span>{t('files.proc.idle')}</span>
          )}
          {failedTasks > 0 && (
            <span
              className="chip del"
              title={
                admin
                  ? pipe.failures.map((f) => `${taskLabel(t, f.kind)}: ${f.last_error ?? ''}`).join('\n')
                  : undefined
              }
            >
              {t.n('files.proc.failedTasks', failedTasks)}
            </span>
          )}
        </p>
      )}
      {!pipe && !error && <SkeletonRows rows={4} />}
      {!pipe && error && <Empty title={t('files.proc.failed')} alert />}
      {pipe && files.length === 0 && <Empty title={t('files.proc.empty')} />}
      {pipe && files.length > 0 && matching.length === 0 && <Empty title={t('files.proc.emptyFilter')} />}
      {shown.length > 0 && (
        <ul className="up-files">
          {shown.map((f) => (
            <ProcessingRow key={f.id} f={f} admin={admin} />
          ))}
        </ul>
      )}
      {matching.length > count && (
        <button type="button" className="btn up-more" onClick={() => setCount(count + PAGE)}>
          {t('files.proc.more', {
            n: fmtNum(Math.min(PAGE, matching.length - count)),
            left: fmtNum(matching.length - count),
          })}
        </button>
      )}
      {files.length >= 200 && matching.length <= count && (
        <p className="doc-note">{t('files.proc.recent', { n: fmtNum(files.length) })}</p>
      )}
    </section>
  );
}

function ProcessingRow({ f, admin }: { f: PipelineFile; admin: boolean }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  const [asking, setAsking] = useState(false);
  const allowed = admin || !!f.mine;
  const name = f.title ?? f.filename;
  const reason = reasonOf(t, f);
  // Reading again helps after a failure or a reading in part; a password stays a password.
  const canRetry = allowed && (f.stage < 0 || troubled(f.state)) && f.state !== 'encrypted';
  const canTakeBack = allowed && !f.document_id;
  const reread = async () => {
    setBusy(true);
    setSaid(null);
    try {
      await post(`/api/versions/${f.id}/reparse`);
      setSaid({ text: t('files.retry.queued') });
    } catch (e) {
      setSaid({ text: message(e, t('files.retry.failed')), failed: true });
    } finally {
      setBusy(false);
    }
  };
  const notes = [
    f.shown ? '' : t('drive.shown.mark'),
    f.status === 'alternate'
      ? t('files.note.alternate')
      : f.document_id && !f.is_current
        ? t('files.note.earlier')
        : '',
  ].filter(Boolean);
  return (
    <li className="up-file">
      <div className="up-file-main">
        <b className="up-file-name">
          {f.document_id ? (
            <Link to={`/d/${f.document_id}${f.is_current ? '' : `?version=${f.id}`}`}>{name}</Link>
          ) : (
            name
          )}
        </b>
        <span className="meta">
          {[name !== f.filename ? f.filename : '', fmtBytes(f.bytes), f.collection, ...notes]
            .filter(Boolean)
            .join(' · ')}
          {' · '}
          <Time iso={f.created_at} />
        </span>
        {reason && <span className="up-reason">{reason}</span>}
        {said && (
          <span className={`doc-said${said.failed ? ' failed' : ''}`} role={said.failed ? 'alert' : 'status'}>
            {said.text}
          </span>
        )}
      </div>
      <div className="up-file-state">
        <Steps f={f} />
      </div>
      {(canRetry || canTakeBack) && (
        <div className="up-file-actions">
          {canRetry && (
            <button
              type="button"
              className="btn small"
              onClick={() => void reread()}
              disabled={busy}
              aria-label={t('files.retryLabel', { name })}
            >
              <Refresh size={13} /> {t('files.retry')}
            </button>
          )}
          {canTakeBack && (
            <button
              type="button"
              className="btn small ghost"
              onClick={() => setAsking(true)}
              disabled={busy}
              aria-label={t('files.takeBackLabel', { name })}
            >
              <X size={13} /> {t('files.takeBack')}
            </button>
          )}
        </div>
      )}
      {asking && <TakeBack f={f} onClose={() => setAsking(false)} />}
    </li>
  );
}

function TakeBack({ f, onClose }: { f: PipelineFile; onClose: () => void }) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  useModal(dialog);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await del(`/api/versions/${f.id}`);
      onClose();
    } catch (e) {
      setError(message(e, t('files.takeBack.failed')));
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="confirm"
      aria-labelledby={`up-take-${f.id}`}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2 id={`up-take-${f.id}`}>{t('files.takeBack.title')}</h2>
      <p>
        <b>{f.filename}</b>
      </p>
      <p>{t(inFlight(f.state) ? 'files.takeBack.bodyWaiting' : 'files.takeBack.body')}</p>
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="btn"
          onClick={onClose}
          disabled={busy}
          // biome-ignore lint/a11y/noAutofocus: the dialog the person has just opened starts on its harmless choice
          autoFocus
        >
          {t('common.cancel')}
        </button>
        <button type="button" className="btn danger-solid" onClick={() => void go()} disabled={busy}>
          {t('files.takeBack.go')}
        </button>
      </div>
    </dialog>
  );
}
