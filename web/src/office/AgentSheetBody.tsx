/**
 * An agent's card on any page but the office (app.tsx, AgentSheetHost): the same card the office shows, as a reader
 * sees it, from the office's own read (shared with the bar's mark of work, so opening it costs no second request).
 * Loaded only when a card is first opened.
 */
import { useMemo } from 'react';
import { SkeletonRows } from '../components/ui';
import { useT } from '../i18n';
import { useRead } from '../reads';
import { CharacterCard } from './Card';
import { asReader, castOf } from './cast';
import type { OfficeSnapshot } from './types';
import '../office.css';
import './marks.css';
import './now.css';

export default function AgentSheetBody({ id }: { id: string }) {
  const t = useT();
  const { data: snap, error } = useRead<OfficeSnapshot>('/api/agents', { keep: true });
  const c = useMemo(() => {
    if (!snap) return null;
    return (
      castOf(snap)
        .characters.map(asReader)
        .find((x) => x.id === id) ?? null
    );
  }, [snap, id]);
  if (!snap) return error ? <p className="agent-activity-none">{t('office.lost')}</p> : <SkeletonRows rows={4} lead />;
  if (!c) return <p className="agent-activity-none">{t('office.activity.gone')}</p>;
  return (
    <CharacterCard c={c} now={Date.now()} admin={false} act={false} installPaused={!!snap.paused} onSaid={() => {}} />
  );
}
