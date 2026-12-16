/**
 * "Add an agent", among the office's tools: the console's own dialog, from one of the examples,
 * with what the examples are read from the server when it is opened. The office is told at once,
 * and the new agent's card opens as soon as the room has it, so its leanings can be set there.
 * Only administrators are shown it; the server refuses everyone else (POST /api/admin/editors).
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { Agent, Roster } from '../admin/editors/types';
import { ApiError, get } from '../api';
import { Plus } from '../components/icons';
import { useT } from '../i18n';
import type { EditorView } from './types';

const AddAgentDialog = lazy(() => import('./AddAgentDialog'));

export function AddAgent({
  editors,
  onAdded,
  onOpen,
  onSaid,
}: {
  /** The agents the office shows now: the new one's card opens once it is among them. */
  editors: readonly EditorView[];
  /** Ask the server for the office now. */
  onAdded: () => void;
  onOpen: (id: string) => void;
  onSaid: (text: string) => void;
}) {
  const t = useT();
  const [roster, setRoster] = useState<Roster | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!made || !editors.some((e) => e.id === made)) return;
    setMade(null);
    onOpen(made);
  }, [made, editors, onOpen]);

  const open = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      setRoster(await get<Roster>('/api/admin/editors'));
    } catch (e) {
      setError(e instanceof ApiError && e.message ? e.message : t('office.add.failed'));
    } finally {
      setBusy(false);
    }
  };
  const added = (a: Agent) => {
    setRoster(null);
    setMade(a.id);
    onSaid(t(a.status === 'paused' ? 'agents.add.done.paused' : 'agents.add.done', { name: a.name }));
    onAdded();
  };

  return (
    <div className="office-order">
      {/* Not disabled while the examples load: the button keeps focus, and the dialog gives it back there. */}
      <button
        ref={opener}
        type="button"
        className="btn small"
        onClick={() => void open()}
        aria-busy={busy || undefined}
      >
        <Plus size={13} /> {busy ? t('common.loading') : t('agents.add')}
      </button>
      {error && (
        <p className="office-error" role="alert">
          {error}
        </p>
      )}
      {roster && (
        <Suspense fallback={null}>
          <AddAgentDialog roster={roster} onClose={() => setRoster(null)} onAdded={added} />
        </Suspense>
      )}
    </div>
  );
}
