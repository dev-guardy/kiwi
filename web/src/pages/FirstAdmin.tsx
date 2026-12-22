import { useId, useState } from 'react';
import { post, type User } from '../api';
import { KiwiLogo } from '../components/brand';
import { greet } from '../components/logoMotion';
import { PasswordField } from '../components/PasswordField';
import { useT } from '../i18n';

/** A new installation, opened for the first time: whoever opens it makes its administrator (server/src/auth/first-admin.ts). */
export function FirstAdminPage({ passwordMin, onSignedIn }: { passwordMin: number; onSignedIn: (u: User) => void }) {
  const t = useT();
  const hintId = useId();
  const [login, setLogin] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await post<{ user: User }>('/api/auth/setup', { login, password });
      onSignedIn(r.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('login.failed'));
      setBusy(false);
    }
  };
  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <h1 onPointerEnter={greet}>
          <KiwiLogo height={42} />
          <span className="sr-only">KiWi</span>
        </h1>
        <p>{t('setup.lead')}</p>
        <label className="field">
          <span>{t('setup.login')}</span>
          <input
            value={login}
            readOnly={busy}
            onChange={(e) => setLogin(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
        <PasswordField
          value={password}
          onChange={setPassword}
          busy={busy}
          autoComplete="new-password"
          describedBy={hintId}
        />
        <p className="login-hint" id={hintId}>
          {t('setup.password.hint', { min: passwordMin })}
        </p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button
          type="submit"
          className="btn login-submit primary"
          disabled={busy || !login.trim() || password.length < passwordMin}
        >
          {busy ? t('setup.submitting') : t('setup.submit')}
        </button>
      </form>
    </div>
  );
}
