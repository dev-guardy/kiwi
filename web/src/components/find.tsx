/**
 * The field over a list that is found in as it is typed (pages/People.tsx, pages/Calendar.tsx). What is typed goes into
 * the address after a pause, so a finding can be sent and Back undoes it; the first letters add a step to the way back,
 * and those after them do not.
 */
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from './icons';

/** How long typing pauses before what is typed is looked for. */
const TYPED_MS = 140;

export function FindField({
  q,
  label,
  address,
  onKeyDown,
}: {
  /** What the address says is looked for. */
  q: string;
  label: string;
  /** Where some words lead; with none, back to the whole list. */
  address: (words: string) => string;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>, typed: string) => void;
}) {
  const navigate = useNavigate();
  const [typed, setTyped] = useState(q);
  const own = useRef(q);
  const to = useRef(address);
  to.current = address;
  // An address that was gone to (Back, a link) empties or fills the field; one that typing made does not.
  useEffect(() => {
    if (q !== own.current) setTyped(q);
    own.current = q;
  }, [q]);
  useEffect(() => {
    const words = typed.trim();
    if (words === own.current) return;
    const timer = window.setTimeout(() => {
      const replace = own.current !== '';
      own.current = words;
      navigate(to.current(words), { replace });
    }, TYPED_MS);
    return () => window.clearTimeout(timer);
  }, [typed, navigate]);
  return (
    <search className="place-find">
      <label className="field">
        <Search size={16} />
        <input
          type="search"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={onKeyDown && ((e) => onKeyDown(e, typed.trim()))}
          placeholder={label}
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
    </search>
  );
}
