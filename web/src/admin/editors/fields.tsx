/**
 * The controls of the profile form. Each says what it is, what it changes, and, for a choice,
 * what the chosen value does: an administrator never has to guess what a setting is for.
 */
import { type ReactNode, useId } from 'react';
import { useT } from '../../i18n';
import type { Key } from '../../i18n/locales/en';
import { fmtNum } from '../../util';
import { AgentIcon } from './bits';

/** A group of settings: a heading, what the group is about, and its controls. */
export function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <fieldset className="agt-group">
      <legend>{title}</legend>
      {note && <p className="agt-group-note">{note}</p>}
      {children}
    </fieldset>
  );
}

/** Where the server said a value was refused, under that value. */
export function FieldError({ text, id }: { text?: string; id: string }) {
  if (!text) return null;
  return (
    <p className="adm-field-error" id={id}>
      {text}
    </p>
  );
}

/** Choices that each need a sentence: radio cards, as the console's other policies are chosen. */
export function Cards<V extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  error,
  hideLabel = false,
}: {
  label: string;
  value: V;
  options: Array<{ value: V; label: string; note: string }>;
  onChange: (v: V) => void;
  disabled?: boolean;
  error?: string;
  /** The group's heading already says it: read out, not shown twice. */
  hideLabel?: boolean;
}) {
  const id = useId();
  return (
    <div className="agt-field">
      <span className={hideLabel ? 'sr-only' : 'agt-label'} id={`${id}-l`}>
        {label}
      </span>
      <div className="adm-radios" role="radiogroup" aria-labelledby={`${id}-l`}>
        {options.map((o) => (
          <label key={o.value} className={`adm-radio${value === o.value ? ' on' : ''}`}>
            <input
              type="radio"
              name={id}
              value={o.value}
              checked={value === o.value}
              disabled={disabled}
              onChange={() => onChange(o.value)}
            />
            <span>
              <b>{o.label}</b>
              {o.note && <small>{o.note}</small>}
            </span>
          </label>
        ))}
      </div>
      <FieldError text={error} id={`${id}-e`} />
    </div>
  );
}

/** Several of a list, each with a sentence. */
export function Checks<V extends string>({
  label,
  values,
  options,
  onChange,
  disabled,
  error,
  hideLabel = false,
}: {
  label: string;
  values: V[];
  options: Array<{ value: V; label: string; note?: string }>;
  onChange: (v: V[]) => void;
  disabled?: boolean;
  error?: string;
  hideLabel?: boolean;
}) {
  const id = useId();
  const toggle = (v: V) => onChange(values.includes(v) ? values.filter((x) => x !== v) : [...values, v]);
  return (
    <fieldset className="agt-field" aria-labelledby={`${id}-l`} aria-describedby={error ? `${id}-e` : undefined}>
      <span className={hideLabel ? 'sr-only' : 'agt-label'} id={`${id}-l`}>
        {label}
      </span>
      <div className="agt-checks">
        {options.map((o) => (
          <label key={o.value} className={`adm-radio${values.includes(o.value) ? ' on' : ''}`}>
            <input
              type="checkbox"
              checked={values.includes(o.value)}
              disabled={disabled}
              onChange={() => toggle(o.value)}
              aria-invalid={error ? true : undefined}
            />
            <span>
              <b>{o.label}</b>
              {o.note && <small>{o.note}</small>}
            </span>
          </label>
        ))}
      </div>
      <FieldError text={error} id={`${id}-e`} />
    </fieldset>
  );
}

/** A whole number in its range. Empty while typing is kept as typed; it is checked when saved. */
export function NumberField({
  label,
  hint,
  value,
  range,
  onChange,
  disabled,
  error,
  zeroIsNone = false,
}: {
  label: string;
  hint: string;
  value: number;
  range: [number, number];
  onChange: (v: number) => void;
  disabled?: boolean;
  error?: string;
  zeroIsNone?: boolean;
}) {
  const t = useT();
  const id = useId();
  return (
    <div className="adm-field agt-number">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={range[0]}
        max={range[1]}
        step={1}
        value={Number.isFinite(value) ? value : ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-h${error ? ` ${id}-e` : ''}`}
      />
      <FieldError text={error} id={`${id}-e`} />
      <p className="adm-hint" id={`${id}-h`}>
        {hint} {zeroIsNone && range[0] === 0 ? `${t('agents.form.none')}. ` : ''}
        {t('agents.limit.range', { min: fmtNum(range[0]), max: fmtNum(range[1]) })}
      </p>
    </div>
  );
}

/** The agent's picture, one of a few, with its name read out. */
export function IconPicker({
  value,
  icons,
  onChange,
  disabled,
}: {
  value: string;
  icons: string[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const id = useId();
  return (
    <div className="agt-field">
      <span className="agt-label" id={`${id}-l`}>
        {t('agents.field.icon')}
      </span>
      <div className="agt-icons" role="radiogroup" aria-labelledby={`${id}-l`}>
        {icons.map((i) => (
          <label key={i} className={value === i ? 'on' : ''} title={t(`agents.icon.${i}` as Key)}>
            <input
              type="radio"
              name={id}
              value={i}
              checked={value === i}
              disabled={disabled}
              onChange={() => onChange(i)}
              aria-label={t(`agents.icon.${i}` as Key)}
            />
            <AgentIcon icon={i} size={18} />
          </label>
        ))}
      </div>
    </div>
  );
}

/** Free text over a few lines, with how much room is left. */
export function TextArea({
  label,
  hint,
  value,
  max,
  onChange,
  disabled,
  error,
}: {
  label: string;
  hint: string;
  value: string;
  max: number;
  onChange: (v: string) => void;
  disabled?: boolean;
  error?: string;
}) {
  const id = useId();
  return (
    <div className="adm-field">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        rows={3}
        value={value}
        maxLength={max}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-h${error ? ` ${id}-e` : ''}`}
      />
      <FieldError text={error} id={`${id}-e`} />
      <p className="adm-hint" id={`${id}-h`}>
        {hint} <span className="agt-count">{`${value.length}/${max}`}</span>
      </p>
    </div>
  );
}
