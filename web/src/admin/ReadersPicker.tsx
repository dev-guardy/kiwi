import { useId, useState } from 'react';
import { Globe, Search, User, Users, X } from '../components/icons';
import { type Translate, useT } from '../i18n';
import { nameOf, remember, useFind, useGroupChoices, useUserChoices } from './people';
import { ChecklistWait } from './ui';

type Mode = 'all' | 'members' | 'specific';

export const modeOf = (principals: string[]): Mode =>
  principals.includes('all') ? 'all' : principals.includes('members') ? 'members' : 'specific';

/** What a reader list means in one line, given whether the server lets people read without signing in. */
export function explainMode(t: Translate, mode: Mode, guestAccess: boolean): string {
  if (mode === 'all') return guestAccess ? t('admin.readers.explain.all.guests') : t('admin.readers.explain.all');
  if (mode === 'members')
    return guestAccess ? t('admin.readers.explain.members.guests') : t('admin.readers.explain.members');
  return t('admin.readers.explain.specific');
}

/**
 * Choosing who may read a collection: anyone, anyone signed in, or named groups and users.
 * The named choice is a checklist found by typing: the first few groups and people are
 * listed, and any other is one word away, however many accounts there are. It works with a
 * keyboard as plain checkboxes do.
 */
export function ReadersPicker({
  value,
  onChange,
  guestAccess,
  error,
}: {
  value: string[];
  onChange: (principals: string[]) => void;
  guestAccess: boolean;
  error?: string;
}) {
  const t = useT();
  const id = useId();
  const mode = modeOf(value);
  // What was ticked under "specific" survives a look at the other two choices.
  const [picked, setPicked] = useState<string[]>(() => (mode === 'specific' ? value : []));
  const find = useFind();
  const groups = useGroupChoices(mode === 'specific' ? find.q : '');
  const users = useUserChoices(mode === 'specific' ? find.q : '');

  const choose = (m: Mode) => onChange(m === 'specific' ? picked : [m]);
  const toggle = (principal: string, name?: string) => {
    if (name) remember(principal, name);
    const next = picked.includes(principal) ? picked.filter((p) => p !== principal) : [...picked, principal];
    setPicked(next);
    onChange(next);
  };

  const shownGroups = groups.data?.groups ?? [];
  const shownUsers = users.data?.users ?? [];
  const waiting = !groups.data || !users.data;
  const failed = (!groups.data && groups.error) || (!users.data && users.error);
  // People beyond the ones listed: said, so that a short list is not taken for everyone.
  const beyond =
    (users.data ? users.data.total - shownUsers.length : 0) +
    (groups.data ? groups.data.total - shownGroups.length : 0);
  const labelOf = (principal: string) =>
    nameOf(principal) ?? t(principal.startsWith('group:') ? 'admin.readers.deletedGroup' : 'admin.readers.deletedUser');

  const options: Array<{ mode: Mode; title: string; icon: React.ReactNode }> = [
    { mode: 'all', title: t('admin.readers.all'), icon: <Globe size={16} /> },
    { mode: 'members', title: t('admin.readers.members'), icon: <User size={16} /> },
    { mode: 'specific', title: t('admin.readers.specific'), icon: <Users size={16} /> },
  ];

  return (
    <fieldset className="adm-readers" aria-describedby={error ? `${id}-error` : undefined}>
      <legend>{t('admin.readers.title')}</legend>
      <div className="adm-readers-modes">
        {options.map((o) => (
          <label key={o.mode} className={`adm-mode${mode === o.mode ? ' on' : ''}`}>
            <input
              type="radio"
              name={`${id}-mode`}
              checked={mode === o.mode}
              onChange={() => choose(o.mode)}
              aria-describedby={`${id}-${o.mode}`}
            />
            <span className="adm-mode-icon">{o.icon}</span>
            <span className="adm-mode-text">
              <b>{o.title}</b>
              <span id={`${id}-${o.mode}`}>{explainMode(t, o.mode, guestAccess)}</span>
            </span>
          </label>
        ))}
      </div>

      {mode === 'specific' && (
        <div className="adm-pick">
          {picked.length > 0 && (
            <ul className="adm-picked" aria-label={t('admin.readers.picked')}>
              {picked.map((p) => (
                <li key={p} className="chip accent">
                  {p.startsWith('group:') ? <Users size={12} /> : <User size={12} />}
                  {labelOf(p)}
                  <button
                    type="button"
                    onClick={() => toggle(p)}
                    aria-label={t('admin.readers.remove', { name: labelOf(p) })}
                  >
                    <X size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="adm-search">
            <Search size={15} />
            <input
              type="search"
              value={find.typed}
              onChange={(e) => find.setTyped(e.target.value)}
              placeholder={t('admin.readers.find')}
              aria-label={t('admin.readers.find')}
              onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
            />
          </div>
          <div
            className={`adm-checklist${groups.stale || users.stale ? ' adm-stale' : ''}`}
            aria-busy={waiting || groups.stale || users.stale}
          >
            {shownGroups.length > 0 && (
              <fieldset aria-labelledby={`${id}-g`}>
                <div className="adm-checklist-head" id={`${id}-g`}>
                  {t('admin.readers.groups')}
                </div>
                {shownGroups.map((g) => (
                  <label key={g.id} className="adm-check">
                    <input
                      type="checkbox"
                      checked={picked.includes(`group:${g.id}`)}
                      onChange={() => toggle(`group:${g.id}`, g.name)}
                    />
                    <span className="adm-check-name">{g.name}</span>
                    <span className="adm-check-meta">{t.n('admin.members', g.member_count)}</span>
                  </label>
                ))}
              </fieldset>
            )}
            {shownUsers.length > 0 && (
              <fieldset aria-labelledby={`${id}-u`}>
                <div className="adm-checklist-head" id={`${id}-u`}>
                  {t('admin.readers.users')}
                </div>
                {shownUsers.map((u) => (
                  <label key={u.id} className="adm-check">
                    <input
                      type="checkbox"
                      checked={picked.includes(`user:${u.id}`)}
                      onChange={() => toggle(`user:${u.id}`, u.name)}
                    />
                    <span className="adm-check-name">{u.name}</span>
                    <span className="adm-check-meta">
                      {u.disabled ? `${u.login} · ${t('admin.disabled')}` : u.login}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {failed ? (
              <p className="adm-checklist-none" role="alert">
                {failed}{' '}
                <button
                  type="button"
                  className="adm-link"
                  onClick={() => void Promise.all([groups.reload(), users.reload()])}
                >
                  {t('common.retry')}
                </button>
              </p>
            ) : waiting ? (
              <ChecklistWait />
            ) : (
              shownGroups.length === 0 &&
              shownUsers.length === 0 && (
                <p className="adm-checklist-none">
                  {find.q ? t('admin.readers.noMatch', { q: find.q }) : t('admin.readers.none')}
                </p>
              )
            )}
          </div>
          {beyond > 0 && <p className="adm-hint">{t.n('admin.pick.beyond', beyond)}</p>}
        </div>
      )}
      {error && (
        <p className="adm-field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
