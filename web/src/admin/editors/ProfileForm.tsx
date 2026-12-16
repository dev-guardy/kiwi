/**
 * An agent's profile, edited in place and saved as a new version. While it is being changed, the
 * panel beside it says what the change would make the agent do, as the server works it out from
 * the same parameters its code uses (POST /effects); nothing is saved until "Save" is pressed.
 * If someone saved the agent meanwhile, the save is refused and what was typed stays.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, patch, post } from '../../api';
import { Alert } from '../../components/icons';
import { useT } from '../../i18n';
import type { Key } from '../../i18n/locales/en';
import { ORDER } from '../../office/dispositions';
import { LeaningSheet } from '../../office/Leanings';
import { errorText } from '../api';
import { FormError, TextField, useNotify } from '../ui';
import { ROLE_LABEL } from './bits';
import { EffectsPanel, effectLines } from './Effects';
import { Cards, Checks, Group, IconPicker, NumberField, TextArea } from './fields';
import type { Agent, Dispositions, Effects, Fields, Limits, MemoryPolicy, Role, Roster } from './types';
import { KIND_ROLES, KINDS } from './types';

const FIELD_KEYS: Array<keyof Fields> = [
  'name',
  'icon',
  'intro',
  'kind',
  'roles',
  'dispositions',
  'scope',
  'model',
  'tools',
  'limits',
  'memory',
  'hours',
  'style_note',
];
export const fieldsOf = (a: Fields): Fields =>
  Object.fromEntries(FIELD_KEYS.map((k) => [k, a[k]])) as unknown as Fields;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const LIMITS: Array<keyof Limits> = [
  'concurrent',
  'tokensPerDay',
  'callsPerDay',
  'taskTokens',
  'taskMinutes',
  'reviewRounds',
  'reviewTokens',
];
const MEMORY: Array<keyof MemoryPolicy> = ['retainDays', 'maxEntries'];
const DAYS = [1, 2, 3, 4, 5, 6, 0];
const WORKDAY = { from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5] };

/** A refusal from the server, kept with the field it names (`limits.reviewRounds`, `hours`, …). */
interface Refusal {
  field: string;
  text: string;
}

export function ProfileForm({
  agent,
  roster,
  onSaved,
  onReload,
}: {
  agent: Agent;
  roster: Roster;
  onSaved: (a: Agent) => void;
  onReload: () => void;
}) {
  const t = useT();
  const notify = useNotify();
  const saved = useMemo(() => fieldsOf(agent), [agent]);
  const [draft, setDraft] = useState<Fields>(saved);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [error, setError] = useState('');
  const dirty = !same(draft, saved);
  const locked = agent.status === 'archived';
  const { choices } = roster;

  // A new version arrived (saved here, or elsewhere while nothing was being changed): show it.
  const seenVersion = useRef(agent.version);
  // biome-ignore lint/correctness/useExhaustiveDependencies: acts only when a new version arrives; dirty and saved are read as they stand at that moment
  useEffect(() => {
    if (agent.version === seenVersion.current) return;
    seenVersion.current = agent.version;
    if (!dirty) setDraft(saved);
  }, [agent.version]);

  const fx = useDraftEffects(agent, draft, dirty);

  const set = <K extends keyof Fields>(k: K, v: Fields[K]) => {
    setDraft((d) => ({ ...d, [k]: v }));
    if (refusal && (refusal.field === k || refusal.field.startsWith(`${k}.`))) setRefusal(null);
  };
  const errorFor = (field: string) =>
    refusal && (refusal.field === field || (refusal.field.startsWith(`${field}.`) && !field.includes('.')))
      ? refusal.text
      : undefined;

  // What the server would refuse for want of a choice is said here first, where it is chosen.
  const local: Refusal | null =
    draft.scope.collections?.length === 0
      ? { field: 'scope.collections', text: t('agents.field.collections.pick') }
      : draft.scope.languages?.length === 0
        ? { field: 'scope.languages', text: t('agents.field.languages.pick') }
        : null;

  const save = async () => {
    if (busy || !dirty) return;
    if (local) {
      setRefusal(local);
      return;
    }
    setBusy(true);
    setError('');
    setRefusal(null);
    try {
      const next = await patch<Agent>(`/api/admin/editors/${agent.id}`, { version: agent.version, fields: draft });
      seenVersion.current = next.version;
      setDraft(fieldsOf(next));
      setStale(false);
      notify(t('agents.form.saved', { name: next.name, version: next.version }));
      onSaved(next);
    } catch (e) {
      const data = e instanceof ApiError ? e.data : undefined;
      if (data?.why === 'stale') setStale(true);
      else if (typeof data?.field === 'string') setRefusal({ field: data.field, text: errorText(e) });
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const d = draft.dispositions;
  return (
    <form
      className="agt-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      noValidate
    >
      <div className="agt-form-cols">
        <div className="agt-form-main">
          {locked && <p className="adm-warn">{t('agents.form.archivedNote')}</p>}
          <Group title={t('agents.group.identity')} note={t('agents.group.identity.note')}>
            <TextField
              label={t('agents.field.name')}
              value={draft.name}
              onChange={(v) => set('name', v)}
              maxLength={choices.max.name}
              hint={t('agents.field.name.hint')}
              error={errorFor('name')}
              disabled={locked}
              required
            />
            <TextField
              label={t('agents.field.intro')}
              value={draft.intro}
              onChange={(v) => set('intro', v)}
              maxLength={choices.max.intro}
              hint={t('agents.field.intro.hint')}
              error={errorFor('intro')}
              disabled={locked}
            />
            <IconPicker value={draft.icon} icons={choices.icons} onChange={(v) => set('icon', v)} disabled={locked} />
          </Group>

          <Group title={t('agents.group.kind')} note={t('agents.group.kind.note')}>
            <div className="agt-kinds" role="radiogroup" aria-label={t('agents.group.kind')}>
              {KINDS.map((k) => (
                <label key={k} className={`agt-kind${draft.kind === k ? ' on' : ''}`}>
                  <input
                    type="radio"
                    name="agent-kind"
                    value={k}
                    checked={draft.kind === k}
                    disabled={locked}
                    onChange={() => {
                      // Another kind takes its own work and its own leanings: what the new kind is for.
                      set('kind', k);
                      set('roles', [...KIND_ROLES[k]]);
                    }}
                  />
                  <b>{t(`agents.kind.${k}`)}</b>
                  <span>{t(`agents.kind.${k}.note`)}</span>
                </label>
              ))}
            </div>
          </Group>

          <Group title={t('agents.group.roles')} note={t('agents.group.roles.note')}>
            <Checks<Role>
              label={t('agents.group.roles')}
              values={draft.roles}
              options={choices.roles
                .filter((r) => KIND_ROLES[draft.kind ?? 'wiki'].includes(r))
                .map((r) => ({
                  value: r,
                  label: t(ROLE_LABEL[r]),
                  note: t(`${ROLE_LABEL[r]}.note` as Key),
                }))}
              onChange={(v) =>
                set(
                  'roles',
                  choices.roles.filter((r) => v.includes(r)),
                )
              }
              disabled={locked}
              error={errorFor('roles')}
              hideLabel
            />
          </Group>

          <Group title={t('agents.group.dispositions')} note={t('agents.group.dispositions.note')}>
            <LeaningSheet
              kind={draft.kind}
              dispositions={d}
              roles={draft.roles}
              numbers={fx.effects?.numbers}
              pending={fx.basis}
              saved={dirty ? saved.dispositions : undefined}
              notes
              onChange={(k, v) => set('dispositions', { ...d, [k]: v })}
              disabled={locked}
              errors={Object.fromEntries(ORDER.map((k) => [k, errorFor(`dispositions.${k}`)]))}
            />
          </Group>

          <Scope draft={draft} roster={roster} set={set} locked={locked} errorFor={errorFor} />

          <Group title={t('agents.group.tools')}>
            <TextField
              label={t('agents.field.model')}
              value={draft.model ?? ''}
              onChange={(v) => set('model', v.trim() ? v : null)}
              maxLength={choices.max.model}
              hint={t('agents.field.model.hint')}
              error={errorFor('model')}
              disabled={locked}
            />
            <Cards
              label={t('agents.field.publish')}
              value={draft.tools.publish}
              options={(['policy', 'propose'] as const).map((v) => ({
                value: v,
                label: t(`agents.field.publish.${v}`),
                note: t(`agents.field.publish.${v}.note`),
              }))}
              onChange={(v) => set('tools', { ...draft.tools, publish: v })}
              disabled={locked}
              error={errorFor('tools.publish')}
            />
            <Cards
              label={t('agents.field.merge')}
              value={draft.tools.merge}
              options={(['suggest', 'apply'] as const).map((v) => ({
                value: v,
                label: t(`agents.field.merge.${v}`),
                note: t(`agents.field.merge.${v}.note`),
              }))}
              onChange={(v) => set('tools', { ...draft.tools, merge: v })}
              disabled={locked}
              error={errorFor('tools.merge')}
            />
          </Group>

          <Group title={t('agents.group.limits')} note={t('agents.group.limits.note')}>
            <div className="agt-numbers">
              {LIMITS.map((k) => (
                <NumberField
                  key={k}
                  label={t(`agents.limit.${k}` as Key)}
                  hint={t(`agents.limit.${k}.hint` as Key)}
                  value={draft.limits[k]}
                  range={choices.limits[k]}
                  zeroIsNone
                  onChange={(v) => set('limits', { ...draft.limits, [k]: v })}
                  disabled={locked}
                  error={errorFor(`limits.${k}`)}
                />
              ))}
            </div>
          </Group>

          <Group title={t('agents.group.memory')} note={t('agents.group.memory.note')}>
            <div className="agt-numbers">
              {MEMORY.map((k) => (
                <NumberField
                  key={k}
                  label={t(`agents.memory.${k}` as Key)}
                  hint={t(`agents.memory.${k}.hint` as Key)}
                  value={draft.memory[k]}
                  range={choices.memory[k]}
                  onChange={(v) => set('memory', { ...draft.memory, [k]: v })}
                  disabled={locked}
                  error={errorFor(`memory.${k}`)}
                />
              ))}
            </div>
          </Group>

          <Hours draft={draft} set={set} locked={locked} error={errorFor('hours')} />

          <TextArea
            label={t('agents.field.style')}
            hint={t('agents.field.style.hint')}
            value={draft.style_note}
            max={choices.max.styleNote}
            onChange={(v) => set('style_note', v)}
            disabled={locked}
            error={errorFor('style_note')}
          />
        </div>
        <EffectsPanel
          lines={fx.effects ? effectLines(t, fx.effects, draft) : null}
          basis={dirty ? 'draft' : 'saved'}
          error={fx.error}
        />
      </div>

      {!locked && (dirty || stale) && (
        <section className="agt-savebar" aria-label={t('agents.form.unsaved')}>
          {stale ? (
            <p className="agt-savebar-text" role="alert">
              <Alert size={15} /> {t('agents.form.stale')}
            </p>
          ) : (
            <p className="agt-savebar-text">{t('agents.form.unsaved')}</p>
          )}
          <FormError text={error} />
          <div className="adm-actions">
            {stale ? (
              <button type="button" className="btn" onClick={onReload}>
                {t('agents.form.reload')}
              </button>
            ) : (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setDraft(saved);
                  setRefusal(null);
                  setError('');
                }}
                disabled={busy}
              >
                {t('agents.form.discard')}
              </button>
            )}
            <button type="submit" className="btn primary" disabled={busy || stale}>
              {busy ? t('agents.form.saving') : t('agents.form.save')}
            </button>
          </div>
        </section>
      )}
    </form>
  );
}

/**
 * What the draft would change, asked of the server a moment after the last edit. The saved profile's
 * own when nothing changed. `basis`: the leanings the effects shown were worked out for, while they
 * are not the draft's (the draft's are on their way), else false.
 */
function useDraftEffects(
  agent: Agent,
  draft: Fields,
  dirty: boolean,
): { effects: Effects | null; error?: string; basis: Dispositions | false } {
  const [state, setState] = useState<{ key: string; effects: Effects | null; error?: string; for?: Dispositions }>({
    key: '',
    effects: null,
  });
  const key = dirty ? JSON.stringify(draft) : '';
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is the draft's content (empty when nothing changed): a new draft object with the same content asks nothing again
  useEffect(() => {
    if (!dirty) return;
    let gone = false;
    const timer = setTimeout(() => {
      post<Effects>('/api/admin/editors/effects', { id: agent.id, fields: draft })
        .then((effects) => !gone && setState({ key, effects, for: draft.dispositions }))
        .catch((e) => !gone && setState({ key, effects: null, error: errorText(e) }));
    }, 350);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [key, agent.id]);
  if (!dirty) return { effects: agent.effects, basis: false };
  if (state.key === key) return { ...state, basis: false };
  // Until the answer for this very draft is in, the last one stands, marked as on its way by the panel's basis.
  return state.effects
    ? { effects: state.effects, basis: state.for ?? false }
    : { effects: agent.effects, basis: agent.dispositions };
}

type Setter = <K extends keyof Fields>(k: K, v: Fields[K]) => void;

/** Which collections and source languages it looks in. */
function Scope({
  draft,
  roster,
  set,
  locked,
  errorFor,
}: {
  draft: Fields;
  roster: Roster;
  set: Setter;
  locked: boolean;
  errorFor: (f: string) => string | undefined;
}) {
  const t = useT();
  const s = draft.scope;
  // Collections in the scope this administrator may not read: kept as they are, counted, never named.
  const hidden = s.collections?.filter((id) => !roster.collections.some((c) => c.id === id)).length ?? 0;
  return (
    <Group title={t('agents.group.scope')} note={t('agents.group.scope.note')}>
      <Cards
        label={t('agents.field.collections')}
        value={s.collections === null ? 'all' : 'some'}
        options={[
          { value: 'all', label: t('agents.field.collections.all'), note: '' },
          { value: 'some', label: t('agents.field.collections.some'), note: '' },
        ]}
        onChange={(v) => set('scope', { ...s, collections: v === 'all' ? null : [] })}
        disabled={locked || roster.collections.length === 0}
      />
      {s.collections !== null &&
        (roster.collections.length === 0 ? (
          <p className="adm-hint">{t('agents.field.collections.none')}</p>
        ) : (
          <Checks
            label={t('agents.field.collections')}
            values={s.collections}
            options={roster.collections.map((c) => ({ value: c.id, label: c.name }))}
            onChange={(v) => set('scope', { ...s, collections: v })}
            disabled={locked}
            error={errorFor('scope.collections')}
          />
        ))}
      {s.collections !== null && hidden > 0 && (
        <p className="adm-hint agt-field-after">{t.n('agents.field.collections.hiddenKept', hidden)}</p>
      )}
      <Cards
        label={t('agents.field.languages')}
        value={s.languages === null ? 'all' : 'some'}
        options={[
          { value: 'all', label: t('agents.field.languages.all'), note: '' },
          { value: 'some', label: t('agents.field.languages.some'), note: t('agents.field.languages.hint') },
        ]}
        onChange={(v) => set('scope', { ...s, languages: v === 'all' ? null : [] })}
        disabled={locked || (roster.languages.length === 0 && s.languages === null)}
      />
      {s.languages === null && roster.languages.length === 0 && (
        <p className="adm-hint">{t('agents.field.languages.none')}</p>
      )}
      {s.languages !== null && (
        <Checks
          label={t('agents.field.languages')}
          values={s.languages}
          options={[...new Set([...roster.languages, ...s.languages])].map((l) => ({
            value: l,
            label: languageName(l),
          }))}
          onChange={(v) => set('scope', { ...s, languages: v })}
          disabled={locked}
          error={errorFor('scope.languages')}
        />
      )}
    </Group>
  );
}

/** A language code as its name in the interface's language, where the browser knows it. */
function languageName(code: string): string {
  try {
    const name = new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'language' }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}

/** When it works: any time, or between two times on chosen days. */
function Hours({ draft, set, locked, error }: { draft: Fields; set: Setter; locked: boolean; error?: string }) {
  const t = useT();
  const h = draft.hours;
  return (
    <Group title={t('agents.group.hours')}>
      <Cards
        label={t('agents.group.hours')}
        value={h ? 'some' : 'any'}
        options={[
          { value: 'any', label: t('agents.hours.any'), note: t('agents.hours.any.note') },
          { value: 'some', label: t('agents.hours.some'), note: t('agents.hours.some.note') },
        ]}
        onChange={(v) => set('hours', v === 'any' ? null : WORKDAY)}
        disabled={locked}
        error={error}
        hideLabel
      />
      {h && (
        <div className="agt-hours">
          <TimeField
            label={t('agents.hours.from')}
            value={h.from}
            onChange={(v) => set('hours', { ...h, from: v })}
            disabled={locked}
          />
          <TimeField
            label={t('agents.hours.to')}
            value={h.to}
            onChange={(v) => set('hours', { ...h, to: v })}
            disabled={locked}
          />
          <fieldset className="agt-field agt-days" aria-label={t('agents.hours.days')}>
            <span className="agt-label" aria-hidden>
              {t('agents.hours.days')}
            </span>
            <div className="agt-daylist">
              {DAYS.map((n) => (
                <label key={n} className={h.days.includes(n) ? 'on' : ''}>
                  <input
                    type="checkbox"
                    checked={h.days.includes(n)}
                    disabled={locked}
                    onChange={() =>
                      set('hours', {
                        ...h,
                        days: h.days.includes(n) ? h.days.filter((x) => x !== n) : [...h.days, n].sort(),
                      })
                    }
                  />
                  <span>{t(`agents.day.${n}` as Key)}</span>
                </label>
              ))}
            </div>
            <p className="adm-hint">{t('agents.hours.days.hint')}</p>
          </fieldset>
        </div>
      )}
    </Group>
  );
}

function TimeField({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="adm-field">
      <label>
        {label}
        <input
          type="time"
          value={value}
          step={60}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          required
        />
      </label>
    </div>
  );
}
