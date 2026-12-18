import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { type AiSettings, patch } from '../api';
import { Lock } from '../components/icons';
import { Badge, Empty, Time } from '../components/ui';
import { Rich, type Translate, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { fmtNum } from '../util';
import { errorText, type OpsSettings, type SettingsHistory } from './api';
import {
  Choices,
  ListPages,
  LoadError,
  SectionHead,
  SettingRow,
  SkeletonRows,
  TableFrame,
  useAdminPlace,
  useEvery,
  useLoad,
  useNotify,
  useSettingIds,
  WaitRows,
} from './ui';

type OpenTab = (tab: 'agents' | 'edited' | 'ai') => void;

/** How many runners work at once, and where they are managed. */
function AgentsLink({ agents, onOpen }: { agents: OpsSettings['agents']; onOpen: OpenTab }) {
  const t = useT();
  const ids = useSettingIds();
  return (
    <SettingRow title={t('admin.settings.agents')} hint={t('admin.settings.agents.where')} ids={ids}>
      <div className="adm-setting-now">
        <span>
          <Rich
            text={t.n('admin.settings.agents.now', agents.enabled, { live: agents.live })}
            parts={{ b: (n) => <b>{n}</b> }}
          />
        </span>
        <button type="button" className="btn small" onClick={() => onOpen('agents')}>
          {t('admin.settings.agents.open')}
        </button>
      </div>
    </SettingRow>
  );
}

/** How the AI editors publish and whether they are working; they are managed in their own place. */
function AiLink({ onOpen }: { onOpen: OpenTab }) {
  const t = useT();
  const ids = useSettingIds();
  const { data } = useLoad<AiSettings>('/api/admin/ai/settings');
  return (
    <SettingRow title={t('admin.settings.ai')} ids={ids}>
      <div className="adm-setting-now">
        <span>
          {data ? (
            <Rich
              text={t('admin.settings.ai.now', {
                pause: t(data.pause?.paused ? 'admin.settings.ai.paused' : 'admin.settings.ai.running'),
              })}
              vars={{ publish: t(data.publish === 'auto' ? 'ai.mode.auto' : 'ai.mode.review') }}
              parts={{ b: (x) => <b>{x}</b> }}
            />
          ) : (
            '\u00a0'
          )}
        </span>
        <button type="button" className="btn small" onClick={() => onOpen('ai')}>
          {t('admin.settings.ai.open')}
        </button>
      </div>
    </SettingRow>
  );
}

const UPLOADERS: Array<[value: OpsSettings['upload_by'], label: Key, note: Key]> = [
  ['admins', 'admin.settings.upload.admins', 'admin.settings.upload.admins.note'],
  ['unsorted', 'admin.settings.upload.unsorted', 'admin.settings.upload.unsorted.note'],
  ['members', 'admin.settings.upload.members', 'admin.settings.upload.members.note'],
];

const SAVED: Record<OpsSettings['upload_by'], Key> = {
  admins: 'admin.settings.upload.saved.admins',
  unsorted: 'admin.settings.upload.saved.unsorted',
  members: 'admin.settings.upload.saved.members',
};

/** Who may add files to the wiki. */
function UploadRule({ value, onSaved }: { value: OpsSettings['upload_by']; onSaved: () => Promise<void> }) {
  const t = useT();
  const notify = useNotify();
  const ids = useSettingIds();
  const [shown, setShown] = useState(value);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!saving) setShown(value);
  }, [value, saving]);

  const choose = async (next: OpsSettings['upload_by']) => {
    if (next === shown || saving) return;
    const before = shown;
    setShown(next);
    setSaving(true);
    try {
      const r = await patch<{ upload_by: OpsSettings['upload_by'] }>('/api/admin/settings', { upload_by: next });
      setShown(r.upload_by);
      notify(t(SAVED[r.upload_by]));
      void onSaved();
    } catch (e) {
      setShown(before);
      notify(errorText(e, t('admin.settings.saveFailed')), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingRow title={t('admin.settings.upload')} hint={t('admin.settings.upload.hint')} ids={ids}>
      <Choices
        value={shown}
        disabled={saving}
        labelledBy={ids.title}
        describedBy={ids.hint}
        onChoose={(v) => void choose(v)}
        options={UPLOADERS.map(([v, label, note]) => ({ value: v, label: t(label), note: t(note) }))}
      />
    </SettingRow>
  );
}

type EditBy = 'members' | 'admins';
const EDITORS: Array<[EditBy, Key]> = [
  ['members', 'edit.setting_members'],
  ['admins', 'edit.setting_admins'],
];

/** Who may edit pages by hand. */
function EditRule({ value, onSaved, onOpen }: { value: EditBy; onSaved: () => Promise<void>; onOpen: OpenTab }) {
  const t = useT();
  const notify = useNotify();
  const ids = useSettingIds();
  const [shown, setShown] = useState(value);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!saving) setShown(value);
  }, [value, saving]);

  const choose = async (next: EditBy) => {
    if (next === shown || saving) return;
    const before = shown;
    setShown(next);
    setSaving(true);
    try {
      const r = await patch<{ edit_by: EditBy }>('/api/admin/settings', { edit_by: next });
      setShown(r.edit_by);
      notify(t('edit.setting_saved'));
      void onSaved();
    } catch (e) {
      setShown(before);
      notify(errorText(e, t('error.request')), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingRow
      title={t('edit.setting_title')}
      hint={
        <>
          {t('edit.setting_note')}{' '}
          <Rich
            text={t('admin.settings.edited')}
            parts={{
              a: (label) => (
                <button type="button" className="adm-link" onClick={() => onOpen('edited')}>
                  {label}
                </button>
              ),
            }}
          />
        </>
      }
      ids={ids}
    >
      <Choices
        value={shown}
        disabled={saving}
        labelledBy={ids.title}
        describedBy={ids.hint}
        onChoose={(v) => void choose(v)}
        options={EDITORS.map(([v, label]) => ({ value: v, label: t(label) }))}
      />
    </SettingRow>
  );
}

/** Set in the server environment (GET /api/admin/overview): shown, not changed, here. */
interface ServerSettings {
  guest_access: boolean;
  watch_dir: boolean;
  patrol_minutes: number;
}

function ServerFacts() {
  const t = useT();
  const { data } = useLoad<{ settings: ServerSettings }>('/api/admin/overview');
  const s = data?.settings;
  if (!s) return null;
  const rows: Array<[label: Key, value: string, on: boolean, note: Key]> = [
    [
      'admin.server.guest',
      t(s.guest_access ? 'admin.server.on' : 'admin.server.off'),
      s.guest_access,
      s.guest_access ? 'admin.server.guest.on' : 'admin.server.guest.off',
    ],
    [
      'admin.server.watch',
      t(s.watch_dir ? 'admin.server.watch.used' : 'admin.server.watch.none'),
      s.watch_dir,
      s.watch_dir ? 'admin.server.watch.on' : 'admin.server.watch.off',
    ],
    [
      'admin.server.patrol',
      s.patrol_minutes > 0 ? t('admin.server.patrol.every', { n: fmtNum(s.patrol_minutes) }) : t('admin.server.off'),
      s.patrol_minutes > 0,
      s.patrol_minutes > 0 ? 'admin.server.patrol.on' : 'admin.server.patrol.off',
    ],
  ];
  return (
    <section className="adm-section" aria-labelledby="adm-server-title">
      <div className="adm-section-head">
        <h2 id="adm-server-title">{t('admin.server.title')}</h2>
        <span className="adm-section-note">{t('admin.server.hint')}</span>
      </div>
      <dl className="adm-facts">
        {rows.map(([label, value, on, note]) => (
          <div key={label}>
            <dt>{t(label)}</dt>
            <dd>
              <Badge tone={on ? 'ok' : null}>{value}</Badge>
              <small>{t(note)}</small>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The name of a setting in words; a key this build has no words for is shown as it is stored. */
function keyLabel(t: Translate, key: string): string {
  const k = `admin.settings.key.${key}` as Key;
  const text = t(k);
  return text === k ? key : text;
}

/** Words for a stored value, where the console knows them. */
const VALUE_WORDS: Record<string, (v: string) => Key> = {
  'upload.by': (v) => `admin.settings.value.${v}` as Key,
  'edit.by': (v) => `admin.settings.value.${v}` as Key,
  'ai.publish': (v) => `agents.policy.publish.${v}` as Key,
  'ai.publish.important': (v) => `agents.policy.important.${v}` as Key,
  'ai.approval': (v) => `agents.policy.approval.${v}` as Key,
  'ai.publish.unsettled': (v) => `agents.policy.unsettled.${v}` as Key,
};

/** A setting's value as a person reads it. `null` is the default: the setting had not been saved. */
function valueText(t: Translate, key: string, v: unknown): string {
  if (v === null || v === undefined) return t('admin.settings.history.default');
  if (key === 'ai.paused')
    return t(
      v && typeof v === 'object' && (v as { paused?: unknown }).paused === true
        ? 'admin.settings.value.paused'
        : 'admin.settings.value.running',
    );
  if (key === 'budget' && typeof v === 'object') {
    const b = v as { tokensPerDay?: number; reservePercent?: number };
    return `${t('admin.budget.tokens')} ${fmtNum(b.tokensPerDay ?? 0)} · ${t('admin.budget.reserve')} ${fmtNum(b.reservePercent ?? 0)}`;
  }
  if (typeof v === 'object' && v && 'names' in v && 'hidden' in v) {
    const c = v as { names: string[]; hidden: number };
    return [...c.names, ...(c.hidden ? [t.n('admin.settings.history.hidden', c.hidden)] : [])].join(', ') || '–';
  }
  if (typeof v === 'boolean') return t(v ? 'admin.yes' : 'admin.no');
  if (typeof v === 'number') return fmtNum(v);
  if (typeof v === 'string') {
    const words = VALUE_WORDS[key]?.(v);
    const text = words ? t(words) : v;
    return words && text === words ? v : text;
  }
  if (typeof v === 'object')
    return Object.entries(v as Record<string, unknown>)
      .map(([k, x]) => `${k} ${typeof x === 'number' ? fmtNum(x) : String(x)}`)
      .join(' · ');
  return String(v);
}

const HISTORY_SIZE = 30;
/** The runners at their seats change by themselves; the settings follow them this often. */
const RELOAD_MS = 30_000;

/** Every change to a setting, who made it and the value before and after (server/src/api/admin-ops.ts). */
function History() {
  const t = useT();
  const { open } = useAdminPlace();
  const [params, setParams] = useSearchParams();
  const key = params.get('key') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const set = (next: Record<string, string | null>) =>
    setParams(
      (p) => {
        const q = new URLSearchParams(p);
        q.set('tab', 'settings');
        for (const [k, v] of Object.entries(next))
          if (v === null || v === '') q.delete(k);
          else q.set(k, v);
        return q;
      },
      { replace: true },
    );
  const q = new URLSearchParams({ page: String(page), size: String(HISTORY_SIZE) });
  if (key) q.set('key', key);
  const { data, error, stale, reload } = useLoad<SettingsHistory>(`/api/admin/ops/settings?${q}`);
  const keys = [...new Set([...(data?.current.map((c) => c.key) ?? []), ...(key ? [key] : [])])]
    .filter((k) => k !== 'server_version')
    .sort();

  return (
    <section className="adm-section" aria-labelledby="adm-history-title">
      <div className="adm-section-head">
        <h2 id="adm-history-title">{t('admin.settings.history')}</h2>
        {keys.length > 1 && (
          <label className="adm-select">
            <span className="sr-only">{t('admin.settings.history.filter')}</span>
            <select value={key} onChange={(e) => set({ key: e.target.value || null, page: null })}>
              <option value="">{t('admin.settings.history.allKeys')}</option>
              {keys.map((k) => (
                <option key={k} value={k}>
                  {keyLabel(t, k)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : data && data.changes.length === 0 ? (
        <Empty title={t('admin.settings.history.none')}>{t('admin.settings.history.none.body')}</Empty>
      ) : (
        <>
          <TableFrame label={t('admin.settings.history')} busy={stale} className="adm-history">
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col">{t('admin.settings.history.col.what')}</th>
                  <th scope="col">{t('admin.settings.history.col.change')}</th>
                  <th scope="col">{t('admin.settings.history.col.who')}</th>
                  <th scope="col" className="num">
                    {t('admin.settings.history.col.when')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {!data ? (
                  <WaitRows cols={4} rows={3} />
                ) : (
                  data.changes.map((c) => (
                    <tr key={c.id}>
                      <th scope="row" className="name">
                        {keyLabel(t, c.key)}
                      </th>
                      <td className="wrap">
                        {c.redacted ? (
                          <span className="adm-muted" title={t('admin.settings.history.redacted.hint')}>
                            <Lock size={12} /> {t('admin.settings.history.redacted')}
                          </span>
                        ) : (
                          <span className="adm-setting-change">
                            <span className="before">{valueText(t, c.key, c.before)}</span>
                            <span aria-hidden="true"> → </span>
                            <span className="sr-only">, </span>
                            <b>{valueText(t, c.key, c.after)}</b>
                          </span>
                        )}
                      </td>
                      <td>
                        {c.actor_name ?? c.actor_login ?? t('admin.settings.history.system')}
                        {c.actor_login && c.actor_name && <span className="adm-cell-sub">{c.actor_login}</span>}
                      </td>
                      <td className="num">
                        <Time iso={c.at} mode="datetime" />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </TableFrame>
          {data && (
            <ListPages
              page={page}
              size={data.size}
              total={data.total}
              shown={data.changes.length}
              onPage={(p) => set({ page: p === 1 ? null : String(p) })}
              label={t('admin.settings.history.pager')}
              range="admin.settings.history.range"
            />
          )}
        </>
      )}
      <p className="adm-hint">
        {t('admin.settings.history.hint')}{' '}
        <button type="button" className="adm-link" onClick={() => open('audit')}>
          {t('admin.settings.history.auditLink')}
        </button>
      </p>
    </section>
  );
}

/** What an administrator changes while the service runs, what the server was started with, and every change made. */
export function SettingsTab({ onOpen }: { onOpen: OpenTab }) {
  const t = useT();
  const { data, error, reload } = useLoad<OpsSettings & { edit_by?: EditBy }>('/api/admin/settings');
  // The runners at their seats change by themselves; the line about them follows, slowly.
  useEvery(RELOAD_MS, reload);

  return (
    <section aria-labelledby="adm-settings-title">
      <SectionHead id="adm-settings-title" title={t('admin.settings.title')} sub={t('admin.settings.sub')} />
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : !data ? (
        <SkeletonRows rows={4} lead={false} />
      ) : (
        <>
          <ul className="adm-settings">
            <UploadRule value={data.upload_by} onSaved={reload} />
            <EditRule value={data.edit_by ?? 'members'} onSaved={reload} onOpen={onOpen} />
            <AgentsLink agents={data.agents} onOpen={onOpen} />
            <AiLink onOpen={onOpen} />
          </ul>
          <p className="adm-hint">{t('admin.settings.applies')}</p>
        </>
      )}
      <ServerFacts />
      <History />
    </section>
  );
}
