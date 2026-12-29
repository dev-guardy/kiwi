import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { get, type Suggestion } from '../api';
import { useSearchTransfer } from '../handover';
import { useT } from '../i18n';
import { usePresence } from '../motion';
import { ahead } from '../routes';
import { SPACE } from '../space';
import { kindLabel } from '../util';
import { KindIcon, Search, X } from './icons';

/**
 * The search field with completions.
 *
 * Completions are requested as the user types, including while a Hangul
 * syllable is still being composed: waiting for composition to end would make
 * the list lag one syllable behind. Enter, the arrows and Escape during
 * composition are left to the input method, so the last syllable is never
 * submitted half-typed and the selection never moves under it. Safari ends the
 * composition before the Enter that confirms it arrives, so that Enter is
 * recognised by its key code (229) as well. A completion request still on its
 * way when the next keystroke comes is cancelled, so an older list never
 * replaces a newer one.
 */
/** Kept with a new search: the tab and the narrowing of the search on screen (pages/Search.tsx). */
const CARRIED = ['v', 'collection', 'type', 'issuer', 'from', 'to'];
/** The collections a reader chose on the home page as where they usually search (comma-separated ids). */
const SCOPE_KEY = 'kiwi.scope';

/** A pause in typing this long, in milliseconds, and the names that fit are asked for. */
const SUGGEST_AFTER = 60;

/** Of the names shown, those that have what is typed now; all of them where none does, until the next are here. */
function stillFitting(shown: Suggestion[], typed: string): Suggestion[] {
  const text = typed.trim().toLowerCase();
  if (!text) return [];
  const fitting = shown.filter((s) => s.text.toLowerCase().includes(text));
  return fitting.length ? fitting : shown;
}

/**
 * The address of a search for these words. A search already narrowed keeps its narrowing; a new
 * one starts in the reader's usual collections, if they chose some. Either way the narrowing is in
 * the address and on the result page, where it can be seen and cleared.
 */
function searchAddress(words: string, here: { pathname: string; search: string }): string {
  const next = new URLSearchParams({ q: words });
  const current = new URLSearchParams(here.pathname === '/search' ? here.search : '');
  for (const k of CARRIED) if (current.get(k)) next.set(k, current.get(k)!);
  // (A space is one collection, and none of the wiki's.)
  if (!next.has('collection') && !SPACE) {
    let scope = '';
    try {
      scope = localStorage.getItem(SCOPE_KEY) ?? '';
    } catch {
      // Storage refused: no usual collections.
    }
    if (scope) next.set('collection', scope);
  }
  return `/search?${next.toString()}`;
}

export function SearchBox({
  initial = '',
  large,
  bar,
  inputId,
}: {
  initial?: string;
  large?: boolean;
  /** In the bar: the box waits small, named in one word, and opens to its full width when used (styles.css). */
  bar?: boolean;
  /** The field's id, for a label outside the box. */
  inputId?: string;
}) {
  const t = useT();
  const [focused, setFocused] = useState(false);
  const listId = useId();
  const [q, setQ] = useState(initial);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  /** Completions given since the field was entered, by what was typed. */
  const lately = useRef(new Map<string, Suggestion[]>());
  const navigate = useNavigate();
  const location = useLocation();
  const [typed, setTyped] = useState(initial);
  const dismiss = () => {
    setOpen(false);
    setActive(-1);
    setQ(typed);
  };

  // Keep the input usable during the handover from the server-rendered search form.
  useLayoutEffect(() => {
    setQ(initial);
    setTyped(initial);
    setItems([]);
    setOpen(false);
    setActive(-1);
  }, [initial]);
  useSearchTransfer('global', input, (value) => {
    setTyped(value);
    setQ(value);
    setOpen(!!value && value !== initial);
  });

  // "/" and Ctrl/⌘+K focus the field from anywhere outside a text input.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog:modal')) return;
      const el = e.target as HTMLElement | null;
      const editing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
      if (
        (e.key === '/' && !editing && !e.ctrlKey && !e.metaKey && !e.altKey) ||
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')
      ) {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const text = typed.trim();
    if (!text || !open) {
      setItems([]);
      return;
    }
    // Asked for a moment ago (a letter typed and taken back): there at once.
    const kept = lately.current.get(text);
    if (kept) {
      setItems(kept);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      get<{ suggestions: Suggestion[] }>(`/api/suggest?q=${encodeURIComponent(text)}`, ctrl.signal)
        .then((r) => {
          lately.current.set(text, r.suggestions);
          if (!ctrl.signal.aborted) setItems(r.suggestions);
        })
        .catch(() => {});
    }, SUGGEST_AFTER);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [typed, open]);

  const go = (text: string) => {
    const t = text.trim();
    if (!t) {
      input.current?.focus();
      return;
    }
    input.current?.blur();
    setQ(t);
    setTyped(t);
    setActive(-1);
    setOpen(false);
    navigate(searchAddress(t, location));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (e.key === 'ArrowDown' && !(open && items.length)) {
      // With no completions open, down goes on to the results, where up and down step through them.
      const first = document.querySelector<HTMLElement>('a[data-result]');
      if (first) {
        e.preventDefault();
        setOpen(false);
        first.focus();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!items.length) return;
      e.preventDefault();
      const next =
        e.key === 'ArrowDown'
          ? active + 1 >= items.length
            ? -1
            : active + 1
          : active - 1 < -1
            ? items.length - 1
            : active - 1;
      setActive(next);
      if (next >= 0) document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' });
      setQ(next === -1 ? typed : items[next]!.text);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && active >= 0 && items[active]) {
        dismiss();
        input.current?.blur();
        navigate(`/a/${items[active]!.article_id}`);
      } else go(q);
    } else if (e.key === 'Escape') {
      if (open && items.length) {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      } else input.current?.blur();
    }
  };

  const showList = open && items.length > 0;
  const prefix = typed.trim();
  // The list that is closing keeps its rows for the length of its exit.
  const lastItems = useRef(items);
  if (showList) lastItems.current = items;
  const { shown, leaving } = usePresence(showList);
  const rows = showList ? items : lastItems.current;

  return (
    <search className={`searchbox ${large ? 'large' : ''} ${bar ? 'in-bar' : ''} ${shown ? 'open' : ''}`}>
      <div className="searchbox-field">
        <input
          ref={input}
          id={inputId}
          value={q}
          placeholder={
            bar && !focused && !q
              ? t('searchbox.placeholder.short')
              : t(SPACE ? 'searchbox.placeholder.space' : 'searchbox.placeholder')
          }
          aria-label={t('searchbox.label')}
          role="combobox"
          aria-expanded={showList}
          aria-controls={showList ? listId : undefined}
          aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setQ(e.target.value);
            setTyped(e.target.value);
            // The names shown stay until the next ones are here, those that still fit what is typed: a list that closed
            // and opened again at every letter could not be read.
            setItems((before) => stillFitting(before, e.target.value));
            setActive(-1);
            setOpen(true);
          }}
          // Completions follow typing only. Coming back to the box with the query already searched
          // opens nothing: a list of other names under a finished search reads as suggested searches.
          onFocus={() => {
            setFocused(true);
            // The page of results is what comes next: its file is here by the time a word has been typed.
            void ahead('/search');
            setOpen(!!typed.trim() && typed !== initial);
          }}
          onBlur={() => {
            setFocused(false);
            lately.current.clear();
            dismiss();
          }}
          onKeyDown={onKeyDown}
        />
        {q && (
          <button
            type="button"
            className="clear"
            onMouseDown={(e) => e.preventDefault()}
            aria-label={t('searchbox.clear')}
            onClick={() => {
              setQ('');
              setOpen(false);
              setTyped('');
              setActive(-1);
              setItems([]);
              input.current?.focus();
            }}
          >
            <X size={15} />
          </button>
        )}
        {!q && <span className="kbd">/</span>}
        <button
          type="button"
          className="search-go"
          onMouseDown={(e) => e.preventDefault()}
          aria-label={t('searchbox.label')}
          onClick={() => go(q)}
        >
          <Search size={large ? 22 : 20} />
        </button>
      </div>
      {shown && (
        <div
          className="suggest"
          id={listId}
          role="listbox"
          inert={leaving || undefined}
          data-leaving={leaving || undefined}
        >
          {rows.map((s, i) => {
            const at = s.text.toLowerCase().indexOf(prefix.toLowerCase());
            return (
              // biome-ignore lint/a11y/useKeyWithClickEvents: Keyboard focus stays on the combobox, which handles Enter and the arrows via aria-activedescendant.
              <div
                key={`${s.article_id}:${s.text}`}
                id={`${listId}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                className={i === active ? 'on' : ''}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  dismiss();
                  input.current?.blur();
                  navigate(`/a/${s.article_id}`);
                }}
              >
                <KindIcon kind={s.article_kind} />
                <span className="text">
                  {at >= 0 ? (
                    <>
                      <span className="rest">{s.text.slice(0, at)}</span>
                      <b>{s.text.slice(at, at + prefix.length)}</b>
                      <span className="rest">{s.text.slice(at + prefix.length)}</span>
                    </>
                  ) : (
                    s.text
                  )}
                </span>
                <span className="what">{s.context ?? kindLabel(t, s.article_kind)}</span>
              </div>
            );
          })}
        </div>
      )}
    </search>
  );
}
