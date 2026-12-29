/**
 * The first page of a space (space.ts): what it is for, a search of it, its files with where each one stands, and what
 * the agents wrote from them. Files are added by choosing them or by dropping them anywhere on the page. A file is
 * usable once it has been read; the page says when the last of those on their way has been, for whoever waited, and
 * goes on saying what is still being written.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { articlePath } from '../address';
import type { EventRow } from '../api';
import { useSession } from '../app';
import { Check, More, Plus, Trash as TrashIcon, Upload, Users } from '../components/icons';
import { SearchBox } from '../components/SearchBox';
import { Empty, SkeletonRows, Time } from '../components/ui';
import { type Key, type Translate, useT } from '../i18n';
import { usePresence } from '../motion';
import { useRead } from '../reads';
import { spaceRead, TRASH_READ } from '../routes';
import { SPACE } from '../space';
import { fmtBytes, fmtNum } from '../util';
import { every } from '../visible';
import { checkFiles, type Skipped } from './drive/check';
import { ConfirmDialog, message, PurgeDialog } from './drive/Dialogs';
import { Menu, type MenuEntry } from './drive/Menu';
import { dropUpload, rereadUpload, type Trash, toTrash } from './drive/model';
import { TrashView } from './drive/TrashView';
import { Tray } from './drive/Tray';
import { AboutDialog } from './spaces/About';
import { FileRows } from './spaces/FileRows';
import { MembersSheet } from './spaces/Members';
import { dropMember, removeSpace, type SpaceFile, type SpaceView, underWay, usable } from './spaces/model';
import { useFileDrop } from './upload/drop';
import { type Formats, familiesOf } from './upload/formats';
import { folderOf, fromList, type Picking } from './upload/pick';
import { active, enqueue, useSending } from './upload/sending';
import '../social.css';
import '../sources.css';
import '../spaces.css';

type Asking =
  { kind: 'about' } | { kind: 'remove' } | { kind: 'file'; file: SpaceFile } | { kind: 'purge'; ids: string[] };

export function SpaceHomePage() {
  const t = useT();
  const { user } = useSession();
  const { data: view, error, reload } = useRead<SpaceView>(spaceRead(SPACE!), { keep: true });
  const sending = useSending();
  const files = view?.files ?? [];
  const canChange = !!view && view.space.role !== 'reader';
  const name = view?.space.name ?? '';
  useEffect(() => {
    if (name) document.title = `${name} · KiWi`;
  }, [name]);

  // ── read again while something is on its way ──
  const moving = files.some(underWay);
  const writing = files.some((f) => f.writing);
  const beat = sending.some(active) || moving ? 2500 : writing ? 8000 : 30_000;
  useEffect(() => every(beat, () => void reload()), [beat, reload]);
  const sent = sending.filter((s) => !active(s)).length;
  useEffect(() => {
    if (sent) void reload();
  }, [sent, reload]);
  const news = useBecameUsable(view?.files);

  // ── adding files ──
  const [skipped, setSkipped] = useState<Skipped[]>([]);
  const [checking, setChecking] = useState<{ done: number; total: number } | null>(null);
  const [capped, setCapped] = useState(0);
  const [tray, setTray] = useState(false);
  const add = async (p: Picking) => {
    if (!view || p.picked.length === 0) return;
    news.clear();
    setTray(true);
    const total = p.picked.length;
    setChecking({ done: 0, total });
    const { send, skipped: passed } = await checkFiles(view.space.id, p.picked, (done) => setChecking({ done, total }));
    setChecking(null);
    if (passed.length) setSkipped((now) => [...passed, ...now].slice(0, 200));
    enqueue(
      send.map((f) => ({
        file: f.file,
        path: f.path,
        // The same file dropped twice is sent once (sending.ts, alreadySending).
        hash: `${view.space.id}|${f.path}|${f.file.size}|${f.file.lastModified}`,
        collection: { id: view.space.id, name: view.space.name },
        folder: null,
        dir: folderOf(f.path),
      })),
    );
    setCapped(p.capped ? total : 0);
  };
  const [note, setNote] = useNote();
  const over = useFileDrop(
    canChange,
    (p) => void add(p),
    () => setNote({ text: t('files.drop.failed'), tone: 'error' }),
  );
  const choose = useRef<HTMLInputElement>(null);

  // ── what is done with a file, and with the space ──
  const [asking, setAsking] = useState<Asking | null>(null);
  const [sharing, setSharing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useRef(() => setMenu(null)).current;
  const [trashOpen, setTrashOpen] = useState(false);
  const trash = useRead<Trash>(canChange ? TRASH_READ : null, { keep: true });
  const act = async (run: () => Promise<unknown>, said?: string) => {
    try {
      await run();
      if (said) setNote({ text: said });
      void reload();
      void trash.reload();
    } catch (e) {
      setNote({ text: message(e, t('spaces.error')), tone: 'error' });
    }
  };
  const reread = (f: SpaceFile) =>
    void act(() => rereadUpload(f.version_id), t('space.file.rereading', { name: f.title }));
  // Only the file shown goes: with an earlier version of it here, that one is in force again.
  const remove = (f: SpaceFile) =>
    void act(
      () =>
        f.document_id && !f.earlier.length ? toTrash(view!.space.id, [`d:${f.document_id}`]) : dropUpload(f.version_id),
      f.document_id ? t('space.file.removed') : undefined,
    );

  if (error && !view)
    return (
      <div className="wiki-home">
        <Empty title={t('space.failed')} alert page />
      </div>
    );
  if (!view)
    return (
      <div className="wiki-home">
        <SkeletonRows rows={5} />
      </div>
    );
  const { space, members } = view;
  const owner = space.role === 'owner';
  const me = `user:${user?.id}`;
  const entries: MenuEntry[] = owner
    ? [
        { label: t('space.about.change'), run: () => setAsking({ kind: 'about' }) },
        { label: t('space.remove'), run: () => setAsking({ kind: 'remove' }), danger: true },
      ]
    : members.some((m) => m.principal === me)
      ? [{ label: t('space.leave'), run: () => void act(() => dropMember(space.id, me)).then(out), danger: true }]
      : [];
  const empty = files.length === 0 && !sending.some(active);
  const trashed = trash.data?.items.length ?? 0;
  return (
    <div className="wiki-home space-home">
      <header className="place-head">
        <div className="place-title">
          <h1>{space.name}</h1>
          {space.description && <p className="place-sub">{space.description}</p>}
        </div>
        <div className="space-tools">
          <button type="button" className="btn" onClick={() => setSharing(true)}>
            <Users size={15} /> {members.length > 1 ? t.n('space.shared', members.length) : t('space.share')}
          </button>
          {canChange && !empty && (
            <button type="button" className="btn primary" onClick={() => choose.current?.click()}>
              <Plus size={15} /> {t('space.add')}
            </button>
          )}
          {entries.length > 0 && (
            <button
              type="button"
              className="btn icon-only"
              aria-haspopup="menu"
              aria-label={t('space.more')}
              title={t('space.more')}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setMenu({ x: r.right, y: r.bottom + 4 });
              }}
            >
              <More size={16} />
            </button>
          )}
        </div>
      </header>
      {space.as_admin && <p className="spaces-note space-as-admin">{t('space.asAdmin')}</p>}

      {files.some(usable) && (
        <div className="space-ask">
          <SearchBox large />
        </div>
      )}
      <Standing files={files} news={news.n} onSeen={news.clear} />

      {empty ? (
        <FirstFiles canChange={canChange} onChoose={() => choose.current?.click()} />
      ) : (
        <div className="wiki-body">
          <div className="wiki-main">
            <section className="tile" aria-labelledby="space-files">
              <FileRows
                files={files}
                most={view.files_most}
                canChange={canChange}
                onReread={reread}
                onRemove={(file) => setAsking({ kind: 'file', file })}
              />
            </section>
            {trashed > 0 && (
              <button
                type="button"
                className="btn small quiet space-trash-open"
                aria-expanded={trashOpen}
                onClick={() => setTrashOpen((o) => !o)}
              >
                <TrashIcon size={14} /> {t('drive.trash')} {fmtNum(trashed)}
              </button>
            )}
            {trashOpen && trashed > 0 && (
              <TrashView
                trash={trash}
                cols={[]}
                onChanged={() => {
                  void reload();
                  void trash.reload();
                }}
                onNote={setNote}
                onPurge={(ids) => setAsking({ kind: 'purge', ids })}
              />
            )}
          </div>
          <aside className="wiki-side">
            <Written files={files} />
          </aside>
        </div>
      )}

      <input
        ref={choose}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) void add(fromList(e.target.files));
          // Emptied once its files are taken, so that choosing the same file again is noticed.
          e.target.value = '';
        }}
      />
      {over && (
        <div className="up-drop-shade" aria-hidden>
          <Upload size={28} />
          {t('space.drop.release')}
        </div>
      )}
      <MembersSheet
        view={view}
        me={me}
        open={sharing}
        onClose={() => setSharing(false)}
        onChanged={() => void reload()}
        onLeft={out}
      />
      {asking?.kind === 'about' && (
        <AboutDialog
          space={space}
          onClose={() => setAsking(null)}
          onDone={() => {
            setAsking(null);
            void reload();
          }}
        />
      )}
      {asking?.kind === 'remove' && (
        <ConfirmDialog
          title={t('space.remove')}
          body={t('space.remove.body', { name: space.name, days: trash.data?.days ?? 30 })}
          confirm={t('space.remove')}
          danger
          onClose={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            void removeSpace(space.id).then(out, (e) =>
              setNote({ text: message(e, t('spaces.error')), tone: 'error' }),
            );
          }}
        />
      )}
      {asking?.kind === 'file' && (
        <ConfirmDialog
          title={t('space.file.remove')}
          body={t(removalWords(asking.file), {
            name: asking.file.earlier.length ? asking.file.filename : asking.file.title,
            days: trash.data?.days ?? 30,
          })}
          confirm={t('space.file.remove')}
          danger
          onClose={() => setAsking(null)}
          onConfirm={() => {
            const { file } = asking;
            setAsking(null);
            remove(file);
          }}
        />
      )}
      {asking?.kind === 'purge' && (
        <PurgeDialog
          ids={asking.ids}
          trash={trash.data}
          onClose={() => setAsking(null)}
          onDone={() => {
            setAsking(null);
            void trash.reload();
          }}
        />
      )}
      {menu && <Menu x={menu.x} y={menu.y} toLeft entries={entries} onClose={closeMenu} />}
      <Tray
        open={tray}
        onClose={() => {
          setTray(false);
          setSkipped([]);
        }}
        capped={capped}
        checking={checking}
        skipped={skipped}
        onRestored={(text) => {
          setNote({ text });
          void reload();
          void trash.reload();
        }}
      />
      {note}
    </div>
  );
}

/** Out of the space, to the list of them: its pages answer nothing to this person any more. */
const out = () => window.location.assign('/spaces');

/** What removing a file means: one never read is gone at once, the latest version of one gives way to the version before it. */
function removalWords(f: SpaceFile): Key {
  if (!f.document_id) return 'space.file.remove.unread';
  return f.earlier.length ? 'space.file.remove.latest' : 'space.file.remove.body';
}

/** A word on what was just done, over the page for a while. */
function useNote(): [React.ReactNode, (n: { text: string; tone?: 'error' }) => void] {
  const [note, setNote] = useState<{ text: string; tone?: 'error' } | null>(null);
  const { shown, leaving } = usePresence(!!note, 2);
  const last = useRef(note);
  if (note) last.current = note;
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), note.tone === 'error' ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [note]);
  const drawn = shown && last.current && (
    <div
      className={`drive-note${last.current.tone === 'error' ? ' error' : ''}`}
      role="status"
      data-leaving={leaving || undefined}
    >
      {last.current.text}
    </div>
  );
  return [drawn, setNote];
}

/** How many files became usable while this window looked on, told once none is on its way any more. */
function useBecameUsable(files: SpaceFile[] | undefined): { n: number; clear: () => void } {
  const waited = useRef(new Set<string>());
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!files) return;
    for (const f of files) if (underWay(f)) waited.current.add(f.version_id);
    if (waited.current.size === 0 || files.some(underWay)) return;
    const done = files.filter((f) => waited.current.has(f.version_id) && usable(f)).length;
    waited.current.clear();
    if (done) setN(done);
  }, [files]);
  return { n, clear: useRef(() => setN(0)).current };
}

/** Where the files stand as a whole: how far the reading is, that new ones are ready, or that some want looking at. */
function Standing({ files, news, onSeen }: { files: SpaceFile[]; news: number; onSeen: () => void }) {
  const t = useT();
  if (files.length === 0) return null;
  const moving = files.filter(underWay).length;
  const writing = files.filter((f) => f.writing).length;
  const failed = files.filter((f) => f.state === 'failed').length;
  const partly = files.filter((f) => f.state === 'partly').length;
  const done = files.length - moving;
  return (
    <div className="space-standing" role="status">
      {moving > 0 ? (
        <>
          <span className="space-standing-words">{t('space.standing.reading', { done, n: files.length })}</span>
          <span className="drive-meter" aria-hidden>
            <i style={{ transform: `scaleX(${done / files.length})` }} />
          </span>
          <span className="meta">{t(files.some(usable) ? 'space.standing.some' : 'space.standing.wait')}</span>
        </>
      ) : news > 0 ? (
        <>
          <span className="space-standing-words ready">
            <Check size={15} /> {t.n('space.standing.news', news)}
          </span>
          <button type="button" className="btn small quiet" onClick={onSeen}>
            {t('common.close')}
          </button>
        </>
      ) : failed === files.length ? null : (
        <span className="meta">
          {[
            failed + partly > 0
              ? t.n('space.standing.usable', files.length - failed)
              : t.n('space.standing.all', files.length),
            partly > 0 && t.n('space.standing.partly', partly),
            failed > 0 && t.n('space.standing.failed', failed),
            writing > 0 && t('space.standing.writing'),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      )}
    </div>
  );
}

/** A space with no files yet: what to put in it, and what it becomes. */
function FirstFiles({ canChange, onChoose }: { canChange: boolean; onChoose: () => void }) {
  const t = useT();
  const formats = useRead<Formats>(canChange ? '/api/formats' : null);
  if (!canChange) return <Empty title={t('space.empty')}>{t('space.empty.reader')}</Empty>;
  return (
    <section className="up-drop space-first" aria-labelledby="space-first">
      <span className="up-drop-icon" aria-hidden>
        <Upload size={20} />
      </span>
      <h2 className="up-drop-title" id="space-first">
        {t('space.first')}
      </h2>
      <p className="space-first-about">{t('space.first.about')}</p>
      <div className="up-drop-actions">
        <button type="button" className="btn primary" onClick={onChoose}>
          {t('files.choose')}
        </button>
      </div>
      {formats.data && <p className="space-first-formats">{formatLine(t, formats.data)}</p>}
    </section>
  );
}

/** What can be read here, and how large a file may be. */
const formatLine = (t: Translate, f: Formats): string =>
  [
    familiesOf(t, f).join(', '),
    f.limits && t('space.first.size', { size: fmtBytes(f.limits.max_file_bytes).replace(/\.0(?=\s)/, '') }),
  ]
    .filter(Boolean)
    .join(' · ');

/** Pages listed beside the files; the wiki has all of them. */
const WRITTEN = 8;

/** The pages the agents wrote from the files, the latest first. */
function Written({ files }: { files: SpaceFile[] }) {
  const t = useT();
  const pages = files.reduce((n, f) => n + f.pages, 0);
  const { data, reload } = useRead<{ events: EventRow[] }>(pages ? '/api/events?show=drafts&limit=60' : null, {
    keep: true,
  });
  // Read again when a page has been written, not on a clock of its own.
  const seen = useRef(pages);
  useEffect(() => {
    if (seen.current === pages) return;
    seen.current = pages;
    void reload();
  }, [pages, reload]);
  // A long file's page has pages of its own for its parts, which are found in it: the page itself is listed, once
  // however often it was written, at its latest.
  const listed = new Set<string>();
  const rows = (data?.events ?? [])
    .filter((e) => e.subject_type === 'article' && !e.parent)
    .filter((e) => !listed.has(e.subject_id) && listed.add(e.subject_id))
    .slice(0, WRITTEN);
  return (
    <section className="wiki-side-box" aria-labelledby="space-written">
      <h2 id="space-written" className="wiki-side-title">
        {t('space.written')}
        {rows.length > 0 && (
          <Link to="/wiki" className="wiki-side-more">
            {t('common.seeAll')}
          </Link>
        )}
      </h2>
      {rows.length === 0 ? (
        <p className="space-written-none">
          {t(files.some((f) => f.writing) ? 'space.written.soon' : 'space.written.none')}
        </p>
      ) : (
        <ul className="wiki-side-rows">
          {rows.map((e) => (
            <li key={e.id}>
              <Link to={articlePath(e.subject_id, e.title)}>
                <span className="wiki-side-name">{e.name ?? e.title}</span>
                <Time iso={e.at} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
