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
import { X } from '../components/icons';
import { Badge, Empty, SkeletonRows, type Tone } from '../components/ui';
import { type Key, useT } from '../i18n';
import { useRead } from '../reads';
import { fmtBytes, fmtNum } from '../util';
import { every } from '../visible';
import { FileGlyph } from './drive/glyphs';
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
import { useFileDrop } from './upload/drop';
import { type Format, type Formats, familyName, formatsLine, roundBytes } from './upload/formats';
import { extOf, Meter } from './upload/going';
import { folderOf, fromList, PICK_CAP, type Picking } from './upload/pick';
import { UploadList } from './upload/processing';
import { active, enqueue, finished, useSending } from './upload/sending';
import { ShownChoice, useShown } from './upload/shown';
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

/** A format by its extensions; the old HWP that shares its extension with the current one is told apart. */
const formatName = (f: Format) => (f.id === 'hwp3' ? 'HWP 3.0' : f.extensions.map((e) => e.toUpperCase()).join(' · '));
/** From this many files on, what was found about them is also said in a line over the list. */
const SUMMED = 5;
/** Focus, once React has drawn what replaces the control that held it. */
const focusSoon = (pick: () => HTMLElement | null | undefined) => requestAnimationFrame(() => pick()?.focus());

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
  const [shown, setShown] = useShown();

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
    void check.add(p.picked);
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
      toSend.map((c) => ({
        file: c.file,
        path: c.path,
        hash: c.hash!,
        collection: { id: col.id, name: col.name },
        shown,
      })),
    );
    check.removeMany(new Set(toSend.map((c) => c.id)));
    // The button pressed is gone or disabled now: focus follows the files to where their sending is shown.
    focusSoon(() => document.getElementById('up-list-title'));
  };

  return (
    <div className="page wide up-page">
      <h1>{t('files.title')}</h1>
      <p className="sub">{t('files.sub')}</p>

      {!cols.data && !cols.error && <SkeletonRows rows={2} />}
      {cols.error && !cols.data && <Empty title={t('files.target.failed')} alert />}
      {cols.data && list.length === 0 && <Empty title={t('files.target.none')} />}
      {col && (
        <>
          <Target list={list} col={col} onChoose={choose} />
          <Drop formats={formats.data} onPick={take} capped={capped} />
          {check.cands.length > 0 && (
            <CheckSection
              check={check}
              local={local}
              colId={colId}
              toSend={toSend}
              shown={shown}
              onShown={setShown}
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
      <UploadList pipe={pipe.data} error={!!pipe.error} admin={admin} sending={sending} />
    </div>
  );
}

/** Where the files go, and who reads that collection: the first thing decided, the first thing said. */
function Target({ list, col, onChoose }: { list: Collection[]; col: Collection; onChoose: (id: string) => void }) {
  const t = useT();
  const readers = [
    t('files.target.readers', { readers: col.everyone ? t('doc.fact.everyone') : col.audience }),
    col.level > 0 ? t('files.target.level', { n: col.level }) : '',
    t.n('files.target.sources', col.documents),
  ];
  return (
    <div className="up-target">
      {list.length > 1 ? (
        <label className="up-target-field">
          <span>{t('files.target')}</span>
          <select value={col.id} onChange={(e) => onChoose(e.target.value)}>
            {list.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="up-target-field">
          <span>{t('files.target')}</span> <b>{col.name}</b>
        </p>
      )}
      <p className="up-readers">{readers.filter(Boolean).join(' · ')}</p>
      {col.description && <p className="up-target-about">{col.description}</p>}
    </div>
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
  const [dropError, setDropError] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  // The field is emptied once its files are taken, so that choosing the same file again is noticed.
  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    setDropError(false);
    if (e.target.files) onPick(fromList(e.target.files));
    e.target.value = '';
  };

  const over = useFileDrop(
    true,
    (p) => {
      setDropError(false);
      onPick(p);
    },
    () => setDropError(true),
  );

  const accept = formats ? formats.extensions.map((e) => `.${e}`).join(',') : undefined;
  const limits = formats?.limits;

  return (
    <section className="up-drop" aria-labelledby="up-drop-title">
      <p className="up-drop-title" id="up-drop-title">
        {t('files.drop')}
      </p>
      {dropError && (
        <p className="form-error" role="alert">
          {t('files.drop.failed')}
        </p>
      )}
      {over && (
        <div className="up-drop-shade" aria-hidden>
          {t('files.drop.release')}
        </div>
      )}
      <div className="up-drop-actions">
        <button type="button" id="up-choose" className="btn primary" onClick={() => files.current?.click()}>
          {t('files.choose')}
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
        <details className="up-formats">
          <summary>{formatsLine(t, formats)}</summary>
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
          {limits && (
            <p>
              {t('files.limits', {
                archive: fmtNum(limits.archive_files),
                unpacked: roundBytes(limits.max_unpacked_bytes),
              })}
            </p>
          )}
        </details>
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
  if (f.transcribed) parts.push(t(f.available ? 'files.formats.transcribed' : 'files.formats.noTranscriber'));
  return parts.filter(Boolean).join(', ');
}

type Check = ReturnType<typeof useCheck>;

/** The verdicts, before anything is sent: what will be sent, what will not and why, and what happens after. */
function CheckSection({
  check,
  local,
  colId,
  toSend,
  shown,
  onShown,
  onSend,
  onClear,
}: {
  check: Check;
  local: Map<string, Local>;
  colId: string;
  toSend: Candidate[];
  shown: boolean;
  onShown: (shown: boolean) => void;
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
  const told = [
    ...sum.filter(([, n]) => n > 0).map(([k, n]) => `${t(k)} ${fmtNum(n)}`),
    ...(ignored.length ? [t.n('files.check.ignored', ignored.length)] : []),
  ];
  const bytes = toSend.reduce((a, c) => a + c.file.size, 0);
  const total = cands.reduce((a, c) => a + c.file.size, 0);
  const busy = phase.kind !== 'idle' && phase.kind !== 'failed';
  // Everything looked at and nothing of it to send: what is left is why, and taking it off the page.
  const refused = !toSend.length && !waiting.length && !busy;

  return (
    <section className="tile up-check" aria-labelledby="up-check-title">
      <div className="tile-bar">
        <h2 id="up-check-title">
          {t(refused ? 'files.check.notSent' : 'files.check.title')}{' '}
          <span className="count">{fmtNum(cands.length)}</span>
        </h2>
        <span className="up-bar-size">{fmtBytes(total)}</span>
      </div>
      <PhaseLine phase={phase} onRetry={() => void check.retry()} />
      {told.length > 0 && cands.length > SUMMED && <p className="up-line">{told.join(' · ')}</p>}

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
        <Group title={refused ? null : t('files.check.notSent')} n={notSent.length}>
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

      {here && !refused && (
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

      {/* In the bar that stays in sight: what is answered here is answered before anything is sent, however long the list. */}
      <div className="up-sendbar">
        {!refused && <ShownChoice shown={shown} onChange={onShown} />}
        {!shown && cands.some((c) => c.askedFor === colId && c.verdict?.duplicate) && (
          <p className="doc-note up-shown-here">{t('files.shown.here')}</p>
        )}
        {!refused && (
          <span className="up-sendbar-what">
            {toSend.length
              ? t.n('files.check.files', toSend.length, { size: fmtBytes(bytes) })
              : t('files.check.pending')}
          </span>
        )}
        <button type="button" className="btn" onClick={onClear}>
          {t('files.check.clear')}
        </button>
        {!refused && (
          <button type="button" className="btn primary" onClick={onSend} disabled={!toSend.length || busy}>
            {toSend.length ? t.n('files.check.send', toSend.length) : t('files.check.sendPlain')}
          </button>
        )}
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

function Group({ title, n, children }: { title: string | null; n: number; children: ReactNode }) {
  return (
    <div className="up-group">
      {title && (
        <h3>
          {title} <span>{fmtNum(n)}</span>
        </h3>
      )}
      <ul className="tile-rows">{children}</ul>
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
  if (v.supported && v.transcribed) badges.push({ tone: '', text: t('files.verdict.transcribed') });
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
      <FileGlyph format={extOf(c.file.name)} size={30} />
      <div className="up-item-main">
        <span className="up-item-name">{c.file.name}</span>
        <span className="meta">
          {[folder, fmtBytes(c.file.size), c.holds && t.n('files.check.holds', c.holds)].filter(Boolean).join(' · ')}
        </span>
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
