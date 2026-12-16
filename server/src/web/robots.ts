/**
 * robots.txt (RFC 9309), always respected. Pure: fetching and keeping it is in intake.ts.
 *
 * The group for this crawler's product token is used when there is one, else the group for
 * "*". Of the rules matching a path, the longest wins, and Allow wins a tie. `*` matches any
 * run of characters and `$` the end. A file that could not be fetched because the server
 * failed (5xx, no answer) disallows everything until it can be read; a file that does not
 * exist (4xx) allows everything.
 */

export interface RobotsRules {
  rules: Array<{ allow: boolean; pattern: string }>;
  /** Seconds between requests the site asks for, if it does. */
  crawlDelay?: number;
}

/** What a fetched robots.txt says, or that it could not be read. */
export type Robots = { kind: 'rules'; rules: RobotsRules } | { kind: 'allow_all' } | { kind: 'unavailable' };

/** RFC 9309 asks crawlers to read at least 500 KiB. */
export const ROBOTS_MAX_BYTES = 512 * 1024;

/** The rules of the group that applies to `token` (lower case, e.g. "kiwibot"). */
export function parseRobots(text: string, token: string): RobotsRules {
  type Group = { agents: string[]; rules: RobotsRules['rules']; delay?: number };
  const groups: Group[] = [];
  let current: Group | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === 'allow' || key === 'disallow') {
      // An empty Disallow allows everything; it is no rule at all.
      if (value) current.rules.push({ allow: key === 'allow', pattern: normalisePattern(value) });
    } else if (key === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.delay = n;
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && token.startsWith(a)));
  const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
  const delays = chosen.map((g) => g.delay).filter((d): d is number => d !== undefined);
  return { rules: chosen.flatMap((g) => g.rules), ...(delays.length ? { crawlDelay: Math.max(...delays) } : {}) };
}

/** Percent-encoding written the way URL parsing writes paths, so "/규정" in robots.txt matches the encoded path. */
function normalisePattern(p: string): string {
  try {
    return p
      .split('*')
      .map((part) => {
        const end = part.endsWith('$') ? '$' : '';
        const body = end ? part.slice(0, -1) : part;
        return encodeURI(decodeURI(body)) + end;
      })
      .join('*');
  } catch {
    return p;
  }
}

function matchLength(pattern: string, path: string): number {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp(
    `^${body
      .split('*')
      .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}${anchored ? '$' : ''}`,
  );
  return re.test(path) ? body.length : -1;
}

/** Whether the rules allow this path with its query ("/a/b?x=1"). /robots.txt itself is always allowed. */
export function robotsAllow(robots: Robots, pathAndQuery: string): boolean {
  if (pathAndQuery === '/robots.txt') return true;
  if (robots.kind === 'allow_all') return true;
  if (robots.kind === 'unavailable') return false;
  let best = -1;
  let allow = true;
  for (const r of robots.rules.rules) {
    const n = matchLength(r.pattern, pathAndQuery);
    if (n > best || (n === best && n >= 0 && r.allow)) {
      best = n;
      allow = r.allow;
    }
  }
  return allow;
}

/** What a robots.txt answer means: its status decides before its text does. */
export function robotsFrom(status: number | null, body: string | null, token: string): Robots {
  if (status === null || status >= 500 || status === 429) return { kind: 'unavailable' };
  if (status >= 400) return { kind: 'allow_all' };
  if (status >= 200 && status < 300) return { kind: 'rules', rules: parseRobots(body ?? '', token) };
  return { kind: 'unavailable' };
}
