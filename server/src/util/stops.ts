/**
 * Whether a full stop only closes an abbreviation: "U.S.", "Inc.", "v.", "Dr.", "No. 5". A text cut into sentences at
 * every stop breaks a name in two, and when one half is taken off a page the other stays behind: "Under Chevron U.S.A.
 * Inc. v. Natural Resources Defense Council, …" left "S. A. Inc. v." standing alone. Pure.
 */

/** Always before a name or an example, whatever follows. */
const LEADS_ON =
  /(?:^|[\s(["'“‘/])(?:v|vs|cf|e\.g|i\.e|viz|mr|mrs|ms|messrs|dr|prof|hon|gen|lt|col|sgt|capt|cmdr|sen|rep|gov|pres|rev|mme|mlle|hr|fr|sra|srta|dña|z\.\s?b|d\.\s?h|u\.\s?a|p\.\s?ex)\.$/iu;
/** Before a number: No. 5, Fig. 3, pp. 12, Jan. 6, Nr. 7. */
const NUMBERED =
  /(?:^|[\s(["'“‘/§])(?:nos?|nr|núm|figs?|fig|tab|arts?|secs?|sect|ch|chap|cl|para?s?|pp?|pgs?|vols?|bd|eds?|eqs?|ex|ref|refs|app|annex|ca?|approx|abs|s|t|jan|feb|mar|apr|jun|jul|aug|sept?|oct|okt|nov|dec|dez)\.$/iu;
/** A company's form, a title after a name, "and others": more of the name may follow, or the next sentence. */
const MAY_END =
  /(?:^|[\s(["'“‘/,])(?:inc|corp|co|cos|ltd|llc|plc|bros|assn|dept|univ|est|jr|sr|esq|etc|al|st|ave|blvd|rd|mt|ft|dist|div|supp|reg|stat|usw|bzw|ggf|inkl|évtl|cie|ph\.?d|m\.?d|a\.m|p\.m)\.$/iu;
/** One letter and a stop: an initial, or the end of "U.S." and "S. A.". */
const INITIAL = /(?:^|[\s(["'“‘/.-])\p{Script=Latin}\.$/u;

/** Words a new sentence begins with, and a name hardly. */
const OPENER =
  /^["'“‘([]*(?:The|An?|It|Its|This|That|These|Those|There|In|On|At|By|For|From|With|To|As|Of|He|She|We|They|You|His|Her|Our|Their|If|When|Where|While|But|And|Or|So|However|What|Who|How|Why|Which|Most|Some|Many|Both|Each|Every|All|Under|After|Before|Since|Although|Because|During|Once|Such|No|Not|One|Two|Three|Another|Other|Later|Then|Today|Der|Die|Das|Ein|Eine|Es|Sie|Er|Wir|Le|La|Les|Un|Une|Il|Elle|El|Los|Las|En)(?=[\s,:;’'])/u;

/** `before` ends in a stop, `after` is what follows the space behind it. */
export function abbreviates(before: string, after: string): boolean {
  const tail = before.slice(-24);
  // A citation after the stop closes the sentence.
  if (!tail.endsWith('.') || /^(?:\[@|\{\{)/.test(after)) return false;
  if (LEADS_ON.test(tail)) return true;
  if (NUMBERED.test(tail) && /^[([§]*(?:\d|[IVXLC]+\b)/.test(after)) return true;
  if (!MAY_END.test(tail) && !INITIAL.test(tail)) return false;
  // In small letters, with a comma or a number the sentence goes on; with a capital it does unless a new one opens so.
  return !OPENER.test(after);
}

/** Pieces cut at every stop, those cut at an abbreviation put together again. */
export function rejoined(pieces: readonly string[]): string[] {
  const out: string[] = [];
  for (const piece of pieces) {
    const last = out.at(-1);
    if (last !== undefined && abbreviates(last, piece)) out[out.length - 1] = `${last} ${piece}`;
    else out.push(piece);
  }
  return out;
}
