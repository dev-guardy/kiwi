/**
 * The places at the other end of a passage's references: what it cites, what cites it, and what it cites that the wiki
 * does not hold, or that is not there any more (server: search/linked.ts, search/misfits.ts). Under a place asked for by its number (PlaceCard.tsx), and over a source
 * opened at a passage (pages/source/).
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { LinkedPlace, Misfit, PlaceLinks } from '../api';
import { useT } from '../i18n';
import { withoutPlace } from '../passage';
import { useRead } from '../reads';

/** References named under a place before the rest are counted. */
const NAMED = 6;

export const placeAt = (document: string, segment: string, q?: string) =>
  `/d/${document}${q ? `?q=${encodeURIComponent(q)}` : ''}#${segment}`;

export const anyLinks = (l: PlaceLinks) => l.to.length + l.from.length + l.elsewhere.length > 0 || !!l.misfits?.length;

/** A passage's name without the place the cutting wrote into it, nor which piece of a long one it is: "제2조(정의) (1/3)". */
export const nameOf = (label: string) => withoutPlace(label.replace(/\s*\(\d+\/\d+\)$/, ''));

/** The places at the other end of a place's references: by their label within the same source, by source and label in another. */
export function Linked({
  list: given,
  own,
  total,
  parts,
}: {
  list: LinkedPlace[];
  own?: string;
  total?: number;
  /** Named by the chapter or section referred to, not by the passage that begins with. */
  parts?: boolean;
}) {
  const t = useT();
  // The pieces of one long passage are one place.
  const name = (l: LinkedPlace) => (parts && l.part) || nameOf(l.label);
  const list = [...new Map(given.map((l) => [`${l.document_id} ${name(l)}`, l])).values()];
  const rest = (total ?? given.length) - (given.length - list.length) - Math.min(list.length, NAMED);
  return (
    <span className="place-links">
      {list.slice(0, NAMED).map((l) => (
        <Link key={l.segment_id} className="chip" to={placeAt(l.document_id, l.segment_id)}>
          {l.document_id !== own && <span className="of">{l.title}</span>}
          <span className="name">{name(l)}</span>
        </Link>
      ))}
      {rest > 0 && <span className="rest">{t('search.more.rest', { n: rest })}</span>}
    </span>
  );
}

export function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** What is there now where a citation points: no such article or paragraph, or one that was deleted. */
export function MisfitNow({ misfit: m }: { misfit: Misfit }) {
  const t = useT();
  const now = t(m.why === 'deleted' ? 'search.place.misfit.deleted' : 'search.place.misfit.none', { place: m.lacks });
  return m.of.segment_id ? <Link to={placeAt(m.of.document_id, m.of.segment_id)}>{now}</Link> : <span>{now}</span>;
}

/** The kinds of reference, each where there is one. */
export function LinkFacts({ links: l, own }: { links: PlaceLinks; own: string }) {
  const t = useT();
  const special = l.from.filter((x) => x.special);
  const from = l.from.filter((x) => !x.special);
  return (
    <>
      {special.length > 0 && (
        <Fact name={t('search.place.special')}>
          <Linked list={special} own={own} />
        </Fact>
      )}
      {l.to.length > 0 && (
        <Fact name={t('search.place.to')}>
          <Linked list={l.to} own={own} parts />
        </Fact>
      )}
      {from.length > 0 && (
        <Fact name={t('search.place.from')}>
          <Linked list={from} own={own} total={l.from_total - special.length} />
        </Fact>
      )}
      {l.elsewhere.length > 0 && (
        <Fact name={t('search.place.elsewhere')}>
          <span className="place-elsewhere">{l.elsewhere.join(', ')}</span>
        </Fact>
      )}
      {!!l.misfits?.length && (
        <Fact name={t('search.place.misfits')}>
          <span className="place-elsewhere place-misfits">
            {l.misfits.map((m) => (
              <span key={`${m.of.document_id} ${m.said}`}>
                {m.said} <MisfitNow misfit={m} />
              </span>
            ))}
          </span>
        </Fact>
      )}
    </>
  );
}

/** The references of one passage of a source, read when they are shown. The room of a line is kept while they are. */
export function PassageLinks({ id, own }: { id: string; own: string }) {
  const { data } = useRead<PlaceLinks>(`/api/segments/${encodeURIComponent(id)}/links`);
  if (data && !anyLinks(data)) return null;
  return (
    <dl className="place-facts passage-links" aria-busy={!data}>
      {data && <LinkFacts links={data} own={own} />}
    </dl>
  );
}
