/** What a space is called and what it is for: asked when it is made, and when its owner changes it. */
import { type FormEvent, useState } from 'react';
import { useT } from '../../i18n';
import { Frame, message } from '../drive/Dialogs';
import { changeSpace, makeSpace, type Space } from './model';

export function AboutDialog({
  space,
  onClose,
  onDone,
}: {
  /** The one to change; none, to make one. */
  space?: Pick<Space, 'id' | 'name' | 'description'>;
  onClose: () => void;
  onDone: (space: Space) => void;
}) {
  const t = useT();
  const [name, setName] = useState(space?.name ?? '');
  const [about, setAbout] = useState(space?.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { space: done } = space
        ? await changeSpace(space.id, { name, description: about })
        : await makeSpace(name, about);
      onDone(done);
    } catch (err) {
      setError(message(err, t('spaces.error')));
      setBusy(false);
    }
  };
  return (
    <Frame
      id="space-about-title"
      title={t(space ? 'space.about.change' : 'spaces.new')}
      busy={busy}
      onClose={onClose}
      onSubmit={(e) => void submit(e)}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
            {t(space ? 'drive.save' : 'drive.create')}
          </button>
        </>
      }
    >
      <label className="drive-field">
        <span>{t('space.about.name')}</span>
        {/* biome-ignore lint/a11y/noAutofocus: the dialog is opened to type this name */}
        <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoFocus />
      </label>
      <label className="drive-field">
        <span>{t('space.about.description')}</span>
        <textarea
          value={about}
          maxLength={500}
          rows={3}
          placeholder={t('space.about.description.hint')}
          onChange={(e) => setAbout(e.target.value)}
        />
      </label>
      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}
    </Frame>
  );
}
