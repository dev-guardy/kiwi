/**
 * A reason as a person reads it. The librarian's model is shown folders and sources under numbers ("F6", "N25") and
 * reasons in them; its reasons are kept in the drive's record, where nobody has the list the numbers were of. Pure.
 */
import { withParticle } from '../util/hangul.ts';

/** What the numbers stood for: the folders and the sources as they were listed, the first being number 1. */
export interface Listed {
  folders: readonly string[];
  sources: readonly string[];
}

const NUMBER = String.raw`(?<![\w-])([FN])(\d{1,3})(?![\w-])`;
/** The number beside the name it stands for: "the security folder (F4)", "'당직 규정'(N25)를". */
const BESIDE = /\s*\((?:[FN]\d{1,3}(?:\s*[,·]\s*)?)+\)/g;
/** The number before the name in quotation marks: "F1 '국방 연구' 폴더". */
const BEFORE = new RegExp(String.raw`${NUMBER}\s+(?=['"‘“「『])`, 'g');
/** The number alone, or with what it holds said after it ("F6(인사·교육) 폴더", "N1(구별 견인 데이터)은"), and its particle. */
const ALONE = new RegExp(
  String.raw`${NUMBER}(?:\s?\(([^()]{2,80})\))?(?:(은|는|이|가|을|를|과|와|으로|로)(?![가-힣]))?`,
  'g',
);
const PARTICLES: Record<string, [string, string]> = {
  은: ['은', '는'],
  는: ['은', '는'],
  이: ['이', '가'],
  가: ['이', '가'],
  을: ['을', '를'],
  를: ['을', '를'],
  과: ['과', '와'],
  와: ['과', '와'],
  으로: ['으로', '로'],
  로: ['으로', '로'],
};

/** The reason with each number said by name. A number nothing was listed under is left as it is written. */
export function namedReason(reason: string, listed: Listed): string {
  const nameOf = (kind: string, n: string) => (kind === 'F' ? listed.folders : listed.sources)[Number(n) - 1];
  return reason
    .replace(BESIDE, (whole) =>
      [...whole.matchAll(/([FN])(\d{1,3})/g)].every((m) => nameOf(m[1]!, m[2]!)) ? '' : whole,
    )
    .replace(BEFORE, (whole, kind: string, n: string) => (nameOf(kind, n) ? '' : whole))
    .replace(ALONE, (whole, kind: string, n: string, said?: string, particle?: string) => {
      const name = nameOf(kind, n);
      if (!name) return whole;
      const word = said ?? `‘${name}’`;
      return particle ? withParticle(word, ...PARTICLES[particle]!) : word;
    })
    .trim();
}
