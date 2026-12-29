/**
 * A directory put together from rows written out in a test, as the server puts one together from what it has read
 * (people/store.ts), without a database or an analyzer. Every company and everybody in it is made up.
 */
import { compile } from '../../src/people/find.ts';
import type { Forms } from '../../src/people/names.ts';
import type { Heard } from '../../src/people/parts.ts';
import { type Row, resolve, type Source } from '../../src/people/resolve.ts';
import { blankSeat, type Duty, type Phone, type RoleSaid, type Seat, type UnitSaid } from '../../src/people/said.ts';
import type { Known } from '../../src/people/store.ts';

type Said<T> = Partial<Omit<T, 'segment_id'>>;
interface Told {
  title?: string;
  date?: string;
  issuer?: string;
  shown?: boolean;
  seats?: Array<Said<Omit<Seat, 'contact'>> & { phones?: string[] | Phone[]; email?: string }>;
  units?: Array<Said<UnitSaid> & { name: string }>;
  roles?: Array<Said<RoleSaid> & { name: string; is: string }>;
  /** `over`: the headings a thing to be done stands under. */
  duties?: Array<Said<Duty> & { what: string; over?: string[] }>;
}
/** The words Korean names in the tests are made of, which the analyzer would tell apart. */
const PARTS =
  /(경영|지원|인사|총무|재무|영업|품질|보증|생산|기술|정보|보안|안전|관리|해외|국내|데이터|본부|센터|공장|그룹|실|팀|부|과)/;
export const partsOfName = (name: string): string[] =>
  name
    .split(/[^\p{L}\p{N}]+/u)
    .flatMap((w) => w.split(PARTS))
    .filter(Boolean);

export function knownOf(told: Record<string, Told>, today = '2027-01-04', forms?: Forms): Known {
  const sources = new Map<string, Source>();
  const rows: Row[] = [];
  for (const [id, x] of Object.entries(told)) {
    sources.set(id, {
      id,
      title: x.title ?? id,
      date: x.date ?? '2027-01-02',
      issuer: x.issuer ?? null,
      shown: x.shown ?? true,
      pictured: false,
    });
    const add = (kind: Row['kind'], said: object, over?: string[]) =>
      rows.push({
        id: `${id}:${rows.length}`,
        document_id: id,
        kind,
        said: { segment_id: `${id}-s1`, ...said },
        ...(over ? { over } : {}),
      } as Row);
    for (const [row, { phones = [], email, ...s }] of (x.seats ?? []).entries()) {
      const contact = {
        phones: phones.map((p): Phone => (typeof p === 'string' ? { name: null, number: p } : p)),
        ...(email ? { email } : {}),
      };
      add('seat', { ...blankSeat(`${id}-s1`), listed: true, row, ...s, contact });
    }
    for (const u of x.units ?? []) add('unit', { under: null, short: [], was: [], ...u });
    for (const r of x.roles ?? []) add('role', r);
    for (const { over, ...d } of x.duties ?? [])
      add(
        'duty',
        {
          who: null,
          when: null,
          due: [],
          deadline: false,
          time: null,
          place: null,
          to: null,
          form: null,
          ...d,
        },
        over,
      );
  }
  const names = rows.flatMap((r) =>
    r.kind === 'seat'
      ? [...r.said.units, r.said.post ?? '', r.said.rank ?? '', ...r.said.traits.map((t) => t.value)]
      : r.kind === 'unit'
        ? [r.said.name, r.said.under ?? '', ...r.said.short, ...r.said.was]
        : r.kind === 'role'
          ? [r.said.name]
          : [],
  );
  const parts = new Map(names.flatMap((n) => [n, ...n.split(/\s+/)]).map((n) => [n, partsOfName(n)]));
  const resolved = resolve(rows, sources, parts, { forms });
  return {
    directory: compile(resolved, sources, parts, today),
    resolved,
    sources,
    rows,
    order: new Map(rows.map((r, i) => [r.id, i])),
    parts,
    settled: [],
    today,
  };
}

/** What hangs on a word in the questions of the tests, which the analyzer would take off. */
const HUNG = /(?:에서는|에서|에게|부터|까지|이야|야|은|는|이|가|을|를|에|의|도)$/;
const ASKS = new Set(['누구', '누구야', '알려줘', '뭐야', '언제야', '언제', '있어', '해', '돼', '되나']);
/** The words of a question as the analyzer would hear them (people/parts.ts, hear). */
export function heardOf(question: string): Map<string, Heard> {
  return new Map<string, Heard>(
    question.split(/[\s?.,!]+/).flatMap((w) => {
      if (!w) return [];
      const stem = w.replace(HUNG, '');
      const asking = ASKS.has(w) || ASKS.has(stem);
      return [[w, { stems: stem && stem !== w ? [stem] : [], asking, does: [] }] as const];
    }),
  );
}
