/**
 * People's spaces as an administrator sees them (GET /api/admin/spaces, server/src/api/spaces.ts): who may make one and
 * how much each may hold, and which there are, whose, and how large. What is in one is its members' business: it is
 * not shown here. A space whose owner has left is given to somebody.
 */
import { useId, useState } from 'react';
import { put } from '../api';
import { Badge, Time } from '../components/ui';
import { useT } from '../i18n';
import { spaceAddress } from '../space';
import { fmtBytes, fmtNum } from '../util';
import { errorText } from './api';
import { useFind, useUserChoices } from './people';
import {
  Choices,
  Dialog,
  Empty,
  FindBox,
  LoadError,
  SectionHead,
  SettingRow,
  TableFrame,
  TextField,
  useLoad,
  useNotify,
  useSettingIds,
  WaitRows,
} from './ui';

interface Rules {
  by: 'admins' | 'members';
  per_person: number;
  files: number;
}
interface SpaceRow {
  id: string;
  name: string;
  created_at: string;
  removed_at: string | null;
  owners: string[];
  members: number;
  files: number;
  bytes: number;
}

export function SpacesTab() {
  const t = useT();
  const { data, error, reload } = useLoad<{ spaces: SpaceRow[]; rules: Rules }>('/api/admin/spaces');
  const [giving, setGiving] = useState<SpaceRow | null>(null);
  return (
    <section aria-labelledby="adm-spaces-title">
      <SectionHead
        id="adm-spaces-title"
        title={t('spaces.title')}
        count={data?.spaces.length}
        sub={t('admin.spaces.sub')}
      />
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : (
        <>
          {data && <RulesForm rules={data.rules} onSaved={() => void reload()} />}
          {data?.spaces.length === 0 ? (
            <Empty title={t('admin.spaces.none')}>{t('admin.spaces.none.hint')}</Empty>
          ) : (
            <TableFrame label={t('spaces.title')}>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th scope="col">{t('admin.spaces.col.name')}</th>
                    <th scope="col">{t('admin.spaces.col.owner')}</th>
                    <th scope="col" className="num">
                      {t('admin.spaces.col.members')}
                    </th>
                    <th scope="col" className="num">
                      {t('admin.spaces.col.files')}
                    </th>
                    <th scope="col">{t('admin.spaces.col.made')}</th>
                    <th scope="col">
                      <span className="sr-only">{t('admin.spaces.give')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {!data ? (
                    <WaitRows cols={6} rows={4} />
                  ) : (
                    data.spaces.map((s) => (
                      <tr key={s.id}>
                        <th scope="row">
                          {s.removed_at ? s.name : <a href={spaceAddress(s.id)}>{s.name}</a>}{' '}
                          {s.removed_at && <Badge>{t('admin.spaces.removed')}</Badge>}
                        </th>
                        <td>
                          {s.owners.length ? (
                            s.owners.join(', ')
                          ) : (
                            <Badge tone="warn">{t('admin.spaces.ownerless')}</Badge>
                          )}
                        </td>
                        <td className="num">{fmtNum(s.members)}</td>
                        <td className="num">
                          {fmtNum(s.files)}
                          {s.bytes > 0 && <span className="adm-cell-sub">{fmtBytes(s.bytes)}</span>}
                        </td>
                        <td>
                          <Time iso={s.created_at} mode="date" />
                        </td>
                        <td className="adm-cell-action">
                          {!s.removed_at && (
                            <div className="adm-row-actions">
                              <button type="button" className="btn small" onClick={() => setGiving(s)}>
                                {t('admin.spaces.give')}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </TableFrame>
          )}
        </>
      )}
      {giving && (
        <GiveDialog
          space={giving}
          onClose={() => setGiving(null)}
          onDone={() => {
            setGiving(null);
            void reload();
          }}
        />
      )}
    </section>
  );
}

function RulesForm({ rules, onSaved }: { rules: Rules; onSaved: () => void }) {
  const t = useT();
  const notify = useNotify();
  const who = useSettingIds();
  const size = useSettingIds();
  const [each, setEach] = useState(String(rules.per_person));
  const [files, setFiles] = useState(String(rules.files));
  const [saving, setSaving] = useState(false);
  const whole = (v: string, most: number) => /^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= most;
  const good = { each: whole(each, 1000), files: whole(files, 100_000) };
  const dirty = Number(each) !== rules.per_person || Number(files) !== rules.files;
  const save = async (change: Partial<Rules>) => {
    setSaving(true);
    try {
      await put('/api/admin/spaces/rules', change);
      notify(t('admin.spaces.saved'));
      onSaved();
    } catch (e) {
      notify(errorText(e, t('admin.ai.saveFailed')), 'error');
    } finally {
      setSaving(false);
    }
  };
  return (
    <ul className="adm-settings">
      <SettingRow title={t('admin.spaces.by')} hint={t('admin.spaces.by.hint')} ids={who}>
        <Choices<Rules['by']>
          value={rules.by}
          options={[
            { value: 'admins', label: t('admin.spaces.by.admins') },
            { value: 'members', label: t('admin.spaces.by.members') },
          ]}
          onChoose={(by) => void save({ by })}
          disabled={saving}
          labelledBy={who.title}
          describedBy={who.hint}
        />
      </SettingRow>
      <SettingRow title={t('admin.spaces.size')} hint={t('admin.spaces.size.hint')} ids={size}>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (good.each && good.files && dirty && !saving)
              void save({ per_person: Number(each), files: Number(files) });
          }}
        >
          <div className="adm-inline-field">
            <TextField
              label={t('admin.spaces.perPerson')}
              type="number"
              inputMode="numeric"
              value={each}
              onChange={setEach}
              disabled={saving}
              error={good.each ? undefined : t('admin.spaces.bad', { most: fmtNum(1000) })}
            />
            <TextField
              label={t('admin.spaces.files')}
              type="number"
              inputMode="numeric"
              value={files}
              onChange={setFiles}
              disabled={saving}
              error={good.files ? undefined : t('admin.spaces.bad', { most: fmtNum(100_000) })}
            />
            <button type="submit" className="btn primary" disabled={!good.each || !good.files || !dirty || saving}>
              {saving ? t('common.saving') : t('common.save')}
            </button>
          </div>
        </form>
      </SettingRow>
    </ul>
  );
}

/** Another owner for a space, found by name. Those it has stay. */
function GiveDialog({ space, onClose, onDone }: { space: SpaceRow; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const notify = useNotify();
  const id = useId();
  const find = useFind();
  const users = useUserChoices(find.q);
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const give = async () => {
    setBusy(true);
    try {
      await put(`/api/admin/spaces/${space.id}/owner`, { user: chosen });
      notify(t('admin.spaces.given'));
      onDone();
    } catch (e) {
      notify(errorText(e, t('admin.ai.saveFailed')), 'error');
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={t('admin.spaces.give.title', { name: space.name })}
      onClose={onClose}
      onSubmit={() => void give()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={!chosen || busy}>
            {t('admin.spaces.give')}
          </button>
        </>
      }
    >
      <p className="adm-hint">{t('admin.spaces.give.hint')}</p>
      <FindBox
        value={find.typed}
        onChange={find.setTyped}
        label={t('admin.readers.find')}
        placeholder={t('admin.readers.find')}
      />
      <fieldset className="adm-checklist" aria-label={t('admin.readers.users')}>
        {(users.data?.users ?? [])
          .filter((u) => !u.disabled)
          .map((u) => (
            <label key={u.id} className="adm-check">
              <input type="radio" name={id} checked={chosen === u.id} onChange={() => setChosen(u.id)} />
              <span className="adm-check-name">{u.name}</span>
              <span className="adm-check-meta">{u.login}</span>
            </label>
          ))}
      </fieldset>
    </Dialog>
  );
}
