import { Fragment, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PlaceAsked } from '../api';
import { useT } from '../i18n';
import { aroundQuote } from '../quote';
import { fmtDate } from '../util';
import { Chevron, Files } from './icons';
import { anyLinks, Fact, Linked, LinkFacts, nameOf, placeAt } from './PlaceLinks';
import { Figure, SegText } from './SegText';

/** A place longer than this, in characters or lines, opens cut, with a button for the rest. */
const LONG_CHARS = 520;
const LONG_LINES = 11;
const WHY_MISSING = {
  source: 'search.place.noSource',
  place: 'search.place.noPlace',
  text: 'search.place.noText',
} as const;
/** Marks the quoted words in each run of text drawn. */
const marking = (parts: string[]) => (s: string) => {
  const part = parts.find((p) => s.includes(p)) ?? (parts.some((p) => p.includes(s)) ? s : undefined);
  if (!part) return s;
  const i = s.indexOf(part);
  return (
    <>
      {s.slice(0, i)}
      <mark>{part}</mark>
      {s.slice(i + part.length)}
    </>
  );
};

/**
 * A place asked for by its number ("도서관법 28조"), above the results: what it says, whole, as its source prints it;
 * the places before and after it; what it cites and what cites it. Where the wiki does not hold the source, or the
 * source has no such place, the card says that, with the passages that cite it: a search that shows its neighbour
 * instead leaves the reader to think that was the answer. A sentence pasted out of a source is shown the same way,
 * marked, in the passage that has it.
 */
export function PlaceCard({ place: p }: { place: PlaceAsked }) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const first = p.passages[0];
  // The title of an appendix, where that is all the file has of it, is no answer: said with what refers to it.
  const titleOnly = p.missing === 'text' ? first : undefined;
  if (!first || !p.document_id || titleOnly) {
    const citing = titleOnly ? (p.links?.from ?? []) : p.citing;
    return (
      <section className="place-card none" aria-labelledby={id}>
        <h2 id={id}>{t(WHY_MISSING[p.missing ?? 'source'], { source: p.source, place: p.place })}</h2>
        {titleOnly && <p className="place-named">{titleOnly.text.trim()}</p>}
        {p.document_id && (
          <p className="place-note">
            <Link to={titleOnly ? placeAt(p.document_id, titleOnly.segment_id) : `/d/${p.document_id}`}>
              {t('search.place.openSource')}
            </Link>
          </p>
        )}
        {citing.length > 0 && (
          <dl className="place-facts">
            <Fact name={t('search.place.citing')}>
              <Linked list={citing} />
            </Fact>
          </dl>
        )}
      </section>
    );
  }
  if (p.divisions) return <DivisionCard place={p} divisions={p.divisions} id={id} />;
  const chars = p.passages.reduce((n, x) => n + x.text.length, 0);
  const lines = p.passages.reduce((n, x) => n + x.text.split('\n').length, 0);
  const long = chars > LONG_CHARS || lines > LONG_LINES;
  const page = first.page_label || (first.page ? String(first.page) : '');
  const name = nameOf(first.label);
  const links = p.links && anyLinks(p.links) ? p.links : undefined;
  const also = p.also ?? [];
  // A sentence pasted opens at the line that has it: the article may be a page long above it.
  // So does the paragraph asked for.
  const sought = p.quote ?? p.part?.text;
  const drawn = p.passages.map((x) => {
    const q = sought ? aroundQuote(x.text, sought) : undefined;
    return { ...x, shown: q && long && !open ? q.text : x.text, cut: !!q?.cut && long && !open, parts: q?.parts ?? [] };
  });
  return (
    <section className="place-card" aria-labelledby={id}>
      <p className="place-source">
        <Files size={14} />
        <Link className="name" to={`/d/${p.document_id}`}>
          {p.source}
        </Link>
        {page && !p.pages && <span>{t('search.page', { page })}</span>}
        {p.as_of && <span>{t('search.meta.asOf', { date: fmtDate(p.as_of) })}</span>}
      </p>
      <h2 id={id}>
        <Link to={placeAt(p.document_id, first.segment_id, p.quote)} data-result>
          {p.pages ? p.place : name || p.place}
        </Link>
      </h2>
      {p.part?.lacks && (
        <p className="place-named">{t('search.place.noPart', { place: p.place, part: p.part.lacks })}</p>
      )}
      <div className={`place-text${long && !open ? ' cut' : ''}`} id={`${id}-text`}>
        {drawn.map((x) => {
          const mark = x.parts.length ? marking(x.parts) : undefined;
          // A table the source prints as an image stands where the text breaks off for it.
          const stand = x.pictures ? (x.pictures_at ?? x.shown.length) : x.breaks_off;
          const at = x.cut ? undefined : stand;
          const [text, rest] = at === undefined ? [x.shown, ''] : [x.shown.slice(0, at), x.shown.slice(at).trim()];
          return (
            <Fragment key={x.segment_id}>
              {p.pages && nameOf(x.label) !== p.place && (
                <h3>
                  <Link to={placeAt(p.document_id!, x.segment_id)}>{nameOf(x.label)}</Link>
                </h3>
              )}
              <SegText text={x.cut ? `…\n${text}` : text} label={x.label} id={x.segment_id} mark={mark} />
              {at !== undefined &&
                x.pictures?.map((f) => <Figure key={f.segment_id} id={f.segment_id} media={f} text={f.text} compact />)}
              {at !== undefined && !x.pictures && (
                <p className="place-hole">
                  <Link to={placeAt(p.document_id!, x.segment_id)}>{t('search.place.hole')}</Link>
                </p>
              )}
              {rest && <SegText text={rest} mark={mark} />}
            </Fragment>
          );
        })}
      </div>
      {long && (
        <button
          type="button"
          className="btn small place-more"
          aria-expanded={open}
          aria-controls={`${id}-text`}
          onClick={() => setOpen((prior) => !prior)}
        >
          {t(open ? 'search.answer.less' : 'search.answer.more')}
        </button>
      )}
      {(also.length > 0 || links) && (
        <dl className="place-facts">
          {also.length > 0 && (
            <Fact name={t('search.place.also')}>
              <Linked list={also} />
            </Fact>
          )}
          {links && <LinkFacts links={links} own={p.document_id} />}
        </dl>
      )}
      {(p.before || p.after) && (
        <nav className="place-beside" aria-label={t('search.place.beside')}>
          {p.before ? (
            <Link to={placeAt(p.document_id, p.before.segment_id)} rel="prev">
              <Chevron size={14} />
              <span>{p.before.label}</span>
            </Link>
          ) : (
            <span />
          )}
          {p.after && (
            <Link to={placeAt(p.document_id, p.after.segment_id)} rel="next">
              <span>{p.after.label}</span>
              <Chevron size={14} />
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}

/** A chapter or a section asked for by its number: its heading, and what it holds to choose from. */
function DivisionCard({
  place: p,
  divisions,
  id,
}: {
  place: PlaceAsked;
  divisions: NonNullable<PlaceAsked['divisions']>;
  id: string;
}) {
  const t = useT();
  const source = p.document_id!;
  const [only] = divisions.length === 1 ? divisions : [];
  return (
    <section className="place-card" aria-labelledby={id}>
      <p className="place-source">
        <Files size={14} />
        <Link className="name" to={`/d/${source}`}>
          {p.source}
        </Link>
        {p.as_of && <span>{t('search.meta.asOf', { date: fmtDate(p.as_of) })}</span>}
      </p>
      <h2 id={id}>{only ? only.title : p.place}</h2>
      {divisions.map((d) => (
        <div key={d.title} className="place-division">
          {!only && <h3>{d.title}</h3>}
          <ul>
            {d.holds.map((h) => (
              <li key={h.segment_id}>
                <Link to={placeAt(source, h.segment_id)}>{nameOf(h.label)}</Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
