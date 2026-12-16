/**
 * Raw stage scores for a list of queries: how many passages match lexically, and the
 * cosine similarity of the nearest passages. Used to choose the relevance floor.
 *
 *   npx tsx --env-file=../.env scripts/score-probe.ts "질의" "질의" …
 */

import { sql } from '../src/db.ts';
import { os } from '../src/search/os.ts';
import { INDEX } from '../src/search/schema.ts';
import { vectorsFor } from '../src/search/vectors.ts';

interface Hits {
  hits: { total: { value: number }; hits: Array<{ _score: number; _source: { title?: string; heading?: string } }> };
}

for (const q of process.argv.slice(2)) {
  const [vector] = await vectorsFor([q]);
  const lex = await os<Hits>('POST', `/${INDEX.passages}/_search`, {
    size: 1,
    _source: ['title', 'heading'],
    track_total_hits: true,
    query: {
      multi_match: {
        query: q,
        fields: ['text', 'heading^2', 'title^1.5'],
        type: 'most_fields',
        operator: 'or',
        minimum_should_match: '2<70%',
      },
    },
  });
  const knn = await os<Hits>('POST', `/${INDEX.passages}/_search`, {
    size: 10,
    _source: ['title', 'heading'],
    query: { knn: { embedding: { vector, k: 10 } } },
  });
  // Lucene's cosinesimil score is (1 + cos) / 2.
  const cos = knn.hits.hits.map((h) => (2 * h._score - 1).toFixed(3));
  const top = knn.hits.hits[0]?._source;
  console.log(
    `${q}\n  lexical ${lex.hits.total.value}  top ${lex.hits.hits[0]?._score?.toFixed(1) ?? '-'}\n  cos ${cos.join(' ')}\n  nearest: ${top?.title ?? ''} / ${top?.heading ?? ''}`,
  );
}
await sql.end();
