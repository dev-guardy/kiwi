/**
 * Security groups in the drive: choosing them, making a folder that marks what is dropped in it with
 * them, changing the marks of sources or of such a folder, and keeping the groups themselves (their
 * names and colours; their members are kept in Admin → Groups).
 *
 * A source marked with groups is read by the members of any of them, and so is everything written
 * from it (server/src/drive/security.ts). Administrators are held to it too: what is marked only with
 * groups the administrator is not in leaves their drive. Each place that sets marks says so before
 * the choice is made, not after.
 */
import { type FormEvent, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Plus, Users } from '../../components/icons';
import { useT } from '../../i18n';
import { Frame, message } from './Dialogs';
import { GroupChip } from './glyphs';
import {
  changeFolder,
  changeGroup,
  type DriveCollection,
  type DriveFolder,
  type DriveGroup,
  type DriveTree,
  GROUP_COLORS,
  type GroupColor,
  groupsOf,
  makeFolder,
  makeGroup,
  secure,
  seenWith,
} from './model';

/** The eight colours a group can take, as a row of swatches. */
function Swatches({ value, onChange, label }: { value: GroupColor; onChange: (c: GroupColor) => void; label: string }) {
  const t = useT();
  const name = useId();
  return (
    <fieldset className="swatches">
      <legend className="sr-only">{label}</legend>
      {GROUP_COLORS.map((c) => (
        <label key={c} className={`swatch tag-${c}`} title={t(`drive.color.${c}`)}>
          <input
            type="radio"
            name={name}
            className="sr-only"
            checked={value === c}
            onChange={() => onChange(c)}
            aria-label={t(`drive.color.${c}`)}
          />
          <span aria-hidden>{value === c && <Check size={12} />}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** A group made here and now, to choose at once: a name and a colour. */
function NewGroup({ taken, onMade }: { taken: readonly DriveGroup[]; onMade: (id: string) => void }) {
  const t = useT();
  const [name, setName] = useState('');
  // The first colour no group has yet.
  const [color, setColor] = useState<GroupColor>(
    () => GROUP_COLORS.find((c) => !taken.some((g) => g.color === c)) ?? 'slate',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const make = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const r = await makeGroup(name.trim(), color);
      setName('');
      onMade(r.id);
    } catch (e) {
      setError(message(e, t('drive.error')));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="group-new">
      <div className="group-new-row">
        <input
          value={name}
          maxLength={60}
          placeholder={t('drive.groups.newName')}
          aria-label={t('drive.groups.newName')}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void make();
            }
          }}
        />
        <button type="button" className="btn small" disabled={busy || !name.trim()} onClick={() => void make()}>
          <Plus size={14} /> {t('drive.groups.make')}
        </button>
      </div>
      <Swatches value={color} onChange={setColor} label={t('drive.groups.color')} />
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Groups to mark with, as chips that are each a checkbox: the colour, the name, how many people are in it and
 * whether the viewer is. With none chosen, `none` says what that means here.
 */
export function GroupPicker({
  tree,
  chosen,
  onChange,
  onMade,
  legend,
  none,
}: {
  tree: DriveTree;
  chosen: readonly string[];
  onChange: (ids: string[]) => void;
  onMade: () => Promise<unknown>;
  legend: string;
  none?: string;
}) {
  const t = useT();
  const [adding, setAdding] = useState(tree.groups.length === 0);
  const flip = (id: string) => onChange(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  return (
    <fieldset className="group-picker">
      <legend>{legend}</legend>
      {tree.groups.length > 0 ? (
        <div className="group-picks">
          {tree.groups.map((g) => {
            const on = chosen.includes(g.id);
            return (
              <label key={g.id} className={`group-pick tag-${g.color}`} data-on={on ? '' : undefined}>
                <input type="checkbox" className="sr-only" checked={on} onChange={() => flip(g.id)} />
                <span className={`group-dot tag-${g.color}`} aria-hidden />
                <span className="group-pick-name">{g.name}</span>
                <span className="group-pick-meta">
                  {t.n('drive.groups.members', g.members)}
                  {g.mine && ` · ${t('drive.groups.mine')}`}
                </span>
                <span className="group-pick-check" aria-hidden>
                  <Check size={13} />
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <p className="drive-hint">{t('drive.groups.none')}</p>
      )}
      {adding ? (
        <NewGroup
          taken={tree.groups}
          onMade={(id) => {
            void onMade().then(() => onChange([...chosen, id]));
            setAdding(false);
          }}
        />
      ) : (
        <button type="button" className="btn small quiet group-add" onClick={() => setAdding(true)}>
          <Plus size={14} /> {t('drive.groups.new')}
        </button>
      )}
      <p
        className="drive-dialog-note"
        data-tone={chosen.length > 0 && !seenWith(tree, chosen) ? 'warn' : 'quiet'}
        role="note"
        aria-live="polite"
      >
        {chosen.length === 0
          ? (none ?? t('drive.security.none'))
          : seenWith(tree, chosen)
            ? t('drive.security.who', {
                names: groupsOf(tree, chosen)
                  .map((g) => g.name)
                  .join(', '),
              })
            : t('drive.security.notMine')}
      </p>
    </fieldset>
  );
}

/** A folder at the top of the unsorted files that marks what is dropped in it with security groups. */
export function SecureFolderDialog({
  tree,
  col,
  onClose,
  onDone,
  onTreeChanged,
}: {
  tree: DriveTree;
  col: DriveCollection;
  onClose: () => void;
  onDone: (folder: DriveFolder) => void;
  onTreeChanged: () => Promise<unknown>;
}) {
  const t = useT();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A new group's name is the folder's usual name too, until one is typed.
  const named = name.trim() || (chosen.length === 1 ? (groupsOf(tree, chosen)[0]?.name ?? '') : '');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!named || chosen.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const r = await makeFolder(col.id, null, named, chosen);
      onDone(r.folder);
    } catch (err) {
      setError(message(err, t('drive.error')));
      setBusy(false);
    }
  };
  return (
    <Frame
      id="drive-secure-title"
      title={t('drive.secure.new')}
      busy={busy}
      onClose={onClose}
      onSubmit={(e) => void submit(e)}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !named || chosen.length === 0}>
            {t('drive.create')}
          </button>
        </>
      }
    >
      <p className="drive-dialog-lead">{t('drive.secure.lead')}</p>
      <label className="drive-field">
        <span>{t('drive.folderName')}</span>
        <input
          value={name}
          maxLength={60}
          placeholder={named && !name ? named : ''}
          onChange={(e) => setName(e.target.value)}
          // biome-ignore lint/a11y/noAutofocus: the dialog is opened to name the folder
          autoFocus
        />
      </label>
      <GroupPicker
        tree={tree}
        chosen={chosen}
        onChange={setChosen}
        onMade={onTreeChanged}
        legend={t('drive.secure.groups')}
        none={t('drive.secure.pick')}
      />
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
    </Frame>
  );
}

/** What a change of marks is about: sources (with the marks each has now), or a folder that marks what is dropped in it. */
export type Securing =
  { kind: 'documents'; ids: string[]; titles: string[]; now: string[][] } | { kind: 'folder'; folder: DriveFolder };

export function SecurityDialog({
  tree,
  col,
  what,
  onClose,
  onDone,
  onTreeChanged,
}: {
  tree: DriveTree;
  col: DriveCollection;
  what: Securing;
  onClose: () => void;
  onDone: (result: { changed: number; articles: number }) => void;
  onTreeChanged: () => Promise<unknown>;
}) {
  const t = useT();
  const start =
    what.kind === 'folder'
      ? what.folder.security
      : what.now.every((s) => s.join() === what.now[0]?.join())
        ? (what.now[0] ?? [])
        : [];
  const mixed = what.kind === 'documents' && !what.now.every((s) => s.join() === what.now[0]?.join());
  const [chosen, setChosen] = useState<string[]>(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const same = !mixed && [...chosen].sort().join() === [...start].sort().join();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (what.kind === 'folder') {
        await changeFolder(col.id, what.folder.id, { security: chosen });
        onDone({ changed: 1, articles: 0 });
      } else onDone(await secure(what.ids, chosen));
    } catch (err) {
      setError(message(err, t('drive.error')));
      setBusy(false);
    }
  };
  const subject =
    what.kind === 'folder'
      ? what.folder.name
      : what.titles.length === 1
        ? what.titles[0]!
        : t.n('drive.security.sources', what.titles.length);
  return (
    <Frame
      id="drive-security-title"
      title={t('drive.security.title')}
      busy={busy}
      onClose={onClose}
      onSubmit={(e) => void submit(e)}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={busy || same || (what.kind === 'folder' && chosen.length === 0)}
          >
            {busy ? t('drive.security.busy') : t('drive.security.apply')}
          </button>
        </>
      }
    >
      <p className="drive-dialog-lead">
        <b>{subject}</b>
        <br />
        {t(what.kind === 'folder' ? 'drive.security.folderLead' : 'drive.security.lead')}
      </p>
      {mixed && <p className="drive-dialog-note">{t('drive.security.mixed')}</p>}
      <GroupPicker
        tree={tree}
        chosen={chosen}
        onChange={setChosen}
        onMade={onTreeChanged}
        legend={t('drive.security.groups')}
        none={what.kind === 'folder' ? t('drive.secure.pick') : undefined}
      />
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
    </Frame>
  );
}

/** The groups, kept: each one's name and colour, how many are in it and how many sources carry it, and a new one. */
export function GroupsDialog({
  tree,
  onClose,
  onTreeChanged,
}: {
  tree: DriveTree;
  onClose: () => void;
  onTreeChanged: () => Promise<unknown>;
}) {
  const t = useT();
  const [error, setError] = useState('');
  const [painting, setPainting] = useState<string | null>(null);
  const change = async (g: DriveGroup, to: { name?: string; color?: GroupColor }) => {
    setError('');
    try {
      await changeGroup(g.id, to);
      await onTreeChanged();
    } catch (e) {
      setError(message(e, t('drive.error')));
    }
  };
  return (
    <Frame
      id="drive-groups-title"
      title={t('drive.groups.title')}
      busy={false}
      onClose={onClose}
      actions={
        <>
          <Link className="btn quiet" to="/admin?tab=groups">
            <Users size={15} /> {t('drive.groups.members.manage')}
          </Link>
          {/* biome-ignore lint/a11y/noAutofocus: nothing here needs a choice to close: closing is the likely step */}
          <button type="button" className="btn primary" onClick={onClose} autoFocus>
            {t('drive.groups.done')}
          </button>
        </>
      }
    >
      <p className="drive-dialog-lead">{t('drive.groups.lead')}</p>
      {tree.groups.length > 0 && (
        <ul className="group-rows">
          {tree.groups.map((g) => (
            <li key={g.id} className="group-row">
              <button
                type="button"
                className={`group-swatch tag-${g.color}`}
                aria-label={t('drive.groups.recolor', { name: g.name })}
                aria-expanded={painting === g.id}
                onClick={() => setPainting((p) => (p === g.id ? null : g.id))}
              />
              <input
                className="group-row-name"
                defaultValue={g.name}
                maxLength={60}
                aria-label={t('drive.groups.rename', { name: g.name })}
                onBlur={(e) => {
                  const v = e.currentTarget.value.trim();
                  if (v && v !== g.name) void change(g, { name: v });
                  else e.currentTarget.value = g.name;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.currentTarget.blur();
                  } else if (e.key === 'Escape') {
                    e.currentTarget.value = g.name;
                  }
                }}
              />
              <span className="group-row-meta">
                {t.n('drive.groups.members', g.members)} · {t.n('drive.sources', g.sources)}
                {g.mine && <span className="group-mine">{t('drive.groups.mine')}</span>}
              </span>
              {painting === g.id && (
                <div className="group-row-paint">
                  <Swatches
                    value={g.color}
                    onChange={(c) => {
                      setPainting(null);
                      void change(g, { color: c });
                    }}
                    label={t('drive.groups.recolor', { name: g.name })}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <NewGroup taken={tree.groups} onMade={() => void onTreeChanged()} />
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
    </Frame>
  );
}

/** A folder's groups, named, for its head and its details. */
export function GroupChips({ tree, ids }: { tree: DriveTree | undefined; ids: readonly string[] }) {
  const groups = groupsOf(tree, ids);
  if (groups.length === 0) return null;
  return (
    <span className="group-chips">
      {groups.map((g) => (
        <GroupChip key={g.id} group={g} />
      ))}
    </span>
  );
}
