/** Lines of a list in a prompt. */
export const listed = (lines: readonly string[]): string => lines.map((l) => `- ${l}`).join('\n');
/** The same, to be answered by their numbers. */
export const numbered = (lines: readonly string[]): string => lines.map((l, i) => `${i + 1}. ${l}`).join('\n');
