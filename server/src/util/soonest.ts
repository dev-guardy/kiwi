/**
 * What `run` comes to, begun a second time where the first takes longer than this: whichever is done first is taken. Most
 * calls to a model take as long as each other and one in some takes several times that, and somebody is waiting for it
 * (Dean & Barroso, "The Tail at Scale", 2013).
 */
export async function soonest<T>(run: () => Promise<T>, afterMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const first = run();
  const again = new Promise<T>((done, failed) => {
    timer = setTimeout(() => run().then(done, failed), afterMs);
  });
  // The second is there for a first that is late: one that fails has had its own tries.
  again.catch(() => {});
  try {
    return await Promise.race([first, Promise.any([first, again])]);
  } finally {
    clearTimeout(timer);
  }
}
