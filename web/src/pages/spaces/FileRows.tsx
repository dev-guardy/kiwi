/**
 * The files of a space, newest first: each with where it stands (waiting, being read, ready to be asked about, read in
 * part, not readable and why), the page written about it, and what can be done with it.
 */
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { articlePath } from '../../address';
import { Alert, Check, More, Search } from '../../components/icons';
import { Time } from '../../components/ui';
import { type Key, useT } from '../../i18n';
import { at } from '../../space';
import { fmtBytes, fmtNum } from '../../util';
import { FileGlyph } from '../drive/glyphs';
import { Menu, type MenuEntry } from '../drive/Menu';
import { type SpaceFile, underWay, usable } from './model';
import { stateWords, whyWords } from './words';

const SHOWS = ['all', 'moving', 'trouble'] as const;
type Show = (typeof SHOWS)[number];
const FITS: Record<Show, (f: SpaceFile) => boolean> = {
  all: () => true,
  moving: underWay,
  trouble: (f) => f.state === 'failed' || f.state === 'partly',
};
/** Rows drawn at once, and added with each press. */
const PAGE = 50;
/** With more files than this, they can be found by name. */
const FIND_FROM = 12;

export function FileRows({
  files,
  most,
  canChange,
  onReread,
  onRemove,
}: {
  files: SpaceFile[];
  /** How many files a space may hold; said once it is nearly full. */
  most: number;
  canChange: boolean;
  onReread: (f: SpaceFile) => void;
  onRemove: (f: SpaceFile) => void;
}) {
  const t = useT();
  const [show, setShow] = useState<Show>('all');
  const [q, setQ] = useState('');
  const [count, setCount] = useState(PAGE);
  const [menu, setMenu] = useState<{ x: number; y: number; file: SpaceFile } | null>(null);
  const counts = {
    all: files.length,
    moving: files.filter(FITS.moving).length,
    trouble: files.filter(FITS.trouble).length,
  };
  // A filter whose files have all moved on (read, or taken out) gives way to the whole list.
  const by = counts[show] ? show : 'all';
  const asked = q.trim().toLowerCase();
  const fitting = files.filter(
    (f) => FITS[by](f) && (!asked || f.title.toLowerCase().includes(asked) || f.filename.toLowerCase().includes(asked)),
  );
  const closeMenu = useRef(() => setMenu(null)).current;
  const entries = (f: SpaceFile): MenuEntry[] => [
    { label: t('space.file.download'), run: () => window.location.assign(at(`/api/versions/${f.version_id}/file`)) },
    ...(canChange && !underWay(f) ? [{ label: t('space.file.reread'), run: () => onReread(f) }] : []),
    ...(canChange ? [{ label: t('space.file.remove'), run: () => onRemove(f), danger: true }] : []),
  ];
  return (
    <>
      <div className="tile-bar">
        <h2 id="space-files">
          {t('space.files')} <span className="count">{fmtNum(files.length)}</span>
          {files.length >= most * 0.8 && <span className="count">{t('space.files.most', { most: fmtNum(most) })}</span>}
        </h2>
        <div className="space-files-tools">
          {counts.moving + counts.trouble > 0 && (
            // biome-ignore lint/a11y/useSemanticElements: as every segmented control of the app (pages/upload/processing.tsx says why)
            <div className="segmented" role="group" aria-label={t('space.files.show')}>
              {SHOWS.filter((s) => s === 'all' || counts[s] > 0).map((s) => (
                <button key={s} type="button" aria-pressed={by === s} onClick={() => setShow(s)}>
                  {t(`space.files.${s}` as Key)} <span className="seg-count">{fmtNum(counts[s])}</span>
                </button>
              ))}
            </div>
          )}
          {files.length > FIND_FROM && (
            <search className="space-find">
              <Search size={14} />
              <input
                type="search"
                value={q}
                placeholder={t('space.files.find')}
                aria-label={t('space.files.find')}
                onChange={(e) => setQ(e.target.value)}
              />
            </search>
          )}
        </div>
      </div>
      {fitting.length === 0 ? (
        <p className="tile-empty">{t('space.files.fits')}</p>
      ) : (
        <ul className="tile-rows space-files" aria-labelledby="space-files">
          {fitting.slice(0, count).map((f) => (
            <FileRow
              key={f.version_id}
              file={f}
              canChange={canChange}
              onReread={() => onReread(f)}
              onMenu={(x, y) => setMenu({ x, y, file: f })}
            />
          ))}
        </ul>
      )}
      {fitting.length > count && (
        <div className="space-files-more">
          <button type="button" className="btn" onClick={() => setCount((n) => n + PAGE)}>
            {t('space.files.more', { n: fmtNum(Math.min(PAGE, fitting.length - count)) })}
          </button>
        </div>
      )}
      {menu && <Menu x={menu.x} y={menu.y} toLeft entries={entries(menu.file)} onClose={closeMenu} />}
    </>
  );
}

function FileRow({
  file: f,
  canChange,
  onReread,
  onMenu,
}: {
  file: SpaceFile;
  canChange: boolean;
  onReread: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const t = useT();
  const why = whyWords(t, f);
  return (
    <li className="space-file" data-state={f.state}>
      <FileGlyph format={f.format} size={30} />
      <div className="space-file-main">
        <h3>{f.document_id && usable(f) ? <Link to={`/d/${f.document_id}`}>{f.title}</Link> : f.title}</h3>
        <p className="space-file-facts">
          {/* The file's own name, where the title read out of it says something else. */}
          {f.title !== f.filename && <span className="space-file-name">{f.filename}</span>}
          <span>{fmtBytes(f.bytes)}</span>
          {f.added_by && <span>{f.added_by}</span>}
          <Time iso={f.added_at} />
          {f.earlier.length > 0 && f.document_id && (
            // What the file in force changed of the one before it.
            <Link to={`/d/${f.document_id}/compare/${f.earlier[0]!.version_id}`}>
              {t.n('space.file.earlier', f.earlier.length)}
            </Link>
          )}
        </p>
        {why && <p className="space-file-why">{why}</p>}
      </div>
      <div className="space-file-side">
        {f.article_id && (
          <Link className="space-file-page" to={articlePath(f.article_id, f.title)}>
            {t.n('space.file.pages', f.pages)}
          </Link>
        )}
        <span className="space-file-state">
          {f.state === 'ready' ? (
            <Check size={14} />
          ) : f.state === 'failed' || f.state === 'partly' ? (
            <Alert size={14} />
          ) : null}
          {f.state === 'reading' && <span className="nav-live" aria-hidden />}
          {stateWords(t, f)}
        </span>
        {f.state === 'failed' && canChange && (
          <button type="button" className="btn small" onClick={onReread}>
            {t('space.file.reread')}
          </button>
        )}
        <button
          type="button"
          className="btn ghost icon-only"
          aria-haspopup="menu"
          aria-label={t('space.file.more', { name: f.title })}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(r.right, r.bottom + 4);
          }}
        >
          <More size={16} />
        </button>
      </div>
    </li>
  );
}
