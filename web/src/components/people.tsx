/**
 * People as they are shown wherever they are found (pages/People.tsx, pages/Person.tsx, beside the results of a search):
 * a name, what they are, where they are, and the numbers they are reached by. A number is what most people come for, so
 * it stands in the row and is copied where it stands; on a phone it is dialled.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PeopleNamed as Named, PersonRow, Phone, UnitAt, UnitNamed } from '../api';
import { copyText } from '../clipboard';
import { useT } from '../i18n';
import { fmtDate, fmtNum } from '../util';
import { Check, Chevron, Copy } from './icons';
import '../people.css';

const COPIED_MS = 1400;
/** Numbers a row shows; the person's page has them all. */
const PHONES_IN_ROW = 2;
/** A finger dials; a pointer copies. */
const dials = () => window.matchMedia('(pointer: coarse)').matches;

/** Where the people of a unit are listed; without an id, everybody. */
export const unitAddress = (id: string) => (id ? `/people?${new URLSearchParams({ unit: id })}` : '/people');

/** A number or an address, to copy or to call. */
export function Reach({ value, label, href }: { value: string; label: string; href: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (dials())
    return (
      <a className="reach" href={href}>
        <span>{value}</span>
      </a>
    );
  const copy = () =>
    copyText(value).then(
      () => {
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
      },
      () => {},
    );
  return (
    <button
      type="button"
      className="reach"
      data-copied={copied || undefined}
      onClick={copy}
      title={t('people.copy', { what: label })}
      aria-label={copied ? t('people.copied') : `${label} ${value}, ${t('people.copy', { what: label })}`}
    >
      <span>{value}</span>
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}
export function PhoneReach({ of: p, whole = false }: { of: Phone; whole?: boolean }) {
  const t = useT();
  const full = p.full?.[0];
  return (
    <Reach
      value={whole && full ? full : p.number}
      label={p.name ?? t('people.phone')}
      href={`tel:${p.dial ?? (full ?? p.number).replace(/[^\d+]/g, '')}`}
    />
  );
}

/** "Team lead · Senior manager": what somebody is, each said once. The dot stays with what it follows when the line turns. */
export const partOf = (p: Pick<PersonRow, 'post' | 'rank'>): string =>
  [p.post, p.rank].filter((x, i, all) => x && all.indexOf(x) === i).join('\u00a0· ');

/** The units over one another, each a way to its people. */
export function UnitPath({ path, link = true }: { path: readonly UnitAt[]; link?: boolean }) {
  return (
    <span className="unit-path">
      {path.map((u, i) => (
        <span key={u.id ?? `${i} ${u.name}`}>
          {link && u.id !== null ? <Link to={unitAddress(u.id)}>{u.name}</Link> : u.name}
          {i < path.length - 1 && <Chevron size={10} />}
        </span>
      ))}
    </span>
  );
}

/** One of a list. `placed`: with the unit they are in, where the list is not of one unit. */
export function PersonLine({ of: p, placed = false }: { of: PersonRow; placed?: boolean }) {
  const t = useT();
  const part = partOf(p);
  return (
    <li className="folk-row" data-when={p.when} data-placed={placed || undefined}>
      <Link className="folk-name" to={p.to} data-person>
        {p.name}
      </Link>
      <span className="folk-as">
        {part && <span>{part}</span>}
        {p.when !== 'now' && (
          <span className="folk-when">{t(p.when === 'past' ? 'people.when.past' : 'people.when.next')}</span>
        )}
        {p.as_of && <span className="folk-asof">{t('people.asOf', { date: fmtDate(p.as_of) })}</span>}
      </span>
      {p.by ? (
        <span className="folk-by">
          {p.by.map((x) => (
            <span key={x.value}>
              {x.name && <span className="folk-line">{x.name}</span>} {x.value}
            </span>
          ))}
        </span>
      ) : (
        <span className="folk-about" title={p.about ?? undefined}>
          {p.about}
        </span>
      )}
      {placed && p.path.length > 0 && <UnitPath path={p.path} link={false} />}
      <span className="folk-reach">
        {p.phones.slice(0, PHONES_IN_ROW).map((x) => (
          <span key={x.number}>
            <span className="folk-line" title={x.name ?? undefined}>
              {x.name ?? t('people.phone')}
            </span>
            <PhoneReach of={x} />
          </span>
        ))}
        {p.email && (
          <span className="folk-mail">
            <span className="folk-line">{t('people.email')}</span>
            <Reach value={p.email} label={t('people.email')} href={`mailto:${p.email}`} />
          </span>
        )}
      </span>
    </li>
  );
}

/** A unit among people: nobody is known to head it. */
function UnitLine({ of: u }: { of: UnitNamed }) {
  const t = useT();
  return (
    <li className="folk-row">
      <Link className="folk-name" to={unitAddress(u.id)}>
        {u.name}
      </Link>
      <span className="folk-as">{t.n('people.n', u.n)}</span>
      {u.path.length > 0 && <UnitPath path={u.path} link={false} />}
    </li>
  );
}

/** Whom a search names, over its results: the numbers are there without opening anything. */
export function PeopleNamed({ of: x, q }: { of: Named; q: string }) {
  const t = useT();
  const one = x.units.length === 1 ? x.units[0]! : null;
  const all = one ? unitAddress(one.id) : `/people?${new URLSearchParams({ q })}`;
  // Of one unit, whoever heads it; nobody known for that, and it is its people. Of several, a line for each.
  const several = x.units.length > 1;
  const shown = one?.head ? [one.head] : x.people;
  const n = several ? x.units.length : shown.length;
  return (
    <section className="tile folk-named" aria-label={t('people.title')}>
      {one && (
        <div className="tile-bar">
          <h2>
            <Link to={all}>{one.name}</Link>
            <span className="count">{t.n('people.n', one.n)}</span>
          </h2>
          {one.path.length > 0 && <UnitPath path={one.path} />}
        </div>
      )}
      <ol className="tile-rows">
        {several
          ? x.units.map((u) => (u.head ? <PersonLine key={u.id} of={u.head} placed /> : <UnitLine key={u.id} of={u} />))
          : shown.map((p) => <PersonLine key={p.id} of={p} placed={!one} />)}
        {x.desks.map((p) => (
          <PersonLine key={p.id} of={p} placed={!one || p.path.at(-1)?.id !== one.id} />
        ))}
      </ol>
      {x.total > n && (
        <Link className="tile-all" to={all}>
          {t('people.named.more', { n: fmtNum(x.total) })}
        </Link>
      )}
    </section>
  );
}
