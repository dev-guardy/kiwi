/**
 * People's spaces as an administrator sees them (GET /api/admin/spaces, server/src/api/spaces.ts): found among many by
 * their name or their owner's, those nobody uses or owns told apart, each given another owner, taken away or brought
 * back; and who may make one and how much it may hold. What is in one is its members' business: it is not shown here.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { del, post, put } from '../api';
import { Badge, Time } from '../components/ui';
import { type Key, useT } from '../i18n';
import { Sliding } from '../motion';
import { spaceAddress } from '../space';
import { fmtBytes, fmtNum } from '../util';
import { errorText } from './api';
import { useFind, useUserChoices } from './people';
import {
  Choices,
  Confirm,
  Dialog,
  Empty,
  FilterTabs,
  FindBox,
  ListPages,
  LoadError,
  RowMenu,
  SectionHead,
  TableFrame,
  TextField,
  useLoad,
  useNotify,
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
  description: string;
  created_at: string;
  removed_at: string | null;
  used_at: string;
  owners: Array<{ name: string; login: string }>;
  members: number;
  files: number;
  bytes: number;
}
type List = 'all' | 'idle' | 'ownerless' | 'removed';
type Order = 'used' | 'name' | 'size' | 'made';
interface SpacePage {
  spaces: SpaceRow[];
  total: number;
  counts: Record<List, number>;
  page: number;
  size: number;
  idle_days: number;
  trash_days: number;
  may_enter: boolean;
  rules: Rules;
}

const LISTS: Array<[List, Key]> = [
  ['all', 'admin.spaces.list.all'],
  ['idle', 'admin.spaces.list.idle'],
  ['ownerless', 'admin.spaces.ownerless'],
  ['removed', 'admin.spaces.list.removed'],
];
const ORDERS: Array<[Order, Key]> = [
  ['used', 'admin.spaces.order.used'],
  ['name', 'admin.spaces.order.name'],
  ['size', 'admin.spaces.order.size'],
];
const NONE: Record<List, Key> = {
  all: 'admin.spaces.none',
  idle: 'admin.spaces.none.idle',
  ownerless: 'admin.spaces.none.ownerless',
  removed: 'admin.spaces.none.removed',
};

export function SpacesTab() {
  const t = useT();
  const notify = useNotify();
  const find = useFind();
  const [list, setList] = useState<List>('all');
  const [order, setOrder] = useState<Order>('used');
  // The page belongs to what is being looked at: another list, order or search starts at the first.
  const looking = `${list}\n${order}\n${find.q}`;
  const [turned, setTurned] = useState({ looking, page: 1 });
  const page = turned.looking === looking ? turned.page : 1;
  const ask = new URLSearchParams({ list, sort: order, page: String(page), ...(find.q ? { q: find.q } : {}) });
  const { data, error, stale, reload } = useLoad<SpacePage>(`/api/admin/spaces?${ask}`);
  const [dialog, setDialog] = useState<{ kind: 'give' | 'remove'; space: SpaceRow } | { kind: 'rules' } | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const shown = data?.spaces ?? [];
  const pastEnd = !stale && !!data && shown.length === 0 && data.total > 0;
  useEffect(() => {
    if (pastEnd) setTurned({ looking, page: Math.ceil(data!.total / data!.size) });
  }, [pastEnd, looking, data]);

  const close = () => setDialog(null);
  const restore = async (s: SpaceRow) => {
    try {
      await post(`/api/admin/spaces/${s.id}/restore`, {});
      notify(t('admin.spaces.restored', { name: s.name }));
      await reload();
    } catch (e) {
      notify(errorText(e), 'error');
    }
  };
  const remove = async (s: SpaceRow) => {
    await del(`/api/admin/spaces/${s.id}`);
    notify(t('admin.spaces.gone', { name: s.name }));
    await reload();
  };

  const table = (
    <TableFrame label={t('spaces.title')} busy={stale}>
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
            <th scope="col">{t(list === 'removed' ? 'admin.spaces.col.removed' : 'admin.spaces.col.used')}</th>
            <th scope="col">
              <span className="sr-only">{t('admin.spaces.col.more')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {!data ? (
            <WaitRows cols={6} rows={4} />
          ) : (
            shown.map((s) => (
              <tr key={s.id}>
                <th scope="row" className="name">
                  {data.may_enter && !s.removed_at ? <a href={spaceAddress(s.id)}>{s.name}</a> : s.name}
                  {s.description && <span className="adm-cell-sub">{s.description}</span>}
                </th>
                <td>
                  {s.owners.length ? (
                    <span title={s.owners.map((o) => o.login).join(', ')}>
                      {s.owners.map((o) => o.name).join(', ')}
                    </span>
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
                  <Time iso={s.removed_at ?? s.used_at} />
                </td>
                <td className="adm-cell-action">
                  <span className="adm-row-actions">
                    {s.removed_at ? (
                      <button type="button" className="btn small adm-row-btn" onClick={() => void restore(s)}>
                        {t('admin.spaces.restore')}
                      </button>
                    ) : (
                      <RowMenu
                        label={t('admin.moreNamed', { name: s.name })}
                        items={[
                          { label: t('admin.spaces.give'), onSelect: () => setDialog({ kind: 'give', space: s }) },
                          {
                            label: t('admin.spaces.remove'),
                            danger: true,
                            onSelect: () => setDialog({ kind: 'remove', space: s }),
                          },
                        ]}
                      />
                    )}
                  </span>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </TableFrame>
  );

  return (
    <section aria-labelledby="adm-spaces-title">
      <SectionHead
        id="adm-spaces-title"
        title={t('spaces.title')}
        count={data?.counts.all}
        sub={t('admin.spaces.sub')}
        actions={
          <button type="button" className="btn" disabled={!data} onClick={() => setDialog({ kind: 'rules' })}>
            {t('admin.spaces.rules')}
          </button>
        }
      />
      <div className="adm-bar" ref={top}>
        <FilterTabs
          label={t('admin.view')}
          value={list}
          onChange={setList}
          options={LISTS.map(([id, label]) => ({
            id,
            label: t(label),
            n: data?.counts[id] ?? null,
            ...(id === 'ownerless' ? { tone: 'accent' as const } : {}),
          }))}
        />
        <div className="adm-tools">
          <FindBox
            value={find.typed}
            onChange={find.setTyped}
            label={t('admin.spaces.find')}
            placeholder={t('admin.spaces.find')}
          />
          <Sliding className="segmented" role="group" aria-label={t('admin.spaces.order')}>
            {ORDERS.map(([id, label]) => (
              <button key={id} type="button" aria-pressed={order === id} onClick={() => setOrder(id)}>
                {t(label)}
              </button>
            ))}
          </Sliding>
        </div>
      </div>
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : data && data.total === 0 ? (
        find.q ? (
          <Empty
            title={t('admin.spaces.noMatch', { q: find.q })}
            action={
              <button type="button" className="btn" onClick={find.clear}>
                {t('admin.users.clearSearch')}
              </button>
            }
          />
        ) : (
          <Empty title={t(NONE[list])}>
            {list === 'all'
              ? t('admin.spaces.none.hint')
              : list === 'idle'
                ? t('admin.spaces.idle.hint', { n: data.idle_days })
                : undefined}
          </Empty>
        )
      ) : (
        <>
          {list === 'idle' && data && (
            <p className="adm-hint is-before">{t('admin.spaces.idle.hint', { n: data.idle_days })}</p>
          )}
          {list === 'removed' && data && (
            <p className="adm-hint is-before">{t('admin.spaces.removed.hint', { n: data.trash_days })}</p>
          )}
          {table}
          {data && (
            <ListPages
              page={data.page}
              size={data.size}
              total={data.total}
              shown={shown.length}
              range="admin.spaces.range"
              label={t('admin.spaces.pager')}
              onPage={(n) => {
                setTurned({ looking, page: n });
                top.current?.scrollIntoView({ block: 'start' });
              }}
            />
          )}
        </>
      )}
      {dialog?.kind === 'rules' && data && (
        <RulesDialog rules={data.rules} onClose={close} onSaved={() => void reload()} />
      )}
      {dialog?.kind === 'give' && (
        <GiveDialog
          space={dialog.space}
          onClose={close}
          onDone={() => {
            close();
            void reload();
          }}
        />
      )}
      {dialog?.kind === 'remove' && data && (
        <Confirm
          title={t('admin.spaces.remove.title', { name: dialog.space.name })}
          action={t('admin.spaces.remove')}
          danger
          onConfirm={() => remove(dialog.space)}
          onClose={close}
        >
          <p>{t.n('admin.spaces.remove.body', dialog.space.members, { days: data.trash_days })}</p>
        </Confirm>
      )}
    </section>
  );
}

/** Who may make a space, and how much one may hold. */
function RulesDialog({ rules, onClose, onSaved }: { rules: Rules; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const notify = useNotify();
  const id = useId();
  const [by, setBy] = useState(rules.by);
  const [each, setEach] = useState(String(rules.per_person));
  const [files, setFiles] = useState(String(rules.files));
  const [saving, setSaving] = useState(false);
  const whole = (v: string, most: number) => /^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= most;
  const good = { each: whole(each, 1000), files: whole(files, 100_000) };
  const asked: Rules = { ...rules, by, per_person: Number(each), files: Number(files) };
  const same = by === rules.by && asked.per_person === rules.per_person && asked.files === rules.files;
  const save = async () => {
    if (!good.each || !good.files || same) return;
    setSaving(true);
    try {
      await put('/api/admin/spaces/rules', asked);
      notify(t('admin.spaces.saved'));
      onSaved();
      onClose();
    } catch (e) {
      notify(errorText(e, t('admin.ai.saveFailed')), 'error');
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={t('admin.spaces.rules')}
      onClose={onClose}
      onSubmit={() => void save()}
      busy={saving}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={!good.each || !good.files || same || saving}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </>
      }
    >
      <fieldset className="adm-fieldset">
        <legend id={`${id}-by`}>{t('admin.spaces.by')}</legend>
        <Choices<Rules['by']>
          value={by}
          options={[
            { value: 'admins', label: t('admin.spaces.by.admins') },
            { value: 'members', label: t('admin.spaces.by.members') },
          ]}
          onChoose={setBy}
          disabled={saving}
          labelledBy={`${id}-by`}
          describedBy={`${id}-by-hint`}
        />
        <p id={`${id}-by-hint`} className="adm-hint">
          {t('admin.spaces.by.hint')}
        </p>
      </fieldset>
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
      </div>
      <p className="adm-hint">{t('admin.spaces.size.hint')}</p>
    </Dialog>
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
      <p className="adm-hint is-before">{t('admin.spaces.give.hint')}</p>
      <FindBox
        value={find.typed}
        onChange={find.setTyped}
        label={t('admin.users.find')}
        placeholder={t('admin.users.find')}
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
