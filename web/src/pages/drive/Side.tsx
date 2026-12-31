/**
 * Beside the drive: what is selected, or, with nothing selected, what was done here and by whom.
 *
 * The record is the agents' work made visible: each line a round of the agents or one action of a
 * person, what it changed, and why (the agents give a reason for each source they file and for each
 * tree they draw). A line can be taken back as a whole; what is put back is then the person's
 * decision, and the agents leave it.
 */
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, type DocumentRow, patch } from '../../api';
import { useSession } from '../../app';
import { KiwiMark } from '../../components/brand';
import { Chevron, Doc, Download, Eye, Folder, Shield } from '../../components/icons';
import { Badge, Time } from '../../components/ui';
import { useT } from '../../i18n';
import { Reveal } from '../../motion';
import { useRead } from '../../reads';
import { type DocumentsWant, documentsAddress } from '../../routes';
import { at } from '../../space';
import { fmtBytes, fmtNum } from '../../util';
import { contentDateText, kindName, STATE_TONE, stateName } from '../source/words';
import { FileGlyph, FolderGlyph } from './glyphs';
import { folderKind } from './Listing';
import {
  type Activity,
  type ActivityItem,
  activityRead,
  type Batch,
  type DriveCollection,
  type DriveFolder,
  type DriveTree,
  groupsOf,
  pathTo,
  placingRead,
  together,
  undo,
} from './model';
import { GroupChips, type Securing } from './Security';
import type { Showing } from './Shown';

export function Side({
  tree,
  col,
  folder,
  place,
  selected,
  row,
  chosenFolder,
  tick,
  canChange,
  onChanged,
  onOpen,
  onNote,
  onSecure,
  onShow,
}: {
  tree: DriveTree | undefined;
  col: DriveCollection | undefined;
  folder: DriveFolder | undefined;
  place: DocumentsWant['place'];
  selected: string | null;
  row: DocumentRow | undefined;
  chosenFolder: DriveFolder | undefined;
  tick: number;
  canChange: boolean;
  onChanged: () => void;
  onOpen: (to: { collection?: string; folder?: string; place?: DocumentsWant['place'] }) => void;
  onNote: (n: { text: string; tone?: 'error' }) => void;
  onSecure: (what: Securing) => void;
  onShow: (what: Showing) => void;
}) {
  const t = useT();
  if (selected && col && (row || chosenFolder))
    return (
      // Keyed by what is shown: a new selection steps in, rather than changing its words in place.
      <div className="drive-info" key={selected}>
        {row ? (
          <SourceInfo tree={tree} col={col} row={row} canChange={canChange} onSecure={onSecure} onShow={onShow} />
        ) : (
          <FolderInfo
            tree={tree}
            col={col}
            f={chosenFolder!}
            canChange={canChange}
            onOpen={onOpen}
            onSecure={onSecure}
          />
        )}
      </div>
    );
  if (!col || place === 'trash')
    return (
      <div className="drive-info">
        <p className="drive-hint">{t('drive.info.none')}</p>
      </div>
    );
  return (
    <ActivityList
      key={col.id}
      col={col}
      folder={folder}
      tick={tick}
      canChange={canChange}
      tree={tree}
      onChanged={onChanged}
      onNote={onNote}
    />
  );
}

/** One thing about who sees what is chosen, as it stands, and the way to change it. */
function Setting({
  icon,
  name,
  children,
  onChange,
}: {
  icon: ReactNode;
  name: string;
  children: ReactNode;
  onChange?: () => void;
}) {
  const t = useT();
  return (
    <div className="drive-setting">
      <span className="drive-setting-name">
        {icon}
        {name}
      </span>
      <span className="drive-setting-is">{children}</span>
      {onChange && (
        <button
          type="button"
          className="btn small quiet"
          aria-label={`${name}: ${t('drive.change')}`}
          onClick={onChange}
        >
          {t('drive.change')}
        </button>
      )}
    </div>
  );
}

/** The groups a source, or a folder that marks what is dropped in it, is marked with. */
function Marks({
  tree,
  ids,
  onChange,
}: {
  tree: DriveTree | undefined;
  ids: readonly string[];
  onChange?: () => void;
}) {
  const t = useT();
  return (
    <Setting icon={<Shield size={14} />} name={t('drive.security')} onChange={onChange}>
      {groupsOf(tree, ids).length > 0 ? (
        <GroupChips tree={tree} ids={ids} />
      ) : (
        <span title={t('drive.security.collection')}>{t('drive.security.no')}</span>
      )}
    </Setting>
  );
}

function SourceInfo({
  tree,
  col,
  row,
  canChange,
  onSecure,
  onShow,
}: {
  tree: DriveTree | undefined;
  col: DriveCollection;
  row: DocumentRow;
  canChange: boolean;
  onSecure: (what: Securing) => void;
  onShow: (what: Showing) => void;
}) {
  const t = useT();
  const shown = row.shown !== false;
  const path = pathTo(col, row.folder_id ?? null).map((f) => f.name);
  const where = [
    ...(tree && tree.collections.length > 1 ? [col.name] : []),
    row.filed_by === 'none' ? t('drive.inbox') : t('drive.filed'),
    ...path,
  ].join(' › ');
  const date = contentDateText(t, row.content_date);
  // Why it lies where it does: the latest line of its own record that put it there.
  const record = useRead<Activity>(placingRead(col.id, row.id));
  const placed = record.data?.batches
    .flatMap((b) => b.items.map((i) => ({ b, i })))
    .find(({ i }) => (i.kind === 'filed' || i.kind === 'moved') && !i.undone);
  return (
    <>
      <div className="drive-info-glyph">
        <FileGlyph format={row.format} size={64} />
      </div>
      <h2 className="drive-info-title">
        <span>{row.title}</span>
      </h2>
      <div className="drive-settings">
        <Marks
          tree={tree}
          ids={row.security ?? []}
          onChange={
            canChange
              ? () => onSecure({ kind: 'documents', ids: [row.id], titles: [row.title], now: [row.security ?? []] })
              : undefined
          }
        />
        <Setting
          icon={<Eye closed={!shown} size={14} />}
          name={t('drive.shown.label')}
          onChange={canChange ? () => onShow({ ids: [row.id], titles: [row.title], now: [shown] }) : undefined}
        >
          {t(shown ? 'drive.shown.yes' : 'drive.shown.no')}
        </Setting>
      </div>
      <dl className="drive-facts">
        <dt>{t('drive.info.kind')}</dt>
        <dd>{kindName(t, row.doc_type)}</dd>
        {row.format && (
          <>
            <dt>{t('drive.info.file')}</dt>
            <dd>{[row.format.toUpperCase(), row.bytes ? fmtBytes(row.bytes) : ''].filter(Boolean).join(' · ')}</dd>
          </>
        )}
        {row.issuer && (
          <>
            <dt>{t('drive.info.issuer')}</dt>
            <dd>{row.issuer}</dd>
          </>
        )}
        {date && (
          <>
            <dt>{t('drive.info.date')}</dt>
            <dd>
              {date.date} <span className="meta">{date.basis}</span>
            </dd>
          </>
        )}
        <dt>{t('drive.info.where')}</dt>
        <dd>{where}</dd>
        <dt>{t('drive.info.filed')}</dt>
        <dd>
          {placed && row.filed_by !== 'none'
            ? (placed.b.actor.name ??
              t(placed.b.actor.type === 'agent' ? 'drive.info.filed.agent' : 'drive.info.filed.person'))
            : t(
                row.filed_by === 'agent'
                  ? 'drive.info.filed.agent'
                  : row.filed_by === 'person'
                    ? 'drive.info.filed.person'
                    : 'drive.info.filed.none',
              )}
          {placed && row.filed_by !== 'none' && (
            <>
              {' · '}
              <Time iso={placed.b.at} />
              {placed.i.reason && <span className="drive-info-why">{placed.i.reason}</span>}
            </>
          )}
        </dd>
        <dt>{t('drive.info.cited')}</dt>
        <dd>
          {row.cited_pages ? (
            <Link to={`/d/${row.id}?view=used`}>{t.n('drive.info.pagesOf', row.cited_pages)}</Link>
          ) : (
            fmtNum(0)
          )}
        </dd>
      </dl>
      {row.state && row.state !== 'ok' && <Badge tone={STATE_TONE[row.state]}>{stateName(t, row.state)}</Badge>}
      <div className="drive-info-actions">
        <Link className="btn small primary" to={`/d/${row.id}`}>
          <Doc size={15} /> {t('drive.open.source')}
        </Link>
        {row.version_id && (
          <a className="btn small" href={at(`/api/versions/${encodeURIComponent(row.version_id)}/file`)} download>
            <Download size={15} /> {t('drive.original')}
          </a>
        )}
      </div>
    </>
  );
}

function FolderInfo({
  tree,
  col,
  f,
  canChange,
  onOpen,
  onSecure,
}: {
  tree: DriveTree | undefined;
  col: DriveCollection;
  f: DriveFolder;
  canChange: boolean;
  onOpen: (to: { collection?: string; folder?: string; place?: DocumentsWant['place'] }) => void;
  onSecure: (what: Securing) => void;
}) {
  const t = useT();
  const where = [
    ...(tree && tree.collections.length > 1 ? [col.name] : []),
    t(f.area === 'inbox' ? 'drive.inbox' : 'drive.filed'),
    ...pathTo(col, f.parent_id).map((x) => x.name),
  ].join(' › ');
  const inside = col.folders.filter((x) => x.parent_id === f.id).length;
  const marks = groupsOf(tree, f.security);
  return (
    <>
      <div className="drive-info-glyph">
        <FolderGlyph kind={folderKind(f)} colors={marks.map((g) => g.color)} size={72} />
      </div>
      <h2 className="drive-info-title">
        <span>{f.name}</span>
      </h2>
      {f.area === 'inbox' && (
        <div className="drive-settings">
          <Marks
            tree={tree}
            ids={f.security}
            onChange={canChange ? () => onSecure({ kind: 'folder', folder: f }) : undefined}
          />
        </div>
      )}
      {f.about && <p className="drive-info-about">{f.about}</p>}
      <dl className="drive-facts">
        <dt>{t('drive.info.where')}</dt>
        <dd>{where}</dd>
        <dt>{t('drive.info.contains')}</dt>
        <dd>
          {[t.n('drive.sources', f.total), inside ? t.n('drive.folders', inside) : ''].filter(Boolean).join(' · ')}
        </dd>
        <dt>{t('drive.info.filed')}</dt>
        <dd>
          {f.area === 'inbox' ? (
            t('drive.secure.folder')
          ) : (
            <span title={t(f.made_by === 'agent' ? 'drive.by.agent.hint' : 'drive.by.person.hint')}>
              {t(f.made_by === 'agent' ? 'drive.by.agent' : 'drive.by.person')}
            </span>
          )}
        </dd>
      </dl>
      <div className="drive-info-actions">
        <button
          type="button"
          className="btn small"
          onClick={() => onOpen({ collection: col.id, folder: f.id, place: f.area === 'inbox' ? 'waiting' : '' })}
        >
          <Folder size={15} /> {t('drive.open')}
        </button>
      </div>
    </>
  );
}

/** The record of a collection: the newest rounds first, each with what it changed and why. */
function ActivityList({
  col,
  folder,
  tick,
  canChange,
  tree,
  onChanged,
  onNote,
}: {
  col: DriveCollection;
  folder: DriveFolder | undefined;
  tick: number;
  canChange: boolean;
  tree: DriveTree | undefined;
  onChanged: () => void;
  onNote: (n: { text: string; tone?: 'error' }) => void;
}) {
  const t = useT();
  const first = useRead<Activity>(activityRead(col.id), { keep: true });
  const [older, setOlder] = useState<Batch[]>([]);
  const [more, setMore] = useState<boolean | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the record is read again when the drive says something changed
  useEffect(() => {
    void first.reload();
  }, [tick]);
  const batches = [
    ...(first.data?.batches ?? []),
    ...older.filter((b) => !first.data?.batches.some((x) => x.id === b.id)),
  ];
  const hasMore = more ?? first.data?.more ?? false;
  const earlier = async () => {
    const last = batches.at(-1);
    if (!last) return;
    const res = await fetch(activityRead(col.id, last.oldest), { credentials: 'same-origin' });
    if (!res.ok) return;
    const next = (await res.json()) as Activity;
    setOlder((o) => [...o, ...next.batches]);
    setMore(next.more);
  };
  return (
    <section className="drive-activity" aria-labelledby="drive-activity-title">
      <div className="drive-activity-head">
        <h2 id="drive-activity-title" className="drive-info-heading">
          {t('drive.act.title')}
        </h2>
        <FilingSwitch tree={tree} onChanged={onChanged} />
      </div>
      {tree?.filing === 'agent' && col.waiting > 0 && (
        <p className="drive-working" data-waits={tree.filing_waits ?? undefined}>
          {!tree.filing_waits && <span className="nav-working" aria-hidden />}
          <span>
            {tree.filing_waits === 'model' ? (
              <Link to="/admin?tab=models">{t('drive.waiting.model')}</Link>
            ) : (
              t(
                tree.filing_waits === 'paused'
                  ? 'drive.waiting.paused'
                  : tree.filing_waits === 'budget'
                    ? 'drive.waiting.budget'
                    : 'drive.waiting.filing',
              )
            )}
            {' · '}
            {t.n('drive.waitingCount', col.waiting)}
          </span>
        </p>
      )}
      {first.data && batches.length === 0 && <p className="drive-hint">{t('drive.act.empty')}</p>}
      <ol className="drive-batches">
        {together(batches).map((b) => (
          <BatchLine
            key={b.id}
            b={b}
            col={col}
            highlight={folder?.id}
            canChange={canChange}
            onUndone={(left) => {
              if (left) onNote({ text: t.n('drive.act.partly', left) });
              onChanged();
              setOlder([]);
              setMore(null);
            }}
            onFailed={(text) => onNote({ text, tone: 'error' })}
          />
        ))}
      </ol>
      {hasMore && batches.length > 0 && (
        <button type="button" className="btn small quiet" onClick={() => void earlier()}>
          {t('drive.act.more')}
        </button>
      )}
    </section>
  );
}

const KIND_ORDER: ActivityItem['kind'][] = [
  'folder_made',
  'filed',
  'moved',
  'folder_moved',
  'folder_renamed',
  'folder_described',
  'folder_removed',
  'kept',
  'released',
  'trashed',
  'restored',
  'purged',
  'moved_in',
  'moved_out',
  'secured',
  'shown',
  'kept_back',
];

function BatchLine({
  b,
  col,
  highlight,
  canChange,
  onUndone,
  onFailed,
}: {
  b: Batch;
  col: DriveCollection;
  highlight: string | undefined;
  canChange: boolean;
  onUndone: (left: number) => void;
  onFailed: (text: string) => void;
}) {
  const t = useT();
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const counts = KIND_ORDER.map((k) => [k, b.items.filter((i) => i.kind === k).length] as const).filter(
    ([, n]) => n > 0,
  );
  const who =
    b.actor.type === 'agent'
      ? (b.actor.name ?? t('drive.act.agent'))
      : b.actor.type === 'system'
        ? t('drive.act.system')
        : (b.actor.name ?? t('drive.act.person'));
  const what = counts.map(([k, n]) => t.n(`drive.act.${k}`, n)).join(' · ');
  // One thing done is named at once; several are counted, and listed when asked for, as is why.
  const several = b.items.length > 1;
  const folds = several || !!b.reason || !!b.items[0]?.reason;
  const name = (x: ActivityItem['to']) => (x ? (x.name ?? t('drive.act.gone')) : t('drive.act.top'));
  const touches =
    !!highlight && b.items.some((i) => i.folder_id === highlight || i.to?.id === highlight || i.from?.id === highlight);
  const take = async () => {
    setBusy(true);
    try {
      const r = await undo(b.id);
      onUndone(r.left);
    } catch (e) {
      onFailed(e instanceof ApiError && e.status ? e.message : t('drive.error'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="drive-batch" data-undone={b.undone ? '' : undefined} data-here={touches ? '' : undefined}>
      <span className={`drive-who ${b.actor.type}`} aria-hidden>
        {b.actor.type === 'person' ? who.slice(0, 1) || '·' : <KiwiMark size={14} />}
      </span>
      <div className="drive-batch-head">
        <b>{who}</b>
        <Time iso={b.at} className="drive-batch-when" />
      </div>
      <div className="drive-batch-did">
        {folds ? (
          <button type="button" className="drive-batch-what" aria-expanded={shown} onClick={() => setShown((s) => !s)}>
            {what} <Chevron size={12} />
          </button>
        ) : (
          <span className="drive-batch-what">{what}</span>
        )}
        {b.undone ? (
          <span className="drive-batch-when">{t('drive.act.undone')}</span>
        ) : (
          canChange &&
          b.undoable && (
            <button type="button" className="drive-batch-undo" disabled={busy} onClick={() => void take()}>
              {t('drive.undo')}
            </button>
          )
        )}
      </div>
      <Reveal open={shown || !several}>
        {shown && b.reason && <p className="drive-batch-why">{b.reason}</p>}
        <ul className="drive-batch-items">
          {b.items.map((i) => (
            <li key={`${i.kind}:${i.document_id ?? i.folder_id}:${i.title}`} data-undone={i.undone ? '' : undefined}>
              {i.document_id ? <Doc size={13} /> : <Folder size={13} />}
              <span className="drive-item-title">
                {i.document_id && i.kind !== 'trashed' && i.kind !== 'purged' ? (
                  <Link to={`/d/${i.document_id}`}>{i.title}</Link>
                ) : (
                  i.title
                )}
              </span>
              {(i.kind === 'filed' || i.kind === 'moved' || i.kind === 'folder_moved' || i.kind === 'folder_made') && (
                <span className="drive-item-to">
                  →{' '}
                  {i.to ? (
                    <Link
                      to={documentsAddress({
                        q: '',
                        sort: 'name',
                        dir: 'asc',
                        collection: col.id,
                        folder: i.to.id,
                        place: '',
                        group: '',
                        view: '',
                        type: '',
                        page: 1,
                      })}
                    >
                      {name(i.to)}
                    </Link>
                  ) : (
                    name(i.to)
                  )}
                </span>
              )}
              {shown && i.reason && i.document_id && <span className="drive-item-why">{i.reason}</span>}
            </li>
          ))}
        </ul>
      </Reveal>
    </li>
  );
}

/**
 * The agents' filing, on or off, where its work is watched. For administrators: turned off, what is handed in
 * waits in the inbox until a person moves it; turned back on, what waited is filed at once.
 */
export function FilingSwitch({ tree, onChanged }: { tree: DriveTree | undefined; onChanged: () => void }) {
  const t = useT();
  const { user } = useSession();
  const [busy, setBusy] = useState(false);
  if (!tree || !user?.is_admin) return null;
  const on = tree.filing === 'agent';
  const flip = async () => {
    setBusy(true);
    try {
      await patch('/api/admin/ai/settings', { filing: on ? 'person' : 'agent' });
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      className="drive-switch"
      disabled={busy}
      title={t(on ? 'drive.filing.on.hint' : 'drive.filing.off.hint')}
      onClick={() => void flip()}
    >
      <span className="drive-switch-track" aria-hidden>
        <span className="drive-switch-thumb" />
      </span>
      {t('drive.filing.switch')}
    </button>
  );
}
