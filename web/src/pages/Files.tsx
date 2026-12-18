/**
 * Upload (/files): choosing where files go and who will read them, checking every file before a
 * byte is sent, sending them one by one, and following what the server does with each.
 *
 * Only people who may hand files in reach this page (administrators, unless an administrator
 * opened it to members). What is sent from here waits among the unsorted files, and the agents file it.
 */
import { type ChangeEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Pipeline } from '../api';
import { useSession } from '../app';
import { Check as CheckIcon, Files as FilesIcon, Globe, Lock, Upload, Users, X } from '../components/icons';
import { Badge, Empty, SkeletonRows, type Tone } from '../components/ui';
import { useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { useRead } from '../reads';
import { fmtBytes, fmtNum } from '../util';
import { every } from '../visible';
import {
  type Candidate,
  emptyBox,
  type Local,
  locals,
  type Preflight,
  sendable,
  useCheck,
  type Verdict,
} from './upload/check';
import { folderOf, fromDrop, fromList, PICK_CAP, type Picking } from './upload/pick';
import { type PipelineFile, ProcessingList, reasonOf, Steps } from './upload/processing';
import {
  active,
  cancel,
  clearDone,
  enqueue,
  finished,
  forget,
  retry,
  type Sending,
  useSending,
} from './upload/sending';
import '../sources.css';

interface Collection {
  id: string;
  name: string;
  description: string;
  audience: string;
  /** Everyone who can sign in reads it. */
  everyone?: boolean;
  level: number;
  documents: number;
}

interface Format {
  id: string;
  extensions: string[];
  reads: { text: boolean; tables: boolean; figures: boolean; pages?: 'pages' | 'slides' | 'sheets' };
  converter: string | null;
  container: 'archive' | 'attachments' | null;
  available: boolean;
}

interface Formats {
  extensions: string[];
  formats: Format[];
  limits?: { max_file_bytes: number; archive_files: number; max_unpacked_bytes: number; mail_attachments: number };
}

/** The families formats are named by on this page; a format the server adds later is named by its id. */
const FAMILY: Record<string, string> = {
  pdf: 'pdf',
  hwp: 'hwp',
  hwpx: 'hwp',
  hwp3: 'hwp',
  docx: 'word',
  doc: 'word',
  odt: 'word',
  rtf: 'word',
  pptx: 'slides',
  ppt: 'slides',
  odp: 'slides',
  xlsx: 'sheet',
  xls: 'sheet',
  ods: 'sheet',
  csv: 'table',
  tsv: 'table',
  html: 'web',
  mht: 'web',
  eml: 'mail',
  epub: 'epub',
  md: 'text',
  txt: 'text',
  image: 'image',
  tiff: 'image',
  zip: 'zip',
};
const familyName = (t: ReturnType<typeof useT>, id: string) =>
  FAMILY[id] ? t(`files.fmt.${FAMILY[id]}` as Key) : id.toUpperCase();
/** A format by its extensions; the old HWP that shares its extension with the current one is told apart. */
const formatName = (f: Format) => (f.id === 'hwp3' ? 'HWP 3.0' : f.extensions.map((e) => e.toUpperCase()).join(' · '));
/** Focus, once React has drawn what replaces the control that held it. */
const focusSoon = (pick: () => HTMLElement | null | undefined) => requestAnimationFrame(() => pick()?.focus());
/** A limit is a round number: "100 MB", not "100.0 MB". */
const roundBytes = (n: number) => fmtBytes(n).replace(/\.0(?=\s)/, '');
const extOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toUpperCase() : '');

export function FilesPage() {
  const t = useT();
  const { user } = useSession();
  const admin = !!user?.is_admin;
  const [params, setParams] = useSearchParams();
  const cols = useRead<{ collections: Collection[] }>('/api/collections');
  const formats = useRead<Formats>('/api/formats');
  const pipe = useRead<Pipeline>('/api/pipeline');
  const sending = useSending();
  const list = cols.data?.collections ?? [];
  const col = list.find((c) => c.id === params.get('collection')) ?? list[0];
  const colId = col?.id ?? '';
  // ZIPs and mails: the formats whose files are looked into before sending.
  const boxes = useMemo(
    () => new Set((formats.data?.formats ?? []).filter((f) => f.container).map((f) => f.id)),
    [formats.data],
  );
  const check = useCheck(colId, boxes);
  const [capped, setCapped] = useState(false);

  useEffect(() => {
    document.title = `${t('files.title')} · KiWi`;
  }, [t]);

  // Often while something is moving, now and then otherwise; never while the tab is hidden.
  const { reload } = pipe;
  const working = sending.some(active) || (pipe.data?.queue ?? []).some((q) => q.status !== 'failed');
  useEffect(() => every(working ? 2000 : 15000, () => void reload()), [working, reload]);
  // The moment a file is stored, its line in the processing list exists.
  const stored = sending.filter(finished).length;
  useEffect(() => {
    if (stored) void reload();
  }, [stored, reload]);

  const take = (p: Picking) => {
    setCapped(p.capped);
    check.add(p.picked);
  };
  const choose = (id: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.set('collection', id);
        return next;
      },
      { replace: true },
    );

  const local = locals(check.cands, colId);
  const toSend = check.cands.filter((c) => sendable(c, local.get(c.id) ?? null, colId));
  const send = () => {
    if (!col || !toSend.length) return;
    enqueue(
      toSend.map((c) => ({ file: c.file, path: c.path, hash: c.hash!, collection: { id: col.id, name: col.name } })),
    );
    check.removeMany(new Set(toSend.map((c) => c.id)));
    // The button pressed is gone or disabled now: focus follows the files to where their sending is shown.
    focusSoon(() => document.getElementById('up-sent-title'));
  };
  const byVersion = new Map((pipe.data?.files ?? []).map((f) => [f.id, f]));

  return (
    <div className="page wide up-page">
      <h1>{t('files.title')}</h1>
      <p className="sub">{t('files.sub')}</p>

      {!cols.data && !cols.error && <SkeletonRows rows={2} />}
      {cols.error && !cols.data && <Empty title={t('files.target.failed')} alert />}
      {cols.data && list.length === 0 && <Empty title={t('files.target.none')} />}
      {col && (
        <>
          <div className="up-intake">
            <Target list={list} col={col} onChoose={choose} />
            <Drop formats={formats.data} onPick={take} capped={capped} />
          </div>
          {check.cands.length > 0 && (
            <CheckSection
              check={check}
              local={local}
              colId={colId}
              toSend={toSend}
              onSend={send}
              onClear={() => {
                check.removeMany(new Set(check.cands.map((c) => c.id)));
                setCapped(false);
                focusSoon(() => document.getElementById('up-choose'));
              }}
            />
          )}
        </>
      )}
      {sending.length > 0 && <SentSection items={sending} byVersion={byVersion} />}
      <ProcessingList pipe={pipe.data} error={!!pipe.error} admin={admin} />
    </div>
  );
}

/** Where the files go, and who reads that collection: the first thing decided, the first thing said. */
function Target({ list, col, onChoose }: { list: Collection[]; col: Collection; onChoose: (id: string) => void }) {
  const t = useT();
  const ReadersIcon = col.level > 0 ? Lock : col.everyone ? Globe : Users;
  return (
    <section className="up-target" aria-labelledby="up-target-label">
      <label className="field up-target-field">
        <span id="up-target-label">{t('files.target')}</span>
        <select value={col.id} onChange={(e) => onChoose(e.target.value)} disabled={list.length < 2}>
          {list.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {t.n('files.target.sources', c.documents)}
            </option>
          ))}
        </select>
      </label>
      <p className="up-readers">
        <ReadersIcon size={14} />
        <span>
          {t('files.target.readers', { readers: col.everyone ? t('doc.fact.everyone') : col.audience })}
          {col.level > 0 && ` · ${t('files.target.level', { n: col.level })}`}
        </span>
      </p>
      {col.description && <p className="doc-note up-target-about">{col.description}</p>}
    </section>
  );
}

/**
 * Files, a folder, or files dropped anywhere on the page. A drop that misses the box is not
 * left to the browser, which would open the file in place of the page and stop any transfer.
 */
function Drop({
  formats,
  onPick,
  capped,
}: {
  formats: Formats | undefined;
  onPick: (p: Picking) => void;
  capped: boolean;
}) {
  const t = useT();
  const [over, setOver] = useState(false);
  const [dropError, setDropError] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  useEffect(() => {
    pick.current = onPick;
  }, [onPick]);
  // The field is emptied once its files are taken, so that choosing the same file again is noticed.
  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    setDropError(false);
    if (e.target.files) onPick(fromList(e.target.files));
    e.target.value = '';
  };

  useEffect(() => {
    let active = true;
    let depth = 0;
    let expiry = 0;
    const reset = () => {
      window.clearTimeout(expiry);
      depth = 0;
      setOver(false);
    };
    const carries = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => {
      if (!carries(e)) return;
      e.preventDefault();
      depth++;
      setOver(true);
    };
    const leave = () => {
      if (depth && --depth === 0) reset();
    };
    const overIt = (e: DragEvent) => {
      if (!carries(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
      // The OS may cancel a file drag without sending a final dragleave.
      setOver(true);
      window.clearTimeout(expiry);
      expiry = window.setTimeout(reset, 900);
    };
    const drop = (e: DragEvent) => {
      if (!carries(e)) return;
      e.preventDefault();
      reset();
      setDropError(false);
      void fromDrop(e.dataTransfer!).then(
        (p) => {
          if (active) pick.current(p);
        },
        () => {
          if (active) setDropError(true);
        },
      );
    };
    window.addEventListener('dragend', reset);
    window.addEventListener('blur', reset);
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', overIt);
    window.addEventListener('drop', drop);
    return () => {
      active = false;
      window.clearTimeout(expiry);
      window.removeEventListener('dragend', reset);
      window.removeEventListener('blur', reset);
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', overIt);
      window.removeEventListener('drop', drop);
    };
  }, []);

  const accept = formats ? formats.extensions.map((e) => `.${e}`).join(',') : undefined;
  const readable = formats?.formats.filter((f) => f.available) ?? [];
  const families = [...new Set(readable.map((f) => familyName(t, f.id)))];
  const off = formats?.formats.filter((f) => !f.available) ?? [];
  const limits = formats?.limits;

  return (
    <section className={`up-drop${over ? ' over' : ''}`} aria-labelledby="up-drop-title">
      <span className="up-drop-icon" aria-hidden="true">
        <Upload size={20} />
      </span>
      <p className="up-drop-title" id="up-drop-title">
        {over ? t('files.drop.release') : t('files.drop')}
      </p>
      {dropError && (
        <p className="form-error" role="alert">
          {t('files.drop.failed')}
        </p>
      )}
      {over && (
        <div className="up-drop-shade" aria-hidden>
          <Upload size={28} />
          {t('files.drop.release')}
        </div>
      )}
      <div className="up-drop-actions">
        <button type="button" id="up-choose" className="btn primary" onClick={() => files.current?.click()}>
          <FilesIcon size={14} /> {t('files.choose')}
        </button>
        <button type="button" className="btn" onClick={() => folder.current?.click()}>
          {t('files.chooseFolder')}
        </button>
      </div>
      <input ref={files} type="file" multiple hidden accept={accept} onChange={chosen} />
      <input
        ref={(el) => {
          folder.current = el;
          el?.setAttribute('webkitdirectory', '');
        }}
        type="file"
        multiple
        hidden
        onChange={chosen}
      />
      {formats && (
        <div className="up-formats">
          <p>{t('files.formats', { list: families.join(', ') })}</p>
          {off.length > 0 && (
            <p className="up-formats-off">{t('files.formats.off', { list: off.map(formatName).join(', ') })}</p>
          )}
          {limits && (
            <p>
              {t('files.limits', {
                size: roundBytes(limits.max_file_bytes),
                archive: fmtNum(limits.archive_files),
                unpacked: roundBytes(limits.max_unpacked_bytes),
              })}
            </p>
          )}
          <details className="up-format-list">
            <summary>{t('files.formats.all')}</summary>
            <dl>
              {formats.formats.map((f) => (
                <div key={f.id} className={f.available ? '' : 'off'}>
                  <dt>
                    {familyName(t, f.id)} <span className="meta">{formatName(f)}</span>
                  </dt>
                  <dd>{readsOf(t, f)}</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
      )}
      {capped && (
        <p className="up-capped" role="status">
          {t('files.capped', { n: fmtNum(PICK_CAP) })}
        </p>
      )}
    </section>
  );
}

function readsOf(t: ReturnType<typeof useT>, f: Format): string {
  if (f.container === 'archive') return t('files.formats.archive');
  const what = [
    f.reads.text && t('files.formats.text'),
    f.reads.tables && t('files.formats.tables'),
    f.reads.figures && t('files.formats.figures'),
  ]
    .filter(Boolean)
    .join(' · ');
  const parts = [what, f.reads.pages ? t(`files.formats.unit.${f.reads.pages}` as Key) : ''];
  if (f.container === 'attachments') parts.push(t('files.formats.attachments'));
  if (f.converter) parts.push(t(f.available ? 'files.formats.converter' : 'files.formats.noConverter'));
  return parts.filter(Boolean).join(', ');
}

type Check = ReturnType<typeof useCheck>;

/** The verdicts, before anything is sent: what will be sent, what will not and why, and what happens after. */
function CheckSection({
  check,
  local,
  colId,
  toSend,
  onSend,
  onClear,
}: {
  check: Check;
  local: Map<string, Local>;
  colId: string;
  toSend: Candidate[];
  onSend: () => void;
  onClear: () => void;
}) {
  const t = useT();
  const { cands, phase, answer } = check;
  const here = answer && answer.collection.id === colId ? answer : null;
  const decided = (c: Candidate) => c.unreadable || !!local.get(c.id) || (c.askedFor === colId && !!c.verdict);
  const ignored = cands.filter((c) => c.askedFor === colId && c.verdict?.reason === 'ignored');
  const waiting = cands.filter((c) => !decided(c));
  const sendIds = new Set(toSend.map((c) => c.id));
  const notSent = cands.filter((c) => decided(c) && !sendIds.has(c.id) && c.verdict?.reason !== 'ignored');
  const flat = cands.flatMap((c) =>
    c.askedFor === colId && c.verdict
      ? c.verdict.members?.length
        ? [c.verdict, ...c.verdict.members]
        : [c.verdict]
      : [],
  );
  const sum: Array<[Key, number]> = [
    [
      'files.check.sum.unsupported',
      cands.filter(
        (c) =>
          c.unreadable || (c.askedFor === colId && c.verdict && !c.verdict.supported && c.verdict.reason !== 'ignored'),
      ).length,
    ],
    [
      'files.check.sum.duplicate',
      cands.filter((c) => local.get(c.id)?.kind === 'sending' || (c.askedFor === colId && c.verdict?.duplicate)).length,
    ],
    [
      'files.check.sum.repeated',
      cands.filter(
        (c) => local.get(c.id)?.kind === 'repeated' || (c.askedFor === colId && c.verdict?.repeated_in_batch),
      ).length,
    ],
    ['files.check.sum.newVersion', flat.filter((v) => v.new_version_of).length],
    ['files.check.sum.vision', flat.filter((v) => v.supported && v.vision === 'pages').length],
  ];
  const bytes = toSend.reduce((a, c) => a + c.file.size, 0);
  const total = cands.reduce((a, c) => a + c.file.size, 0);
  const busy = phase.kind !== 'idle' && phase.kind !== 'failed';

  return (
    <section className="up-section up-check" aria-labelledby="up-check-title">
      <div className="up-head">
        <h2 id="up-check-title">{t('files.check.title')}</h2>
        <span className="up-head-meta">{t.n('files.check.files', cands.length, { size: fmtBytes(total) })}</span>
      </div>
      <PhaseLine phase={phase} onRetry={() => void check.retry()} />
      <dl className="up-sum">
        <div className="up-sum-lead">
          <dt>{t('files.check.sum.send')}</dt>
          <dd>{fmtNum(toSend.length)}</dd>
        </div>
        {sum
          .filter(([, n]) => n > 0)
          .map(([k, n]) => (
            <div key={k}>
              <dt>{t(k)}</dt>
              <dd>{fmtNum(n)}</dd>
            </div>
          ))}
      </dl>
      {ignored.length > 0 && <p className="doc-note">{t.n('files.check.ignored', ignored.length)}</p>}

      {waiting.length > 0 && (
        <Group title={t('files.check.pendingGroup')} n={waiting.length}>
          {waiting.map((c) => (
            <CandidateRow key={c.id} c={c} local={null} here={here} colId={colId} onRemove={check.remove} />
          ))}
        </Group>
      )}
      {toSend.length > 0 && (
        <Group title={t('files.check.toSend')} n={toSend.length}>
          {toSend.map((c) => (
            <CandidateRow key={c.id} c={c} local={null} here={here} colId={colId} onRemove={check.remove} />
          ))}
        </Group>
      )}
      {notSent.length > 0 && (
        <Group title={t('files.check.notSent')} n={notSent.length}>
          {notSent.map((c) => (
            <CandidateRow
              key={c.id}
              c={c}
              local={local.get(c.id) ?? null}
              here={here}
              colId={colId}
              onRemove={check.remove}
            />
          ))}
        </Group>
      )}

      {here && (
        <section className="up-policy" aria-labelledby="up-policy-title">
          <h3 id="up-policy-title">{t('files.check.policy')}</h3>
          <dl>
            <div>
              <dt>{t('files.check.policy.keep')}</dt>
              <dd>{here.texts.keep}</dd>
            </div>
            <div>
              <dt>{t('files.check.policy.write')}</dt>
              <dd>{here.texts.write}</dd>
            </div>
            <div>
              <dt>{t('files.check.policy.publish')}</dt>
              <dd>{here.texts.publish}</dd>
            </div>
          </dl>
        </section>
      )}

      <div className="up-sendbar">
        <span className="up-sendbar-what">
          {toSend.length
            ? t.n('files.check.files', toSend.length, { size: fmtBytes(bytes) })
            : busy
              ? t('files.check.pending')
              : t('files.check.whyNot')}
        </span>
        <button type="button" className="btn" onClick={onClear}>
          {t('files.check.clear')}
        </button>
        <button type="button" className="btn primary" onClick={onSend} disabled={!toSend.length || busy}>
          <Upload size={14} />{' '}
          {toSend.length
            ? t.n('files.check.send', toSend.length)
            : busy
              ? t('files.check.sendPlain')
              : t('files.check.sendNone')}
        </button>
      </div>
    </section>
  );
}

function PhaseLine({ phase, onRetry }: { phase: Check['phase']; onRetry: () => void }) {
  const t = useT();
  if (phase.kind === 'idle') return null;
  if (phase.kind === 'failed')
    return (
      <div className="banner up-phase" role="alert">
        <span>{t('files.check.failed', { error: phase.error })}</span>
        <button type="button" className="btn small" onClick={onRetry}>
          {t('files.check.retry')}
        </button>
      </div>
    );
  const text =
    phase.kind === 'hashing'
      ? t('files.check.hashing', { done: fmtNum(phase.done), total: fmtNum(phase.total) })
      : phase.kind === 'asking'
        ? t('files.check.asking')
        : t('files.check.looking', { name: phase.name });
  const share = phase.kind === 'hashing' && phase.bytes > 0 ? phase.read / phase.bytes : null;
  return (
    <div className="up-phase" role="status">
      {share === null ? (
        <span className="nav-working" aria-hidden="true" />
      ) : (
        <Meter share={share} label={t('files.check.hashingLabel')} />
      )}
      <span>{text}</span>
    </div>
  );
}

function Meter({ share, label }: { share: number; label: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(share * 100)));
  return (
    <span
      className="up-meter"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <i style={{ transform: `scaleX(${pct / 100})` }} />
    </span>
  );
}

function Group({ title, n, children }: { title: string; n: number; children: ReactNode }) {
  return (
    <div className="up-group">
      <h3>
        {title} <span className="up-n">{fmtNum(n)}</span>
      </h3>
      <ul className="up-items">{children}</ul>
    </div>
  );
}

interface Said {
  badges: Array<{ tone: Tone | ''; text: string }>;
  notes: string[];
}

/** One verdict in badges and sentences: what the server said, and what this page decided itself. */
function verdictWords(
  t: ReturnType<typeof useT>,
  v: Verdict | undefined,
  local: Local,
  visionAvailable: boolean,
): Said {
  const badges: Said['badges'] = [];
  const notes: string[] = [];
  if (local?.kind === 'repeated') {
    badges.push({ tone: '', text: t('files.verdict.repeated') });
    notes.push(t('files.check.repeatedHere', { name: local.of }));
    return { badges, notes };
  }
  if (local?.kind === 'sending') {
    badges.push({ tone: '', text: t('files.verdict.sent') });
    notes.push(t('files.check.sentBefore'));
    return { badges, notes };
  }
  if (!v) return { badges, notes };
  if (!v.supported) badges.push({ tone: 'del', text: t('files.verdict.unsupported') });
  if (v.duplicate) badges.push({ tone: '', text: t('files.verdict.duplicate') });
  if (v.repeated_in_batch) badges.push({ tone: '', text: t('files.verdict.repeated') });
  if (v.new_version_of) badges.push({ tone: 'accent', text: t('files.verdict.newVersion') });
  if (v.previously_removed) badges.push({ tone: 'warn', text: t('files.verdict.removed') });
  if (v.supported && v.vision === 'pages')
    badges.push({ tone: visionAvailable ? 'accent' : 'warn', text: t('files.verdict.vision') });
  if (v.supported && v.converter) badges.push({ tone: '', text: t('files.verdict.converter') });
  if (emptyBox(v)) {
    badges.push({ tone: '', text: t('files.verdict.nothingNew') });
    notes.push(t('files.check.nothingNew'));
  }
  if (v.why) notes.push(v.why);
  notes.push(...v.notes);
  return { badges, notes };
}

function CandidateRow({
  c,
  local,
  here,
  colId,
  onRemove,
}: {
  c: Candidate;
  local: Local;
  here: Omit<Preflight, 'items'> | null;
  colId: string;
  onRemove: (id: string) => void;
}) {
  const t = useT();
  const v = c.askedFor === colId ? c.verdict : undefined;
  const said = c.unreadable
    ? { badges: [{ tone: 'del' as const, text: t('files.verdict.unreadable') }], notes: [t('files.check.unreadable')] }
    : verdictWords(t, v, local, here?.vision_available ?? true);
  if (c.notLooked) said.notes.push(t(c.notLooked === 'large' ? 'files.check.lookLater' : 'files.check.lookFailed'));
  const folder = folderOf(c.path);
  const pending = !c.unreadable && !local && !v;
  const members = v?.members ?? [];
  const shownMembers = members.filter((m) => m.reason !== 'ignored');
  const readable = members.filter((m) => m.supported && !m.duplicate && !m.repeated_in_batch).length;
  // Focus goes on to the next file's button, or the one before, or the file chooser: never to the page itself.
  const leave = (button: HTMLButtonElement) => {
    const all = [...(button.closest('.up-check')?.querySelectorAll<HTMLButtonElement>('.up-x') ?? [])];
    const at = all.indexOf(button);
    const next = (all[at + 1] ?? all[at - 1])?.dataset.cand;
    onRemove(c.id);
    focusSoon(
      () =>
        (next && document.querySelector<HTMLElement>(`.up-x[data-cand="${CSS.escape(next)}"]`)) ||
        document.getElementById('up-choose'),
    );
  };
  const sourceLink = v?.duplicate?.source_id
    ? { to: `/d/${v.duplicate.source_id}`, text: t('files.check.seeSource') }
    : v?.new_version_of
      ? {
          to: `/d/${v.new_version_of.source_id}`,
          text: t('files.check.seeCandidate', { title: v.new_version_of.title }),
        }
      : null;
  return (
    <li className="up-item">
      <div className="up-item-main">
        <span className="up-item-name">{c.file.name}</span>
        <span className="meta">{[folder, fmtBytes(c.file.size), extOf(c.file.name)].filter(Boolean).join(' · ')}</span>
      </div>
      <div className="up-item-verdict">
        {pending ? (
          <span className="up-quiet">{t('files.check.pending')}</span>
        ) : (
          said.badges.map((b) => (
            <Badge key={b.text} tone={b.tone}>
              {b.text}
            </Badge>
          ))
        )}
      </div>
      <button
        type="button"
        className="up-x"
        data-cand={c.id}
        onClick={(e) => leave(e.currentTarget)}
        aria-label={t('files.check.remove', { name: c.path })}
        title={t('files.check.remove', { name: c.path })}
      >
        <X size={14} />
      </button>
      {(said.notes.length > 0 || sourceLink) && (
        <ul className="up-notes">
          {said.notes.map((n, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a file's notes are sentences, which can repeat; they are drawn whole for each verdict and hold no state
            <li key={i}>{n}</li>
          ))}
          {sourceLink && (
            <li>
              <Link to={sourceLink.to}>{sourceLink.text}</Link>
            </li>
          )}
        </ul>
      )}
      {shownMembers.length > 0 && (
        <details className="up-members">
          <summary>
            {t.n('files.check.members', members.length)} · {t('files.check.membersReadable', { n: fmtNum(readable) })}
          </summary>
          <ul>
            {shownMembers.map((m, i) => {
              const w = verdictWords(t, m, null, here?.vision_available ?? true);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: a ZIP or a mail can hold two members of one name; the list is drawn whole from the verdict, and a row holds no state
                <li key={`${m.path ?? m.name}:${i}`}>
                  <span className="up-member-name">{m.path ?? m.name}</span>
                  {m.size !== null && <span className="meta">{fmtBytes(m.size)}</span>}
                  {w.badges.map((b) => (
                    <Badge key={b.text} tone={b.tone}>
                      {b.text}
                    </Badge>
                  ))}
                  {w.notes.length > 0 && <span className="up-member-notes">{w.notes.join(' · ')}</span>}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </li>
  );
}

/**
 * Files sent from this page in this window: sending first (bytes on their way, then stored),
 * then what the server does with them, in two columns that never stand for each other.
 */
function SentSection({ items, byVersion }: { items: readonly Sending[]; byVersion: Map<string, PipelineFile> }) {
  const t = useT();
  const done = items.filter(finished).length;
  const going = items.some(active);
  return (
    <section className="up-section up-sent" aria-labelledby="up-sent-title">
      <div className="up-head">
        <h2 id="up-sent-title" tabIndex={-1}>
          {t('files.send.title')}
        </h2>
        <span className="up-head-meta">
          {t('files.send.summary', { done: fmtNum(done), total: fmtNum(items.length) })}
        </span>
        {items.some((i) => finished(i) || i.status === 'cancelled') && (
          <button type="button" className="btn small ghost" onClick={clearDone}>
            {t('files.send.dismiss')}
          </button>
        )}
      </div>
      {going && <p className="doc-note">{t('files.send.keepOpen')}</p>}
      <div className="up-sent-cols" aria-hidden="true">
        <span>{t('files.send.colFile')}</span>
        <span>{t('files.send.transfer')}</span>
        <span>{t('files.send.processing')}</span>
      </div>
      <ul className="up-sent-list">
        {items.map((s) => (
          <SentRow key={s.id} s={s} f={s.versionId ? byVersion.get(s.versionId) : undefined} byVersion={byVersion} />
        ))}
      </ul>
    </section>
  );
}

function SentRow({
  s,
  f,
  byVersion,
}: {
  s: Sending;
  f: PipelineFile | undefined;
  byVersion: Map<string, PipelineFile>;
}) {
  const t = useT();
  const name = s.file.name;
  const pct = s.file.size ? Math.round((s.loaded / s.file.size) * 100) : 100;
  const error = s.error ?? (s.errorKey ? t(s.errorKey, s.errorVars) : '');
  const members = s.members ?? [];
  let transfer: ReactNode;
  if (s.status === 'waiting') transfer = <span className="up-quiet">{t('files.send.waiting')}</span>;
  else if (s.status === 'sending')
    transfer = (
      <span className="up-progress">
        <Meter share={s.file.size ? s.loaded / s.file.size : 1} label={t('files.send.progressLabel', { name })} />
        <span className="up-pct">{pct}%</span>
      </span>
    );
  else if (s.status === 'sent')
    transfer = (
      <span className="up-done">
        <CheckIcon size={14} /> {t('files.send.done')}
      </span>
    );
  else if (s.status === 'duplicate') transfer = <span>{t('files.send.duplicate')}</span>;
  else if (s.status === 'cancelled') transfer = <span className="up-quiet">{t('files.send.cancelled')}</span>;
  else transfer = <span className="up-bad">{t('files.send.failed')}</span>;

  let processing: ReactNode;
  if (!finished(s)) processing = <span className="up-quiet">{t('files.send.notYet')}</span>;
  else if (members.length) {
    const taken = members.filter((m) => m.ok && m.version_id);
    processing = (
      <details className="up-members">
        <summary>{t.n('files.send.inside', members.length, { taken: fmtNum(taken.length) })}</summary>
        <ul>
          {members.map((m, i) => {
            const mf = m.version_id ? byVersion.get(m.version_id) : undefined;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a ZIP or a mail can send two members of one name; the list is drawn whole, and a row holds no state
              <li key={`${m.filename}:${i}`}>
                <span className="up-member-name">{m.filename}</span>
                {!m.ok ? (
                  <span className="up-member-notes">{m.error}</span>
                ) : m.duplicate ? (
                  <span className="up-quiet">{t('files.send.duplicate')}</span>
                ) : mf ? (
                  <Steps f={mf} />
                ) : (
                  <span className="up-quiet">{t('state.queued')}</span>
                )}
              </li>
            );
          })}
        </ul>
      </details>
    );
  } else if (f) processing = <Steps f={f} />;
  else processing = <span className="up-quiet">{t('state.queued')}</span>;
  const reason = f && finished(s) && !members.length ? reasonOf(t, f) : '';

  return (
    <li className="up-sent-row">
      <div className="up-sent-file">
        <span className="up-item-name">{f?.document_id ? <Link to={`/d/${f.document_id}`}>{name}</Link> : name}</span>
        <span className="meta">
          {[folderOf(s.path), fmtBytes(s.file.size), s.collection.name].filter(Boolean).join(' · ')}
        </span>
      </div>
      <div className="up-sent-cell">
        <span className="up-cell-label">{t('files.send.transfer')}</span>
        {transfer}
        {error && <span className="up-reason">{error}</span>}
      </div>
      <div className="up-sent-cell">
        <span className="up-cell-label">{t('files.send.processing')}</span>
        {processing}
        {reason && <span className="up-reason">{reason}</span>}
      </div>
      <div className="up-sent-actions">
        {active(s) && (
          <button
            type="button"
            className="btn small ghost"
            onClick={() => cancel(s.id)}
            aria-label={t('files.send.cancelLabel', { name })}
          >
            {t('files.send.cancel')}
          </button>
        )}
        {(s.status === 'failed' || s.status === 'cancelled') && (
          <>
            <button
              type="button"
              className="btn small"
              onClick={() => retry(s.id)}
              aria-label={t('files.send.retryLabel', { name })}
            >
              {t('files.send.retry')}
            </button>
            <button
              type="button"
              className="up-x"
              onClick={() => forget(s.id)}
              aria-label={t('files.send.forgetLabel', { name })}
              title={t('files.send.forgetLabel', { name })}
            >
              <X size={14} />
            </button>
          </>
        )}
      </div>
    </li>
  );
}
