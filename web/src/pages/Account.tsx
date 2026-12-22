/**
 * A person's own account (/account): the assistants that search the wiki as them, each with a token of its own, and
 * their password. A token is shown once, inside the very lines that connect the assistant it was made for.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { errorText } from '../admin/api';
import {
  Choices,
  Confirm,
  Dialog,
  FormError,
  LoadError,
  Notices,
  SkeletonRows,
  TextField,
  useLoad,
  useNotify,
} from '../admin/ui';
import { del, post, put } from '../api';
import { useSession } from '../app';
import { copyText } from '../clipboard';
import { Check, Copy, Plus } from '../components/icons';
import { PasswordField } from '../components/PasswordField';
import { Rich, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { fmtDate, fmtNum, relTime } from '../util';
import '../admin.css';
import '../account.css';

/** GET /api/account (server/src/api/account.ts). */
interface AccountState {
  has_password: boolean;
  password_min: number;
  tokens_on: boolean;
  tokens: Token[];
}
interface Token {
  id: string;
  name: string;
  tail: string;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
}

// ───────── the assistants people have ─────────

type ClientId = 'claude' | 'codex' | 'cursor' | 'vscode' | 'gemini' | 'other';
/** Something to run, to add to a file, or to give a program of one's own. */
interface Step {
  label: Key;
  file?: string;
  text: string;
}
interface Client {
  id: ClientId;
  /** Its own name; undefined for one it is not known by. */
  name?: string;
  /** What connects it. */
  steps: (url: string, token: string) => Step[];
  note?: Key;
}
const json = (v: unknown) => JSON.stringify(v, null, 2);
const headers = (token: string) => ({ Authorization: `Bearer ${token}` });
const TERMINAL = 'account.ready.terminal';
const FILE = 'account.ready.file';
const CLIENTS: Client[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    steps: (url, token) => [
      {
        label: TERMINAL,
        text: `claude mcp add --transport http --scope user kiwi ${url} --header "Authorization: Bearer ${token}"`,
      },
    ],
  },
  {
    id: 'codex',
    name: 'Codex',
    steps: (url, token) => [
      {
        label: TERMINAL,
        text: `export KIWI_TOKEN=${token}\ncodex mcp add kiwi --url ${url} --bearer-token-env-var KIWI_TOKEN`,
      },
    ],
    note: 'account.ready.codex',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    steps: (url, token) => [
      {
        label: FILE,
        file: '~/.cursor/mcp.json',
        text: json({ mcpServers: { kiwi: { url, headers: headers(token) } } }),
      },
    ],
  },
  {
    id: 'vscode',
    name: 'VS Code',
    steps: (url, token) => [
      {
        label: TERMINAL,
        text: `code --add-mcp '${JSON.stringify({ name: 'kiwi', type: 'http', url, headers: headers(token) })}'`,
      },
    ],
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    steps: (url, token) => [
      {
        label: FILE,
        file: '~/.gemini/settings.json',
        text: json({ mcpServers: { kiwi: { httpUrl: url, headers: headers(token) } } }),
      },
    ],
  },
  {
    id: 'other',
    steps: (url, token) => [
      { label: 'account.ready.address', text: url },
      { label: 'account.ready.header', text: `Authorization: Bearer ${token}` },
      {
        label: 'account.ready.script',
        text: `curl -H "Authorization: Bearer ${token}" "${new URL('/api/agent/search?q=security', url).href}"`,
      },
    ],
    note: 'account.ready.any',
  },
];

/** Lines to take away whole: a button copies them, and they can be selected when the browser refuses. */
function Lines({ step }: { step: Step }) {
  const t = useT();
  const headId = useId();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    copyText(step.text).then(
      () => setState('copied'),
      () => setState('failed'),
    );
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 3000);
  };
  return (
    <div className="acc-lines">
      <h3 id={headId}>
        <Rich text={t(step.label)} vars={{ file: step.file ?? '' }} parts={{ c: (x) => <code>{x}</code> }} />
      </h3>
      <button type="button" className="btn small" onClick={copy} aria-describedby={headId}>
        {state === 'copied' ? <Check size={14} /> : <Copy size={14} />}
        {t(state === 'copied' ? 'account.ready.copied' : 'account.ready.copy')}
      </button>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: long lines scroll inside the box, and are reached from the keyboard */}
      <section tabIndex={0} aria-labelledby={headId}>
        <pre>{step.text}</pre>
      </section>
      <p className={state === 'failed' ? 'adm-field-error' : 'sr-only'} role="status">
        {state === 'copied' ? t('account.ready.copied') : state === 'failed' ? t('account.ready.copyFailed') : ''}
      </p>
    </div>
  );
}

const LASTS: Array<{ days: number | null; label: Key }> = [
  { days: 90, label: 'account.new.lasts.90' },
  { days: 365, label: 'account.new.lasts.365' },
  { days: null, label: 'account.new.lasts.none' },
];

/** Connecting an assistant: which one, then the lines that do it. */
function Connect({ onClose, onMade }: { onClose: () => void; onMade: (tokens: Token[]) => void }) {
  const t = useT();
  const choiceId = useId();
  const lastsId = useId();
  const [client, setClient] = useState<Client>(CLIENTS[0]!);
  /** The name as it was typed; until then it is the assistant's own. */
  const [typed, setTyped] = useState<string | null>(null);
  const [days, setDays] = useState<number | null>(LASTS[0]!.days);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = typed ?? client.name ?? '';

  const make = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await post<{ token: string; tokens: Token[] }>('/api/account/tokens', { name: name.trim(), days });
      setToken(r.token);
      onMade(r.tokens);
    } catch (e) {
      setError(errorText(e, t('account.new.failed')));
    } finally {
      setBusy(false);
    }
  };

  if (token) {
    const url = `${window.location.origin}/mcp`;
    return (
      <Dialog
        title={t('account.ready.title', { name: name.trim() })}
        onClose={onClose}
        wide
        step="ready"
        footer={
          <button type="button" className="btn primary" onClick={onClose}>
            {t('common.done')}
          </button>
        }
      >
        <p className="acc-once">{t('account.ready.once')}</p>
        {client.steps(url, token).map((s) => (
          <Lines key={s.label} step={s} />
        ))}
        {client.note && (
          <p className="adm-hint">
            <Rich text={t(client.note)} parts={{ c: (x) => <code>{x}</code> }} />
          </p>
        )}
      </Dialog>
    );
  }
  return (
    <Dialog
      title={t('account.connect')}
      onClose={onClose}
      onSubmit={() => void (name.trim() && make())}
      busy={busy}
      step="choose"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
            {t(busy ? 'account.new.making' : 'account.new.make')}
          </button>
        </>
      }
    >
      <fieldset className="acc-clients" disabled={busy}>
        <legend id={choiceId}>{t('account.new.client')}</legend>
        <Choices
          value={client.id}
          labelledBy={choiceId}
          onChoose={(id) => setClient(CLIENTS.find((c) => c.id === id)!)}
          options={CLIENTS.map((c) => ({ value: c.id, label: c.name ?? t('account.new.client.other') }))}
        />
      </fieldset>
      <TextField
        label={t('account.new.name')}
        value={name}
        onChange={setTyped}
        hint={t('account.new.name.hint')}
        maxLength={80}
        disabled={busy}
        autoComplete="off"
      />
      <div className="adm-field">
        <label htmlFor={lastsId}>{t('account.new.lasts')}</label>
        <select
          id={lastsId}
          value={String(days)}
          onChange={(e) => setDays(e.target.value === 'null' ? null : Number(e.target.value))}
          disabled={busy}
        >
          {LASTS.map((l) => (
            <option key={l.label} value={String(l.days)}>
              {t(l.label)}
            </option>
          ))}
        </select>
      </div>
      <FormError text={error} />
    </Dialog>
  );
}

function TokenRow({ token, onGone, onAsk }: { token: Token; onGone: () => void; onAsk: () => void }) {
  const t = useT();
  const ended = !!token.expires_at && new Date(token.expires_at).getTime() <= Date.now();
  return (
    <li className={`acc-token${ended ? ' ended' : ''}`}>
      <div>
        <b>{token.name}</b>
        <p>
          <span>{t('account.token.made', { when: fmtDate(token.created_at) })}</span>
          <span>
            {token.last_used_at
              ? t('account.token.used', { when: relTime(token.last_used_at) })
              : t('account.token.unused')}
          </span>
          {token.expires_at && (
            <span>{t(ended ? 'account.token.ended' : 'account.token.ends', { when: fmtDate(token.expires_at) })}</span>
          )}
          <code title={t('account.token.tail')}>…{token.tail}</code>
        </p>
      </div>
      {/* One that has ended lets nobody in: it is cleared away without a question. */}
      <button type="button" className="btn small" onClick={ended ? onGone : onAsk}>
        {t(ended ? 'account.token.clear' : 'account.token.revoke')}
        <span className="sr-only">: {token.name}</span>
      </button>
    </li>
  );
}

function Assistants({ state, onTokens }: { state: AccountState; onTokens: (tokens: Token[]) => void }) {
  const t = useT();
  const notify = useNotify();
  const headId = useId();
  const [making, setMaking] = useState(false);
  const [asking, setAsking] = useState<Token | null>(null);
  const { tokens } = state;
  const revoke = async (token: Token) => {
    const r = await del<{ tokens: Token[] }>(`/api/account/tokens/${encodeURIComponent(token.id)}`);
    onTokens(r.tokens);
    notify(t('account.token.revoked', { name: token.name }));
  };
  return (
    <section className="tile" aria-labelledby={headId}>
      <div className="tile-bar">
        <h2 id={headId}>
          {t('account.assistants')}
          {tokens.length > 0 && <span className="count">{fmtNum(tokens.length)}</span>}
        </h2>
        {state.tokens_on && (
          <button type="button" className="btn small" onClick={() => setMaking(true)}>
            <Plus size={14} />
            {t('account.connect')}
          </button>
        )}
      </div>
      <p className="acc-lead">{t(state.tokens_on ? 'account.assistants.lead' : 'account.assistants.off')}</p>
      {tokens.length > 0 && (
        <ul className="tile-rows">
          {tokens.map((token) => (
            <TokenRow
              key={token.id}
              token={token}
              onAsk={() => setAsking(token)}
              onGone={() => void revoke(token).catch((e: unknown) => notify(errorText(e), 'error'))}
            />
          ))}
        </ul>
      )}
      {making && <Connect onClose={() => setMaking(false)} onMade={onTokens} />}
      {asking && (
        <Confirm
          title={t('account.token.revoke.title', { name: asking.name })}
          action={t('account.token.revoke')}
          danger
          onConfirm={() => revoke(asking)}
          onClose={() => setAsking(null)}
        >
          <p>{t('account.token.revoke.body')}</p>
        </Confirm>
      )}
    </section>
  );
}

function Password({ state }: { state: AccountState }) {
  const t = useT();
  const notify = useNotify();
  const headId = useId();
  const hintId = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = async () => {
    setBusy(true);
    setError('');
    try {
      await put('/api/account/password', { current, password: next });
      setCurrent('');
      setNext('');
      notify(t('account.password.changed'));
    } catch (e) {
      setError(errorText(e, t('account.password.failed')));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="tile" aria-labelledby={headId}>
      <div className="tile-bar">
        <h2 id={headId}>{t('account.password')}</h2>
      </div>
      {state.has_password ? (
        <form
          className="acc-password"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void change();
          }}
        >
          <PasswordField
            label="account.password.current"
            value={current}
            onChange={setCurrent}
            busy={busy}
            autoComplete="current-password"
          />
          <PasswordField
            label="account.password.new"
            value={next}
            onChange={setNext}
            busy={busy}
            autoComplete="new-password"
            describedBy={hintId}
          />
          <p className="adm-hint" id={hintId}>
            {t('account.password.new.hint', { min: state.password_min })}
          </p>
          <FormError text={error} />
          <button type="submit" className="btn" disabled={busy || !current || next.length < state.password_min}>
            {t(busy ? 'account.password.changing' : 'account.password.change')}
          </button>
        </form>
      ) : (
        <p className="acc-lead">{t('account.password.elsewhere')}</p>
      )}
    </section>
  );
}

export function AccountPage() {
  const t = useT();
  const { user } = useSession();
  const { data, error, reload } = useLoad<AccountState>('/api/account');
  /** The tokens as the last change left them. */
  const [tokens, setTokens] = useState<Token[] | null>(null);
  return (
    <Notices>
      <div className="page acc-page">
        <header className="place-head page-head">
          <div className="place-title">
            <h1>{t('account.title')}</h1>
            <p className="place-sub">
              {user?.name}
              {user && user.login !== user.name && ` · ${user.login}`}
            </p>
          </div>
        </header>
        {data ? (
          <>
            <Assistants state={{ ...data, tokens: tokens ?? data.tokens }} onTokens={setTokens} />
            <Password state={data} />
          </>
        ) : error ? (
          <LoadError text={error} onRetry={() => void reload()} />
        ) : (
          <SkeletonRows lead={false} />
        )}
      </div>
    </Notices>
  );
}
