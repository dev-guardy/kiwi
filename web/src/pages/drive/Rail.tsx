/**
 * The drive's places, beside what is open: for each collection, the files handed in and not yet filed
 * (with the folders that mark what is dropped in them with security groups), the folders the agents
 * keep, and the trash; below them, the security groups, each a place of its own that gathers every
 * source marked with it, wherever it lies (like a desktop's tags); and, for an administrator, the spaces people
 * keep of their own, all in one place.
 *
 * Every place takes what is dragged onto it, so a source can be moved anywhere without opening the
 * place first. The way to what is open is unfolded; the rest unfolds on demand and stays as it was left.
 */
import { type DragEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { KiwiMark } from '../../components/brand';
import { Chevron, Folder, Inbox, Lock, Trash, Users } from '../../components/icons';
import { useT } from '../../i18n';
import { Reveal } from '../../motion';
import { type DocumentsWant, documentsAddress } from '../../routes';
import { fmtNum } from '../../util';
import type { Target } from './dnd';
import { GroupDots } from './glyphs';
import { childrenOf, type DriveCollection, type DriveFolder, type DriveTree, groupsOf, pathTo } from './model';

type DropProps = (target: Target) => {
  'data-drop'?: string;
  onDragOver: (e: DragEvent) => void;
  onDragLeave: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
};

export function Rail({
  tree,
  want,
  col,
  canChange,
  dropProps,
  onGo,
  onGroups,
}: {
  tree: DriveTree;
  want: DocumentsWant;
  col: DriveCollection | undefined;
  canChange: boolean;
  dropProps: DropProps;
  onGo: () => void;
  onGroups: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  // What is open, and the way down to it, is unfolded; what the reader folded elsewhere stays folded.
  useEffect(() => {
    if (!col) return;
    const down = [
      `${col.id}:${want.place === 'waiting' ? 'inbox' : 'tree'}`,
      ...pathTo(col, want.folder || null).map((f) => f.id),
    ];
    setOpen((now) => (down.every((id) => now.has(id)) ? now : new Set([...now, ...down])));
  }, [col, want.folder, want.place]);
  const toggle = (id: string) =>
    setOpen((now) => {
      const next = new Set(now);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const at = (to: Partial<DocumentsWant>) =>
    documentsAddress({ ...want, folder: '', place: '', group: '', view: '', q: '', page: 1, ...to });
  const single = tree.collections.length === 1;
  const drop = (target: Target) => (canChange ? dropProps(target) : {});

  /** One line of the tree: a twist when it holds more, its link, and what lies below it when unfolded. */
  const line = (o: {
    id: string;
    depth: number;
    to: string;
    current: boolean;
    icon: React.ReactNode;
    name: string;
    n: number;
    tone?: 'waiting';
    marks?: React.ReactNode;
    target?: Target;
    below?: React.ReactNode[];
    label?: string;
  }) => {
    const unfolded = open.has(o.id);
    const has = (o.below?.length ?? 0) > 0;
    return (
      <li key={o.id}>
        <div
          className="drive-node"
          style={{ '--depth': o.depth } as React.CSSProperties}
          {...(o.target ? drop(o.target) : {})}
        >
          {has ? (
            <button
              type="button"
              className="drive-twist"
              aria-label={o.label ?? o.name}
              aria-expanded={unfolded}
              tabIndex={-1}
              onClick={() => toggle(o.id)}
            >
              <Chevron size={12} />
            </button>
          ) : (
            <span className="drive-twist" />
          )}
          <Link to={o.to} aria-current={o.current ? 'page' : undefined} onClick={onGo}>
            {o.icon}
            <span className="drive-node-name">{o.name}</span>
            {o.marks}
            {o.n > 0 && (
              <span className={`drive-node-n${o.tone === 'waiting' ? ' drive-node-waiting' : ''}`}>{fmtNum(o.n)}</span>
            )}
          </Link>
        </div>
        {has && (
          <Reveal open={unfolded}>
            <ul>{o.below}</ul>
          </Reveal>
        )}
      </li>
    );
  };

  const folderLine = (
    c: DriveCollection,
    f: DriveFolder,
    depth: number,
    place: DocumentsWant['place'],
  ): React.ReactNode =>
    line({
      id: f.id,
      depth,
      to: at({ collection: c.id, folder: f.id, place }),
      current: !want.q && !want.group && want.collection === c.id && want.folder === f.id,
      icon: f.area === 'inbox' ? <Lock size={14} /> : <Folder size={15} />,
      name: f.name,
      n: f.total,
      marks: f.area === 'inbox' ? <GroupDots groups={groupsOf(tree, f.security)} max={3} /> : undefined,
      target: { collection: c.id, folder: f.id, name: f.name, area: f.area },
      below: childrenOf(c, f.id).map((x) => folderLine(c, x, depth + 1, place)),
    });

  return (
    <nav className="drive-tree" aria-label={t('drive.tree')}>
      {tree.collections.map((c) => {
        const here = want.collection === c.id && !want.q && !want.group && !want.folder;
        return (
          <section key={c.id} className="drive-tree-col" aria-label={c.name}>
            {!single && (
              <h2 className="drive-tree-head">
                <span>{c.name}</span>
                {!c.everyone && (
                  <span role="img" aria-label={t('drive.restricted')} title={t('drive.restricted')}>
                    <Lock size={12} />
                  </span>
                )}
              </h2>
            )}
            <ul>
              {line({
                id: `${c.id}:inbox`,
                depth: 0,
                to: at({ collection: c.id, place: 'waiting' }),
                current: here && want.place === 'waiting',
                icon: <Inbox size={15} />,
                name: t('drive.inbox'),
                n: c.waiting,
                tone: 'waiting',
                target: { collection: c.id, folder: null, name: t('drive.inbox'), area: 'inbox' },
                below: childrenOf(c, null, 'inbox').map((f) => folderLine(c, f, 1, 'waiting')),
              })}
              {line({
                id: `${c.id}:tree`,
                depth: 0,
                to: at({ collection: c.id }),
                current: here && !want.place,
                icon: <KiwiMark size={15} />,
                name: t('drive.filed'),
                n: c.sources,
                target: { collection: c.id, folder: null, name: t('drive.filed'), area: 'tree' },
                below: childrenOf(c, null, 'tree').map((f) => folderLine(c, f, 1, '')),
              })}
              {canChange &&
                line({
                  id: `${c.id}:trash`,
                  depth: 0,
                  to: at({ collection: c.id, place: 'trash' }),
                  current: here && want.place === 'trash',
                  icon: <Trash size={15} />,
                  name: t('drive.trash'),
                  n: c.trash,
                })}
            </ul>
          </section>
        );
      })}
      <section className="drive-tree-groups" aria-labelledby="drive-groups-head">
        <div className="drive-tree-head">
          <h2 id="drive-groups-head">{t('drive.groups')}</h2>
          {canChange && (
            <button type="button" className="btn small quiet" onClick={onGroups}>
              {t('drive.groups.manage')}
            </button>
          )}
        </div>
        {tree.groups.length === 0 ? (
          <p className="drive-hint">{t('drive.groups.empty')}</p>
        ) : (
          <ul>
            {tree.groups.map((g) => (
              <li key={g.id}>
                <div className="drive-node" style={{ '--depth': 0 } as React.CSSProperties}>
                  <span className="drive-twist" />
                  <Link
                    to={at({ collection: col?.id ?? '', group: g.id })}
                    aria-current={want.group === g.id ? 'page' : undefined}
                    onClick={onGo}
                    title={t.n('drive.groups.members', g.members)}
                  >
                    <span className={`group-dot tag-${g.color}`} aria-hidden />
                    <span className="drive-node-name">{g.name}</span>
                    {!g.mine && (
                      <span className="drive-node-note" title={t('drive.groups.notMine')}>
                        {t('drive.groups.notMineShort')}
                      </span>
                    )}
                    {g.sources > 0 && <span className="drive-node-n">{fmtNum(g.sources)}</span>}
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {tree.spaces !== undefined && (
        <section className="drive-tree-groups" aria-label={t('spaces.title')}>
          <ul>
            {line({
              id: 'spaces',
              depth: 0,
              to: at({ collection: '', place: 'spaces' }),
              current: want.place === 'spaces',
              icon: <Users size={15} />,
              name: t('spaces.title'),
              n: tree.spaces,
            })}
          </ul>
        </section>
      )}
    </nav>
  );
}
