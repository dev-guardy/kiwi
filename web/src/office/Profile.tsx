/**
 * The chosen agent's card, its upper part: who it is, its signature, the kinds of work it takes,
 * and its leanings as a sheet of scales with the number each sets.
 *
 * Administrators change these in place. A change is a draft until it is saved: the numbers follow
 * it as the server works them out (POST /api/admin/editors/effects, a moment after the last
 * change), and it is saved as one new version, against the version it was begun on, through the
 * console's own endpoint (PATCH /api/admin/editors/:id). A change to the agent meanwhile that
 * touches none of what is being changed here (it was paused, made the default) is no conflict;
 * one that does is said, and the draft waits to be given up. A draft outlives the card being
 * closed, for as long as the page is open.
 */
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { type Dispositions, KIND_ROLES, type Kind, type Role } from '../admin/editors/types';
import { ApiError, patch, post } from '../api';
import { Alert, Check } from '../components/icons';
import { Badge } from '../components/ui';
import { useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { AgentFace, PixelIcon } from './bits';
import type { Character } from './cast';
import { dispositionsOf, type LeaningNumbers, ORDER, position } from './dispositions';
import { LeaningSheet } from './Leanings';
import { MOOD_TONE, moodIcon, moodLabel, traitsOf } from './words';
import './profile.css';

/** The kinds of work, in the order the console lists them (agents/profiles.ts, ROLES). */
const ROLES: readonly Role[] = ['write', 'review', 'discover', 'organise', 'post', 'community', 'reply'];
/** As the server bounds them (agents/profiles.ts, MAX). */
const NAME_MAX = 40;
const INTRO_MAX = 160;

interface Fields {
  name: string;
  intro: string;
  roles: Role[];
  dispositions: Dispositions;
}
type Changes = Partial<Fields>;
/** What a draft was begun on: the version, and the fields as they were then. */
interface Base {
  version: number;
  fields: string;
}

/** Drafts by agent, for as long as the page is open. */
const drafts = new Map<string, { changes: Changes; base: Base }>();

const sameRoles = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((r) => b.includes(r));
const sameField = <K extends keyof Fields>(k: K, a: Fields[K], b: Fields[K]) =>
  k === 'roles'
    ? sameRoles(a as Role[], b as Role[])
    : k === 'dispositions'
      ? ORDER.every((d) => (a as Dispositions)[d] === (b as Dispositions)[d])
      : a === b;
/** The fields as one string, the same whatever order a server lists roles and leanings in. */
const fieldsKey = (f: Fields) =>
  JSON.stringify([f.name, f.intro, [...f.roles].sort(), ORDER.map((d) => f.dispositions[d])]);

/** What the server answers a save with: the profile as stored now. */
interface Saved extends Fields {
  version: number;
}

export function AgentProfile({
  c,
  nameId,
  edit,
  onSaid,
  children,
}: {
  c: Character;
  nameId: string;
  /** An administrator, connected: the profile can be changed here. */
  edit: boolean;
  onSaid: (text: string) => void;
  /** What the agent is doing and did, between who it is (the head) and how it leans (the sheet). */
  children?: ReactNode;
}) {
  const t = useT();
  const e = c.editor;
  // Changed here and saved: shown until the office's own picture has caught up with it.
  const [after, setAfter] = useState<Saved | null>(null);
  const fromOffice: Fields = {
    name: e.name,
    intro: e.intro,
    roles: e.roles.filter((r): r is Role => (ROLES as readonly string[]).includes(r)),
    dispositions: dispositionsOf(e.leans),
  };
  const version = e.version ?? null;
  const ahead = after && (version === null || after.version > version) ? after : null;
  const saved: Fields = ahead ?? fromOffice;
  const savedVersion = ahead?.version ?? version;
  useEffect(() => {
    if (after && version !== null && version >= after.version) setAfter(null);
  }, [after, version]);

  // A server older than this page gives no version: nothing could be saved against it.
  const editable = edit && savedVersion !== null;
  const kept = drafts.get(c.id);
  const [changes, setChanges] = useState<Changes>(kept?.changes ?? {});
  const [base, setBase] = useState<Base | null>(kept?.base ?? null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field: string | null; text: string } | null>(null);
  const draft: Fields = { ...saved, ...changes };
  const dirty = Object.keys(changes).length > 0;

  useEffect(() => {
    if (dirty && base) drafts.set(c.id, { changes, base });
    else drafts.delete(c.id);
  }, [c.id, changes, base, dirty]);

  // The agent changed meanwhile. If nothing being changed here was touched, the draft now stands
  // on the new version; if something was, saving would write over it: say so instead.
  const savedKey = fieldsKey(saved);
  useEffect(() => {
    if (!dirty || !base || savedVersion === null || savedVersion === base.version) return;
    if (savedKey === base.fields) setBase({ version: savedVersion, fields: savedKey });
    else setStale(true);
  }, [dirty, base, savedVersion, savedKey]);

  const set = <K extends keyof Fields>(k: K, v: Fields[K]) => {
    if (!editable) return;
    if (!dirty && savedVersion !== null) setBase({ version: savedVersion, fields: savedKey });
    setChanges((now) => {
      const next = { ...now };
      if (sameField(k, v, saved[k])) delete next[k];
      else next[k] = v;
      return next;
    });
    if (error && (error.field === k || error.field?.startsWith(`${k}.`) || !error.field)) setError(null);
  };
  const discard = () => {
    setChanges({});
    setBase(null);
    setStale(false);
    setError(null);
  };

  const numbers = useDraftNumbers(c.id, draft.dispositions, saved.dispositions, e.numbers, editable);

  const save = async (ev?: FormEvent) => {
    ev?.preventDefault();
    if (!dirty || busy || stale || !base) return;
    setBusy(true);
    setError(null);
    try {
      const next = await patch<Saved>(`/api/admin/editors/${encodeURIComponent(c.id)}`, {
        version: base.version,
        fields: changes,
      });
      setAfter(next);
      setChanges({});
      setBase(null);
      onSaid(t('agents.form.saved', { name: next.name, version: next.version }));
    } catch (err) {
      const data = err instanceof ApiError ? err.data : undefined;
      if (data?.why === 'stale') setStale(true);
      else
        setError({
          field: typeof data?.field === 'string' ? data.field : data?.why === 'lastWriter' ? 'roles' : null,
          text: err instanceof Error && err.message ? err.message : t('error.request'),
        });
    } finally {
      setBusy(false);
    }
  };

  const errorFor = (field: string) =>
    error && (error.field === field || error.field?.startsWith(`${field}.`)) ? error.text : undefined;
  const leaningErrors = error?.field?.startsWith('dispositions.')
    ? { [error.field.slice('dispositions.'.length)]: error.text }
    : undefined;
  const away = c.mood === 'paused' || c.mood === 'noRunner';
  // The temperament in words, as the leanings are now: a change to a leaning changes its word as it is made.
  const traits = traitsOf(
    {
      leans: ORDER.filter((d) => position(d, draft.dispositions[d]) !== 0).map((d): [string, string] => [
        d,
        draft.dispositions[d],
      ]),
    },
    t,
  );

  const body = (
    <>
      <div className="top">
        <AgentFace look={c.look} scale={4} away={away} />
        <div>
          <h2 id={nameId} className="name">
            {editable ? (
              <NameInput
                value={draft.name}
                saved={saved.name}
                onChange={(v) => set('name', v)}
                error={errorFor('name')}
              />
            ) : (
              draft.name
            )}
            <span className="sr-only">, {t('office.card.label', { name: draft.name })}</span>
          </h2>
          <span className="chips">
            {e.is_default && <Badge>{t('agents.default')}</Badge>}
            <Badge tone={MOOD_TONE[c.mood]} className="mood">
              <PixelIcon name={moodIcon(c)} size={12} />
              {moodLabel(c, t)}
            </Badge>
          </span>
        </div>
      </div>
      {editable ? (
        <IntroInput
          value={draft.intro}
          saved={saved.intro}
          onChange={(v) => set('intro', v)}
          error={errorFor('intro')}
        />
      ) : (
        draft.intro && <p className="intro">{draft.intro}</p>
      )}
      <ul className="traits" aria-label={t('office.card.traits')}>
        {traits.length ? (
          traits.map((x) => (
            <li key={x.d} className="chip">
              {x.word}
            </li>
          ))
        ) : (
          <li className="chip">{t('office.trait.none')}</li>
        )}
      </ul>
      {children}
      <Roles
        kind={e.kind ?? 'wiki'}
        roles={draft.roles}
        changed={'roles' in changes}
        onChange={editable ? (v) => set('roles', v) : undefined}
        error={errorFor('roles')}
      />
      <h3>{t('agents.group.dispositions')}</h3>
      <LeaningSheet
        kind={e.kind}
        dispositions={draft.dispositions}
        roles={draft.roles}
        numbers={numbers.numbers}
        pending={numbers.basis}
        saved={editable && dirty ? saved.dispositions : undefined}
        onChange={editable ? (d, v) => set('dispositions', { ...draft.dispositions, [d]: v }) : undefined}
        disabled={busy}
        errors={leaningErrors}
      />
      {numbers.failed && <p className="office-profile-note">{t('agents.fx.failed', { error: numbers.failed })}</p>}
      {editable && (dirty || stale) && (
        <div className="office-profile-save">
          {stale ? (
            <p className="text" role="alert">
              <Alert size={14} /> {t('agents.form.stale')}
            </p>
          ) : (
            <p className="text">{t('agents.form.unsaved')}</p>
          )}
          {error && !error.field && (
            <p className="office-error" role="alert">
              {error.text}
            </p>
          )}
          <span className="actions">
            {stale ? (
              <button type="button" className="btn small primary" onClick={discard}>
                {t('agents.form.reload')}
              </button>
            ) : (
              <>
                <button type="button" className="btn small" onClick={discard} disabled={busy}>
                  {t('agents.form.discard')}
                </button>
                <button type="submit" className="btn small primary" disabled={busy}>
                  {busy ? t('agents.form.saving') : t('common.save')}
                </button>
              </>
            )}
          </span>
        </div>
      )}
    </>
  );

  return editable ? (
    <form className="office-profile" onSubmit={(ev) => void save(ev)} noValidate>
      {body}
    </form>
  ) : (
    <div className="office-profile">{body}</div>
  );
}

/**
 * The numbers for the draft's leanings, asked of the server a moment after the last change; the
 * office's own while nothing is changed. `basis` is the choices the numbers shown were worked out
 * for, when they are not the draft's (the new ones are on their way), else false.
 */
function useDraftNumbers(
  id: string,
  draft: Dispositions,
  saved: Dispositions,
  savedNumbers: LeaningNumbers | null | undefined,
  editable: boolean,
): { numbers: LeaningNumbers | null | undefined; basis: Dispositions | false; failed: string } {
  const key = JSON.stringify(ORDER.map((d) => draft[d]));
  const savedKey = JSON.stringify(ORDER.map((d) => saved[d]));
  const [got, setGot] = useState<{ key: string; for: Dispositions; numbers: LeaningNumbers } | null>(null);
  const [failed, setFailed] = useState('');
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is the draft's content: the same choices in a new object ask nothing again
  useEffect(() => {
    if (!editable || key === savedKey) return;
    let gone = false;
    const timer = window.setTimeout(() => {
      post<{ numbers?: LeaningNumbers }>('/api/admin/editors/effects', { id, fields: { dispositions: draft } })
        .then((fx) => {
          if (gone || !fx.numbers) return;
          setGot({ key, for: draft, numbers: fx.numbers });
          setFailed('');
        })
        .catch((e: unknown) => {
          if (!gone) setFailed(e instanceof Error && e.message ? e.message : 'error');
        });
    }, 300);
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [key, savedKey, id, editable]);
  if (key === savedKey) return { numbers: savedNumbers, basis: false, failed: '' };
  if (got) return { numbers: got.numbers, basis: got.key === key ? false : got.for, failed };
  return { numbers: savedNumbers, basis: saved, failed };
}

/** Escape puts back what is saved, and goes no further: the card stays open. */
const revertOnEscape = (e: KeyboardEvent<HTMLElement>, revert: () => void) => {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  revert();
};

function NameInput({
  value,
  saved,
  onChange,
  error,
}: {
  value: string;
  saved: string;
  onChange: (v: string) => void;
  error?: string;
}) {
  const t = useT();
  const id = useId();
  return (
    <>
      <input
        className={`office-inline name${value !== saved ? ' changed' : ''}`}
        value={value}
        maxLength={NAME_MAX}
        required
        spellCheck={false}
        aria-label={t('agents.field.name')}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-e` : undefined}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => revertOnEscape(e, () => onChange(saved))}
      />
      {error && (
        <span className="office-inline-error" id={`${id}-e`} role="alert">
          {error}
        </span>
      )}
    </>
  );
}

/** One line on what it is for, as long as it needs to be read whole; Enter saves. */
function IntroInput({
  value,
  saved,
  onChange,
  error,
}: {
  value: string;
  saved: string;
  onChange: (v: string) => void;
  error?: string;
}) {
  const t = useT();
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: value is the trigger: the box is as tall as its text
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <div className="office-intro-edit">
      <textarea
        ref={box}
        className={`office-inline intro${value !== saved ? ' changed' : ''}`}
        rows={1}
        value={value}
        maxLength={INTRO_MAX}
        placeholder={t('office.card.intro.add')}
        aria-label={t('agents.field.intro')}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-e` : undefined}
        onChange={(e) => onChange(e.target.value.replace(/\s*\n\s*/g, ' '))}
        onKeyDown={(e) => {
          revertOnEscape(e, () => onChange(saved));
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {error && (
        <span className="office-inline-error" id={`${id}-e`} role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** The kinds of work it takes: toggles for an administrator, a line of words for everyone else. */
function Roles({
  kind,
  roles,
  changed,
  onChange,
  error,
}: {
  /** What the agent is used as: only the work of that kind is offered. */
  kind: Kind;
  roles: Role[];
  changed: boolean;
  onChange?: (roles: Role[]) => void;
  error?: string;
}) {
  const t = useT();
  const offered = ROLES.filter((r) => (KIND_ROLES[kind] ?? ROLES).includes(r));
  if (!onChange) {
    // Given its work by the editor-in-chief: what it may be given says nothing a reader needs (the card says what it was given).
    if (kind === 'any') return null;
    return (
      <p className="office-roles">
        <span className="label">{t('agents.group.roles')}</span>
        <span>
          {ROLES.filter((r) => roles.includes(r))
            .map((r) => t(`agents.role.${r}` as Key))
            .join(' · ')}
        </span>
      </p>
    );
  }
  return (
    <fieldset className="office-roles">
      <legend className="sr-only">
        {t('agents.group.roles')}
        {changed && `, ${t('agents.lean.changed')}`}
      </legend>
      <span className="label" aria-hidden>
        {t('agents.group.roles')}
        {changed && <span className="lean-changed" />}
      </span>
      <span className="toggles">
        {offered.map((r) => {
          const on = roles.includes(r);
          return (
            <button
              key={r}
              type="button"
              className="office-role"
              aria-pressed={on}
              title={t(`agents.role.${r}.note` as Key)}
              onClick={() =>
                onChange(on ? roles.filter((x) => x !== r) : offered.filter((x) => x === r || roles.includes(x)))
              }
            >
              <span className="box" aria-hidden>
                {on && <Check size={11} />}
              </span>
              {t(`agents.role.${r}` as Key)}
            </button>
          );
        })}
      </span>
      {error && (
        <p className="office-error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
