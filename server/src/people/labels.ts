/**
 * What stands before a number and says no more than that it is one: "Tel.", "Fax", "Enquiries" (people/).
 *
 * A letterhead with "Tel. 020 7946 0000, Fax 020 7946 0001" has no two desks called "Tel." and "Fax": whose the numbers are
 * the unit says, and the word is what the line is called. Told by the words an organisation is reached by (content/), and
 * by the wiki's own vectors where a source has another of them.
 */
import { asked } from '../content/index.ts';
import { embeddingsEnabled } from '../llm/client.ts';
import { errorMessage, log } from '../util/log.ts';
import { alike } from './meaning.ts';
import type { Seat } from './said.ts';
import { plain } from './short.ts';

/** How alike such a word is to one of them: "Telefon" and "telephone" are .92, "IT Service Desk" is .59 at the most. */
const MEANS_LINE = 0.82;
const LINES = new Set(asked.lines.map(plain));

type Told = Pick<Seat, 'person' | 'post' | 'units' | 'contact'>;
const mayBe = (s: Told): s is Told & { post: string } => !s.person && !!s.post && s.units.length > 0;
/** A seat of nobody's with such a word for its post is the unit's own, and its numbers are called by the word. */
function unitsOwn(s: Told): void {
  for (const p of s.contact.phones) p.name ??= s.post;
  s.post = null;
}

/** By the words alone, for what was read before. */
export function linesNamed(seats: Iterable<Told>): void {
  for (const s of seats) if (mayBe(s) && LINES.has(plain(s.post))) unitsOwn(s);
}

/** By their meaning too, as a source is read. */
export async function linesRead(seats: readonly Told[]): Promise<void> {
  linesNamed(seats);
  const left = seats.filter(mayBe);
  if (!left.length || !embeddingsEnabled()) return;
  try {
    const so = await alike(
      left.map((s) => s.post),
      asked.lines,
      MEANS_LINE,
    );
    left.forEach((s, i) => {
      if (so[i]) unitsOwn(s);
    });
  } catch (e) {
    log.warn('whether a desk is only the name of a line could not be told', { error: errorMessage(e) });
  }
}
