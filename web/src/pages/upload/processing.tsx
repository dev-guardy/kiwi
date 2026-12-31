/**
 * What was uploaded, newest first: the files still on their way to the server at the top (going.tsx), then those it
 * has, each with the one thing that is being done with it now, or what came of it: reading it, choosing the pages to
 * write, writing them, how many there are. One that stopped says why and offers what can be done about it: reading it
 * again, or taking back an upload nothing has been made from.
 */
import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, del, type Pipeline, post } from '../../api';
import { Empty, SkeletonRows, Time } from '../../components/ui';
import { type Key, useT } from '../../i18n';
import { useModal } from '../../motion';
import { fmtBytes, fmtNum } from '../../util';
import { FileGlyph } from '../drive/glyphs';
import { inFlight, lossName, stateName, troubled } from '../source/words';
import { GoingRow, stillTold } from './going';
import { active, clearDone, finished, type Sending } from './sending';

export type PipelineFile = Pipeline['files'][number];

const PAGE = 25;
/** The server lists this many of the latest files (GET /api/pipeline). */
const LISTED = 200;

const message = (e: unknown, fallback: string) => (e instanceof ApiError && e.status ? e.message : fallback);

/** Something is still being done with it. */
const moving = (f: PipelineFile) => (f.stage >= 1 && f.stage < 5) || inFlight(f.state);
/** Stopped, or read only in part: someone should look. */
const stuck = (f: PipelineFile) => f.stage < 0 || troubled(f.state);

/** What is being done with a file now, or what came of it. */
function now(t: ReturnType<typeof useT>, f: PipelineFile): string {
  if (f.stage < 0) return stateName(t, f.state && troubled(f.state) ? f.state : 'failed');
  if (f.stage <= 1)
    return t(
      f.state === 'extracting'
        ? 'files.at.read'
        : f.state === 'ocr_in_progress'
          ? 'files.at.pictures'
          : 'files.at.queued',
    );
  if (f.stage < 4) return t('files.at.plan');
  if (f.stage === 4) return f.dirty > 0 ? t.n('files.at.writing', f.dirty) : t('files.at.write');
  if (f.status === 'alternate' || !f.is_current) return t('files.at.kept');
  return f.articles > 0 ? t.n('files.at.pages', f.articles) : t('files.at.noPages');
}

/** Which of the row's few looks it takes: at work, waiting, done, read in part, stopped. */
function look(f: PipelineFile): string {
  if (f.stage < 0) return 'failed';
  if (troubled(f.state)) return 'partly';
  if (!moving(f)) return 'ready';
  return f.stage <= 1 && f.state === 'queued' ? 'waiting' : 'reading';
}

/** Why the reading stopped or fell short, in words. */
function reasonOf(t: ReturnType<typeof useT>, f: Pick<PipelineFile, 'state' | 'extraction' | 'error'>): string {
  if (!troubled(f.state) && !f.error) return '';
  const r = f.extraction?.reason;
  return r ? lossName(t, r) : (f.error ?? '');
}

type Show = 'all' | 'active' | 'problems';
const SHOWS: Show[] = ['all', 'active', 'problems'];

export function UploadList({
  pipe,
  error,
  admin,
  sending,
}: {
  pipe: Pipeline | undefined;
  error: boolean;
  admin: boolean;
  sending: readonly Sending[];
}) {
  const t = useT();
  const [params, setParams] = useSearchParams();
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
  const stored = new Map(files.map((f) => [f.id, f]));
  const going = sending.filter((s) => stillTold(s, stored));
  const goes: Record<Show, (s: Sending) => boolean> = {
    all: () => true,
    active,
    problems: (s) => s.status === 'failed',
  };
  const fits: Record<Show, (f: PipelineFile) => boolean> = { all: () => true, active: moving, problems: stuck };
  const count = (s: Show) => going.filter(goes[s]).length + files.filter(fits[s]).length;
  const counts: Record<Show, number> = { all: count('all'), active: count('active'), problems: count('problems') };
  const asked = SHOWS.find((s) => s === params.get('show')) ?? 'all';
  // A view whose files have all moved on gives way to the whole list.
  const show = counts[asked] ? asked : 'all';
  // A page of rows at a time: the list holds up to two hundred files, most of them long done.
  const [upTo, setUpTo] = useState(PAGE);
  const above = going.filter(goes[show]);
  const matching = files.filter(fits[show]);
  const shown = matching.slice(0, upTo);
  const onTheirWay = sending.filter(active).length;
  const done = going.filter((s) => finished(s) || s.status === 'cancelled').length;
  const toTitle = () => requestAnimationFrame(() => document.getElementById('up-list-title')?.focus());

  return (
    <section className="tile up-list" aria-labelledby="up-list-title">
      <div className="tile-bar">
        <h2 id="up-list-title" tabIndex={-1}>
          {t('files.list')} {counts.all > 0 && <span className="count">{fmtNum(counts.all)}</span>}
        </h2>
        <div className="up-list-tools">
          {done > 1 && (
            <button
              type="button"
              className="btn small ghost"
              onClick={() => {
                clearDone();
                toTitle();
              }}
            >
              {t('files.send.dismiss')}
            </button>
          )}
          {counts.active + counts.problems > 0 && (
            // biome-ignore lint/a11y/useSemanticElements: in Chromium a fieldset's contents do not fill its min-height, so the choices would sit 2px high in the track instead of centred
            <div className="segmented" role="group" aria-label={t('files.proc.filter')}>
              {SHOWS.filter((s) => s === 'all' || counts[s] > 0).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={show === s}
                  onClick={() => {
                    setShow(s);
                    setUpTo(PAGE);
                  }}
                >
                  {t(`files.proc.filter.${s}` as Key)} <span className="seg-count">{fmtNum(counts[s])}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {onTheirWay > 0 && (
        <p className="up-line" role="status">
          {t.n('files.send.going', onTheirWay)}
        </p>
      )}
      {!pipe && !error && <SkeletonRows rows={4} />}
      {!pipe && error && <Empty title={t('files.proc.failed')} alert />}
      {pipe && counts.all === 0 && <p className="tile-empty">{t('files.proc.empty')}</p>}
      {above.length + shown.length > 0 && (
        <ul className="tile-rows">
          {above.map((s) => (
            <GoingRow key={s.id} s={s} f={s.versionId ? stored.get(s.versionId) : undefined} onGone={toTitle} />
          ))}
          {shown.map((f) => (
            <StoredRow key={f.id} f={f} admin={admin} />
          ))}
        </ul>
      )}
      {matching.length > upTo && (
        <button type="button" className="tile-all" onClick={() => setUpTo(upTo + PAGE)}>
          {t('files.proc.more', {
            n: fmtNum(Math.min(PAGE, matching.length - upTo)),
            left: fmtNum(matching.length - upTo),
          })}
        </button>
      )}
      {files.length >= LISTED && matching.length <= upTo && (
        <p className="up-line">{t('files.proc.recent', { n: fmtNum(files.length) })}</p>
      )}
    </section>
  );
}

function StoredRow({ f, admin }: { f: PipelineFile; admin: boolean }) {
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
  const facts = [
    // The file's own name, where the title read out of it says something else.
    name === f.filename ? '' : f.filename,
    fmtBytes(f.bytes),
    f.collection,
    f.shown ? '' : t('drive.shown.mark'),
    f.status === 'alternate'
      ? t('files.note.alternate')
      : f.document_id && !f.is_current
        ? t('files.note.earlier')
        : '',
  ].filter(Boolean);
  const partly = f.stage >= 0 && !!f.state && troubled(f.state);
  return (
    <li className="file-row" data-state={look(f)}>
      <FileGlyph format={f.format} size={30} />
      <div className="file-row-main">
        <h3>
          {f.document_id ? (
            <Link to={`/d/${f.document_id}${f.is_current ? '' : `?version=${f.id}`}`}>{name}</Link>
          ) : (
            name
          )}
        </h3>
        <p className="file-row-facts">
          {facts.map((fact, i) => (
            <span key={fact} className={i === 0 && name !== f.filename ? 'file-row-name' : undefined}>
              {fact}
            </span>
          ))}
          <Time iso={f.created_at} />
        </p>
        {reason && <p className="file-row-why">{reason}</p>}
        {said && (
          <p className={`file-row-why${said.failed ? ' failed' : ''}`} role={said.failed ? 'alert' : 'status'}>
            {said.text}
          </p>
        )}
      </div>
      <div className="file-row-side">
        {partly && <span className="file-row-state">{stateName(t, f.state!)}</span>}
        <span className={partly ? 'file-row-then' : 'file-row-state'}>{now(t, f)}</span>
        {canRetry && (
          <button
            type="button"
            className="btn small"
            onClick={() => void reread()}
            disabled={busy}
            aria-label={t('files.retryLabel', { name })}
          >
            {t('files.retry')}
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
            {t('files.takeBack')}
          </button>
        )}
      </div>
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
