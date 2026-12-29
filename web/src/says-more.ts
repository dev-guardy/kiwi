/**
 * Whether one line says anything another has not said already. What a case is about is often its title over again with
 * another ending ("… can be carried over", "whether … can be carried over"), and a list that shows both reads everything
 * twice. Pure.
 */
const pairsOf = (text: string): string[] => {
  const letters = Array.from(text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''));
  return letters.slice(1).map((letter, i) => letters[i] + letter);
};

/** A share of its letters, two by two, that the other line has not; an ending and a particle or two are less. */
const NEW = 0.25;

export function saysMore(line: string, than: string): boolean {
  const said = new Set(pairsOf(than));
  const pairs = pairsOf(line);
  return pairs.filter((p) => !said.has(p)).length > pairs.length * NEW;
}
