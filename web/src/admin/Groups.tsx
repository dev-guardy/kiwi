import { useEffect, useRef, useState } from 'react';
import { del, patch, post } from '../api';
import { Plus, Users } from '../components/icons';
import { Badge } from '../components/ui';
import { Rich, useT } from '../i18n';
import { Sliding } from '../motion';
import { type AdminGroup, errorText } from './api';
import {
  type GroupPage,
  groupsPath,
  type Member,
  type MemberPage,
  membersPath,
  PICK,
  type UserPage,
  useFind,
  usersPath,
} from './people';
import {
  ChecklistWait,
  Confirm,
  Dialog,
  Empty,
  FindBox,
  FormError,
  ListPages,
  LoadError,
  RowMenu,
  SectionHead,
  SkeletonRows,
  TextField,
  useLoad,
  useNotify,
} from './ui';

function NameDialog({
  group,
  onClose,
  onSaved,
}: {
  group: AdminGroup | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const notify = useNotify();
  const [name, setName] = useState(group?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tried, setTried] = useState(false);
  const nameError = !name.trim() ? t('admin.groups.error.name') : '';

  const submit = async () => {
    setTried(true);
    if (nameError) return;
    setBusy(true);
    setError('');
    try {
      if (group) await patch(`/api/admin/groups/${group.id}`, { name: name.trim() });
      else await post('/api/admin/groups', { name: name.trim() });
      notify(group ? t('admin.groups.renamed') : t('admin.groups.created', { name: name.trim() }));
      onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={group ? t('admin.groups.rename') : t('admin.groups.add')}
      onClose={onClose}
      onSubmit={() => void submit()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || (!!group && name.trim() === group.name)}>
            {busy ? t('common.saving') : group ? t('common.save') : t('admin.groups.create')}
          </button>
        </>
      }
    >
      <FormError text={error} />
      <TextField
        label={t('admin.groups.name')}
        value={name}
        onChange={setName}
        error={tried ? nameError : ''}
        hint={group ? t('admin.groups.name.hintRename') : t('admin.groups.name.hintNew')}
        maxLength={60}
        autoFocus
      />
    </Dialog>
  );
}

/** Whose names the dialog lists: the people in the group, or everyone, to add from. */
type Among = 'members' | 'everyone';

/**
 * Tick people in and out of a group. Each tick is saved on its own, so there is nothing to
 * lose by closing. The group's people are listed a page at a time; anyone else is found by
 * name among everyone. A row stays where it is after its tick changes, so the list does not
 * move under the pointer.
 */
function MembersDialog({
  group,
  onClose,
  onChanged,
}: {
  group: AdminGroup;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const t = useT();
  const find = useFind();
  const [among, setAmong] = useState<Among>(group.member_count > 0 ? 'members' : 'everyone');
  const looking = `${among}\n${find.q}`;
  const [turned, setTurned] = useState({ looking, page: 1 });
  const page = turned.looking === looking ? turned.page : 1;
  const inGroup = useLoad<MemberPage>(
    membersPath(group.id, { q: find.q, page: among === 'members' ? page : 1, size: PICK }),
  );
  const everyone = useLoad<UserPage>(usersPath({ q: find.q, page: among === 'everyone' ? page : 1, size: PICK }));
  // What was ticked or unticked here, over what the lists said when they were read.
  const [changed, setChanged] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState<string[]>([]);
  const [error, setError] = useState('');
  const list = useRef<HTMLFieldSetElement>(null);

  const source = among === 'members' ? inGroup : everyone;
  const rows: Array<Member & { was: boolean }> =
    among === 'members'
      ? (inGroup.data?.members ?? []).map((m) => ({ ...m, was: true }))
      : (everyone.data?.users ?? []).map((u) => ({
          id: u.id,
          login: u.login,
          name: u.name,
          disabled: u.disabled,
          was: u.groups.some((g) => g.id === group.id),
        }));
  const isIn = (row: { id: string; was: boolean }) => changed[row.id] ?? row.was;

  const toggle = async (row: Member & { was: boolean }) => {
    const to = !isIn(row);
    setPending((p) => [...p, row.id]);
    setError('');
    try {
      if (to) await post(`/api/admin/groups/${group.id}/members`, { user_ids: [row.id] });
      else await del(`/api/admin/groups/${group.id}/members/${row.id}`);
      setChanged((c) => ({ ...c, [row.id]: to }));
      await onChanged();
    } catch (e) {
      setError(`${row.name}: ${errorText(e)}`);
    } finally {
      setPending((p) => p.filter((x) => x !== row.id));
    }
  };

  return (
    <Dialog
      title={t('admin.groups.membersOf', { name: group.name })}
      onClose={onClose}
      footer={
        <>
          <span className="adm-foot-note" aria-live="polite">
            {t.n('admin.groups.membersSaved', group.member_count)}
          </span>
          <button type="button" className="btn primary" onClick={onClose}>
            {t('common.done')}
          </button>
        </>
      }
    >
      <FormError text={error} />
      <Sliding className="segmented adm-among" role="group" aria-label={t('admin.groups.among')}>
        <button type="button" aria-pressed={among === 'members'} onClick={() => setAmong('members')}>
          {t('admin.groups.among.members')}
        </button>
        <button type="button" aria-pressed={among === 'everyone'} onClick={() => setAmong('everyone')}>
          {t('admin.groups.among.everyone')}
        </button>
      </Sliding>
      <FindBox
        className="adm-find-in"
        value={find.typed}
        onChange={find.setTyped}
        label={t('admin.findUsers')}
        placeholder={t('admin.groups.findUsers')}
      />
      <fieldset
        className={`adm-checklist tall${source.stale ? ' adm-stale' : ''}`}
        aria-label={t('admin.groups.choose', { name: group.name })}
        aria-busy={!source.data || source.stale}
        ref={list}
      >
        {rows.map((u) => (
          <label key={u.id} className="adm-check">
            <input
              type="checkbox"
              checked={isIn(u)}
              disabled={pending.includes(u.id)}
              onChange={() => void toggle(u)}
            />
            <span className="adm-check-name">{u.name}</span>
            <span className="adm-check-meta">{u.disabled ? `${u.login} · ${t('admin.disabled')}` : u.login}</span>
          </label>
        ))}
        {!source.data ? (
          source.error ? (
            <p className="adm-checklist-none" role="alert">
              {source.error}{' '}
              <button type="button" className="adm-link" onClick={() => void source.reload()}>
                {t('common.retry')}
              </button>
            </p>
          ) : (
            <ChecklistWait rows={5} />
          )
        ) : (
          rows.length === 0 && (
            <p className="adm-checklist-none">
              {find.q
                ? t('admin.groups.noUserMatch', { q: find.q })
                : among === 'members'
                  ? t('admin.groups.noMembers')
                  : t('admin.groups.noUsers')}
            </p>
          )
        )}
      </fieldset>
      {source.data && (
        <ListPages
          page={source.data.page}
          size={source.data.size}
          total={source.data.total}
          shown={rows.length}
          range="admin.users.range"
          label={t('admin.users.pager')}
          onPage={(n) => {
            setTurned({ looking, page: n });
            list.current?.scrollTo({ top: 0 });
          }}
        />
      )}
      <p className="adm-hint">{t('admin.groups.membersHint')}</p>
      {group.origin === 'oidc' && <p className="adm-hint">{t('admin.groups.sso.members')}</p>}
    </Dialog>
  );
}

/** The groups, a page at a time, by name: found by typing, counted and paged by the server. */
export function GroupsTab({ onOpenCollections }: { onOpenCollections: () => void }) {
  const t = useT();
  const notify = useNotify();
  const find = useFind();
  const [turned, setTurned] = useState({ q: find.q, page: 1 });
  const page = turned.q === find.q ? turned.page : 1;
  const groups = useLoad<GroupPage>(groupsPath({ q: find.q, page }));
  const [dialog, setDialog] = useState<
    { kind: 'new' } | { kind: 'rename' | 'members' | 'delete'; group: AdminGroup } | null
  >(null);
  const top = useRef<HTMLDivElement>(null);

  const data = groups.data;
  const shown = data?.groups ?? [];
  const reload = () => void groups.reload();
  // The group as the list has it now, so an open dialog shows every change made in it; as it was opened, if the list has moved on.
  const current =
    dialog && dialog.kind !== 'new' ? (shown.find((g) => g.id === dialog.group.id) ?? dialog.group) : undefined;
  const pastEnd = !groups.stale && !!data && shown.length === 0 && data.total > 0;
  useEffect(() => {
    if (pastEnd) setTurned({ q: find.q, page: Math.ceil(data!.total / data!.size) });
  }, [pastEnd, find.q, data]);

  const remove = async (g: AdminGroup) => {
    await del(`/api/admin/groups/${g.id}`);
    notify(t('admin.groups.deleted', { name: g.name }));
    await groups.reload();
  };

  return (
    <section aria-labelledby="adm-groups-title">
      <SectionHead
        id="adm-groups-title"
        title={t('admin.groups.title')}
        count={find.q ? null : data?.total}
        sub={t('admin.groups.sub')}
        actions={
          <button type="button" className="btn primary" onClick={() => setDialog({ kind: 'new' })}>
            <Plus size={15} /> {t('admin.groups.add')}
          </button>
        }
      />
      {/* Worth a box once the groups no longer fit on a screen, and for as long as something is typed in it. */}
      {(!!find.typed || (data?.total ?? 0) > 8) && (
        <div className="adm-bar plain" ref={top}>
          <div className="adm-tools">
            <FindBox
              value={find.typed}
              onChange={find.setTyped}
              label={t('admin.groups.find')}
              placeholder={t('admin.groups.find')}
            />
          </div>
        </div>
      )}
      {groups.error && !data ? (
        <LoadError text={groups.error} onRetry={reload} />
      ) : !data ? (
        <SkeletonRows rows={3} />
      ) : data.total === 0 ? (
        find.q ? (
          <Empty
            title={t('admin.groups.noMatch.title')}
            action={
              <button type="button" className="btn" onClick={find.clear}>
                {t('admin.users.clearSearch')}
              </button>
            }
          >
            {t('admin.groups.noMatch', { q: find.q })}
          </Empty>
        ) : (
          <Empty
            title={t('admin.groups.empty')}
            action={
              <button type="button" className="btn primary" onClick={() => setDialog({ kind: 'new' })}>
                {t('admin.groups.add')}
              </button>
            }
          >
            {t('admin.groups.empty.body')}
          </Empty>
        )
      ) : (
        <>
          <ul className={`list adm-list${groups.stale ? ' adm-stale' : ''}`} aria-busy={groups.stale}>
            {shown.map((g) => (
              <li className="row adm-row" key={g.id}>
                <span className="adm-avatar square muted" aria-hidden>
                  <Users size={15} />
                </span>
                <div className="main">
                  <div className="adm-title">
                    <b>{g.name}</b>
                    {g.origin === 'oidc' && (
                      <Badge className="adm-quiet" title={t('admin.groups.sso.hint')}>
                        {t('admin.groups.sso')}
                      </Badge>
                    )}
                  </div>
                  <div className="meta">
                    {t.n('admin.members', g.member_count)}
                    {' · '}
                    {g.collections.length > 0
                      ? t('admin.groups.readerOf', { names: g.collections.map((c) => c.name).join(', ') })
                      : t('admin.groups.readerOfNone')}
                  </div>
                </div>
                <div className="adm-row-actions">
                  <button
                    type="button"
                    className="btn small adm-row-btn"
                    onClick={() => setDialog({ kind: 'members', group: g })}
                    aria-label={t('admin.groups.manageMembers', { name: g.name })}
                  >
                    {t('admin.groups.members')}
                  </button>
                  <RowMenu
                    label={t('admin.moreNamed', { name: g.name })}
                    items={[
                      { label: t('admin.groups.rename'), onSelect: () => setDialog({ kind: 'rename', group: g }) },
                      {
                        label: t('admin.groups.delete.action'),
                        danger: true,
                        onSelect: () => setDialog({ kind: 'delete', group: g }),
                      },
                    ]}
                  />
                </div>
              </li>
            ))}
          </ul>
          <ListPages
            page={data.page}
            size={data.size}
            total={data.total}
            shown={shown.length}
            range="admin.groups.range"
            label={t('admin.groups.pager')}
            onPage={(n) => {
              setTurned({ q: find.q, page: n });
              top.current?.scrollIntoView({ block: 'start' });
            }}
          />
        </>
      )}
      {dialog?.kind === 'new' && <NameDialog group={null} onClose={() => setDialog(null)} onSaved={reload} />}
      {dialog?.kind === 'rename' && current && (
        <NameDialog group={current} onClose={() => setDialog(null)} onSaved={reload} />
      )}
      {dialog?.kind === 'members' && current && (
        <MembersDialog group={current} onClose={() => setDialog(null)} onChanged={() => groups.reload()} />
      )}
      {dialog?.kind === 'delete' &&
        current &&
        (current.collections.length > 0 ? (
          <Dialog
            title={t('admin.groups.blocked.title')}
            onClose={() => setDialog(null)}
            footer={
              <>
                <button type="button" className="btn" onClick={() => setDialog(null)} data-autofocus>
                  {t('common.close')}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    setDialog(null);
                    onOpenCollections();
                  }}
                >
                  {t('admin.groups.blocked.go')}
                </button>
              </>
            }
          >
            <div className="adm-confirm">
              <p>
                <Rich
                  text={t('admin.groups.blocked.why')}
                  vars={{
                    name: current.name,
                    collections: current.collections.map((c) => t('common.quoted', { text: c.name })).join(', '),
                  }}
                  parts={{ b: (s) => <b>{s}</b> }}
                />
              </p>
              <p>{t('admin.groups.blocked.how')}</p>
            </div>
          </Dialog>
        ) : (
          <Confirm
            title={t('admin.groups.delete.title', { name: current.name })}
            action={t('admin.groups.delete.action')}
            danger
            onConfirm={() => remove(current)}
            onClose={() => setDialog(null)}
          >
            <p>
              {current.member_count > 0
                ? t.n('admin.groups.delete.members', current.member_count)
                : t('admin.groups.delete.noMembers')}
            </p>
            <p>{t('admin.groups.delete.final')}</p>
          </Confirm>
        ))}
    </section>
  );
}
