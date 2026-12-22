/**
 * The models the wiki works with: one to write, and, where wanted, one to search by meaning, one to read pictures and
 * one to put search results in order. A model is chosen here from what a service offers and tried before it is used;
 * one named in the server's settings is shown and changed there.
 */
import { useId, useState } from 'react';
import { post, put } from '../api';
import { Alert, Check, Lock } from '../components/icons';
import { Badge } from '../components/ui';
import { Rich, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { fmtNum } from '../util';
import {
  errorText,
  MODEL_KINDS,
  type ModelInUse,
  type ModelKind,
  type ModelsAnswer,
  type ModelsState,
  type ModelTrouble,
} from './api';
import {
  Choices,
  Confirm,
  Dialog,
  FormError,
  LoadError,
  SectionHead,
  SettingRow,
  SkeletonRows,
  TextField,
  useLoad,
  useNotify,
  useSettingIds,
} from './ui';

const KIND_WORDS: Record<ModelKind, { name: Key; what: Key; without: Key }> = {
  chat: { name: 'admin.models.chat', what: 'admin.models.chat.what', without: 'admin.models.chat.without' },
  embedding: {
    name: 'admin.models.embedding',
    what: 'admin.models.embedding.what',
    without: 'admin.models.embedding.without',
  },
  vision: { name: 'admin.models.vision', what: 'admin.models.vision.what', without: 'admin.models.vision.without' },
  rerank: { name: 'admin.models.rerank', what: 'admin.models.rerank.what', without: 'admin.models.rerank.without' },
};

// ───────── the services people have ─────────

type ServiceId = 'openrouter' | 'openai' | 'ollama' | 'other';
interface Service {
  id: ServiceId;
  label: Key;
  note: Key;
  /** Where it is; empty for one whose address the person gives. */
  address: string;
  fixed: boolean;
  /** Where its keys are made; undefined for one that needs none. */
  keys?: string;
  /** The models to offer first, best first: those KiWi was measured with, then their like. */
  prefer: Partial<Record<ModelKind, RegExp[]>>;
  /** Names to offer although the service's list leaves them out. */
  unlisted: Partial<Record<ModelKind, string>>;
}
const SERVICES: Service[] = [
  {
    id: 'openrouter',
    label: 'admin.models.openrouter',
    note: 'admin.models.openrouter.note',
    address: 'https://openrouter.ai/api/v1',
    fixed: true,
    keys: 'https://openrouter.ai/keys',
    prefer: {
      chat: [/^deepseek\/deepseek-v4-flash$/, /^deepseek\/deepseek-v[\d.]+-flash$/],
      embedding: [/^baai\/bge-m3$/],
      vision: [/^qwen\/qwen3-vl-8b-instruct$/, /^qwen\/.*vl/],
      rerank: [/^cohere\/rerank-5-fast$/, /^cohere\/rerank-.*fast$/],
    },
    unlisted: { embedding: 'baai/bge-m3' },
  },
  {
    id: 'openai',
    label: 'admin.models.openai',
    note: 'admin.models.openai.note',
    address: 'https://api.openai.com/v1',
    fixed: true,
    keys: 'https://platform.openai.com/api-keys',
    prefer: {
      chat: [/^gpt-6-luna$/, /^gpt-[\d.]+-(?:luna|mini|nano)$/],
      vision: [/^gpt-6-luna$/, /^gpt-[\d.]+-(?:luna|mini)$/],
    },
    unlisted: { embedding: 'text-embedding-3-small' },
  },
  {
    id: 'ollama',
    label: 'admin.models.ollama',
    note: 'admin.models.ollama.note',
    address: 'http://localhost:11434',
    fixed: false,
    prefer: {
      chat: [/^qwen/, /^gemma/, /^gpt-oss/, /^mistral/, /^llama/],
      vision: [/vl|vision|llava|^gemma/],
      embedding: [/bge-m3/],
    },
    unlisted: { embedding: 'bge-m3' },
  },
  {
    id: 'other',
    label: 'admin.models.other',
    note: 'admin.models.other.note',
    address: '',
    fixed: false,
    prefer: { embedding: [/bge-m3/i], rerank: [/rerank/i], vision: [/vl|vision/i] },
    unlisted: {},
  },
];
const serviceAt = (address: string): Service =>
  SERVICES.find((s) => s.address && address.startsWith(s.address)) ??
  (/:11434(?:\/|$)/.test(address) ? SERVICES.find((s) => s.id === 'ollama')! : SERVICES.find((s) => s.id === 'other')!);

interface Offered {
  id: string;
  /** Whether it takes pictures, where the service says. */
  sees?: boolean;
  /** What it does other than talk, where the service lists it for that; told by its name otherwise. */
  does?: 'embedding' | 'rerank';
}
interface Found {
  base_url: string;
  models: Offered[];
}

const EMBEDS = /embed|bge|gte-|(?:^|\/)e5-|multilingual-e5|minilm|mpnet|nomic|voyage/i;
const RANKS = /rerank/i;

const doing = (m: Offered) => m.does ?? (RANKS.test(m.id) ? 'rerank' : EMBEDS.test(m.id) ? 'embedding' : 'talk');

/** The models of a service that may do a kind of work, by what is known of them. */
function fitting(kind: ModelKind, models: Offered[]): Offered[] {
  if (kind === 'rerank' || kind === 'embedding') return models.filter((m) => doing(m) === kind);
  const talk = models.filter((m) => doing(m) === 'talk');
  return kind === 'vision' ? talk.filter((m) => m.sees !== false) : talk;
}

/** The one to start from: the best known, else the only one there is. */
function first(kind: ModelKind, service: Service, models: Offered[]): string {
  const fit = fitting(kind, models);
  for (const like of service.prefer[kind] ?? []) {
    const hit = fit.find((m) => like.test(m.id));
    if (hit) return hit.id;
  }
  const said = service.unlisted[kind];
  // A service on this machine has what was put there and no more.
  if (said && service.id !== 'ollama') return said;
  return fit.length === 1 ? fit[0]!.id : '';
}

/** A model by name, with the service's own names to choose from as one types. */
function ModelField({
  kind,
  models,
  value,
  onChange,
  trouble,
  done,
  disabled,
}: {
  kind: ModelKind;
  models: Offered[];
  value: string;
  onChange: (v: string) => void;
  trouble: ModelTrouble | undefined;
  done: boolean;
  disabled: boolean;
}) {
  const t = useT();
  const id = useId();
  const fit = fitting(kind, models);
  return (
    <div className="adm-field adm-model-field">
      <label htmlFor={id}>{t('admin.models.model')}</label>
      <input
        id={id}
        value={value}
        list={fit.length ? `${id}-list` : undefined}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="none"
        autoComplete="off"
        aria-invalid={trouble ? true : undefined}
        aria-describedby={trouble ? `${id}-error` : `${id}-hint`}
      />
      <datalist id={`${id}-list`}>
        {fit.map((m) => (
          <option key={m.id} value={m.id} />
        ))}
      </datalist>
      {trouble ? (
        <p className="adm-field-error" id={`${id}-error`}>
          {trouble.error}
          {trouble.said && <small>{trouble.said}</small>}
        </p>
      ) : (
        <p className="adm-hint" id={`${id}-hint`}>
          {done ? (
            <span className="adm-model-ok">
              <Check size={12} /> {t('admin.models.works')}
            </span>
          ) : fit.length ? (
            t.n('admin.models.offered', fit.length)
          ) : (
            t('admin.models.unlisted')
          )}
        </p>
      )}
    </div>
  );
}

/** Connecting: which service, then which of its models. `kinds`: what is chosen; the first is what it is about. */
function Connect({
  kinds,
  now,
  onClose,
  onSaved,
}: {
  kinds: readonly ModelKind[];
  now: ModelsState;
  onClose: () => void;
  onSaved: (state: ModelsAnswer) => void;
}) {
  const t = useT();
  const labelId = useId();
  const about = kinds[0]!;
  // Where the wiki's other models are is the likeliest place for this one.
  const known = now.kinds[about] ?? MODEL_KINDS.map((k) => now.kinds[k]).find((m) => m?.from === 'console') ?? null;
  const offered = about === 'rerank' ? SERVICES.filter((s) => s.prefer.rerank) : SERVICES;
  const [service, setService] = useState<Service>(
    () => offered.find((s) => known && s === serviceAt(known.base_url)) ?? offered[0]!,
  );
  const [address, setAddress] = useState(known && !service.fixed ? known.base_url : service.address);
  const [key, setKey] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [models, setModels] = useState<Partial<Record<ModelKind, string>>>({});
  const [on, setOn] = useState<Partial<Record<ModelKind, boolean>>>({});
  const [results, setResults] = useState<ModelsAnswer['results']>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hasKey = !!known?.has_key && known.base_url.startsWith(service.fixed ? service.address : address || '-');

  const choose = (id: ServiceId) => {
    const next = SERVICES.find((s) => s.id === id)!;
    setService(next);
    setAddress(known && !next.fixed && serviceAt(known.base_url).id === id ? known.base_url : next.address);
    setError('');
  };

  const find = async () => {
    setBusy(true);
    setError('');
    try {
      const f = await post<Found>('/api/admin/models/find', {
        base_url: address,
        ...(key.trim() ? { api_key: key.trim() } : {}),
      });
      setFound(f);
      const start = Object.fromEntries(
        kinds.map((k) => [
          k,
          (now.kinds[k]?.base_url === f.base_url && now.kinds[k]?.model) || first(k, service, f.models),
        ]),
      ) as Partial<Record<ModelKind, string>>;
      setModels(start);
      // What the service has a known model for is on from the start; the rest is there to be turned on.
      setOn(Object.fromEntries(kinds.map((k) => [k, k === about || !!start[k]])));
      setResults({});
    } catch (e) {
      setError(errorText(e, t('admin.models.findFailed')));
    } finally {
      setBusy(false);
    }
  };

  // Few services order results: where this one does not, it is not asked about.
  const shown = kinds.filter((k) => k !== 'rerank' || k === about || (found && fitting(k, found.models).length > 0));
  const isDone = (k: ModelKind) => !!results[k] && 'ok' in results[k];
  const wanted = shown.filter((k) => on[k] && !isDone(k));
  const save = async () => {
    if (!found) return;
    setBusy(true);
    setError('');
    try {
      const r = await put<ModelsAnswer>(
        '/api/admin/models',
        Object.fromEntries(
          wanted.map((k) => [
            k,
            {
              base_url: found.base_url,
              model: (models[k] ?? '').trim(),
              ...(key.trim() ? { api_key: key.trim() } : {}),
            },
          ]),
        ),
      );
      const all = { ...results, ...r.results };
      setResults(all);
      onSaved(r);
      const troubles = kinds.flatMap((k) => (all[k] && 'error' in all[k] ? [all[k]] : []));
      if (!troubles.length) onClose();
      // Some services show their models to anyone and ask for the key only now: back to where it is typed.
      else if (troubles.every((x) => x.why === 'key')) {
        setFound(null);
        setError(troubles[0]!.error);
      }
    } catch (e) {
      setError(errorText(e, t('admin.settings.saveFailed')));
    } finally {
      setBusy(false);
    }
  };

  const ready = found ? wanted.length > 0 && wanted.every((k) => models[k]?.trim()) : !!address.trim();
  return (
    <Dialog
      title={kinds.length > 1 ? t('admin.models.connect') : t(KIND_WORDS[about].name)}
      onClose={onClose}
      onSubmit={() => void (ready && (found ? save() : find()))}
      busy={busy}
      step={found ? 'models' : 'service'}
      footer={
        <>
          <button type="button" className="btn" onClick={found ? () => setFound(null) : onClose} disabled={busy}>
            {t(found ? 'admin.models.back' : 'common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !ready}>
            {busy
              ? t(found ? 'admin.models.trying' : 'admin.models.finding')
              : t(found ? 'admin.models.use' : 'admin.models.next')}
          </button>
        </>
      }
    >
      {!found ? (
        <>
          {offered.length > 1 && (
            <fieldset className="adm-model-services" disabled={busy}>
              <legend id={labelId}>{t('admin.models.service')}</legend>
              <Choices
                value={service.id}
                labelledBy={labelId}
                onChoose={choose}
                options={offered.map((s) => ({ value: s.id, label: t(s.label), note: t(s.note) }))}
              />
            </fieldset>
          )}
          {!service.fixed && (
            <TextField
              label={t('admin.models.address')}
              value={address}
              onChange={setAddress}
              placeholder="http://192.168.0.10:8000/v1"
              hint={t(service.id === 'ollama' ? 'admin.models.address.ollama' : 'admin.models.address.hint')}
              disabled={busy}
              autoComplete="off"
            />
          )}
          {service.id !== 'ollama' && (
            <TextField
              label={t(service.fixed ? 'admin.models.key' : 'admin.models.key.optional')}
              type="password"
              value={key}
              onChange={setKey}
              placeholder={hasKey ? t('admin.models.key.kept') : ''}
              hint={
                service.keys ? (
                  <Rich
                    text={t('admin.models.key.where')}
                    parts={{
                      a: (label) => (
                        <a href={service.keys} target="_blank" rel="noreferrer">
                          {label}
                        </a>
                      ),
                    }}
                  />
                ) : undefined
              }
              disabled={busy}
              autoComplete="off"
            />
          )}
          <p className="adm-hint">{t(service.id === 'ollama' ? 'admin.models.ollama.window' : 'admin.models.sent')}</p>
        </>
      ) : (
        <>
          <p className="adm-model-at">
            <Rich
              text={t('admin.models.at')}
              vars={{ service: service.id === 'other' ? hostOf(found.base_url) : t(service.label) }}
              parts={{ b: (x) => <b>{x}</b> }}
            />
          </p>
          <ul className="adm-model-kinds">
            {shown.map((k) => (
              <li key={k}>
                {k === about ? (
                  <div className="adm-model-kind">
                    <b>{t(KIND_WORDS[k].name)}</b>
                    <small>{t(KIND_WORDS[k].what)}</small>
                  </div>
                ) : (
                  <label className="adm-model-kind">
                    <input
                      type="checkbox"
                      checked={!!on[k]}
                      disabled={busy || isDone(k)}
                      onChange={(e) => setOn({ ...on, [k]: e.target.checked })}
                    />
                    <span>
                      <b>{t(KIND_WORDS[k].name)}</b>
                      <small>{t(on[k] ? KIND_WORDS[k].what : KIND_WORDS[k].without)}</small>
                    </span>
                  </label>
                )}
                {on[k] && (
                  <ModelField
                    kind={k}
                    models={found.models}
                    value={models[k] ?? ''}
                    onChange={(v) => {
                      setModels({ ...models, [k]: v });
                      setResults({ ...results, [k]: undefined });
                    }}
                    trouble={results[k] && 'error' in results[k] ? results[k] : undefined}
                    done={isDone(k)}
                    disabled={busy || isDone(k)}
                  />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <FormError text={error} />
    </Dialog>
  );
}

const hostOf = (address: string): string => {
  try {
    return new URL(address.split(',')[0]!).host;
  } catch {
    return address;
  }
};

function KindRow({
  kind,
  now,
  onConnect,
  onRemove,
}: {
  kind: ModelKind;
  now: ModelInUse | null;
  onConnect: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const ids = useSettingIds();
  const words = KIND_WORDS[kind];
  return (
    <SettingRow title={t(words.name)} hint={t(words.what)} ids={ids}>
      {now ? (
        <div className="adm-setting-now">
          <span className="adm-model-now">
            <b>{now.model}</b>
            {now.base_url && (
              <small>
                {hostOf(now.base_url)}
                {now.window ? ` · ${t('admin.models.window', { n: fmtNum(now.window) })}` : ''}
              </small>
            )}
          </span>
          {now.from === 'server' ? (
            <span className="adm-muted" title={t('admin.models.fromServer.hint')}>
              <Lock size={12} /> {t('admin.models.fromServer')}
            </span>
          ) : (
            <span className="adm-model-actions">
              <button type="button" className="btn small" onClick={onConnect} aria-describedby={ids.title}>
                {t('admin.models.change')}
              </button>
              <button type="button" className="btn small ghost" onClick={onRemove} aria-describedby={ids.title}>
                {t('admin.models.remove')}
              </button>
            </span>
          )}
        </div>
      ) : (
        <div className="adm-setting-now">
          <span>
            <Badge tone={kind === 'chat' ? 'warn' : null}>{t('admin.models.none')}</Badge> {t(words.without)}
          </span>
          <button
            type="button"
            className={`btn small${kind === 'chat' ? ' primary' : ''}`}
            onClick={onConnect}
            aria-describedby={ids.title}
          >
            {t('admin.models.connect.one')}
          </button>
        </div>
      )}
    </SettingRow>
  );
}

export function ModelsTab() {
  const t = useT();
  const notify = useNotify();
  const { data, error, reload } = useLoad<ModelsState>('/api/admin/models');
  const [connecting, setConnecting] = useState<readonly ModelKind[] | null>(null);
  const [removing, setRemoving] = useState<ModelKind | null>(null);

  // The first model connected brings what the same service can do besides.
  const start = (kind: ModelKind) =>
    kind === 'chat' && data && !data.kinds.chat ? MODEL_KINDS.filter((k) => !data.kinds[k]) : [kind];

  return (
    <section aria-labelledby="adm-models-title">
      <SectionHead id="adm-models-title" title={t('admin.models.title')} sub={t('admin.models.sub')} />
      {error && !data ? (
        <LoadError text={error} onRetry={() => void reload()} />
      ) : !data ? (
        <SkeletonRows rows={4} lead={false} />
      ) : (
        <>
          {!data.kinds.chat && data.waiting > 0 && (
            <p className="adm-models-waiting">
              <Alert size={15} /> {t.n('admin.models.waiting', data.waiting)}
            </p>
          )}
          <ul className="adm-settings">
            {MODEL_KINDS.map((k) => (
              <KindRow
                key={k}
                kind={k}
                now={data.kinds[k]}
                onConnect={() => setConnecting(start(k))}
                onRemove={() => setRemoving(k)}
              />
            ))}
          </ul>
          <p className="adm-hint">{t('admin.models.keysKept')}</p>
        </>
      )}
      {connecting && data && (
        <Connect
          kinds={connecting}
          now={data}
          onClose={() => setConnecting(null)}
          onSaved={(r) => {
            const works = MODEL_KINDS.filter((k) => r.results[k] && 'ok' in r.results[k]);
            if (works.length) notify(t.n('admin.models.saved', works.length));
            void reload();
          }}
        />
      )}
      {removing && (
        <Confirm
          title={t('admin.models.remove.title')}
          action={t('admin.models.remove')}
          danger
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await put('/api/admin/models', { [removing]: null });
            notify(t('admin.models.removed'));
            void reload();
          }}
        >
          <p>{t(KIND_WORDS[removing].without)}</p>
        </Confirm>
      )}
    </section>
  );
}
