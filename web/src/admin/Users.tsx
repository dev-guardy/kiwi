import { useEffect, useId, useRef, useState } from 'react';
import { patch, post } from '../api';
import { useSession } from '../app';
import { Chevron, Plus } from '../components/icons';
import { Badge } from '../components/ui';
import { Rich, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { Sliding } from '../motion';
import { relTime } from '../util';
import { type AdminUser, errorText } from './api';
import {
  type Direction,
  USER_ORDER,
  type UserPage,
  type UserSort,
  useFind,
  useGroupChoices,
  usersPath,
} from './people';
import {
  Avatar,
  ChecklistWait,
  Confirm,
  Dialog,
  Empty,
  FindBox,
  FormError,
  LevelField,
  ListPages,
  LoadError,
  RowMenu,
  SectionHead,
  SkeletonRows,
  TextField,
  useLoad,
  useNotify,
} from './ui';

/**
 * The groups a person is in. The ones they are in come first, whatever is listed under them;
 * the rest are the first few by name, or the ones found by typing when there are more.
 */
function GroupChecks({
  value,
  onChange,
}: {
  value: Array<{ id: string; name: string }>;
  onChange: (v: Array<{ id: string; name: string }>) => void;
}) {
  const t = useT();
  const find = useFind();
  const { data, stale, error, reload } = useGroupChoices(find.q);
  const listed = data?.groups ?? [];
  const has = (id: string) => value.some((g) => g.id === id);
  const toggle = (g: { id: string; name: string }) =>
    onChange(has(g.id) ? value.filter((x) => x.id !== g.id) : [...value, { id: g.id, name: g.name }]);
  // In the list as it was when the dialog opened: a row does not jump to the top the moment it is ticked.
  const [first] = useState(value);
  const above = find.q ? [] : first.filter((g) => !listed.some((l) => l.id === g.id));
  const findable = !!find.typed || (!!data && data.total > listed.length);
  return (
    <fieldset className="adm-fieldset">
      <legend>{t('admin.users.groups')}</legend>
      {findable && (
        <FindBox
          className="adm-find-in"
          value={find.typed}
          onChange={find.setTyped}
          label={t('admin.groups.find')}
          placeholder={t('admin.groups.find')}
        />
      )}
      {!data ? (
        error ? (
          <p className="adm-hint" role="alert">
            {error}{' '}
            <button type="button" className="adm-link" onClick={() => void reload()}>
              {t('common.retry')}
            </button>
          </p>
        ) : (
          <div className="adm-checklist short">
            <ChecklistWait rows={3} />
          </div>
        )
      ) : above.length + listed.length === 0 ? (
        <p className="adm-hint">{find.q ? t('admin.groups.noMatch', { q: find.q }) : t('admin.users.groups.none')}</p>
      ) : (
        <div className={`adm-checklist short${stale ? ' adm-stale' : ''}`} aria-busy={stale}>
          {above.map((g) => (
            <label key={g.id} className="adm-check">
              <input type="checkbox" checked={has(g.id)} onChange={() => toggle(g)} />
              <span className="adm-check-name">{g.name}</span>
            </label>
          ))}
          {listed.map((g) => (
            <label key={g.id} className="adm-check">
              <input type="checkbox" checked={has(g.id)} onChange={() => toggle(g)} />
              <span className="adm-check-name">{g.name}</span>
              <span className="adm-check-meta">{t.n('admin.members', g.member_count)}</span>
            </label>
          ))}
        </div>
      )}
      {data && data.total > listed.length && (
        <p className="adm-hint">{t.n('admin.pick.beyondGroups', data.total - listed.length)}</p>
      )}
    </fieldset>
  );
}

function AdminCheck({
  checked,
  onChange,
  locked,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  locked: boolean;
}) {
  const t = useT();
  const id = useId();
  return (
    <div className="adm-field">
      <label className="adm-toggle">
        <input
          type="checkbox"
          checked={checked}
          disabled={locked}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={`${id}-hint`}
        />
        <span>{t('admin.users.admin')}</span>
      </label>
      <p className="adm-hint" id={`${id}-hint`}>
        {locked ? t('admin.users.admin.locked') : t('admin.users.admin.hint')}
      </p>
    </div>
  );
}

function UserDialog({ user, onClose, onSaved }: { user: AdminUser | null; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const me = useSession().user;
  const notify = useNotify();
  const [login, setLogin] = useState('');
  const [name, setName] = useState(user?.name ?? '');
  const [password, setPassword] = useState('');
  const [clearance, setClearance] = useState(user?.clearance ?? 0);
  const [isAdmin, setIsAdmin] = useState(user?.is_admin ?? false);
  const [inGroups, setInGroups] = useState(user?.groups ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tried, setTried] = useState(false);

  const loginError = user
    ? ''
    : login.trim().length < 2
      ? t('admin.users.error.loginShort')
      : /\s/.test(login.trim())
        ? t('admin.users.error.loginSpace')
        : '';
  const nameError = user && !name.trim() ? t('admin.users.error.name') : '';
  const passwordError = user ? '' : password.length < 8 ? t('admin.users.error.password') : '';

  const ids = (groups: Array<{ id: string }>) => groups.map((g) => g.id).sort();
  const groupsChanged = !!user && ids(inGroups).join() !== ids(user.groups).join();
  const dirty =
    !user || name.trim() !== user.name || clearance !== user.clearance || isAdmin !== user.is_admin || groupsChanged;

  const submit = async () => {
    setTried(true);
    if (loginError || nameError || passwordError) return;
    setBusy(true);
    setError('');
    try {
      if (!user) {
        await post('/api/admin/users', {
          login: login.trim(),
          name: name.trim() || login.trim(),
          password,
          clearance,
          is_admin: isAdmin,
          groups: ids(inGroups),
        });
        notify(t('admin.users.created', { name: name.trim() || login.trim() }));
      } else {
        const body: Record<string, unknown> = {};
        if (name.trim() !== user.name) body.name = name.trim();
        if (clearance !== user.clearance) body.clearance = clearance;
        if (isAdmin !== user.is_admin) body.is_admin = isAdmin;
        if (groupsChanged) body.groups = ids(inGroups);
        await patch(`/api/admin/users/${user.id}`, body);
        notify(
          'clearance' in body || 'is_admin' in body || 'groups' in body ? t('admin.savedApplies') : t('admin.saved'),
        );
      }
      onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={user ? t('admin.editNamed', { name: user.name }) : t('admin.users.add')}
      onClose={onClose}
      onSubmit={() => void submit()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !dirty}>
            {busy ? t('common.saving') : user ? t('common.save') : t('admin.users.create')}
          </button>
        </>
      }
    >
      <FormError text={error} />
      {user ? (
        <p className="adm-ident">
          <Rich text={t('admin.users.ident')} vars={{ login: user.login }} parts={{ b: (s) => <b>{s}</b> }} />
        </p>
      ) : (
        <TextField
          label={t('admin.users.login')}
          value={login}
          onChange={setLogin}
          error={tried ? loginError : ''}
          hint={t('admin.users.login.hint')}
          autoComplete="off"
          maxLength={64}
          autoFocus
        />
      )}
      <TextField
        label={t('admin.users.name')}
        value={name}
        onChange={setName}
        error={tried ? nameError : ''}
        hint={user ? undefined : t('admin.users.name.hint')}
        autoComplete="off"
        maxLength={80}
        autoFocus={!!user}
      />
      {!user && (
        <TextField
          label={t('admin.users.firstPassword')}
          type="password"
          value={password}
          onChange={setPassword}
          error={tried ? passwordError : ''}
          hint={t('admin.users.firstPassword.hint')}
          autoComplete="new-password"
          maxLength={200}
        />
      )}
      <LevelField
        label={t('admin.users.clearance')}
        value={clearance}
        onChange={setClearance}
        hint={t('admin.users.clearance.hint')}
      />
      <GroupChecks value={inGroups} onChange={setInGroups} />
      <AdminCheck checked={isAdmin} onChange={setIsAdmin} locked={!!user && user.id === me?.id} />
    </Dialog>
  );
}

function PasswordDialog({ user, onClose, onSaved }: { user: AdminUser; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const me = useSession().user;
  const notify = useNotify();
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tried, setTried] = useState(false);
  const self = user.id === me?.id;
  const passwordError = password.length < 8 ? t('admin.users.error.password') : '';

  const submit = async () => {
    setTried(true);
    if (passwordError) return;
    setBusy(true);
    setError('');
    try {
      await post(`/api/admin/users/${user.id}/password`, { password });
      notify(self ? t('admin.users.password.changedSelf') : t('admin.users.password.changed', { name: user.name }));
      onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('admin.users.password.reset', { name: user.name })}
      onClose={onClose}
      onSubmit={() => void submit()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? t('admin.users.password.changing') : t('admin.users.password.change')}
          </button>
        </>
      }
    >
      <FormError text={error} />
      <TextField
        label={t('admin.users.password.new')}
        type={show ? 'text' : 'password'}
        value={password}
        onChange={setPassword}
        error={tried ? passwordError : ''}
        hint={self ? t('admin.users.password.hintSelf') : t('admin.users.password.hint')}
        autoComplete="new-password"
        maxLength={200}
        autoFocus
      />
      <label className="adm-toggle">
        <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
        <span>{t('admin.users.password.show')}</span>
      </label>
    </Dialog>
  );
}

/** The orders the list of people can be put in. */
const ORDERS: Array<[id: UserSort, label: Key]> = [
  ['name', 'admin.users.order.name'],
  ['last_login', 'admin.users.order.lastSignIn'],
];

/**
 * The accounts, a page at a time: found by typing a name or a login, ordered and paged by
 * the server, so the place is as quick with ten thousand accounts as with ten. Each row has one
 * action, editing; resetting the password and switching the account off are behind its menu.
 */
export function UsersTab() {
  const t = useT();
  const me = useSession().user;
  const notify = useNotify();
  const find = useFind();
  const [order, setOrder] = useState<{ sort: UserSort; dir: Direction }>({ sort: 'name', dir: 'asc' });
  // The page belongs to what is being looked at: a new search or order starts at the first.
  const looking = `${find.q}\n${order.sort}\n${order.dir}`;
  const [turned, setTurned] = useState({ looking, page: 1 });
  const page = turned.looking === looking ? turned.page : 1;
  const users = useLoad<UserPage>(usersPath({ q: find.q, sort: order.sort, dir: order.dir, page }));
  const [dialog, setDialog] = useState<
    { kind: 'edit' | 'password' | 'disable'; user: AdminUser } | { kind: 'new' } | null
  >(null);
  const [pending, setPending] = useState('');
  const top = useRef<HTMLDivElement>(null);

  const data = users.data;
  const shown = data?.users ?? [];
  const reload = () => void users.reload();
  // A page past the end (the last person on it was the last match): the last page there is.
  const pastEnd = !users.stale && !!data && shown.length === 0 && data.total > 0;
  useEffect(() => {
    if (pastEnd) setTurned({ looking, page: Math.ceil(data!.total / data!.size) });
  }, [pastEnd, looking, data]);
  // Asking for the order the list is in turns it round.
  const orderBy = (sort: UserSort) =>
    setOrder((o) =>
      o.sort === sort ? { sort, dir: o.dir === 'asc' ? 'desc' : 'asc' } : { sort, dir: USER_ORDER[sort] },
    );

  const setDisabled = async (u: AdminUser, disabled: boolean) => {
    await patch(`/api/admin/users/${u.id}`, { disabled });
    notify(
      disabled ? t('admin.users.disabledNotice', { name: u.name }) : t('admin.users.enabledNotice', { name: u.name }),
    );
    await users.reload();
  };
  const enable = async (u: AdminUser) => {
    setPending(u.id);
    try {
      await setDisabled(u, false);
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setPending('');
    }
  };

  return (
    <section aria-labelledby="adm-users-title">
      <SectionHead
        id="adm-users-title"
        title={t('admin.users.title')}
        count={find.q ? null : data?.total}
        sub={t('admin.users.sub')}
        actions={
          <button type="button" className="btn primary" onClick={() => setDialog({ kind: 'new' })}>
            <Plus size={15} /> {t('admin.users.add')}
          </button>
        }
      />
      <div className="adm-bar plain" ref={top}>
        <div className="adm-tools">
          <FindBox
            value={find.typed}
            onChange={find.setTyped}
            label={t('admin.findUsers')}
            placeholder={t('admin.users.find')}
          />
          <Sliding className="segmented" role="group" aria-label={t('admin.users.order')}>
            {ORDERS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={order.sort === id}
                aria-label={
                  order.sort === id
                    ? `${t(label)}, ${t(order.dir === 'asc' ? 'admin.order.asc' : 'admin.order.desc')}`
                    : t(label)
                }
                data-dir={order.sort === id ? order.dir : undefined}
                onClick={() => orderBy(id)}
              >
                {t(label)}
                {order.sort === id && <Chevron size={11} />}
              </button>
            ))}
          </Sliding>
        </div>
      </div>
      {users.error && !data ? (
        <LoadError text={users.error} onRetry={reload} />
      ) : !data ? (
        <SkeletonRows rows={4} />
      ) : data.total === 0 ? (
        find.q ? (
          <Empty
            title={t('admin.users.noMatch')}
            action={
              <button type="button" className="btn" onClick={find.clear}>
                {t('admin.users.clearSearch')}
              </button>
            }
          >
            {t('admin.users.noMatch.body', { q: find.q })}
          </Empty>
        ) : (
          <Empty title={t('admin.users.empty')}>{t('admin.users.empty.body')}</Empty>
        )
      ) : (
        <>
          <ul className={`list adm-list${users.stale ? ' adm-stale' : ''}`} aria-busy={users.stale}>
            {shown.map((u) => {
              const self = u.id === me?.id;
              return (
                <li className={`row adm-row${u.disabled ? ' off' : ''}`} key={u.id}>
                  <Avatar name={u.name} muted={u.disabled} />
                  <div className="main">
                    <div className="adm-title">
                      <b>{u.name}</b>
                      {self && <Badge className="adm-quiet">{t('admin.users.me')}</Badge>}
                      {u.is_admin && <Badge tone="accent">{t('admin.users.admin')}</Badge>}
                      {u.disabled && <Badge tone="del">{t('admin.users.chip.disabled')}</Badge>}
                    </div>
                    <div className="meta">
                      {[
                        u.login,
                        t('admin.users.meta.clearance', { n: u.clearance }),
                        u.groups.length > 0 &&
                          t('admin.users.meta.groups', { names: u.groups.map((g) => g.name).join(', ') }),
                        u.last_sign_in
                          ? t('admin.users.meta.lastSignIn', { when: relTime(u.last_sign_in) })
                          : t('admin.users.meta.never'),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                  <div className="adm-row-actions">
                    {u.disabled ? (
                      <button
                        type="button"
                        className="btn small adm-row-btn"
                        onClick={() => void enable(u)}
                        disabled={pending === u.id}
                        aria-label={t('admin.users.enableNamed', { name: u.name })}
                      >
                        {pending === u.id ? t('admin.working') : t('admin.users.enable')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn small adm-row-btn"
                        onClick={() => setDialog({ kind: 'edit', user: u })}
                        aria-label={t('admin.editNamed', { name: u.name })}
                      >
                        {t('common.edit')}
                      </button>
                    )}
                    <RowMenu
                      label={t('admin.moreNamed', { name: u.name })}
                      items={[
                        u.disabled && { label: t('common.edit'), onSelect: () => setDialog({ kind: 'edit', user: u }) },
                        {
                          label: t('admin.users.password.menu'),
                          onSelect: () => setDialog({ kind: 'password', user: u }),
                        },
                        !u.disabled && {
                          label: t('admin.users.disable'),
                          danger: true,
                          disabled: self,
                          title: self ? t('admin.users.disable.self') : undefined,
                          onSelect: () => setDialog({ kind: 'disable', user: u }),
                        },
                      ]}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
          <ListPages
            page={data.page}
            size={data.size}
            total={data.total}
            shown={shown.length}
            range="admin.users.range"
            label={t('admin.users.pager')}
            onPage={(n) => {
              setTurned({ looking, page: n });
              top.current?.scrollIntoView({ block: 'start' });
            }}
          />
        </>
      )}
      {dialog?.kind === 'new' && <UserDialog user={null} onClose={() => setDialog(null)} onSaved={reload} />}
      {dialog?.kind === 'edit' && <UserDialog user={dialog.user} onClose={() => setDialog(null)} onSaved={reload} />}
      {dialog?.kind === 'password' && (
        <PasswordDialog user={dialog.user} onClose={() => setDialog(null)} onSaved={reload} />
      )}
      {dialog?.kind === 'disable' && (
        <Confirm
          title={t('admin.users.disable.title', { name: dialog.user.name })}
          action={t('admin.users.disable')}
          danger
          onConfirm={() => setDisabled(dialog.user, true)}
          onClose={() => setDialog(null)}
        >
          <p>
            <Rich
              text={t('admin.users.disable.now')}
              vars={{ login: dialog.user.login }}
              parts={{ b: (s) => <b>{s}</b> }}
            />
          </p>
          <p>{t('admin.users.disable.kept')}</p>
        </Confirm>
      )}
    </section>
  );
}
