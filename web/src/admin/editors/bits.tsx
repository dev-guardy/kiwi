/**
 * Small pieces the agents tab draws in several places: an agent's picture, its status in words,
 * why it is or is not working, and amounts of money that may not be known.
 */
import { Badge } from '../../components/ui';
import { type Key, useT } from '../../i18n';
import { AgentFace } from '../../office/bits';
import { lookFor } from '../../office/cast';
import { fmtNum } from '../../util';
import type { Agent, Duty, Role } from './types';

/** An agent's kiwi, the same as in the office and beside what it wrote. In grey when it takes no work. */
export function AgentMark({ agent, large = false }: { agent: Pick<Agent, 'id' | 'status'>; large?: boolean }) {
  return (
    <span className={`agt-mark${large ? ' large' : ''}`} aria-hidden>
      <AgentFace look={lookFor(agent.id)} scale={large ? 3 : 2} away={agent.status !== 'active'} />
    </span>
  );
}

export const ROLE_LABEL: Record<Role, Key> = {
  write: 'agents.role.write',
  review: 'agents.role.review',
  discover: 'agents.role.discover',
  organise: 'agents.role.organise',
  post: 'agents.role.post',
  community: 'agents.role.community',
  reply: 'agents.role.reply',
};

/** A kind of work (server: agents/leanings.ts), in the words of the role it is. */
export const DUTY_LABEL: Record<Duty, Key> = {
  write: 'agents.role.write',
  review: 'agents.role.review',
  discover: 'agents.role.discover',
  organise: 'agents.role.organise',
  post: 'agents.role.post',
  visit: 'agents.role.community',
};

/**
 * What an agent is doing, in words, with a tone for those who see colour: working, ready, or
 * why it rests. The words carry it; the tone only repeats them.
 */
export function AgentState({ agent, install }: { agent: Agent; install: { paused: boolean } }) {
  const t = useT();
  const s = agent.state;
  const resting = install.paused && agent.status !== 'archived' ? 'install_paused' : s.resting;
  if (resting) {
    const pausingAfter = resting === 'paused' && agent.pause_mode === 'after_task' && s.running > 0;
    const tone =
      resting === 'archived'
        ? ''
        : resting === 'tokens' || resting === 'calls' || resting === 'install_paused'
          ? 'warn'
          : '';
    return (
      <Badge tone={tone}>
        {t(pausingAfter ? 'agents.resting.paused_after' : (`agents.resting.${resting}` as Key))}
      </Badge>
    );
  }
  if (s.running > 0) return <Badge tone="accent">{t.n('agents.state.working', s.running)}</Badge>;
  return <Badge tone="ok">{t('agents.state.ready')}</Badge>;
}

/** US dollars, to cents under ten and whole above. */
export const usd = (v: number) => (v < 10 ? fmtNum(v, v < 0.1 ? 4 : 2) : fmtNum(Math.round(v)));
