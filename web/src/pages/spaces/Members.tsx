/**
 * Who a space is shared with, in a sheet over it: its owners ask people and groups in, say what each may do, and take
 * them out; anyone in it can leave. What changes takes hold at once, on every page and file of the space.
 */
import { useEffect, useId, useState } from 'react';
import { ApiError } from '../../api';
import { Search, User, Users, X } from '../../components/icons';
import { Sheet } from '../../components/Sheet';
import { type Key, useT } from '../../i18n';
import { useRead } from '../../reads';
import { useMedia } from '../reading';
import {
  dropMember,
  type Member,
  type Person,
  peopleRead,
  ROLES,
  type SpaceRole,
  type SpaceView,
  setMember,
} from './model';

/** A pause in typing this long, in milliseconds, and the names that fit are asked for. */
const ASK_AFTER = 150;

/** What stands under a name: how many a group is, or a person's login where it is not the name already. */
const under = (of: Person, t: ReturnType<typeof useT>): string | false =>
  of.type === 'group' ? t.n('space.members.group', of.people ?? 0) : of.login !== of.name && (of.login ?? '');

export function MembersSheet({
  view,
  me,
  open,
  onClose,
  onChanged,
  onLeft,
}: {
  view: SpaceView;
  /** The reader, as a member is named ('user:…'). */
  me: string;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  onLeft: () => void;
}) {
  const t = useT();
  const phone = useMedia('(max-width: 640px)');
  const { space, members } = view;
  const owner = space.role === 'owner';
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const act = async (principal: string, run: () => Promise<unknown>, then: () => void = onChanged) => {
    setBusy(principal);
    setError('');
    try {
      await run();
      then();
    } catch (e) {
      setError(e instanceof ApiError && e.status ? e.message : t('spaces.error'));
    } finally {
      setBusy('');
    }
  };
  const mine = members.some((m) => m.principal === me);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      side={phone ? 'bottom' : 'right'}
      modal
      label={t('space.members')}
      className="space-members"
    >
      {owner && (
        <AskIn
          members={members}
          busy={!!busy}
          onPick={(p, role) => void act(p.principal, () => setMember(space.id, p.principal, role))}
        />
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul className="member-rows">
        {members.map((m) => (
          <li key={m.principal}>
            <Face of={m} />
            <span className="member-name">
              <b>{m.name}</b>
              <span className="meta">
                {[under(m, t), m.principal === me && t('space.members.you')].filter(Boolean).join(' · ')}
              </span>
            </span>
            {owner ? (
              <RoleSelect
                of={m}
                disabled={busy === m.principal}
                onChange={(role) => void act(m.principal, () => setMember(space.id, m.principal, role))}
              />
            ) : (
              <span className="member-role">{t(`spaces.role.${m.role}` as Key)}</span>
            )}
            {owner && m.principal !== me && (
              <button
                type="button"
                className="btn ghost icon-only"
                disabled={busy === m.principal}
                aria-label={t('space.members.remove', { name: m.name })}
                title={t('space.members.remove', { name: m.name })}
                onClick={() => void act(m.principal, () => dropMember(space.id, m.principal))}
              >
                <X size={15} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {view.admins_read && <p className="spaces-note">{t('spaces.adminsRead')}</p>}
      {mine && members.length > 1 && (
        <button
          type="button"
          className="btn small quiet danger"
          disabled={!!busy}
          onClick={() => void act(me, () => dropMember(space.id, me), onLeft)}
        >
          {t('space.leave')}
        </button>
      )}
    </Sheet>
  );
}

const Face = ({ of }: { of: Person }) => (
  <span className="member-face" aria-hidden>
    {of.type === 'group' ? <Users size={15} /> : ([...of.name][0] ?? <User size={15} />)}
  </span>
);

function RoleSelect({
  of,
  disabled,
  onChange,
}: {
  of: Pick<Member, 'type' | 'name' | 'role'>;
  disabled: boolean;
  onChange: (role: SpaceRole) => void;
}) {
  const t = useT();
  return (
    <select
      value={of.role}
      disabled={disabled}
      aria-label={t('space.members.roleOf', { name: of.name })}
      onChange={(e) => onChange(e.target.value as SpaceRole)}
    >
      {/* A space belongs to people: a group's members come and go by an administrator's hand. */}
      {ROLES.filter((r) => r !== 'owner' || of.type === 'user').map((r) => (
        <option key={r} value={r}>
          {t(`spaces.role.${r}` as Key)}
        </option>
      ))}
    </select>
  );
}

/** Finding somebody by the beginning of their name, and asking them in with a press. */
function AskIn({
  members,
  busy,
  onPick,
}: {
  members: Member[];
  busy: boolean;
  onPick: (p: Person, role: SpaceRole) => void;
}) {
  const t = useT();
  const id = useId();
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [role, setRole] = useState<SpaceRole>('reader');
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(typed.trim()), ASK_AFTER);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const { data } = useRead<{ people: Person[] }>(q ? peopleRead(q) : null, { keep: true });
  const inside = new Set(members.map((m) => m.principal));
  const found = q ? (data?.people ?? []).filter((p) => !inside.has(p.principal)) : [];
  return (
    <div className="member-ask">
      <label htmlFor={id}>{t('space.members.ask')}</label>
      <div className="member-ask-line">
        <span className="member-find">
          <Search size={15} />
          <input
            id={id}
            value={typed}
            autoComplete="off"
            data-autofocus
            placeholder={t('space.members.find')}
            onChange={(e) => setTyped(e.target.value)}
          />
        </span>
        <select
          value={role}
          aria-label={t('space.members.role')}
          onChange={(e) => setRole(e.target.value as SpaceRole)}
        >
          {ROLES.filter((r) => r !== 'owner').map((r) => (
            <option key={r} value={r}>
              {t(`spaces.role.${r}` as Key)}
            </option>
          ))}
        </select>
      </div>
      {q && (
        <ul className="member-found" aria-live="polite">
          {found.map((p) => (
            <li key={p.principal}>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onPick(p, role);
                  setTyped('');
                  setQ('');
                }}
              >
                <Face of={p} />
                <span className="member-name">
                  <b>{p.name}</b>
                  <span className="meta">{under(p, t)}</span>
                </span>
              </button>
            </li>
          ))}
          {data && found.length === 0 && <li className="meta">{t('space.members.nobody')}</li>}
        </ul>
      )}
    </div>
  );
}
