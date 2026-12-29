/**
 * What lies at the place open in the drive: the collections side by side (nothing chosen), or the
 * folders and sources of the place, as icons the way a desktop shows them, or as rows of a list.
 *
 * An item is selected by a click on it (with Shift for a run, with Ctrl or ⌘ for one more), or several
 * by drawing a box over them from an empty spot; it is opened by a double click or Enter, and has its
 * menu on a right click or its "more" button. Where the viewer may change the drive, items can be
 * dragged onto a folder, and a folder takes files dragged in from the desktop.
 */
import { type DragEvent, type MouseEvent, type ReactNode, type RefObject, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { DocumentList, DocumentRow, UploadRow } from '../../api';
import { More } from '../../components/icons';
import { Badge, Empty, SkeletonRows } from '../../components/ui';
import { useT } from '../../i18n';
import type { Read } from '../../reads';
import { type DocumentsWant, documentsAddress } from '../../routes';
import { fmtNum } from '../../util';
import { contentDateText, inFlight, STATE_TONE, stateName } from '../source/words';
import type { Target } from './dnd';
import { FileGlyph, FolderGlyph, GroupDots, NotShown } from './glyphs';
import {
  type DriveCollection,
  type DriveFolder,
  type DriveTree,
  dropUpload,
  groupsOf,
  pathTo,
  rereadUpload,
} from './model';

type DropProps = (target: Target) => {
  'data-drop'?: string;
  onDragOver: (e: DragEvent) => void;
  onDragLeave: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
};
type DragProps = (key: string) => { draggable?: boolean; onDragStart?: (e: DragEvent) => void; onDragEnd?: () => void };

/** How the place is shown: as icons, or as a list. */
export type ViewMode = 'icons' | 'list';

/** A click on the item itself, not on a link, a button or a box in it. */
const onItem = (e: MouseEvent) => !(e.target as HTMLElement).closest('a, button, input, label');

/** The picture of a folder: whose it is, and the colours of the groups it marks with. */
export function folderKind(f: DriveFolder): 'person' | 'agent' | 'secure' {
  return f.area === 'inbox' ? 'secure' : f.made_by;
}

/**
 * Drawing a box from an empty spot of the place selects what it covers (with Shift, Ctrl or ⌘, adds to what is
 * selected). A press that does not move clears the selection, as on a desktop.
 */
function useMarquee(
  box: RefObject<HTMLElement | null>,
  selected: ReadonlySet<string>,
  onSelectMany: (keys: string[]) => void,
) {
  const [rect, setRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const start = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    if ((e.target as HTMLElement).closest('[data-item], a, button, input, label, select, textarea')) return;
    const el = box.current;
    if (!el) return;
    const add = e.shiftKey || e.metaKey || e.ctrlKey;
    const base = add ? [...selected] : [];
    const tiles = [...el.querySelectorAll<HTMLElement>('[data-item]')].map((t) => ({
      key: t.dataset.item!,
      r: t.getBoundingClientRect(),
    }));
    const x0 = e.clientX;
    const y0 = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      if (!moved) {
        moved = true;
        el.dataset.marquee = '';
        window.getSelection()?.removeAllRanges();
      }
      const l = Math.min(x0, ev.clientX);
      const r = Math.max(x0, ev.clientX);
      const top = Math.min(y0, ev.clientY);
      const b = Math.max(y0, ev.clientY);
      const g = el.getBoundingClientRect();
      setRect({ x: l - g.left, y: top - g.top, w: r - l, h: b - top });
      const hit = tiles
        .filter((x) => x.r.left < r && x.r.right > l && x.r.top < b && x.r.bottom > top)
        .map((x) => x.key);
      onSelectMany([...new Set([...base, ...hit])]);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      delete el.dataset.marquee;
      setRect(null);
      if (!moved && !add) onSelectMany([]);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  return { rect, start };
}

export function Listing({
  tree,
  cols,
  col,
  want,
  mode,
  folders,
  list,
  asked,
  selected,
  focused,
  canChange,
  searching,
  filesOver,
  here,
  empty,
  onSelect,
  onSelectMany,
  onFocusItem,
  onOpen,
  onMenu,
  dropProps,
  dragProps,
  onChanged,
}: {
  tree: DriveTree | undefined;
  cols: DriveCollection[];
  col: DriveCollection | undefined;
  want: DocumentsWant;
  mode: ViewMode;
  folders: DriveFolder[];
  list: Read<DocumentList>;
  /** Whether sources are asked for at this place at all. */
  asked: boolean;
  selected: ReadonlySet<string>;
  focused: string | null;
  canChange: boolean;
  searching: boolean;
  filesOver: boolean;
  here: Target | null;
  /** What an empty place says, and offers to do. */
  empty: { title: string; hint?: string; actions?: ReactNode };
  onSelect: (key: string, how?: { toggle?: boolean; range?: boolean }) => void;
  onSelectMany: (keys: string[]) => void;
  onFocusItem: (key: string) => void;
  onOpen: (key: string) => void;
  onMenu: (x: number, y: number, key: string) => void;
  dropProps: DropProps;
  dragProps: DragProps;
  /** Something at the place changed here (an upload read again or taken back): the place is read again. */
  onChanged: () => void;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const marquee = useMarquee(box, selected, onSelectMany);
  if (!tree) return <SkeletonRows rows={6} lead />;

  // Nothing chosen and more than one collection: the collections, side by side.
  if (!col && !searching && !want.group && want.place !== 'waiting')
    return (
      <ul className="drive-cols">
        {cols.map((c) => (
          <li key={c.id}>
            <Link to={documentsAddress({ ...want, collection: c.id, folder: '', place: '', q: '', page: 1 })}>
              <FolderGlyph kind="person" size={44} />
              <span className="drive-col-text">
                <b>{c.name}</b>
                <span className="meta">
                  {[
                    t.n('drive.sources', c.sources + c.waiting),
                    t(c.everyone ? 'drive.everyone' : 'drive.restricted'),
                  ].join(' · ')}
                </span>
              </span>
              {c.waiting > 0 && <Badge tone="accent">{t.n('drive.waitingCount', c.waiting)}</Badge>}
            </Link>
          </li>
        ))}
      </ul>
    );

  const rows = list.data?.documents ?? [];
  // Files handed in here that are no sources yet: shown at once, where they were dropped, with how their reading goes.
  const uploads = list.data?.uploads ?? [];
  const order = [...folders.map((f) => `f:${f.id}`), ...rows.map((d) => `d:${d.id}`)];
  const tab = (key: string) => (focused === key || (!focused && key === order[0]) ? 0 : -1);
  const itemProps = (key: string, label: string) => ({
    'data-item': key,
    role: 'option',
    'aria-selected': selected.has(key),
    'aria-label': label,
    // Items that arrive step in one after another; those already on screen stay as they are.
    style: { '--i': Math.min(24, Math.max(0, order.indexOf(key))) } as React.CSSProperties,
    'data-selected': selected.has(key) ? '' : undefined,
    tabIndex: tab(key),
    onFocus: (e: React.FocusEvent) => {
      if (e.target === e.currentTarget) onFocusItem(key);
    },
    onClick: (e: MouseEvent) => {
      if (onItem(e)) onSelect(key, { toggle: e.metaKey || e.ctrlKey, range: e.shiftKey });
    },
    onDoubleClick: (e: MouseEvent) => {
      if (onItem(e)) onOpen(key);
    },
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      onMenu(e.clientX, e.clientY, key);
    },
    ...dragProps(key),
  });
  const more = (key: string, label: string) => (
    <button
      type="button"
      className="drive-more"
      aria-label={`${t('drive.more')}: ${label}`}
      title={t('drive.more')}
      tabIndex={-1}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onMenu(r.left, r.bottom + 4, key);
      }}
    >
      <More size={16} />
    </button>
  );
  const folderDrop = (f: DriveFolder) =>
    canChange && col ? dropProps({ collection: col.id, folder: f.id, name: f.name, area: f.area }) : {};
  const where = (d: DocumentRow) => {
    const c = col ?? cols.find((x) => x.id === d.collection_id);
    if (!c || !(searching || want.group || !col)) return '';
    const path = pathTo(c, d.folder_id ?? null).map((f) => f.name);
    return [
      ...(cols.length > 1 ? [c.name] : []),
      ...(d.filed_by === 'none' && !path.length ? [t('drive.inbox')] : []),
      ...path,
    ].join(' › ');
  };

  const failed = !!list.error && !list.data;
  const loading = asked && !list.data && !list.error;
  const nothing = !loading && !failed && rows.length === 0 && folders.length === 0 && uploads.length === 0;

  return (
    <div
      className="drive-listing"
      data-mode={mode}
      data-files-over={filesOver && here ? '' : undefined}
      aria-busy={loading || list.stale}
    >
      {filesOver && here && (
        <div className="drive-shade" aria-hidden>
          <span>
            {here.folder
              ? t('drive.drop.into', { name: here.name })
              : here.area === 'inbox'
                ? t('drive.drop.inbox')
                : t('drive.drop.filed')}
          </span>
        </div>
      )}
      {nothing ? null : loading && folders.length === 0 ? (
        mode === 'icons' ? (
          <div className="drive-icons is-loading" aria-hidden>
            {Array.from({ length: 8 }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: placeholders with nothing else to tell them apart
              <span key={i} className="drive-icon-ghost" style={{ '--i': i } as React.CSSProperties} />
            ))}
          </div>
        ) : (
          <SkeletonRows rows={6} lead />
        )
      ) : mode === 'icons' ? (
        <div
          ref={box}
          className="drive-icons"
          role="listbox"
          aria-multiselectable
          aria-label={t('drive.items')}
          onPointerDown={marquee.start}
        >
          {folders.map((f) => {
            const key = `f:${f.id}`;
            const marks = groupsOf(tree, f.security);
            return (
              <div
                key={f.id}
                className="drive-icon"
                data-kind="folder"
                {...itemProps(key, `${f.name}, ${t.n('drive.sources', f.total)}`)}
                {...folderDrop(f)}
              >
                <span className="drive-icon-glyph">
                  <FolderGlyph kind={folderKind(f)} colors={marks.map((g) => g.color)} />
                </span>
                <span className="drive-icon-name">{f.name}</span>
                <span className="drive-icon-meta">
                  {marks.length > 0 && <GroupDots groups={marks} max={3} />}
                  {t.n('drive.items.count', f.total)}
                </span>
              </div>
            );
          })}
          {uploads.map((u) => (
            <UploadTile key={u.version_id} u={u} onChanged={onChanged} />
          ))}
          {rows.map((d) => {
            const key = `d:${d.id}`;
            const marks = groupsOf(tree, d.security);
            const date = contentDateText(t, d.content_date);
            const place = where(d);
            return (
              <div
                key={d.id}
                className="drive-icon"
                data-kind="file"
                title={place ? `${d.title}\n${place}` : d.title}
                {...itemProps(key, d.title)}
              >
                <span className="drive-icon-glyph">
                  <FileGlyph format={d.format} />
                  {d.state && d.state !== 'ok' && (
                    <span
                      className={`drive-icon-state tone-${STATE_TONE[d.state] || 'quiet'}`}
                      title={stateName(t, d.state)}
                    >
                      <span className="sr-only">{stateName(t, d.state)}</span>
                    </span>
                  )}
                </span>
                <span className="drive-icon-name">{d.title}</span>
                <span className="drive-icon-meta">
                  {marks.length > 0 && <GroupDots groups={marks} max={3} />}
                  {d.shown === false && <NotShown />}
                  {place ? <span className="drive-icon-where">{place}</span> : date ? date.date : ''}
                </span>
              </div>
            );
          })}
          {marquee.rect && (
            <span
              className="drive-marquee"
              aria-hidden
              style={{
                left: marquee.rect.x,
                top: marquee.rect.y,
                width: marquee.rect.w,
                height: marquee.rect.h,
              }}
            />
          )}
        </div>
      ) : (
        <div ref={box} className="drive-list" onPointerDown={marquee.start}>
          <table className="drive-table" aria-label={t('drive.items')}>
            <thead>
              <tr>
                <th scope="col" className="drive-c-name">
                  {t('drive.col.name')}
                </th>
                <th scope="col" className="drive-c-marks">
                  {t('drive.col.security')}
                </th>
                <th scope="col" className="drive-c-date">
                  {t('drive.col.date')}
                </th>
                <th scope="col" className="drive-c-used num">
                  {t('drive.info.cited')}
                </th>
                <th scope="col" className="drive-c-more">
                  <span className="sr-only">{t('drive.more')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {folders.map((f) => {
                const key = `f:${f.id}`;
                const marks = groupsOf(tree, f.security);
                return (
                  <tr
                    key={f.id}
                    className="drive-row"
                    data-kind="folder"
                    {...itemProps(key, f.name)}
                    {...folderDrop(f)}
                  >
                    <th scope="row" className="drive-c-name">
                      <span className="drive-name">
                        <FolderGlyph kind={folderKind(f)} colors={marks.map((g) => g.color)} size={22} />
                        <Link
                          to={documentsAddress({ ...want, folder: f.id, q: '', group: '', page: 1 })}
                          draggable={false}
                          tabIndex={-1}
                        >
                          {f.name}
                        </Link>
                      </span>
                      <span className="meta">{t.n('drive.items.count', f.total)}</span>
                    </th>
                    <td className="drive-c-marks">{marks.length > 0 && <GroupDots groups={marks} />}</td>
                    <td className="drive-c-date" />
                    <td className="drive-c-used num" />
                    <td className="drive-c-more">{more(key, f.name)}</td>
                  </tr>
                );
              })}
              {uploads.map((u) => (
                <UploadListRow key={u.version_id} u={u} onChanged={onChanged} />
              ))}
              {rows.map((d) => (
                <SourceRow
                  key={d.id}
                  d={d}
                  tree={tree}
                  where={where(d)}
                  itemProps={itemProps(`d:${d.id}`, d.title)}
                  more={more(`d:${d.id}`, d.title)}
                />
              ))}
            </tbody>
          </table>
          {marquee.rect && (
            <span
              className="drive-marquee"
              aria-hidden
              style={{
                left: marquee.rect.x,
                top: marquee.rect.y,
                width: marquee.rect.w,
                height: marquee.rect.h,
              }}
            />
          )}
        </div>
      )}
      {failed && <Empty title={t('drive.failed')} alert />}
      {nothing && (
        <div className="drive-empty">
          <Empty title={empty.title}>{empty.hint}</Empty>
          {empty.actions && <div className="drive-empty-actions">{empty.actions}</div>}
        </div>
      )}
    </div>
  );
}

/**
 * A file handed in that is no source yet. It cannot be opened, moved or chosen until it is one; while it is being
 * read it says so, and one that could not be read offers to be read again or taken back.
 */
function UploadState({ u, onChanged }: { u: UploadRow; onChanged: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const act = (run: () => Promise<unknown>) => async () => {
    setBusy(true);
    try {
      await run();
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  return (
    <span className="drive-upload-state">
      {inFlight(u.state) && <span className="spinner" aria-hidden />}
      <Badge tone={STATE_TONE[u.state] || undefined}>{stateName(t, u.state)}</Badge>
      {!inFlight(u.state) && (
        <span className="drive-upload-actions">
          <button type="button" className="btn small" disabled={busy} onClick={act(() => rereadUpload(u.version_id))}>
            {t('drive.upload.reread')}
          </button>
          <button
            type="button"
            className="btn small ghost"
            disabled={busy}
            onClick={act(() => dropUpload(u.version_id))}
          >
            {t('drive.upload.drop')}
          </button>
        </span>
      )}
    </span>
  );
}

function UploadTile({ u, onChanged }: { u: UploadRow; onChanged: () => void }) {
  const t = useT();
  return (
    <div className="drive-icon" data-kind="upload" data-reading={inFlight(u.state) ? '' : undefined} title={u.filename}>
      <span className="drive-icon-glyph">
        <FileGlyph format={u.format} />
      </span>
      <span className="drive-icon-name">{u.filename}</span>
      <span className="drive-icon-meta">
        {u.shown === false && <NotShown />}
        <UploadState u={u} onChanged={onChanged} />
      </span>
      <span className="sr-only">{t('drive.upload.handedIn')}</span>
    </div>
  );
}

function UploadListRow({ u, onChanged }: { u: UploadRow; onChanged: () => void }) {
  const t = useT();
  return (
    <tr className="drive-row" data-kind="upload" data-reading={inFlight(u.state) ? '' : undefined}>
      <th scope="row" className="drive-c-name">
        <span className="drive-name">
          <FileGlyph format={u.format} size={22} />
          <span>{u.filename}</span>
          <UploadState u={u} onChanged={onChanged} />
        </span>
        <span className="meta">{t('drive.upload.handedIn')}</span>
      </th>
      <td className="drive-c-marks">{u.shown === false && <NotShown />}</td>
      <td className="drive-c-date" />
      <td className="drive-c-used num" />
      <td className="drive-c-more" />
    </tr>
  );
}

function SourceRow({
  d,
  tree,
  where,
  itemProps,
  more,
}: {
  d: DocumentRow;
  tree: DriveTree;
  where: string;
  itemProps: Record<string, unknown>;
  more: ReactNode;
}) {
  const t = useT();
  const date = contentDateText(t, d.content_date);
  const meta = [d.issuer, d.rule_no, where].filter(Boolean).join(' · ');
  const marks = groupsOf(tree, d.security);
  return (
    <tr className="drive-row" data-kind="file" {...itemProps}>
      <th scope="row" className="drive-c-name">
        <span className="drive-name">
          <FileGlyph format={d.format} size={22} />
          <Link to={`/d/${d.id}`} draggable={false} tabIndex={-1}>
            {d.title}
          </Link>
          {d.state && d.state !== 'ok' && <Badge tone={STATE_TONE[d.state]}>{stateName(t, d.state)}</Badge>}
        </span>
        {meta && <span className="meta">{meta}</span>}
      </th>
      <td className="drive-c-marks">
        <span className="drive-c-marks-in">
          {marks.length > 0 && <GroupDots groups={marks} />}
          {d.shown === false && <NotShown />}
        </span>
      </td>
      <td className="drive-c-date">{date ? date.date : ''}</td>
      <td className={`drive-c-used num${d.cited_pages ? '' : ' zero'}`}>
        {d.cited_pages ? (
          <Link to={`/d/${d.id}?view=used`} draggable={false} tabIndex={-1}>
            {t.n('drive.info.pagesOf', d.cited_pages)}
          </Link>
        ) : (
          fmtNum(0)
        )}
      </td>
      <td className="drive-c-more">{more}</td>
    </tr>
  );
}
