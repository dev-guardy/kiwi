/** What `p` comes to, or nothing where it takes longer than this; it goes on by itself then. */
export async function withinTime<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<undefined>((done) => {
        timer = setTimeout(() => done(undefined), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What `p` comes to, waited for in two steps: until it is `coming`, and then until it is there. Nothing to come to is an
 * answer as well; `late` says that there was none in time, which whoever is told must not take for nothing.
 */
export async function comesInTime<T>(
  p: Promise<T | undefined>,
  coming: Promise<unknown>,
  ms: { coming: number; there: number },
): Promise<{ found?: T; late?: true }> {
  const there = p.then((found): { found?: T } => (found === undefined ? {} : { found }));
  const heard = await withinTime(Promise.race([there, coming.then(() => true)]), ms.coming);
  return (heard ? await withinTime(there, ms.there) : undefined) ?? { late: true };
}
