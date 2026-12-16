/**
 * Adding an agent: from one of the examples, or from a file exported here or on another wiki.
 * Either can be added paused, so that it takes nothing until its profile has been looked at.
 */
import { useId, useState } from 'react';
import { ApiError, post } from '../../api';
import { Badge } from '../../components/ui';
import { useT } from '../../i18n';
import type { Key } from '../../i18n/locales/en';
import { errorText } from '../api';
import { Dialog, FormError, TextField, useNotify } from '../ui';
import { AgentMark, ROLE_LABEL } from './bits';
import { choiceLabel } from './Effects';
import type { Agent, Preset, Roster } from './types';

/** How an example leans away from the middle: what tells the examples apart beyond their kinds of work. */
function Leans({ preset, roster }: { preset: Preset; roster: Roster }) {
  const t = useT();
  const neutral = roster.choices.neutral as unknown as Record<string, string>;
  const leans = Object.entries(preset.dispositions as unknown as Record<string, string>).filter(
    ([k, v]) => neutral[k] !== v,
  );
  return (
    <small className="agt-preset-leans">
      {leans.length
        ? t('agents.add.leans', {
            list: leans.map(([k, v]) => `${t(`agents.d.${k}` as Key)}: ${t(choiceLabel(k, v))}`).join(' · '),
          })
        : t('agents.add.leans.none')}
    </small>
  );
}

function PausedToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const t = useT();
  const id = useId();
  return (
    <label className="adm-toggle agt-paused-toggle">
      <input
        type="checkbox"
        checked={value}
        onChange={(e) => onChange(e.target.checked)}
        aria-describedby={`${id}-n`}
      />
      <span>
        <b>{t('agents.add.paused')}</b>
        <small id={`${id}-n`}>{t('agents.add.paused.note')}</small>
      </span>
    </label>
  );
}

export function AddAgentDialog({
  roster,
  onClose,
  onAdded,
}: {
  roster: Roster;
  onClose: () => void;
  onAdded: (a: Agent) => void;
}) {
  const t = useT();
  const notify = useNotify();
  const name = useId();
  const [preset, setPreset] = useState(roster.presets.find((p) => p.key !== 'general')?.key ?? 'general');
  const chosen = roster.presets.find((p) => p.key === preset)!;
  // The example's name until one is typed; an example already used needs a name of its own.
  const [typed, setTyped] = useState<string | null>(null);
  const taken = new Set(roster.agents.filter((a) => a.status !== 'archived').map((a) => a.name));
  const shownName = typed ?? (taken.has(chosen.name) ? '' : chosen.name);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [nameError, setNameError] = useState('');

  const add = async () => {
    setBusy(true);
    setError('');
    setNameError('');
    try {
      const made = await post<Agent>('/api/admin/editors', { preset, paused, fields: { name: shownName } });
      notify(t(made.status === 'paused' ? 'agents.add.done.paused' : 'agents.add.done', { name: made.name }));
      onAdded(made);
    } catch (e) {
      const data = e instanceof ApiError ? e.data : undefined;
      if (data?.why === 'taken' || data?.field === 'name') setNameError(errorText(e));
      else setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('agents.add.title')}
      wide
      onClose={onClose}
      onSubmit={() => void add()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? t('admin.working') : t('agents.add')}
          </button>
        </>
      }
    >
      <fieldset className="agt-group">
        <legend>{t('agents.add.from')}</legend>
        <p className="agt-group-note">{t('agents.add.from.note')}</p>
        <div className="agt-presets" role="radiogroup" aria-label={t('agents.add.from')}>
          {roster.presets.map((p) => (
            <label key={p.key} className={`adm-radio agt-preset${preset === p.key ? ' on' : ''}`}>
              <input
                type="radio"
                name={name}
                checked={preset === p.key}
                onChange={() => {
                  setPreset(p.key);
                  setTyped(null);
                  setNameError('');
                }}
                {...(preset === p.key ? { 'data-autofocus': true } : {})}
              />
              <AgentMark icon={p.icon} />
              <span>
                <b>{p.name}</b>
                <small>{p.intro}</small>
                <Leans preset={p} roster={roster} />
                <span className="agt-badges">
                  {p.roles.map((r) => (
                    <Badge key={r}>{t(ROLE_LABEL[r])}</Badge>
                  ))}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <TextField
        label={t('agents.add.name')}
        value={shownName}
        onChange={setTyped}
        maxLength={roster.choices.max.name}
        hint={t('agents.add.name.hint')}
        error={nameError}
        required
      />
      <PausedToggle value={paused} onChange={setPaused} />
      <FormError text={error} />
    </Dialog>
  );
}

export function ImportDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (a: Agent) => void }) {
  const t = useT();
  const notify = useNotify();
  const id = useId();
  const [file, setFile] = useState<unknown>(null);
  const [fileName, setFileName] = useState('');
  const [name, setName] = useState('');
  const [paused, setPaused] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fileError, setFileError] = useState('');

  const read = async (f: File | undefined) => {
    setFileError('');
    setFile(null);
    setFileName(f?.name ?? '');
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text()) as { profile?: { name?: unknown } };
      setFile(parsed);
      if (!name && typeof parsed.profile?.name === 'string') setName(parsed.profile.name);
    } catch {
      setFileError(t('agents.import.read'));
    }
  };

  const add = async () => {
    if (!file) {
      setFileError(fileError || t('agents.import.read'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const made = await post<Agent>('/api/admin/editors/import', { file, name, paused });
      notify(t('agents.import.done', { name: made.name }));
      onAdded(made);
    } catch (e) {
      const data = e instanceof ApiError ? e.data : undefined;
      if (data?.field === 'file') setFileError(errorText(e));
      else setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('agents.import.title')}
      onClose={onClose}
      onSubmit={() => void add()}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !file}>
            {busy ? t('admin.working') : t('agents.import')}
          </button>
        </>
      }
    >
      <div className="adm-field">
        <label htmlFor={id}>{t('agents.import.file')}</label>
        <input
          id={id}
          type="file"
          accept="application/json,.json"
          onChange={(e) => void read(e.target.files?.[0])}
          aria-invalid={fileError ? true : undefined}
          aria-describedby={`${id}-h${fileError ? ` ${id}-e` : ''}`}
          data-autofocus
        />
        {fileError && (
          <p className="adm-field-error" id={`${id}-e`}>
            {fileError}
          </p>
        )}
        <p className="adm-hint" id={`${id}-h`}>
          {fileName ? `${fileName} · ` : ''}
          {t('agents.import.file.hint')}
        </p>
      </div>
      <TextField label={t('agents.add.name')} value={name} onChange={setName} hint={t('agents.add.name.hint')} />
      <PausedToggle value={paused} onChange={setPaused} />
      <FormError text={error} />
    </Dialog>
  );
}
