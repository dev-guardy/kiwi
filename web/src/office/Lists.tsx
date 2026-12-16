/**
 * The office in words: what was just done, and the runners the work runs on. The room says the
 * same in pictures; these are what a keyboard, a screen reader, a small screen or a slow computer
 * uses.
 *
 * A line of what was done is said as a sentence about the agent and leads to what came of it ("위키
 * 편집자가 「재택근무」를 새로 씀"). The server's own wording of the line, with its counts, is kept
 * for what the sentence cannot say: work on something the reader may not read, and the patrol.
 */
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { Link, type To } from 'react-router-dom';
import { Lock } from '../components/icons';
import { Time } from '../components/ui';
import { Rich, type Translate, useEveryLocale, useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import { AgentFigure, PixelIcon } from './bits';
import { lookFor } from './cast';
import { type AgentView, type EditorView, type FeedItem, isWorking, STATE_LABEL } from './types';
import { resultOf, runnerSaid, VERB_MOTION } from './words';
import './now.css';

/** Verbs said as a sentence of their own when the reader may follow them to what they are about. */
const SAID: ReadonlySet<string> = new Set([
  'wrote',
  'amended',
  'proposed',
  'verified',
  'posted',
  'asked',
  'answered',
  'replied',
  'commented',
  'accepted',
  'read',
  'looked',
  'linked',
  'planned',
  'indexed',
  'filed',
]);

/** The install's own rounds (the patrol): kept for administrators, not news for a reader of what was just done. */
export const HOUSEKEEPING: ReadonlySet<string> = new Set(['patrolled']);

/** What a line brought about, for a reader: a page written, a post, a question. Not the steps on the way. */
export const RESULT_VERBS: ReadonlySet<string> = new Set([
  'wrote',
  'amended',
  'proposed',
  'verified',
  'posted',
  'asked',
  'answered',
  'replied',
  'commented',
  'accepted',
]);

/** What a translation adds after a word ("가", "를"), where the language has such endings; nothing in English. */
const endingAfter = (t: Translate, key: Key, word: string): string => {
  const said = t(key, { word });
  return said.startsWith(word) ? said.slice(word.length) : '';
};

/** The server's wording of a line without the counts it adds after a "·". */
const plainText = (f: FeedItem) => f.text.split(' · ')[0] ?? f.text;

/**
 * What was done, without who did it: "「재택근무」를 새로 씀". The title leads to the page, and a
 * page written over an earlier revision also to the change.
 */
export function Did({ f }: { f: FeedItem }) {
  const t = useT();
  const s = f.subject;
  if (!s || !SAID.has(f.verb)) {
    return (
      <>
        {f.restricted && (
          <span className="lock" title={t('office.restricted.hint')}>
            <Lock size={12} />
          </span>
        )}
        {s?.href ? <Link to={s.href}>{plainText(f)}</Link> : plainText(f)}
      </>
    );
  }
  const { compare } = resultOf(f);
  const verb = f.verb === 'wrote' && (f.revision ?? 1) > 1 ? 'rewrote' : f.verb;
  const quoted = t('office.quote', { title: s.title });
  return (
    <>
      <Rich
        text={t(`office.done.${verb}` as Key)}
        vars={{ title: s.title, obj: endingAfter(t, 'office.obj', quoted) }}
        parts={{ page: (inner) => (s.href ? <Link to={s.href}>{inner}</Link> : <b>{inner}</b>) }}
      />
      {compare && (
        <>
          {' · '}
          <Link className="in-text" to={compare}>
            {t('office.result.compare')}
          </Link>
        </>
      )}
    </>
  );
}

/**
 * Who did a line: the agent, as a link to its card in the office (a word of the sentence, which a
 * finger and a middle click both take), where it is one of the room's; the wiki itself (KiWi) for
 * the install's own work, which no runner is named for to a reader.
 */
function Who({
  f,
  known,
  to,
  replace,
}: {
  f: FeedItem;
  known: Set<string>;
  to?: (id: string) => To;
  replace: boolean;
}) {
  const t = useT();
  const name = f.editor_name ?? (f.editor_id ? null : t('office.own'));
  if (!name) return null;
  const tail = endingAfter(t, f.verb === 'accepted' ? 'office.whose' : 'office.who', name);
  const id = f.editor_id && known.has(f.editor_id) ? f.editor_id : null;
  return (
    <>
      {id && to ? (
        <Link className="who" to={to(id)} replace={replace}>
          {name}
        </Link>
      ) : (
        <b className={f.editor_id ? 'who' : 'who own'}>{name}</b>
      )}
      {tail}{' '}
    </>
  );
}

/** Lines that arrive while the feed is watched say "done" once, then show the work they were. */
const FRESH_MS = 4000;

/**
 * What was just done, newest first. A reader is not shown what failed: why is for the
 * administrators, who see the failures with their reasons in the office's operations.
 */
export function Feed({
  items,
  known,
  to,
  replace = false,
  listRef,
  admin = false,
}: {
  items: FeedItem[];
  known: Set<string>;
  /** Where an agent's name leads: its card in the office. */
  to?: (id: string) => To;
  /** On the office page itself, opening a card replaces the address rather than adding to the history. */
  replace?: boolean;
  listRef?: RefObject<HTMLOListElement | null>;
  admin?: boolean;
}) {
  const t = useT();
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Map<string, number>>(() => new Map());
  const shown = admin ? items : items.filter((f) => f.verb !== 'failed');
  // What was here when the feed was first drawn is not news; what arrives afterwards is, for a moment.
  const ids = shown.map((f) => f.id).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: ids is the list's content: a new array of the same lines is not news
  useEffect(() => {
    if (!seen.current) {
      seen.current = new Set(shown.map((f) => f.id));
      return;
    }
    const arrived = shown.filter((f) => !seen.current!.has(f.id));
    if (!arrived.length) return;
    for (const f of arrived) seen.current.add(f.id);
    const at = Date.now();
    setFresh((old) => new Map([...old, ...arrived.map((f) => [f.id, at] as const)]));
  }, [ids]);
  useEffect(() => {
    if (!fresh.size) return;
    const timer = window.setTimeout(
      () => setFresh((old) => new Map([...old].filter(([, at]) => Date.now() - at < FRESH_MS))),
      FRESH_MS,
    );
    return () => window.clearTimeout(timer);
  }, [fresh]);
  return (
    <ol className="office-feed" ref={listRef}>
      {shown.map((f) => (
        <li key={f.id} className={f.verb === 'failed' ? 'failed' : undefined}>
          <span className="feed-kiwi">
            <AgentFigure
              look={lookFor(f.editor_id ?? f.agent_id)}
              motion={fresh.has(f.id) ? 'done' : VERB_MOTION[f.verb]}
              still={!fresh.has(f.id)}
            />
          </span>
          <p>
            {f.verb === 'failed' && <span className="sr-only">{t('office.mood.failed')}: </span>}
            <Who f={f} known={known} to={to} replace={replace} />
            <Did f={f} />
            <Time iso={f.at} />
          </p>
        </li>
      ))}
    </ol>
  );
}

/** A line of what one agent did, for its own card: what came of it and when, without its name. */
export function DidLine({ f, children }: { f: FeedItem; children?: ReactNode }) {
  return (
    <li className={f.verb === 'failed' ? 'failed' : undefined}>
      <span className="text">
        <Did f={f} />
        {children}
      </span>
      <Time iso={f.at} />
    </li>
  );
}

/** The runners: free, at work as an agent, at the wiki's own work, or held by no worker. Never people. */
export function RunnerList({ runners, editors }: { runners: AgentView[]; editors: EditorView[] }) {
  const t = useT();
  // runnerSaid() recognises a label the server worded in either language.
  useEveryLocale();
  const nameOf = (id: string | null | undefined) => (id ? (editors.find((e) => e.id === id)?.name ?? null) : null);
  return (
    <ul className="office-runners">
      {runners.map((a) => {
        const working = isWorking(a.state);
        const as = nameOf(a.editor_id);
        return (
          <li key={a.id} className={a.state === 'offline' ? 'off' : working ? 'busy' : undefined}>
            <PixelIcon name={working ? a.state : a.state === 'offline' ? 'offline' : 'idle'} size={14} />
            <span className="body">
              <b>{t('office.card.seat', { n: a.seat })}</b>{' '}
              {a.state === 'offline' ? (
                <span>{t('office.said.offline')}</span>
              ) : !working ? (
                <span>{t('office.runner.free')}</span>
              ) : (
                <span>
                  {t(STATE_LABEL[a.state])} · {as ? t('office.runner.as', { name: as }) : t('office.runner.own')}
                  {a.subject?.href && (
                    <>
                      {' · '}
                      <Link className="in-text" to={a.subject.href}>
                        {a.subject.title}
                      </Link>
                    </>
                  )}
                  {a.restricted && (
                    <span className="lock" title={t('office.restricted.hint')}>
                      {' · '}
                      <Lock size={12} />
                      <span className="sr-only">{t('office.restricted')}</span>
                    </span>
                  )}
                  {!as && !a.subject && !a.restricted && <span className="sr-only"> · {runnerSaid(a, t)}</span>}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
