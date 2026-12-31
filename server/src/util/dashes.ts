/**
 * An agent's own sentences without the dashes a language model strings clauses together with ("These are not optional —
 * they are built in"). A pair of them sets words apart, as commas or brackets do; one alone goes on from what stands before
 * it: by a comma where the rest is only a turn of the same clause, else by a colon. What is quoted keeps its marks. Pure.
 */
const DASH = /\s*—\s*|\s+–\s+/g;
/** Words that go on with the clause before them. */
const GOES_ON =
  /^(?:not|and|but|or|nor|yet|so|which|who|whose|where|when|while|if|because|as|than|even|especially|including|like|such|with|without|often|usually|mostly|rather|only|just|unlike|whether|though|although|then|from|to|by|for|in|at|on)\b/i;

/** A Korean particle, which is written to the word before it whatever closes that word; not "이" and "도", which are words too. */
const PARTICLE =
  /^(?:은|는|가|을|를|에|에서|에게|에는|에서는|의|와|과|로|으로|까지|부터|(?:이|라|이라)고|이다|이에요|예요|입니다|이죠|이며|이고)(?=[\s,.!?]|$)/;

/** Bold words and the particle after them, written as one: "**'합동성'** 을" is read as two words. Pure. */
export const withParticles = (text: string): string =>
  text.replace(/(\*\*[^*\n]*[^*\s]\*\*) (?=([가-힣]+[\s,.!?]?))/g, (all, bold: string, next: string) =>
    PARTICLE.test(next) ? bold : all,
  );

/** One sentence, or a title, between which and the next no dash reaches. */
function sentence(text: string): string {
  const at = [...text.matchAll(DASH)];
  if (!at.length) return text;
  const parts = text.split(DASH);
  if (at.length === 2 && /[\p{L}\p{N}]/u.test(parts[2]!.slice(0, 2))) {
    const inner = parts[1]!;
    // Written to the dash itself, "이" and "도" are particles as well.
    const joined = !/\s$/.test(at[1]![0]) && /^[이도만](?=\s)/.test(parts[2]!);
    if (joined || PARTICLE.test(parts[2]!)) return `${parts[0]}(${inner})${parts[2]}`;
    return /[,;:]/.test(inner) && !/[()]/.test(inner)
      ? `${parts[0]}${/[가-힣]$/.test(parts[0]!) ? '' : ' '}(${inner}) ${parts[2]}`
      : `${parts[0]}, ${inner}, ${parts[2]}`;
  }
  return parts.reduce((said, next) => {
    if (GOES_ON.test(next)) return `${said}, ${next}`;
    return /:\s/.test(said) ? `${said}; ${next}` : `${said}: ${next}`;
  });
}

const QUOTED = /("[^"\n]*"|“[^”\n]*”|\[\[[^\]\n]*\]\]|\{\{[^}\n]*\}\}|`[^`\n]*`|\[@[a-z0-9_]+\])/;

export function withoutDashes(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!/[—–]/.test(line) || /^\s*(?:>|\||\{\{|-{3})/.test(line)) return line;
      // What is quoted is set aside, so that a dash in it is neither counted nor changed.
      const kept: string[] = [];
      const bare = line
        .split(QUOTED)
        .map((p, i) => (i % 2 ? `\u0001${kept.push(p) - 1}\u0002` : p))
        .join('');
      return bare
        .split(/(?<=[.!?]\u0001?\d*\u0002?)(\s+)/)
        .map(sentence)
        .join('')
        .replace(/\u0001(\d+)\u0002/g, (_, n: string) => kept[Number(n)]!);
    })
    .join('\n');
}
