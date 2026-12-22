import { useId, useState } from 'react';
import { useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { Eye } from './icons';

/** A password, with the button that shows it. Hidden again while it is being sent. */
export function PasswordField({
  label = 'login.password',
  value,
  onChange,
  busy,
  autoComplete,
  describedBy,
}: {
  /** Which password it is, where more than one is asked for. */
  label?: Key;
  value: string;
  onChange: (v: string) => void;
  busy: boolean;
  autoComplete: 'current-password' | 'new-password';
  describedBy?: string;
}) {
  const t = useT();
  const id = useId();
  const [asked, setAsked] = useState(false);
  const shown = asked && !busy;
  return (
    <div className="field">
      <label htmlFor={id}>
        <span>{t(label)}</span>
      </label>
      <div className="password-field">
        <input
          id={id}
          type={shown ? 'text' : 'password'}
          readOnly={busy}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          spellCheck={false}
          autoCapitalize="none"
          autoComplete={autoComplete}
          aria-describedby={describedBy}
        />
        <button
          type="button"
          className="btn ghost"
          disabled={busy}
          aria-controls={id}
          aria-label={t(shown ? 'login.hidePassword' : 'login.showPassword')}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setAsked((old) => !old)}
        >
          <Eye size={18} closed={shown} />
        </button>
      </div>
    </div>
  );
}
