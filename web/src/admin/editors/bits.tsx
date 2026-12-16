/**
 * Small pieces the agents tab draws in several places: an agent's picture, its status in words,
 * why it is or is not working, and amounts of money that may not be known.
 */
import type { ReactNode, SVGProps } from 'react';
import { Badge } from '../../components/ui';
import { useT } from '../../i18n';
import type { Key } from '../../i18n/locales/en';
import { fmtNum } from '../../util';
import type { Agent, Duty, Role } from './types';

const Svg = ({ children, size = 16, ...p }: SVGProps<SVGSVGElement> & { size?: number; children: ReactNode }) => (
  <svg
    width={`${size / 16}rem`}
    height={`${size / 16}rem`}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
    {...p}
  >
    {children}
  </svg>
);

/** The pictures an agent may have (agents/profiles.ts, ICONS). Drawn like every icon here: a line, in the text's colour. */
const PICTURES: Record<string, ReactNode> = {
  pen: <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />,
  compass: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2 5-5 2 2-5z" />
    </>
  ),
  layers: <path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5M3 17.5l9 4.5 9-4.5" />,
  check: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.5 3 3 5-6" />
    </>
  ),
  scale: <path d="M12 4v16M7 20h10M5 8h14M5 8l-3 6a3 3 0 0 0 6 0zM19 8l-3 6a3 3 0 0 0 6 0z" />,
  book: <path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19V5M9 7h6" />,
  folders: (
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM7 21h12a2 2 0 0 0 2-2v-8" />
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  feather: <path d="M4 20h7M14.5 4.5l5 5L10 19l-6 1 1-6 9.5-9.5ZM12.5 6.5l5 5" />,
  chat: (
    <path d="M14.5 4.5h-9A2.5 2.5 0 0 0 3 7v5.5A2.5 2.5 0 0 0 5.5 15H7v3.5l3.5-3.5h4a2.5 2.5 0 0 0 2.5-2.5V7a2.5 2.5 0 0 0-2.5-2.5ZM17 9h1.5A2.5 2.5 0 0 1 21 11.5V16a2.5 2.5 0 0 1-2.5 2.5H17V21l-3-2.5" />
  ),
};

export function AgentIcon({ icon, size = 16 }: { icon: string; size?: number }) {
  return <Svg size={size}>{PICTURES[icon] ?? PICTURES.pen}</Svg>;
}

/** The picture in its tile, as an agent is shown beside its name. Muted when it takes no work. */
export function AgentMark({ icon, muted = false, large = false }: { icon: string; muted?: boolean; large?: boolean }) {
  return (
    <span className={`agt-mark${muted ? ' muted' : ''}${large ? ' large' : ''}`} aria-hidden>
      <AgentIcon icon={icon} size={large ? 22 : 16} />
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
