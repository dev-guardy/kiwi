/**
 * A numbered sub-item named with the item it stands in: "3. 결론" says nothing until it is the conclusion of ruling 14
 * ("14. 해당 승진연도의 전년도 12월에… › 3. 결론"). Only where both are numbered items ("14. …" holding "1. …",
 * "2. …", "3. …"); a heading under a chapter or a titled section is named by itself.
 */

/** An item numbered "N." ("3. 결론", "14. 해당 승진연도의 …"). */
const NUMBERED_ITEM = /^\d{1,2}\.(?!\d)/;
/** The item above a sub-item is said in this many characters at the most, cut where a word ends, before "…". */
const PARENT_SHOWN = 26;

/** `label` with the item it stands in, from `parents` (the headings above it as shown, outermost first). Pure. */
export function withinItem(label: string, parents: readonly string[]): string {
  const parent = parents.at(-1)?.trim();
  if (!parent || !NUMBERED_ITEM.test(label) || !NUMBERED_ITEM.test(parent)) return label;
  if ([...parent].length <= PARENT_SHOWN) return `${parent} › ${label}`;
  let short = '';
  for (const word of parent.split(/\s+/)) {
    const next = short ? `${short} ${word}` : word;
    if ([...next].length > PARENT_SHOWN) break;
    short = next;
  }
  return `${short || [...parent].slice(0, PARENT_SHOWN).join('')}… › ${label}`;
}

/**
 * A label without the name of the rule it is of: in a file that holds several, an article is named with its rule
 * ("시설 이용 규정 제3조(연장)"), and its text and what stands under the rule's own heading say only the article.
 */
export const withinRule = (label: string): string =>
  label.replace(/^\D.*?\s(?=제\d+조(?:의\d+)?(?:[(（]|$)|[[［【<〈]\s*별[표지]|별[표지]\s*\d|부칙(?:\s|$))/, '');
