// Run a search as the admin user. Usage: search.ts [--v wiki|source|changes] [--suggest] <query>

import { loadViewer } from '../src/auth/acl.ts';
import { sql } from '../src/db.ts';
import { search } from '../src/search/query.ts';
import type { Vertical } from '../src/search/results.ts';
import { suggest } from '../src/search/suggest.ts';

const args = process.argv.slice(2);
const vi = args.indexOf('--v');
const vertical = (vi >= 0 ? args.splice(vi, 2)[1] : 'all') as Vertical;
const sug = args.includes('--suggest');
const q = args.filter((a) => !a.startsWith('--')).join(' ');
const [u] = await sql<{ id: string }[]>`select id from users where is_admin order by created_at limit 1`;
const viewer = (await loadViewer(u!.id))!;
if (sug) console.log(await suggest(q, viewer));
else {
  const r = await search({ q, viewer, vertical, size: 8 });
  console.log(
    `"${q}" → ${r.total} results, ${r.took_ms}ms, stages ${JSON.stringify(r.stages)}${r.did_you_mean ? `, did you mean: ${r.did_you_mean}` : ''}`,
  );
  const strip = (s: string) =>
    s
      .replace(/<\/?mark>/g, '*')
      .replace(/&[a-z]+;/g, ' ')
      .replace(/\s+/g, ' ');
  r.hits.forEach((h, i) => {
    console.log(
      `${String(i + 1).padStart(2)}. [${h.kind}] ${h.breadcrumb.join(' › ')}${h.breadcrumb.length ? ' › ' : ''}${h.short_title}  (${h.score}${h.exact ? ' exact' : ''})`,
    );
    console.log(`      ${strip(h.snippet).slice(0, 150)}`);
    for (const p of h.passages.slice(0, 2)) console.log(`      · ${p.heading}: ${strip(p.snippet).slice(0, 90)}`);
  });
}
await sql.end();
