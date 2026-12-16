/**
 * An agent's leanings, drawn as a sheet of scales (a semantic differential): one row per leaning,
 * its two pole words at the ends of a three-stop track, the middle stop marked as the usual
 * position, the knob at the chosen stop with a bar from the middle to it, and at the right the
 * number the choice sets for this agent's work. Rows are grouped by the work they act on, and a
 * leaning the agent's kinds of work never reach says so. With `onChange` every row is a radio
 * group (arrow keys move, a stop or a pole word can be clicked); without, it is read out as words.
 *
 * The signature is the same nine positions in a glyph: a mark above or below the line for each
 * leaning held away from the middle, in sheet order, so agents can be told apart at a glance.
 * Position carries it, never colour alone.
 */
import { useId } from 'react';
import type { Disposition, Dispositions, Kind } from '../admin/editors/types';
import { useT } from '../i18n';
import type { Key } from '../i18n/locales/en';
import {
  applies,
  awayFromUsual,
  CHOICES,
  choiceNote,
  choiceWord,
  type GROUPS,
  groupsFor,
  type LeaningNumbers,
  position,
  rowValue,
} from './dispositions';
import './leanings.css';

export function LeaningSheet({
  kind,
  dispositions,
  roles,
  numbers,
  saved,
  pending = false,
  notes = false,
  onChange,
  disabled = false,
  errors,
}: {
  /** What the agent is used as: which leanings mean anything for it. */
  kind?: Kind;
  dispositions: Dispositions;
  roles: readonly string[];
  /** What each leaning sets; null while not known. */
  numbers: LeaningNumbers | null | undefined;
  /** The saved choices, when `dispositions` is a draft: a row that differs is marked as changed. */
  saved?: Dispositions;
  /** The numbers are for an earlier draft: a row whose choice they do not match shows its number faded. */
  pending?: Dispositions | false;
  /** Each row says what its chosen value does (the console's form). */
  notes?: boolean;
  onChange?: (d: Disposition, choice: string) => void;
  disabled?: boolean;
  /** Refusals from the server, by leaning. */
  errors?: Partial<Record<Disposition, string>>;
}) {
  const t = useT();
  const id = useId();
  const groups = groupsFor(kind);
  const group = (g: (typeof GROUPS)[number]) => (
    <section key={g.key} className="lean-group" aria-labelledby={`${id}-${g.key}`}>
      <h4 className="lean-group-name" id={`${id}-${g.key}`}>
        {t(`agents.lean.group.${g.key}` as Key)}
      </h4>
      {g.rows.map((d) => (
        <Row
          key={d}
          d={d}
          choice={dispositions[d]}
          roles={roles}
          value={rowValue(t, d, dispositions[d], roles, numbers)}
          stale={!!pending && pending[d] !== dispositions[d]}
          changed={!!saved && saved[d] !== dispositions[d]}
          notes={notes}
          onChange={onChange}
          disabled={disabled}
          error={errors?.[d]}
        />
      ))}
    </section>
  );
  // Two columns where the sheet is wide: finding work beside the rest, five rows against four.
  return (
    <div className={`lean${notes ? ' with-notes' : ''}`}>
      <div className="lean-sheet">
        <div className="lean-col">{groups.slice(0, 1).map(group)}</div>
        <div className="lean-col">{groups.slice(1).map(group)}</div>
      </div>
    </div>
  );
}

function Row({
  d,
  choice,
  roles,
  value,
  stale,
  changed,
  notes,
  onChange,
  disabled,
  error,
}: {
  d: Disposition;
  choice: string;
  roles: readonly string[];
  value: string | null;
  stale: boolean;
  changed: boolean;
  notes: boolean;
  onChange?: (d: Disposition, choice: string) => void;
  disabled: boolean;
  error?: string;
}) {
  const t = useT();
  const id = useId();
  const at = position(d, choice);
  const na = !applies(d, roles);
  const [lo, , hi] = CHOICES[d] as readonly string[];
  const name = t(`agents.lean.${d}` as Key);
  const word = choiceWord(t, d, choice);
  const note = na ? t('agents.lean.na.note') : choiceNote(t, d, choice);
  const shown = value ?? word;
  const className = `lean-row p${at + 1}${na ? ' na' : ''}${changed ? ' changed' : ''}${onChange ? ' edit' : ''}`;

  if (!onChange) {
    return (
      <div className={className} title={note}>
        <span className="lean-head">
          <span className="lean-name">
            {name}
            {/* The choice in words, unless the number column already says it. */}
            {shown !== word && <span className="sr-only">: {word}</span>}
          </span>
          <span className="lean-value">{shown}</span>
        </span>
        <span className="lean-pole lo" aria-hidden>
          {t(`agents.lean.${d}.${lo}` as Key)}
        </span>
        <Track />
        <span className="lean-pole hi" aria-hidden>
          {t(`agents.lean.${d}.${hi}` as Key)}
        </span>
        {notes && <p className="lean-note">{note}</p>}
      </div>
    );
  }

  const input = (i: number) => `${id}-${i}`;
  return (
    <div
      className={className}
      role="radiogroup"
      aria-labelledby={`${id}-n`}
      aria-describedby={`${id}-v ${id}-d`}
      aria-invalid={error ? true : undefined}
    >
      <span className="lean-head">
        <span className="lean-name" id={`${id}-n`}>
          {name}
          {changed && (
            <span className="lean-changed">
              <span className="sr-only">, {t('agents.lean.changed')}</span>
            </span>
          )}
        </span>
        <span className={`lean-value${stale ? ' stale' : ''}`} id={`${id}-v`}>
          {shown}
        </span>
      </span>
      <label className="lean-pole lo" htmlFor={input(0)}>
        {t(`agents.lean.${d}.${lo}` as Key)}
      </label>
      <Track>
        {(CHOICES[d] as readonly string[]).map((c, i) => (
          <label key={c} className={`lean-stop s${i}`}>
            <input
              type="radio"
              id={input(i)}
              name={id}
              value={c}
              checked={choice === c}
              onChange={() => onChange(d, c)}
              disabled={disabled}
              aria-label={choiceWord(t, d, c)}
            />
          </label>
        ))}
      </Track>
      <label className="lean-pole hi" htmlFor={input(2)}>
        {t(`agents.lean.${d}.${hi}` as Key)}
      </label>
      <p className={notes ? 'lean-note' : 'sr-only'} id={`${id}-d`}>
        {note}
      </p>
      {error && <p className="lean-error">{error}</p>}
    </div>
  );
}

/** The scale itself: the line, its three stops (the middle one taller: the usual position), the bar from the middle and the knob. */
function Track({ children }: { children?: React.ReactNode }) {
  return (
    <span className="lean-track">
      <span className="lean-draw" aria-hidden>
        <i className="lean-line" />
        <i className="lean-tick t0" />
        <i className="lean-tick t1" />
        <i className="lean-tick t2" />
        <i className="lean-bar" />
        <i className="lean-ghost" />
        <i className="lean-knob" />
      </span>
      {children}
    </span>
  );
}

/**
 * The signature's grid, in CSS pixels so that every edge falls on one: a mark is a 6-pixel square,
 * columns 8 apart and groups 4 more, a 4-pixel stem between a mark and the 1-pixel line.
 */
const CELL = 6;
const PITCH = 8;
const GAP = 4;
const STEM = 4;
const LINE = CELL + STEM;
const HEIGHT = LINE * 2 + 1;

/**
 * Nine marks in sheet order, grouped as the sheet is: a short dash on the line for a leaning in the
 * middle; a square above the line, or below it, joined to it, for one held towards the pole on the
 * right or on the left. Hollow where the agent does none of the work the leaning acts on.
 */
export function LeaningSignature({
  dispositions,
  roles,
  kind,
}: {
  dispositions: Dispositions;
  roles: readonly string[];
  kind?: Kind;
}) {
  const t = useT();
  const away = awayFromUsual(dispositions);
  const label = away.length
    ? t.n('agents.lean.signature', away.length, {
        list: away.map((d) => `${t(`agents.lean.${d}` as Key)}: ${choiceWord(t, d, dispositions[d])}`).join(', '),
      })
    : t('agents.lean.signature.none');
  const marks: React.ReactNode[] = [];
  let x = 0;
  groupsFor(kind).forEach((g, gi) => {
    if (gi > 0) x += GAP;
    for (const d of g.rows) {
      const at = position(d, dispositions[d]);
      const cls = applies(d, roles) ? '' : 'na';
      if (at === 0) {
        marks.push(<rect key={d} className={`usual ${cls}`} x={x} y={LINE - 1} width={CELL} height={3} />);
      } else {
        const y = at > 0 ? 0 : LINE + 1 + STEM;
        marks.push(
          <g key={d} className={`away ${cls}`}>
            <rect className="stem" x={x + 2} y={at > 0 ? CELL : LINE + 1} width={2} height={STEM} />
            {cls ? (
              <rect className="hollow" x={x + 0.5} y={y + 0.5} width={CELL - 1} height={CELL - 1} />
            ) : (
              <rect x={x} y={y} width={CELL} height={CELL} />
            )}
          </g>,
        );
      }
      x += PITCH;
    }
  });
  const width = x - (PITCH - CELL);
  return (
    <svg
      className="lean-sig"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${width} ${HEIGHT}`}
      width={width}
      height={HEIGHT}
      shapeRendering="crispEdges"
    >
      <title>{label}</title>
      <rect className="base" x={0} y={LINE} width={width} height={1} />
      {marks}
    </svg>
  );
}
