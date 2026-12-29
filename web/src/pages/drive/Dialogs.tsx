/**
 * The drive's dialogs: putting things in the trash (said plainly: what is made from a source goes at
 * once), moving to a folder chosen from the tree, naming a folder, and deleting from the trash for good.
 * Each opens on its harmless choice, keeps its question on screen when it fails, and cannot be closed
 * while it is working.
 */
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { ApiError, type DocumentRow } from '../../api';
import { KiwiMark } from '../../components/brand';
import { Folder, Inbox, Lock } from '../../components/icons';
import { useT } from '../../i18n';
import { useModal } from '../../motion';
import type { Target } from './dnd';
import { GroupDots } from './glyphs';
import {
  type Area,
  canMoveFolders,
  changeFolder,
  childrenOf,
  type DriveCollection,
  type DriveFolder,
  type DriveTree,
  groupsOf,
  makeFolder,
  purge,
  split,
  type Trash,
  toTrash,
} from './model';

export const message = (e: unknown, fallback: string) => (e instanceof ApiError && e.status ? e.message : fallback);

export function Frame({
  id,
  title,
  busy,
  onClose,
  onSubmit,
  children,
  actions,
}: {
  id: string;
  title: string;
  busy: boolean;
  onClose: () => void;
  onSubmit?: (e: FormEvent) => void;
  children: ReactNode;
  actions: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useModal(dialog);
  const body = (
    <>
      <h2 id={id}>{title}</h2>
      {children}
      <div className="actions">{actions}</div>
    </>
  );
  return (
    <dialog
      ref={dialog}
      className="confirm drive-dialog"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      {onSubmit ? <form onSubmit={onSubmit}>{body}</form> : body}
    </dialog>
  );
}

export function TrashDialog({
  col,
  keys,
  rows,
  days,
  onClose,
  onDone,
}: {
  col: DriveCollection;
  keys: string[];
  rows: DocumentRow[];
  days: number;
  onClose: () => void;
  onDone: (trashed: number) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { folders, documents } = split(keys);
  const named = [
    ...folders.map((id) => col.folders.find((f) => f.id === id)?.name),
    ...documents.map((id) => rows.find((r) => r.id === id)?.title),
  ].filter((x): x is string => !!x);
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await toTrash(col.id, keys);
      onDone(r.trashed);
    } catch (e) {
      setError(message(e, t('drive.trash.failed')));
      setBusy(false);
    }
  };
  return (
    <Frame
      id="drive-trash-title"
      title={t('drive.trash.title')}
      busy={busy}
      onClose={onClose}
      actions={
        <>
          {/* biome-ignore lint/a11y/noAutofocus: the dialog the person has just opened starts on its harmless choice */}
          <button type="button" className="btn" onClick={onClose} disabled={busy} autoFocus>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn danger-solid" onClick={() => void go()} disabled={busy}>
            {busy ? t('drive.trash.busy') : t('drive.trash.confirm')}
          </button>
        </>
      }
    >
      <p>
        {named.slice(0, 3).map((n, i) => (
          <span key={n}>
            {i > 0 && ', '}
            <b>{n}</b>
          </span>
        ))}
        {named.length > 3 && ` …`}
      </p>
      <ul>
        {documents.length > 0 && <li>{t.n('drive.trash.sources', documents.length)}</li>}
        {folders.length > 0 && <li>{t.n('drive.trash.folders', folders.length)}</li>}
        <li>{t('drive.trash.pages')}</li>
        <li>{t('drive.trash.days', { days })}</li>
      </ul>
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
    </Frame>
  );
}

export function MoveDialog({
  tree,
  col,
  keys,
  from,
  fromArea,
  admin,
  onClose,
  onMove,
}: {
  tree: DriveTree;
  col: DriveCollection;
  keys: string[];
  from: string | null;
  fromArea: Area;
  /** An administrator may move sources to another collection, which gives them its readers. */
  admin: boolean;
  onClose: () => void;
  onMove: (to: Target) => void;
}) {
  const t = useT();
  const [to, setTo] = useState<Target>({ collection: col.id, folder: from, name: '', area: fromArea });
  const { folders } = split(keys);
  const others = admin ? tree.collections.filter((c) => c.id !== col.id) : [];
  // Within the collection: anywhere a folder may go, in its own area. Into another: sources only, to its tree.
  const ok = (c: DriveCollection, id: string | null, area: Area) =>
    c.id === col.id
      ? canMoveFolders(tree, col, folders, id, area) && !folders.includes(id ?? '')
      : folders.length === 0 && area === 'tree';
  const same = (c: DriveCollection, id: string | null, area: Area) =>
    to.collection === c.id && to.folder === id && (id !== null || to.area === area);
  const option = (c: DriveCollection, f: DriveFolder | null, area: Area, depth: number, root?: string): ReactNode => {
    const id = f?.id ?? null;
    const name = f?.name ?? root ?? '';
    const marks = f?.area === 'inbox' ? groupsOf(tree, f.security) : [];
    return (
      <li key={`${c.id}:${id ?? area}`}>
        <label
          className="drive-choice"
          style={{ '--depth': depth } as React.CSSProperties}
          data-disabled={ok(c, id, area) ? undefined : ''}
          data-root={f ? undefined : ''}
        >
          <input
            type="radio"
            name="drive-move"
            checked={same(c, id, area)}
            disabled={!ok(c, id, area)}
            onChange={() => setTo({ collection: c.id, folder: id, name, area })}
          />
          {!f ? (
            area === 'inbox' ? (
              <Inbox size={15} />
            ) : (
              <KiwiMark size={15} />
            )
          ) : f.area === 'inbox' ? (
            <Lock size={14} />
          ) : (
            <Folder size={15} />
          )}
          <span>{name}</span>
          {marks.length > 0 && <GroupDots groups={marks} max={3} />}
        </label>
        {id !== null && childrenOf(c, id).length > 0 && (
          <ul>{childrenOf(c, id).map((x) => option(c, x, area, depth + 1))}</ul>
        )}
      </li>
    );
  };
  const target = tree.collections.find((c) => c.id === to.collection);
  const away = !!target && target.id !== col.id;
  const here = to.collection === col.id && to.folder === from && (from !== null || to.area === fromArea);
  const valid = !!target && ok(target, to.folder, to.area) && !here;
  const into = target?.folders.find((f) => f.id === to.folder);
  return (
    <Frame
      id="drive-move-title"
      title={t('drive.moveTo.title')}
      busy={false}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onMove(to);
      }}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {/* biome-ignore lint/a11y/noAutofocus: the choice is already made where the items are: confirming it is the likely next step */}
          <button type="submit" className="btn primary" disabled={!valid} autoFocus>
            {t('drive.moveTo.here')}
          </button>
        </>
      }
    >
      <ul className="drive-choices" aria-label={t('drive.moveTo.title')}>
        {[col, ...others].map((c) => (
          <li key={c.id} className="drive-choice-col">
            {tree.collections.length > 1 && <p className="drive-choice-head">{c.name}</p>}
            <ul>
              {c.id === col.id && (
                <>
                  {option(c, null, 'inbox', 0, t('drive.inbox'))}
                  {childrenOf(c, null, 'inbox').map((f) => option(c, f, 'inbox', 1))}
                </>
              )}
              {option(c, null, 'tree', 0, t('drive.filed'))}
              {childrenOf(c, null, 'tree').map((f) => option(c, f, 'tree', 1))}
            </ul>
          </li>
        ))}
      </ul>
      {away ? (
        <p className="drive-dialog-note" role="note">
          {folders.length
            ? t('drive.moveTo.foldersStay')
            : t('drive.moveTo.readers', {
                name: target!.name,
                readers: t(target!.everyone ? 'drive.everyone' : 'drive.restricted'),
              })}
        </p>
      ) : into?.area === 'inbox' ? (
        <p className="drive-dialog-note" role="note">
          {t('drive.moveTo.secured', {
            names: groupsOf(tree, into.security)
              .map((g) => g.name)
              .join(', '),
          })}
        </p>
      ) : to.folder === null && to.area === 'inbox' ? (
        <p className="drive-dialog-note" role="note">
          {t('drive.moveTo.inbox')}
        </p>
      ) : null}
    </Frame>
  );
}

/** A question with one answer that does something, and a way out. */
export function ConfirmDialog({
  title,
  body,
  confirm,
  danger = false,
  onClose,
  onConfirm,
}: {
  title: string;
  body: string;
  confirm: string;
  /** What it does cannot be taken back, or takes something away. */
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  return (
    <Frame
      id="drive-confirm-title"
      title={title}
      busy={false}
      onClose={onClose}
      actions={
        <>
          {/* biome-ignore lint/a11y/noAutofocus: the dialog the person has just opened starts on its harmless choice */}
          <button type="button" className="btn" onClick={onClose} autoFocus>
            {t('common.cancel')}
          </button>
          <button type="button" className={`btn ${danger ? 'danger-solid' : 'primary'}`} onClick={onConfirm}>
            {confirm}
          </button>
        </>
      }
    >
      <p>{body}</p>
    </Frame>
  );
}

export function NameDialog({
  col,
  parent,
  folder,
  onClose,
  onDone,
}: {
  col: DriveCollection;
  parent: string | null;
  folder?: DriveFolder;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(folder?.name ?? '');
  const [about, setAbout] = useState(folder?.about ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (folder) await changeFolder(col.id, folder.id, { name, about });
      else await makeFolder(col.id, parent, name);
      onDone();
    } catch (err) {
      setError(message(err, t('drive.error')));
      setBusy(false);
    }
  };
  return (
    <Frame
      id="drive-name-title"
      title={folder ? t('drive.rename') : t('drive.newFolder')}
      busy={busy}
      onClose={onClose}
      onSubmit={(e) => void submit(e)}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
            {folder ? t('drive.save') : t('drive.create')}
          </button>
        </>
      }
    >
      <label className="drive-field">
        <span>{t('drive.folderName')}</span>
        {/* biome-ignore lint/a11y/noAutofocus: the dialog is opened to type this name */}
        <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus />
      </label>
      {folder && (
        <label className="drive-field">
          <span>{t('drive.folderAbout')}</span>
          <textarea value={about} maxLength={300} rows={3} onChange={(e) => setAbout(e.target.value)} />
        </label>
      )}
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
    </Frame>
  );
}

export function PurgeDialog({
  ids,
  trash,
  onClose,
  onDone,
}: {
  ids: string[];
  trash: Trash | undefined;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const one = ids.length === 1 ? trash?.items.find((i) => i.id === ids[0]) : undefined;
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      for (const id of ids) await purge(id);
      onDone();
    } catch (e) {
      setError(message(e, t('drive.error')));
      setBusy(false);
    }
  };
  return (
    <Frame
      id="drive-purge-title"
      title={one ? t('drive.purge.title') : t('drive.purge.all')}
      busy={busy}
      onClose={onClose}
      actions={
        <>
          {/* biome-ignore lint/a11y/noAutofocus: the dialog the person has just opened starts on its harmless choice */}
          <button type="button" className="btn" onClick={onClose} disabled={busy} autoFocus>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn danger-solid" onClick={() => void go()} disabled={busy}>
            {t('drive.purge')}
          </button>
        </>
      }
    >
      <p>{one ? t('drive.purge.body', { title: one.title }) : t.n('drive.purge.allBody', ids.length)}</p>
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
    </Frame>
  );
}
