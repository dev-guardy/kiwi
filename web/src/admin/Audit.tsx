/**
 * Who changed who may read what (GET /api/admin/audit, server/src/auth/audit.ts): accounts,
 * passwords reset, groups and their members, collections and their readers. A change an
 * administrator made to their own rights is marked, and can be listed on its own.
 *
 * Changes to the other settings (who may upload, runners, budget, the pause) are under Operations.
 */
import { useSearchParams } from 'react-router-dom';
import { Badge, Time } from '../components/ui';
import { type Key, type Translate, useT } from '../i18n';
import { fmtNum } from '../util';
import type { AccessChange } from './api';
import {
  Empty,
  FilterTabs,
  ListPages,
  LoadError,
  SectionHead,
  TableFrame,
  useAdminPlace,
  useLoad,
  WaitRows,
} from './ui';

const SUBJECTS = ['all', 'user', 'group', 'collection', 'document', 'space'] as const;
type Subject = (typeof SUBJECTS)[number];
const SUBJECT_LABEL: Record<Subject, Key> = {
  all: 'admin.audit.show.all',
  user: 'admin.audit.show.user',
  group: 'admin.audit.show.group',
  collection: 'admin.audit.show.collection',
  document: 'admin.audit.show.document',
  space: 'spaces.title',
};
const PER_PAGE = 50;

/** Fields a change can name, in words; a field this build does not know is left out rather than shown by its code. */
const FIELD: Record<string, Key> = {
  name: 'admin.audit.field.name',
  clearance: 'admin.audit.field.clearance',
  is_admin: 'admin.audit.field.is_admin',
  disabled: 'admin.audit.field.disabled',
  groups: 'admin.audit.field.groups',
  principals: 'admin.audit.field.readers',
  level: 'admin.audit.field.level',
};

/** A value as a person reads it: yes or no, a list of names, a number, the readers of a collection. */
function valueText(t: Translate, field: string, v: unknown): string {
  if (v === null || v === undefined) return '–';
  if (typeof v === 'boolean') return t(v ? 'admin.yes' : 'admin.no');
  if (field === 'principals' && Array.isArray(v)) {
    const words = v
      .map((p) => (p === 'all' ? t('admin.readers.all') : p === 'members' ? t('admin.readers.members') : null))
      .filter((x): x is string => !!x);
    const groups = v.filter((p) => typeof p === 'string' && p.startsWith('group:')).length;
    const users = v.filter((p) => typeof p === 'string' && p.startsWith('user:')).length;
    if (groups) words.push(t.n('admin.audit.groups', groups));
    if (users) words.push(t.n('admin.audit.users', users));
    return words.join(', ') || '–';
  }
  if (Array.isArray(v))
    return (
      v
        .map((x) =>
          x && typeof x === 'object'
            ? String((x as { name?: string; login?: string }).name ?? (x as { login?: string }).login ?? '')
            : String(x),
        )
        .filter(Boolean)
        .join(', ') || '–'
    );
  if (typeof v === 'number') return fmtNum(v);
  return String(v);
}

function What({ c }: { c: AccessChange }) {
  const t = useT();
  // A field that came out as it went in is no change: it is not listed.
  const fields = [...new Set([...Object.keys(c.before ?? {}), ...Object.keys(c.after ?? {})])].filter(
    (f) => FIELD[f] && JSON.stringify(c.before?.[f] ?? null) !== JSON.stringify(c.after?.[f] ?? null),
  );
  const extra =
    c.action === 'group.members_added' && Array.isArray(c.after?.added)
      ? t('admin.audit.added', { names: valueText(t, 'added', c.after.added) })
      : c.action === 'group.member_removed' && c.before?.removed
        ? t('admin.audit.removed', { names: valueText(t, 'removed', [c.before.removed]) })
        : c.action === 'user.password_reset' && typeof c.after?.sessions_ended === 'number'
          ? t.n('admin.audit.sessions', c.after.sessions_ended)
          : c.action === 'space.member_set'
            ? `${valueText(t, 'member', c.after?.member)}: ${t(`spaces.role.${String(c.after?.role)}` as Key)}`
            : c.action === 'space.member_removed'
              ? t('admin.audit.removed', { names: valueText(t, 'member', c.before?.member) })
              : null;
  return (
    <>
      <span>{t(`admin.audit.action.${c.action}` as Key, { name: c.subject.name })}</span>
      {c.action.endsWith('.changed') || c.action === 'group.renamed' || c.action === 'document.secured'
        ? fields.map((f) => (
            <span className="adm-cell-sub" key={f}>
              {t(FIELD[f]!)}: {valueText(t, f, c.before?.[f])} → {valueText(t, f, c.after?.[f])}
            </span>
          ))
        : null}
      {extra && <span className="adm-cell-sub">{extra}</span>}
    </>
  );
}

export function AuditTab() {
  const t = useT();
  const { open } = useAdminPlace();
  const [params, setParams] = useSearchParams();
  const subject = SUBJECTS.find((s) => s === params.get('subject')) ?? 'all';
  const own = params.get('own') === '1';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const set = (next: Record<string, string | null>) =>
    setParams(
      (p) => {
        const q = new URLSearchParams(p);
        q.set('tab', 'audit');
        for (const [k, v] of Object.entries(next))
          if (v === null) q.delete(k);
          else q.set(k, v);
        return q;
      },
      { replace: true },
    );
  const q = new URLSearchParams({ page: String(page), size: String(PER_PAGE) });
  if (subject !== 'all') q.set('subject_type', subject);
  if (own) q.set('own', '1');
  const { data, error, stale, reload } = useLoad<{ changes: AccessChange[]; total: number }>(`/api/admin/audit?${q}`);

  return (
    <section aria-labelledby="adm-audit-title">
      <SectionHead id="adm-audit-title" title={t('admin.audit.title')} sub={t('admin.audit.sub')} />
      <div className="adm-bar">
        <FilterTabs
          label={t('admin.audit.filter')}
          value={subject}
          onChange={(s) => set({ subject: s === 'all' ? null : s, page: null })}
          options={SUBJECTS.map((s) => ({ id: s, label: t(SUBJECT_LABEL[s]) }))}
        />
        <div className="adm-tools">
          <label className="adm-check-inline">
            <input
              type="checkbox"
              checked={own}
              onChange={(e) => set({ own: e.target.checked ? '1' : null, page: null })}
            />
            <span>{t('admin.audit.own')}</span>
          </label>
        </div>
      </div>
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : data && data.changes.length === 0 ? (
        <Empty title={t(own || subject !== 'all' ? 'admin.audit.none.filter' : 'admin.audit.none')} />
      ) : (
        <>
          <TableFrame label={t('admin.audit.title')} busy={stale} className="adm-audit">
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col">{t('admin.audit.col.what')}</th>
                  <th scope="col">{t('admin.audit.col.who')}</th>
                  <th scope="col" className="num">
                    {t('admin.audit.col.when')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data ? (
                  data.changes.map((c) => (
                    <tr key={c.id}>
                      <th scope="row" className="wrap">
                        <What c={c} />
                      </th>
                      <td>
                        {c.actor.name ?? c.actor.login}
                        {c.own && (
                          <Badge tone="warn" className="adm-inline-badge" title={t('admin.audit.own.hint')}>
                            {t('admin.audit.ownBadge')}
                          </Badge>
                        )}
                        {c.actor.name && <span className="adm-cell-sub">{c.actor.login}</span>}
                      </td>
                      <td className="num">
                        <Time iso={c.at} mode="datetime" />
                      </td>
                    </tr>
                  ))
                ) : (
                  <WaitRows cols={3} rows={4} />
                )}
              </tbody>
            </table>
          </TableFrame>
          {data && (
            <ListPages
              page={page}
              size={PER_PAGE}
              total={data.total}
              shown={data.changes.length}
              onPage={(p) => set({ page: p === 1 ? null : String(p) })}
              label={t('admin.audit.pager')}
              range="admin.audit.range"
            />
          )}
        </>
      )}
      <p className="adm-hint">
        {t('admin.audit.hint')}{' '}
        <button type="button" className="adm-link" onClick={() => open('settings')}>
          {t('admin.audit.settingsLink')}
        </button>
      </p>
    </section>
  );
}
