/**
 * A link that opens an agent's card where the reader is (app.tsx, AgentSheetHost; the office has its own): the page
 * stays as it is and `?agent=` is added to its address, so Back closes the card and the address can be shared.
 */
import { type To, useLocation } from 'react-router-dom';

export function useAgentLink(): (id: string) => To {
  const { pathname, search, hash } = useLocation();
  return (id) => {
    const p = new URLSearchParams(search);
    p.set('agent', id);
    return { pathname, search: `?${p}`, hash };
  };
}
