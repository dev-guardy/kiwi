/**
 * An agent's name or face, opening its card where the reader is (app.tsx, AgentSheetHost; the office has its own): the
 * page stays as it is and `?agent=` is added to its address, so Back closes the card and the address can be shared.
 * In a space the name is only a name: what an agent does is told of the wiki, and there is no office here to open.
 */
import type { ReactNode } from 'react';
import { Link, type To, useLocation } from 'react-router-dom';
import { SPACE } from './space';

export function useAgentLink(): (id: string) => To {
  const { pathname, search, hash } = useLocation();
  return (id) => {
    const p = new URLSearchParams(search);
    p.set('agent', id);
    return { pathname, search: `?${p}`, hash };
  };
}

export function AgentLink({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  const link = useAgentLink();
  if (SPACE) return <span className={className}>{children}</span>;
  return (
    <Link className={className} to={link(id)}>
      {children}
    </Link>
  );
}
