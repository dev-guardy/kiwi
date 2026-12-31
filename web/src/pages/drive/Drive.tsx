/**
 * The drive (/docs): where the sources are kept. It is the administrators' place; readers meet sources
 * as original files in search and through what is written from them.
 *
 * Each collection has two areas, side by side in the rail. Files are handed in to the first,
 * "unsorted": dropped loose, or into a folder an administrator made to mark what is dropped in it with
 * security groups. The agents read what waits there and file it into the second, "AI filed": the
 * folders they keep, drawn anew when what arrives no longer fits (server/src/drive/librarian.ts). A
 * source keeps its marks wherever it is filed, and is read by the members of its groups alone (and so
 * is what is written from it). What the agents did, and why, is in the activity beside the folders,
 * and can be taken back. Each security group is a place too, gathering every source marked with it.
 *
 * An administrator works it like a desktop: icons or a list, folders made and named, files and whole
 * folders dropped from the desktop onto the page or onto a folder, things dragged from one folder to
 * another, several selected with the keyboard, the pointer, or a box drawn over them, and what is no
 * longer wanted put in the trash.
 *
 * The page has three columns: the places (the rail), what lies at the place open, and the details of
 * what is selected, or the place's activity. Below 1280 pixels the details are a sheet; below 1024,
 * the rail is one too.
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, type DocumentList } from '../../api';
import { useSession } from '../../app';
import { KiwiMark } from '../../components/brand';
import {
  Eye,
  Folder,
  FolderPlus,
  Grid,
  Inbox,
  Lock,
  Panel,
  Rows,
  Search,
  Shield,
  Trash as TrashIcon,
  Upload,
} from '../../components/icons';
import { Pager } from '../../components/Pager';
import { Sheet } from '../../components/Sheet';
import { Badge, Steady } from '../../components/ui';
import { useSearchTransfer } from '../../handover';
import { type Key, useT } from '../../i18n';
import { duration, Sliding, usePresence } from '../../motion';
import { useRead } from '../../reads';
import {
  DOCUMENT_ORDER,
  type DocumentSort,
  type DocumentsWant,
  DRIVE_READ,
  documentsAddress,
  documentsRead,
  documentsWant,
  TRASH_READ,
} from '../../routes';
import { TYPING_PAUSE_MS, typedSoFar } from '../../typing';
import { fmtNum } from '../../util';
import { every } from '../../visible';
import { useMedia } from '../reading';
import { inFlight } from '../source/words';
import { useFileDrop } from '../upload/drop';
import { folderOf, fromList, type Picking } from '../upload/pick';
import { active, enqueue, useSending } from '../upload/sending';
import { checkFiles, type Skipped } from './check';
import { ConfirmDialog, MoveDialog, message, NameDialog, PurgeDialog, TrashDialog } from './Dialogs';
import { carriesFiles, carriesItems, DRIVE_DRAG, type Dragging, picked, type Target, targetKey } from './dnd';
import { ExtractsView } from './Extracts';
import { Listing, type ViewMode } from './Listing';
import { Menu, type MenuEntry } from './Menu';
import {
  canMoveFolders,
  childrenOf,
  type DriveCollection,
  type DriveFolder,
  type DriveTree,
  fileNow,
  groupsOf,
  keep,
  moveTo,
  moveToCollection,
  pathTo,
  seenWith,
  show,
  split,
  type Trash,
} from './model';
import { Rail } from './Rail';
import { GroupChips, GroupsDialog, SecureFolderDialog, type Securing, SecurityDialog } from './Security';
import { SendDialog, type Showing, ShownDialog } from './Shown';
import { Side } from './Side';
import { SpacesPlace } from './SpacesPlace';
import { TrashView } from './TrashView';
import { Tray } from './Tray';

const SORTS: Array<[DocumentSort, Key]> = [
  ['name', 'docs.order.name'],
  ['issued', 'docs.order.issued'],
  ['cited', 'docs.order.cited'],
];

/** Below these widths the details, then the places too, leave the columns for sheets. */
const SIDE_IN_COLUMNS = '(min-width: 1280px)';
const RAIL_IN_COLUMNS = '(min-width: 1025px)';

/** How the place is shown is the person's, kept on this computer. */
const VIEW_KEY = 'kiwi.drive.view';
function useViewMode(): [ViewMode, (m: ViewMode) => void] {
  const [mode, setMode] = useState<ViewMode>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'icons';
    } catch {
      return 'icons';
    }
  });
  const choose = useCallback((m: ViewMode) => {
    setMode(m);
    try {
      localStorage.setItem(VIEW_KEY, m);
    } catch {
      // A browser that keeps nothing keeps the choice for this visit only.
    }
  }, []);
  return [mode, choose];
}

type Dialog =
  | { kind: 'trash'; keys: string[] }
  | { kind: 'move'; keys: string[] }
  | { kind: 'new' }
  | { kind: 'secureFolder' }
  | { kind: 'security'; what: Securing }
  /** Files dropped or chosen, not sent yet. */
  | { kind: 'send'; picking: Picking; target: Target }
  | { kind: 'shown'; what: Showing }
  | { kind: 'groups' }
  | { kind: 'rename'; folder: DriveFolder }
  | { kind: 'purge'; ids: string[] }
  /** Moving into a folder whose groups the viewer is in none of: what goes in leaves their sight. */
  | { kind: 'blind'; keys: string[]; target: Target };

export function DrivePage() {
  const t = useT();
  const { canUpload, user } = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const asked = useMemo(() => documentsWant(params), [params]);
  const [mode, setMode] = useViewMode();

  const tree = useRead<DriveTree>(DRIVE_READ, { keep: true });
  const cols = tree.data?.collections ?? [];
  // With one collection there is nothing to choose: the drive opens in it.
  const only = cols.length === 1 ? cols[0]!.id : '';
  const want = useMemo(
    () => (only && !asked.collection && !asked.q && asked.place !== 'spaces' ? { ...asked, collection: only } : asked),
    [asked, only],
  );
  const read = documentsRead(want);
  const list = useRead<DocumentList>(read, { keep: true });
  const trash = useRead<Trash>(want.place === 'trash' ? TRASH_READ : null, { keep: true });
  const canChange = !!tree.data?.can_change && canUpload;
  const col: DriveCollection | undefined = cols.find((c) => c.id === want.collection);
  const folder = col?.folders.find((f) => f.id === want.folder);
  const group = want.group ? tree.data?.groups.find((g) => g.id === want.group) : undefined;
  const path = col ? pathTo(col, folder?.id ?? null) : [];
  const searching = !!want.q;
  // Where in the collection: the files handed in, or the folders the agents keep.
  const inInbox = want.place === 'waiting' || folder?.area === 'inbox';
  const marks = groupsOf(tree.data, folder?.security);

  // ── the address ──
  const go = useCallback(
    (change: Partial<DocumentsWant>, replace = false) =>
      navigate(documentsAddress({ ...want, page: 1, ...change }), { replace }),
    [navigate, want],
  );
  const open = useCallback(
    (to: { collection?: string; folder?: string; place?: DocumentsWant['place'] }) =>
      go({
        collection: to.collection ?? col?.id ?? '',
        folder: to.folder ?? '',
        place: to.place ?? '',
        group: '',
        view: '',
        q: '',
      }),
    [go, col?.id],
  );
  const order = (by: DocumentSort) =>
    go(by === want.sort ? { dir: want.dir === 'asc' ? 'desc' : 'asc' } : { sort: by, dir: DOCUMENT_ORDER[by] }, true);

  const placeName =
    want.place === 'trash'
      ? t('drive.trash')
      : group
        ? group.name
        : folder
          ? folder.name
          : inInbox
            ? t('drive.inbox')
            : col
              ? t('drive.filed')
              : t('drive.title');
  useEffect(() => {
    document.title = `${want.place === 'spaces' ? t('spaces.title') : placeName} · ${t('drive.title')} · KiWi`;
  }, [t, placeName, want.place]);

  // ── finding in the collection: typing reaches the address after a pause ──
  const [typed, setTyped] = useState(want.q);
  const find = useRef<HTMLInputElement>(null);
  useSearchTransfer('documents', find, setTyped);
  const sent = useRef(want.q);
  useEffect(() => {
    if (want.q === sent.current) return;
    sent.current = want.q;
    setTyped(want.q);
  }, [want.q]);
  useEffect(() => {
    const wanted = typedSoFar(typed);
    if (wanted === want.q) return;
    const timer = setTimeout(() => {
      sent.current = wanted;
      go({ q: wanted }, true);
    }, TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed, want.q, go]);

  // ── what is at the place open ──
  const folders: DriveFolder[] =
    col && !searching && !want.group && want.place !== 'trash'
      ? childrenOf(col, folder?.id ?? null, inInbox ? 'inbox' : 'tree')
      : [];
  const rows = list.data?.documents ?? [];
  const order_ = useMemo(() => [...folders.map((f) => `f:${f.id}`), ...rows.map((d) => `d:${d.id}`)], [folders, rows]);

  // ── selection ──
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const placeKey = `${col?.id}|${want.folder}|${want.place}|${want.group}|${want.q}|${want.page}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new place starts with nothing selected; the key is what names the place
  useEffect(() => {
    setSelected(new Set());
    setFocused(null);
    anchor.current = null;
  }, [placeKey]);
  const select = useCallback(
    (key: string, how: { toggle?: boolean; range?: boolean } = {}) => {
      setFocused(key);
      if (how.range && anchor.current) {
        const a = order_.indexOf(anchor.current);
        const b = order_.indexOf(key);
        if (a >= 0 && b >= 0) {
          setSelected(new Set(order_.slice(Math.min(a, b), Math.max(a, b) + 1)));
          return;
        }
      }
      anchor.current = key;
      setSelected((now) => {
        if (!how.toggle) return new Set([key]);
        const next = new Set(now);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [order_],
  );
  const selectMany = useCallback((keys: string[]) => {
    setSelected(new Set(keys));
    anchor.current = keys.at(-1) ?? null;
  }, []);
  const clear = () => setSelected(new Set());
  const chosen = [...selected].filter((k) => order_.includes(k));

  // ── reading again while things change ──
  const sending = useSending();
  // Files handed in here and still being read: the place is read again until they are sources.
  const reading = (list.data?.uploads ?? []).some((u) => inFlight(u.state));
  const busy = sending.some(active) || reading || (!!col && col.waiting > 0 && tree.data?.filing === 'agent');
  const reloadAll = useCallback(() => {
    void tree.reload();
    void list.reload();
    if (want.place === 'trash') void trash.reload();
  }, [tree, list, trash, want.place]);
  const reloadRef = useRef(reloadAll);
  reloadRef.current = reloadAll;
  const [activityTick, setActivityTick] = useState(0);
  useEffect(() => {
    if (!busy) return;
    return every(4000, () => {
      reloadRef.current();
      setActivityTick((n) => n + 1);
    });
  }, [busy]);
  const changed = () => {
    reloadAll();
    setActivityTick((n) => n + 1);
  };
  // A file sent is at its place at once: the place is read again the moment a send ends, not at the next tick.
  const sendsEnded = sending.filter((s) => !active(s)).length;
  useEffect(() => {
    if (sendsEnded) reloadRef.current();
  }, [sendsEnded]);

  // ── notes ──
  const [note, setNote] = useState<{ text: string; tone?: 'error' } | null>(null);
  // Said until it has gone: the words stay while the notice leaves.
  const noteShown = usePresence(!!note, 2);
  const lastNote = useRef(note);
  if (note) lastNote.current = note;
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), note.tone === 'error' ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [note]);

  // ── uploading ──
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [capped, setCapped] = useState(0);
  const [trayOpen, setTrayOpen] = useState(false);
  // Each file's fingerprint is checked with the server first: only what it does not have is sent (check.ts).
  const [checking, setChecking] = useState<{ done: number; total: number } | null>(null);
  const [skipped, setSkipped] = useState<Skipped[]>([]);
  const upload = useCallback(
    async (picking: Picking, target: Target, shown: boolean) => {
      const c = cols.find((x) => x.id === target.collection);
      if (!c || picking.picked.length === 0) return;
      // Into the top of the agents' tree means handed in: the agents file it. A folder of theirs is a person's choice.
      const into = target.area === 'tree' && !target.folder ? null : target.folder;
      const secured = into ? c.folders.find((f) => f.id === into && f.area === 'inbox') : undefined;
      setTrayOpen(true);
      const total = picking.picked.length;
      setChecking({ done: 0, total });
      const { send, skipped: passed } = await checkFiles(
        c.id,
        picking.picked,
        (done) => setChecking({ done, total }),
        shown,
      );
      setChecking(null);
      // Here already, and not to be shown from now on: said of the sources they are.
      const here = passed.flatMap((s) => (s.kind === 'kept' && s.sourceId ? [s.sourceId] : []));
      if (here.length)
        await show(here, false).catch((e) => setNote({ text: message(e, t('drive.shown.failed')), tone: 'error' }));
      if (passed.length) setSkipped((now) => [...passed, ...now].slice(0, 200));
      enqueue(
        send.map((p) => ({
          file: p.file,
          path: p.path,
          // The same file dropped twice is sent once (sending.ts, alreadySending).
          hash: `${target.collection}|${into ?? ''}|${p.path}|${p.file.size}|${p.file.lastModified}`,
          collection: { id: c.id, name: c.name },
          folder: into,
          dir: folderOf(p.path),
          shown,
        })),
      );
      setCapped(picking.capped ? picking.picked.length : 0);
      if (secured && send.length && !seenWith(tree.data, secured.security))
        setNote({ text: t.n('drive.secure.blindUpload', send.length) });
    },
    [cols, tree.data, t],
  );
  const here: Target | null =
    col && !want.group && want.place !== 'trash' && !searching
      ? {
          collection: col.id,
          folder: folder?.id ?? null,
          name: folder?.name ?? (inInbox ? t('drive.inbox') : t('drive.filed')),
          area: inInbox ? 'inbox' : 'tree',
        }
      : null;

  // ── actions ──
  const [dialog, setDialog] = useState<Dialog | null>(null);
  /** Files to go to a place: asked first whether they may be shown. More of them while that is asked join the rest. */
  const offer = (picking: Picking, target: Target) => {
    if (picking.picked.length === 0) return;
    setDialog((d) =>
      d?.kind === 'send' && targetKey(d.target) === targetKey(target)
        ? {
            ...d,
            picking: { picked: [...d.picking.picked, ...picking.picked], capped: d.picking.capped || picking.capped },
          }
        : { kind: 'send', picking, target },
    );
  };
  /** What moved away or went to the trash fades where it stood before the place is read again. */
  const leave = (keys: string[], then: () => void) => {
    let any = false;
    for (const k of keys) {
      const el = document.querySelector<HTMLElement>(`[data-item="${CSS.escape(k)}"]`);
      if (el) {
        el.dataset.leaving = '';
        any = true;
      }
    }
    if (any) window.setTimeout(then, duration(2));
    else then();
  };
  const act = async (run: () => Promise<unknown>, done?: 'moved', n?: number, keys: string[] = []) => {
    try {
      await run();
      if (done === 'moved') setNote({ text: t.n('drive.moved', n ?? 0) });
      clear();
      leave(keys, changed);
    } catch (e) {
      setNote({ text: e instanceof ApiError && e.status ? e.message : t('drive.error'), tone: 'error' });
    }
  };
  /** Moved into a place: straight away, or first asked when it is a folder whose groups the viewer is in none of. */
  const moveInto = (keys: string[], target: Target, asked = false) => {
    const c = cols.find((x) => x.id === target.collection);
    const into = target.folder ? c?.folders.find((f) => f.id === target.folder) : undefined;
    if (!asked && into?.area === 'inbox' && split(keys).documents.length && !seenWith(tree.data, into.security)) {
      setDialog({ kind: 'blind', keys, target });
      return;
    }
    void act(
      () => moveTo(target.collection, keys, target.folder ?? (target.area === 'inbox' ? 'inbox' : null)),
      'moved',
      keys.length,
      keys,
    );
  };
  const openItem = (key: string) => {
    if (key.startsWith('f:')) {
      const f = col?.folders.find((x) => x.id === key.slice(2));
      open({ folder: key.slice(2), place: f?.area === 'inbox' ? 'waiting' : '' });
    } else navigate(`/d/${key.slice(2)}`);
  };
  /** The marks of these sources, as they are now, for the dialog that changes them. */
  const securing = (keys: string[]): Securing | null => {
    const docs = split(keys)
      .documents.map((id) => rows.find((r) => r.id === id))
      .filter((r) => !!r);
    return docs.length
      ? {
          kind: 'documents',
          ids: docs.map((d) => d.id),
          titles: docs.map((d) => d.title),
          now: docs.map((d) => d.security ?? []),
        }
      : null;
  };
  /** Whether these sources are shown now, for the dialog that changes it. */
  const showing = (keys: string[]): Showing | null => {
    const docs = split(keys)
      .documents.map((id) => rows.find((r) => r.id === id))
      .filter((r) => !!r);
    return docs.length
      ? { ids: docs.map((d) => d.id), titles: docs.map((d) => d.title), now: docs.map((d) => d.shown !== false) }
      : null;
  };
  const [menu, setMenu] = useState<{ x: number; y: number; keys: string[] } | null>(null);
  const menuFor = (keys: string[]): MenuEntry[] => {
    if (!col) return [];
    const { folders: fs, documents: ds } = split(keys);
    const one = keys.length === 1 ? keys[0]! : null;
    const theFolder = one?.startsWith('f:') ? col.folders.find((f) => `f:${f.id}` === one) : undefined;
    const theirs = keys.some((k) =>
      k.startsWith('f:')
        ? col.folders.find((f) => `f:${f.id}` === k)?.made_by === 'agent'
        : rows.find((r) => `d:${r.id}` === k)?.filed_by === 'agent',
    );
    const secure = securing(keys);
    const shownNow = showing(keys);
    const filed = !inInbox && !want.group;
    return [
      one && { label: t('drive.open'), run: () => openItem(one) },
      canChange &&
        theFolder && { label: t('drive.rename'), run: () => setDialog({ kind: 'rename', folder: theFolder }) },
      canChange && { label: t('drive.move'), run: () => setDialog({ kind: 'move', keys }) },
      canChange &&
        secure &&
        fs.length === 0 && {
          label: t('drive.security.menu'),
          run: () => setDialog({ kind: 'security', what: secure }),
        },
      canChange &&
        shownNow &&
        fs.length === 0 && {
          label: t('drive.shown.menu'),
          run: () => setDialog({ kind: 'shown', what: shownNow }),
        },
      canChange &&
        theFolder?.area === 'inbox' && {
          label: t('drive.security.menu'),
          run: () => setDialog({ kind: 'security', what: { kind: 'folder', folder: theFolder } }),
        },
      canChange &&
        filed &&
        (theirs
          ? { label: t('drive.keep'), run: () => void act(() => keep(col.id, keys, 'person')) }
          : { label: t('drive.release'), run: () => void act(() => keep(col.id, keys, 'agent')) }),
      canChange &&
        (fs.length > 0 || ds.length > 0) && {
          label: t('drive.toTrash'),
          danger: true,
          run: () => setDialog({ kind: 'trash', keys }),
        },
    ].filter((x): x is MenuEntry => !!x);
  };

  // ── dragging ──
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const takes = useCallback(
    (d: Dragging, target: Target) => {
      const c = cols.find((x) => x.id === target.collection);
      if (!c || !tree.data || d.collection !== target.collection) return false;
      const { folders: moving } = split(d.keys);
      return canMoveFolders(tree.data, c, moving, target.folder, target.area);
    },
    [cols, tree.data],
  );
  const dropProps = (target: Target) => {
    const id = targetKey(target);
    return {
      'data-drop': over === id ? 'on' : undefined,
      onDragOver: (e: React.DragEvent) => {
        if (!canChange) return;
        if (carriesItems(e)) {
          if (!dragging || !takes(dragging, target)) return;
          e.dataTransfer.dropEffect = 'move';
        } else if (carriesFiles(e)) e.dataTransfer.dropEffect = 'copy';
        else return;
        e.preventDefault();
        e.stopPropagation();
        if (over !== id) setOver(id);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === id ? null : o));
      },
      onDrop: (e: React.DragEvent) => {
        if (!canChange) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(null);
        if (carriesItems(e) && dragging) {
          const d = dragging;
          setDragging(null);
          if (takes(d, target)) moveInto(d.keys, target);
        } else if (carriesFiles(e)) void picked(e).then((p) => offer(p, target));
      },
    };
  };
  const dragProps = (key: string) =>
    canChange && col
      ? {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            const keys = selected.has(key) ? chosen : [key];
            if (!selected.has(key)) setSelected(new Set([key]));
            e.dataTransfer.setData(DRIVE_DRAG, JSON.stringify({ collection: col.id, keys }));
            e.dataTransfer.effectAllowed = 'move';
            setDragging({ collection: col.id, keys });
          },
          onDragEnd: () => {
            setDragging(null);
            setOver(null);
          },
        }
      : {};
  // Files dragged in from the desktop anywhere over the page: the place open takes them unless a folder does.
  const filesOver = useFileDrop(canChange && !!here, (p) => here && offer(p, here));

  // ── keyboard, over the folders and sources of the place ──
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
    const at = focused ? order_.indexOf(focused) : -1;
    // In icons, up and down go by a row of the grid; in a list, by one.
    const perRow = (() => {
      if (mode !== 'icons') return 1;
      const tiles = [...document.querySelectorAll<HTMLElement>('.drive-icons [data-item]')];
      const top = tiles[0]?.offsetTop;
      return Math.max(1, tiles.filter((x) => x.offsetTop === top).length);
    })();
    const move = (to: number) => {
      const key = order_[Math.max(0, Math.min(order_.length - 1, to))];
      if (!key) return;
      e.preventDefault();
      if (e.shiftKey) select(key, { range: true });
      else setFocused(key);
      document.querySelector<HTMLElement>(`[data-item="${CSS.escape(key)}"]`)?.focus();
    };
    if (e.key === 'ArrowRight') move(at + 1);
    else if (e.key === 'ArrowLeft') move(at - 1);
    else if (e.key === 'ArrowDown') move(at < 0 ? 0 : at + perRow);
    else if (e.key === 'ArrowUp') move(at - perRow);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(order_.length - 1);
    else if (e.key === ' ' && focused) {
      e.preventDefault();
      select(focused, { toggle: true });
    } else if (e.key === 'Enter' && focused) {
      e.preventDefault();
      openItem(focused);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && canChange && (chosen.length || focused)) {
      e.preventDefault();
      setDialog({ kind: 'trash', keys: chosen.length ? chosen : [focused!] });
    } else if (e.key === 'F2' && canChange && focused?.startsWith('f:')) {
      const f = col?.folders.find((x) => `f:${x.id}` === focused);
      if (f) {
        e.preventDefault();
        setDialog({ kind: 'rename', folder: f });
      }
    } else if (e.key === 'Escape' && selected.size) {
      e.preventDefault();
      clear();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a' && order_.length) {
      e.preventDefault();
      setSelected(new Set(order_));
    }
  };

  // ── the columns ──
  const sideInColumns = useMedia(SIDE_IN_COLUMNS);
  const railInColumns = useMedia(RAIL_IN_COLUMNS);
  // The list of the collections and the trash have nothing to tell beside them.
  const alone = (!col && !searching && !want.group) || want.place === 'trash';
  const [sideOpen, setSideOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const one = chosen.length === 1 ? chosen[0]! : null;
  const oneRow = one?.startsWith('d:') ? rows.find((r) => `d:${r.id}` === one) : undefined;
  const side = (
    <Side
      tree={tree.data}
      // Found across every collection, a source is told of as one of its own.
      col={col ?? cols.find((c) => c.id === oneRow?.collection_id)}
      folder={folder}
      place={want.place}
      selected={one}
      row={oneRow}
      chosenFolder={one?.startsWith('f:') ? col?.folders.find((f) => `f:${f.id}` === one) : undefined}
      tick={activityTick}
      canChange={canChange}
      onChanged={changed}
      onOpen={(to) => open(to)}
      onNote={setNote}
      onSecure={(what) => setDialog({ kind: 'security', what })}
      onShow={(what) => setDialog({ kind: 'shown', what })}
    />
  );
  const rail = tree.data && (
    <Rail
      tree={tree.data}
      want={want}
      col={col}
      canChange={canChange}
      dropProps={dropProps}
      onGo={() => setRailOpen(false)}
      onGroups={() => setDialog({ kind: 'groups' })}
    />
  );

  const count =
    want.place === 'trash'
      ? (trash.data?.items.length ?? 0)
      : group || searching
        ? (list.data?.total ?? 0)
        : folder
          ? folder.total
          : col
            ? inInbox
              ? col.waiting
              : col.sources
            : cols.reduce((s, c) => s + (inInbox ? 0 : c.sources) + c.waiting, 0);
  // Files handed in here and not sources yet are listed with the place, so they count with it.
  const handedIn = want.place === 'trash' || group || searching ? 0 : (list.data?.uploads?.length ?? 0);
  const pages = list.data ? Math.ceil(list.data.total / list.data.size) : 0;
  const canArrange = canChange && !!user?.is_admin;
  const filing = tree.data?.filing === 'agent';
  // Asked for by hand, a round needs what any round does: a model, and agents at work.
  const canFileNow = filing && !tree.data?.filing_waits;

  // What the place is, said under its name.
  const about: ReactNode = group
    ? t.n('drive.group.lead', group.members)
    : want.place === 'trash'
      ? null
      : folder?.area === 'inbox'
        ? marks.length
          ? t('drive.secure.folderLead', { names: marks.map((g) => g.name).join(', ') })
          : t('drive.secure.noGroups')
        : folder
          ? folder.about || null
          : inInbox
            ? `${t('drive.inbox.lead')}${filing ? '' : ` · ${t('drive.waiting.people')}`}`
            : col && !searching
              ? t('drive.filed.lead')
              : null;

  // What an empty place says, and offers to do.
  const uploadButton = canChange && here && (
    <UploadButton onFiles={() => filesInput.current?.click()} onFolder={() => folderInput.current?.click()} />
  );
  const empty = searching
    ? { title: t('drive.noMatch') }
    : group
      ? { title: t('drive.group.empty'), hint: t('drive.group.empty.hint') }
      : folder?.area === 'inbox'
        ? { title: t('drive.empty.folder'), hint: t('drive.secure.empty.hint'), actions: uploadButton }
        : inInbox
          ? {
              title: t('drive.empty.waiting'),
              hint: t('drive.empty.waiting.hint'),
              actions: canChange && (
                <>
                  <button type="button" className="btn small" onClick={() => setDialog({ kind: 'secureFolder' })}>
                    <Shield size={15} /> {t('drive.secure.new')}
                  </button>
                  {uploadButton}
                </>
              ),
            }
          : folder
            ? {
                title: t('drive.empty.folder'),
                hint: canChange ? t('drive.empty.folder.hint') : undefined,
                actions: uploadButton,
              }
            : { title: t('drive.empty.filed'), hint: t('drive.empty.filed.hint') };

  // The place's own tools: what it is for, beside its name; what is done now and then, at the end of its bar.
  const canTool = canChange && !!col && !searching && !want.group && want.place !== 'trash';
  const secondary: ReactNode = canTool && col && (
    <>
      {!inInbox && !folder && !want.view && canArrange && !tree.data?.filing_waits && col.sources > 0 && (
        <button
          type="button"
          className="btn small quiet"
          title={t('drive.arrange.hint')}
          onClick={() => void act(() => fileNow(col.id, true)).then(() => setNote({ text: t('drive.queued') }))}
        >
          <KiwiMark size={14} /> {t('drive.arrangeNow')}
        </button>
      )}
      {inInbox && !folder && canFileNow && col.waiting > 0 && (
        <button
          type="button"
          className="btn small quiet"
          onClick={() => void act(() => fileNow(col.id)).then(() => setNote({ text: t('drive.queued') }))}
        >
          <KiwiMark size={14} /> {t('drive.fileNow')}
        </button>
      )}
    </>
  );
  const primary: ReactNode = canTool && (
    <div className="drive-actions">
      {secondary}
      {inInbox && !folder && (
        <button type="button" className="btn small" onClick={() => setDialog({ kind: 'secureFolder' })}>
          <Shield size={15} /> {t('drive.secure.new')}
        </button>
      )}
      {folder?.area === 'inbox' && (
        <button
          type="button"
          className="btn small"
          onClick={() => setDialog({ kind: 'security', what: { kind: 'folder', folder } })}
        >
          <Shield size={15} /> {t('drive.security.change')}
        </button>
      )}
      {!inInbox && !want.view && (
        <button type="button" className="btn small" onClick={() => setDialog({ kind: 'new' })}>
          <FolderPlus size={15} /> {t('drive.newFolder')}
        </button>
      )}
      {!want.view && uploadButton}
    </div>
  );
  const titleIcon =
    want.place === 'trash' ? (
      <TrashIcon size={22} />
    ) : group ? (
      <span className={`group-dot is-large tag-${group.color}`} />
    ) : folder?.area === 'inbox' ? (
      <Lock size={21} />
    ) : folder ? (
      <Folder size={22} />
    ) : inInbox ? (
      <Inbox size={22} />
    ) : col ? (
      <KiwiMark size={22} />
    ) : null;

  const groupsDialog = dialog?.kind === 'groups' && tree.data && (
    <GroupsDialog tree={tree.data} onClose={() => setDialog(null)} onTreeChanged={() => tree.reload()} />
  );
  const railSheet = !railInColumns && (
    <Sheet
      open={railOpen}
      onClose={() => setRailOpen(false)}
      side="left"
      modal
      label={t('drive.tree')}
      className="drive-sheet"
    >
      {rail}
    </Sheet>
  );

  // Not the wiki's sources: nothing of theirs is picked, dropped or filed there.
  if (want.place === 'spaces')
    return (
      <div className="page wide drive-page">
        <div className="drive is-alone">
          {railInColumns && (
            <aside className="drive-rail" aria-label={t('drive.tree')}>
              {rail}
            </aside>
          )}
          <SpacesPlace want={want} go={go} openRail={railInColumns ? undefined : () => setRailOpen(true)} />
        </div>
        {railSheet}
        {groupsDialog}
      </div>
    );

  return (
    <div className="page wide drive-page">
      <div className={`drive${alone ? ' is-alone' : ''}`} data-dragging={dragging ? '' : undefined}>
        {railInColumns && (
          <aside className="drive-rail" aria-label={t('drive.tree')}>
            {rail}
          </aside>
        )}
        <section className="drive-main" aria-labelledby="drive-title" onKeyDown={onKeyDown}>
          {col && (want.place || folder || !searching) && (
            <nav className="drive-crumbs" aria-label={t('drive.crumbs')}>
              <ol>
                {cols.length > 1 && (
                  <li>
                    <Link to="/docs">{t('drive.home')}</Link>
                  </li>
                )}
                {cols.length > 1 && (
                  <li>
                    <Link
                      to={documentsAddress({ ...want, folder: '', place: '', group: '', view: '', q: '', page: 1 })}
                    >
                      {col.name}
                    </Link>
                  </li>
                )}
                {(folder || want.view) && (
                  <li
                    {...(canChange
                      ? dropProps({
                          collection: col.id,
                          folder: null,
                          name: t(inInbox ? 'drive.inbox' : 'drive.filed'),
                          area: inInbox ? 'inbox' : 'tree',
                        })
                      : {})}
                  >
                    <Link
                      to={documentsAddress({
                        ...want,
                        folder: '',
                        place: inInbox ? 'waiting' : '',
                        group: '',
                        view: '',
                        q: '',
                        page: 1,
                      })}
                    >
                      {t(inInbox ? 'drive.inbox' : 'drive.filed')}
                    </Link>
                  </li>
                )}
                {path.slice(0, -1).map((f) => (
                  <li
                    key={f.id}
                    {...(canChange ? dropProps({ collection: col.id, folder: f.id, name: f.name, area: f.area }) : {})}
                  >
                    <Link to={documentsAddress({ ...want, folder: f.id, group: '', view: '', q: '', page: 1 })}>
                      {f.name}
                    </Link>
                  </li>
                ))}
              </ol>
            </nav>
          )}
          <header className="drive-head">
            <div className="drive-title">
              <h1 id="drive-title">
                {titleIcon && (
                  <span className="drive-title-icon" aria-hidden>
                    {titleIcon}
                  </span>
                )}
                <span>{placeName}</span>
              </h1>
              <span className="docs-n" aria-hidden>
                {fmtNum(count + handedIn)}
              </span>
              {folder?.area === 'inbox' && <GroupChips tree={tree.data} ids={folder.security} />}
              {folder && folder.area === 'tree' && (
                <span
                  className="drive-by"
                  title={t(folder.made_by === 'agent' ? 'drive.by.agent.hint' : 'drive.by.person.hint')}
                >
                  {t(folder.made_by === 'agent' ? 'drive.by.agent' : 'drive.by.person')}
                </span>
              )}
              {group && !group.mine && <Badge tone="warn">{t('drive.groups.notMineShort')}</Badge>}
              {primary}
            </div>
            {about && <p className="drive-about">{about}</p>}
            {col && !inInbox && !want.group && want.place !== 'trash' && !searching && (
              <Sliding className="tabs drive-views" aria-label={t('drive.view.label')}>
                {(['', 'figures', 'tables'] as const).map((v) => (
                  <Link
                    key={v || 'sources'}
                    to={documentsAddress({ ...want, view: v, page: 1 })}
                    replace
                    className={want.view === v ? 'active' : ''}
                    aria-current={want.view === v ? 'page' : undefined}
                  >
                    <Steady
                      text={t(
                        v === 'figures'
                          ? 'drive.view.figures'
                          : v === 'tables'
                            ? 'drive.view.tables'
                            : 'drive.view.sources',
                      )}
                    />
                  </Link>
                ))}
              </Sliding>
            )}
            {chosen.length > 0 && canChange && col ? (
              <div className="drive-bar drive-chosen" role="toolbar" aria-label={t.n('drive.selected', chosen.length)}>
                <span className="drive-chosen-n" aria-live="polite">
                  {t.n('drive.selected', chosen.length)}
                </span>
                <button type="button" className="btn small" onClick={() => setDialog({ kind: 'move', keys: chosen })}>
                  {t('drive.move')}
                </button>
                {(() => {
                  const what = securing(chosen);
                  const now = showing(chosen);
                  return (
                    what &&
                    now &&
                    split(chosen).folders.length === 0 && (
                      <>
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => setDialog({ kind: 'security', what })}
                        >
                          <Shield size={15} /> {t('drive.security.menu')}
                        </button>
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => setDialog({ kind: 'shown', what: now })}
                        >
                          <Eye closed={!now.now.every(Boolean)} size={15} /> {t('drive.shown.menu')}
                        </button>
                      </>
                    )
                  );
                })()}
                {menuFor(chosen)
                  .filter((m) => m.label === t('drive.keep') || m.label === t('drive.release'))
                  .map((m) => (
                    <button key={m.label} type="button" className="btn small" onClick={m.run}>
                      {m.label}
                    </button>
                  ))}
                <button
                  type="button"
                  className="btn small danger"
                  onClick={() => setDialog({ kind: 'trash', keys: chosen })}
                >
                  {t('drive.toTrash')}
                </button>
                <button type="button" className="btn small quiet" onClick={clear}>
                  {t('drive.select.clear')}
                </button>
              </div>
            ) : (
              <div className="drive-bar">
                {!railInColumns && (
                  <button type="button" className="btn small" onClick={() => setRailOpen(true)}>
                    <Folder size={15} /> {t('drive.tree.open')}
                  </button>
                )}
                {(col || cols.length > 1) && want.place !== 'trash' && (
                  <label className="field docs-find drive-find">
                    <Search size={15} />
                    <input
                      ref={find}
                      type="search"
                      name="q"
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      placeholder={t('drive.find.short')}
                      aria-label={t('drive.find')}
                    />
                  </label>
                )}
                {read && !want.view && (
                  <Sliding className="segmented drive-order" role="group" aria-label={t('docs.sort')}>
                    {SORTS.map(([by, label]) => (
                      <button
                        key={by}
                        type="button"
                        aria-pressed={want.sort === by}
                        data-dir={want.sort === by ? want.dir : DOCUMENT_ORDER[by]}
                        onClick={() => order(by)}
                      >
                        <Steady text={t(label)} />
                      </button>
                    ))}
                  </Sliding>
                )}
                {want.place !== 'trash' && !want.view && (col || searching || want.group) && (
                  <Sliding className="segmented drive-mode" role="group" aria-label={t('drive.mode')}>
                    <button
                      type="button"
                      aria-pressed={mode === 'icons'}
                      title={t('drive.mode.icons')}
                      onClick={() => setMode('icons')}
                    >
                      <Grid size={15} />
                      <span className="sr-only">{t('drive.mode.icons')}</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={mode === 'list'}
                      title={t('drive.mode.list')}
                      onClick={() => setMode('list')}
                    >
                      <Rows size={15} />
                      <span className="sr-only">{t('drive.mode.list')}</span>
                    </button>
                  </Sliding>
                )}
                <span className="drive-bar-gap" />
                {!sideInColumns && !alone && (
                  <button
                    type="button"
                    className="btn small"
                    aria-label={t('drive.panel.open')}
                    onClick={() => setSideOpen(true)}
                  >
                    <Panel size={15} /> {t(one ? 'drive.details' : 'drive.activity')}
                  </button>
                )}
              </div>
            )}
          </header>

          {want.view && col && !inInbox && !want.group && want.place !== 'trash' && !searching ? (
            <ExtractsView col={col} folder={folder?.id ?? null} view={want.view} />
          ) : want.place === 'trash' ? (
            <TrashView
              trash={trash}
              cols={cols}
              onChanged={changed}
              onNote={setNote}
              onPurge={(ids) => setDialog({ kind: 'purge', ids })}
            />
          ) : (
            <Listing
              tree={tree.data}
              cols={cols}
              col={col}
              want={want}
              mode={mode}
              folders={folders}
              list={list}
              asked={!!read}
              selected={selected}
              focused={focused}
              canChange={canChange}
              searching={searching}
              filesOver={filesOver}
              here={here}
              empty={empty}
              onSelect={select}
              onSelectMany={selectMany}
              onFocusItem={setFocused}
              onOpen={openItem}
              onMenu={(x, y, key) => {
                const keys = selected.has(key) ? chosen : [key];
                if (!selected.has(key)) select(key);
                setMenu({ x, y, keys });
              }}
              dropProps={dropProps}
              dragProps={dragProps}
              onChanged={changed}
            />
          )}
          {read && pages > 1 && (
            <Pager page={want.page} pages={pages} onPage={(n) => go({ page: n })} label={t('docs.pager')} />
          )}
        </section>
        {sideInColumns && !alone && <aside className="drive-side">{side}</aside>}
      </div>

      {railSheet}
      {!sideInColumns && (
        <Sheet
          open={sideOpen}
          onClose={() => setSideOpen(false)}
          side="right"
          modal
          label={t(one ? 'drive.details' : 'drive.activity')}
          className="drive-sheet"
        >
          {side}
        </Sheet>
      )}

      <input
        ref={filesInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files && here) offer(fromList(e.target.files), here);
          e.target.value = '';
        }}
      />
      <input
        ref={(el) => {
          folderInput.current = el;
          // Not a property React knows: a folder is chosen whole, its files with their paths inside it.
          el?.setAttribute('webkitdirectory', '');
        }}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files && here) offer(fromList(e.target.files), here);
          e.target.value = '';
        }}
      />

      {menu && <Menu x={menu.x} y={menu.y} entries={menuFor(menu.keys)} onClose={() => setMenu(null)} />}
      {dialog?.kind === 'trash' && col && (
        <TrashDialog
          col={col}
          keys={dialog.keys}
          rows={rows}
          days={tree.data?.trash_days ?? 30}
          onClose={() => setDialog(null)}
          onDone={(n) => {
            const gone = dialog.keys;
            setDialog(null);
            setNote({ text: t.n('drive.trash.done', n) });
            clear();
            leave(gone, changed);
          }}
        />
      )}
      {dialog?.kind === 'move' && col && tree.data && (
        <MoveDialog
          tree={tree.data}
          col={col}
          keys={dialog.keys}
          from={folder?.id ?? null}
          fromArea={inInbox ? 'inbox' : 'tree'}
          admin={!!user?.is_admin}
          onClose={() => setDialog(null)}
          onMove={(to) => {
            const keys = dialog.keys;
            setDialog(null);
            if (to.collection === col.id) moveInto(keys, to);
            else
              void act(
                async () => {
                  const r = await moveToCollection(keys, to.collection, to.folder);
                  if (r.skipped.length) setNote({ text: t.n('drive.moveTo.skipped', r.skipped.length) });
                },
                'moved',
                keys.length,
                keys,
              );
          }}
        />
      )}
      {dialog?.kind === 'blind' && (
        <ConfirmDialog
          title={t('drive.secure.blind.title')}
          body={t('drive.secure.blind.body', { name: dialog.target.name })}
          confirm={t('drive.secure.blind.confirm')}
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const d = dialog;
            setDialog(null);
            moveInto(d.keys, d.target, true);
          }}
        />
      )}
      {(dialog?.kind === 'new' || dialog?.kind === 'rename') && col && (
        <NameDialog
          col={col}
          parent={folder?.area === 'tree' ? folder.id : null}
          folder={dialog.kind === 'rename' ? dialog.folder : undefined}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            changed();
          }}
        />
      )}
      {dialog?.kind === 'secureFolder' && col && tree.data && (
        <SecureFolderDialog
          tree={tree.data}
          col={col}
          onClose={() => setDialog(null)}
          onTreeChanged={() => tree.reload()}
          onDone={(f) => {
            setDialog(null);
            changed();
            setNote({ text: t('drive.secure.made', { name: f.name }) });
          }}
        />
      )}
      {dialog?.kind === 'security' && col && tree.data && (
        <SecurityDialog
          tree={tree.data}
          col={col}
          what={dialog.what}
          onClose={() => setDialog(null)}
          onTreeChanged={() => tree.reload()}
          onDone={(r) => {
            setDialog(null);
            changed();
            setNote({
              text: r.articles ? t.n('drive.security.doneWithPages', r.articles) : t('drive.security.done'),
            });
          }}
        />
      )}
      {dialog?.kind === 'send' && (
        <SendDialog
          picking={dialog.picking}
          target={dialog.target}
          onClose={() => setDialog(null)}
          onSend={(shown) => {
            const d = dialog;
            setDialog(null);
            void upload(d.picking, d.target, shown);
          }}
        />
      )}
      {dialog?.kind === 'shown' && (
        <ShownDialog
          what={dialog.what}
          onClose={() => setDialog(null)}
          onDone={(shown) => {
            setDialog(null);
            changed();
            setNote({ text: t(shown ? 'drive.shown.done.on' : 'drive.shown.done.off') });
          }}
        />
      )}
      {groupsDialog}
      {dialog?.kind === 'purge' && (
        <PurgeDialog
          ids={dialog.ids}
          trash={trash.data}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            changed();
          }}
        />
      )}
      <Tray
        open={trayOpen}
        onClose={() => {
          setTrayOpen(false);
          setSkipped([]);
        }}
        capped={capped}
        checking={checking}
        skipped={skipped}
        onRestored={(text) => {
          setNote({ text });
          changed();
        }}
      />
      {noteShown.shown && lastNote.current && (
        <div
          className={`drive-note${lastNote.current.tone === 'error' ? ' error' : ''}`}
          role="status"
          data-leaving={noteShown.leaving || undefined}
        >
          {lastNote.current.text}
        </div>
      )}
    </div>
  );
}

/** Upload: files, or a whole folder with the folders inside it. */
function UploadButton({ onFiles, onFolder }: { onFiles: () => void; onFolder: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="drive-upload" ref={box}>
      <button
        type="button"
        className="btn small primary"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
      >
        <Upload size={15} /> {t('drive.upload')}
      </button>
      {open && (
        <div className="drive-menu drive-upload-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onFiles();
            }}
          >
            {t('drive.upload.files')}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onFolder();
            }}
          >
            {t('drive.upload.folder')}
          </button>
        </div>
      )}
    </div>
  );
}
