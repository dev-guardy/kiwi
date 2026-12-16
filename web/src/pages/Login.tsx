import { useEffect, useId, useState } from 'react';
import { get, post, type User } from '../api';
import { KiwiLogo } from '../components/brand';
import { Eye } from '../components/icons';
import { greet } from '../components/logoMotion';
import { useT } from '../i18n';
import type { Key } from '../i18n/locales/en';

/** Why single sign-on sent someone back without signing them in. The server keeps the details. */
const SSO_ERRORS: Record<string, Key> = {
  state: 'login.sso.state',
  denied: 'login.sso.denied',
  token: 'login.sso.token',
  provider: 'login.sso.provider',
  identity: 'login.sso.identity',
  login_taken: 'login.sso.login_taken',
  disabled: 'login.sso.disabled',
};

/** The reason in the address after a failed single sign-on, taken out of the address once read. */
function takeSsoError(): Key | null {
  const q = new URLSearchParams(window.location.search);
  const code = q.get('sso_error');
  if (!code) return null;
  q.delete('sso_error');
  const rest = q.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  return SSO_ERRORS[code] ?? 'login.sso.provider';
}

export function LoginPage({
  onSignedIn,
  onCancel,
}: {
  onSignedIn: (u: User) => void;
  onCancel?: (() => void) | undefined;
}) {
  const [login, setLogin] = useState('');
  const passwordId = useId();
  const [reveal, setReveal] = useState(false);
  const [password, setPassword] = useState('');
  const t = useT();
  // What the server said about a password sign-in, in its words; a failed single sign-on is explained in ours.
  const [error, setError] = useState('');
  const [ssoError, setSsoError] = useState(takeSsoError);
  const [busy, setBusy] = useState(false);
  // Ways to sign in the server offers. Until it answers, the password form alone is shown.
  const [sso, setSso] = useState<{ oidc: boolean; oidc_only: boolean }>({ oidc: false, oidc_only: false });
  // With single sign-on as the only way in, the password form is for local administrators and stays folded.
  const [localOpen, setLocalOpen] = useState(false);
  useEffect(() => {
    get<{ oidc?: boolean; oidc_only?: boolean }>('/api/auth/providers')
      .then((r) => setSso({ oidc: !!r.oidc, oidc_only: !!r.oidc && !!r.oidc_only }))
      .catch(() => {});
  }, []);
  const passwordForm = !sso.oidc_only || localOpen;
  // Come back to the page the person was on.
  const ssoHref = `/api/auth/oidc/start?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}${window.location.hash}`)}`;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !login || !password) return;
    setBusy(true);
    setReveal(false);
    setError('');
    setSsoError(null);
    try {
      const r = await post<{ user: User }>('/api/auth/login', { login, password });
      onSignedIn(r.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('login.failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        {/* The logo says hello when the pointer comes to it, as it does in the bar (components/logoMotion.ts). */}
        <h1 onPointerEnter={greet}>
          <KiwiLogo height={42} />
          <span className="sr-only">KiWi</span>
        </h1>
        <p>{onCancel ? t('login.lead.guest') : t('login.lead')}</p>
        {sso.oidc && (
          <a className={`btn ${sso.oidc_only ? 'primary' : ''} login-sso`} href={ssoHref}>
            {t('login.sso')}
          </a>
        )}
        {sso.oidc && passwordForm && (
          <div className="login-or">{sso.oidc_only ? t('login.adminAccount') : t('login.or')}</div>
        )}
        {passwordForm && (
          <>
            <label className="field">
              <span>{t('login.username')}</span>
              <input
                value={login}
                readOnly={busy}
                onChange={(e) => setLogin(e.target.value)}
                // biome-ignore lint/a11y/noAutofocus: focus goes into the password form the person has just unfolded
                autoFocus={localOpen}
                autoComplete="username"
              />
            </label>
            <div className="field">
              <label htmlFor={passwordId}>
                <span>{t('login.password')}</span>
              </label>
              <div className="password-field">
                <input
                  id={passwordId}
                  type={reveal ? 'text' : 'password'}
                  readOnly={busy}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busy}
                  aria-controls={passwordId}
                  aria-label={t(reveal ? 'login.hidePassword' : 'login.showPassword')}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setReveal((old) => !old)}
                >
                  <Eye size={18} closed={reveal} />
                </button>
              </div>
            </div>
          </>
        )}
        {(error || ssoError) && (
          <p className="form-error" role="alert">
            {error || (ssoError ? t(ssoError) : '')}
          </p>
        )}
        {passwordForm && (
          <button
            type="submit"
            className={`btn login-submit${sso.oidc_only ? '' : ' primary'}`}
            disabled={busy || !login || !password}
          >
            {busy ? t('login.submitting') : t('login.submit')}
          </button>
        )}
        {sso.oidc_only && !localOpen && (
          <button type="button" className="login-local" onClick={() => setLocalOpen(true)}>
            {t('login.local')}
          </button>
        )}
        {onCancel && (
          <button type="button" className="btn ghost login-submit login-cancel" disabled={busy} onClick={onCancel}>
            {t('login.continue')}
          </button>
        )}
      </form>
    </div>
  );
}
