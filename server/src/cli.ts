import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { migrate, sql } from './db.ts';
import { registerUpload } from './ingest/upload.ts';
import { seed } from './seed.ts';
import { buildWorker } from './tasks/handlers.ts';

const [cmd, ...args] = process.argv.slice(2);

async function main() {
  switch (cmd) {
    case 'migrate':
      await migrate();
      console.log('migrations up to date');
      break;
    case 'reset':
      // Development only: drop everything this app owns in the database.
      if (!args.includes('--yes')) throw new Error('reset deletes all data; pass --yes to confirm');
      await sql.unsafe('drop schema public cascade; create schema public;');
      await migrate();
      console.log('database reset');
      break;
    case 'seed': {
      await migrate();
      const s = await seed();
      console.log('seeded', s);
      break;
    }
    case 'ingest': {
      // ingest [--collection name [--readers all|members|login,login]] <files…>: into the shared collection, or into the
      // one named, which is made if there is none (readable by everyone unless readers are named).
      await migrate();
      const shared = await seed();
      const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
      const named = option('--collection');
      const readers = option('--readers')?.split(',');
      if (readers && !named) throw new Error('--readers names who reads a collection: give --collection too');
      const files = args.filter(
        (a, i) => !a.startsWith('--') && !['--collection', '--readers'].includes(args[i - 1] ?? ''),
      );
      let collectionId = shared.collectionId;
      if (named) {
        const { collectionNamed } = await import('./auth/provision.ts');
        const col = await collectionNamed(named, readers);
        collectionId = col.id;
        if (col.created) console.log(`collection "${named}" created (${col.id})`);
      }
      for (const f of files) {
        const r = await registerUpload({
          collectionId,
          filename: basename(f),
          data: new Uint8Array(await readFile(f)),
        });
        console.log(r.duplicate ? 'duplicate' : 'queued   ', basename(f));
      }
      break;
    }
    case 'user': {
      // user add <login> [--name "…"]: a person who signs in with a password, shown once here. Everything else about
      // people (groups, clearance, turning an account off) is done in Admin → Users.
      if (args[0] !== 'add' || !args[1] || args[1].startsWith('--'))
        throw new Error('usage: cli user add <login> [--name "…"]');
      await migrate();
      await seed();
      const { addUser } = await import('./auth/provision.ts');
      const made = await addUser(args[1], args.includes('--name') ? args[args.indexOf('--name') + 1] : undefined);
      console.log(
        made.password
          ? `user "${args[1]}" added; password (shown once): ${made.password}`
          : `user "${args[1]}" exists already; nothing changed`,
      );
      break;
    }
    case 'work': {
      // Run queued tasks until the queue is empty. `--only parse,link` limits the kinds.
      const only = args.includes('--only') ? args[args.indexOf('--only') + 1]?.split(',') : undefined;
      await buildWorker(undefined, only).drain();
      const rows = await sql<{ kind: string; status: string; n: number }[]>`
        select kind, status, count(*)::int as n from tasks group by kind, status order by kind, status`;
      console.table(rows);
      break;
    }
    case 'reindex': {
      // Rebuild the search index from the database (after a mapping or analyzer change).
      const { indexArticle, indexDocument, refreshIndices } = await import('./search/indexer.ts');
      const { dropIndices } = await import('./search/schema.ts');
      const { mapLimit } = await import('./util/concurrency.ts');
      if (args.includes('--drop')) await dropIndices();
      // Several at once, each reading its unit from the database and writing it to the index;
      // well inside the connection pool, and the index is refreshed once when all are in.
      const AT_ONCE = 8;
      const docs = await sql<{ id: string }[]>`select id from documents`;
      let n = 0;
      await mapLimit(docs, AT_ONCE, async (d) => {
        await indexDocument(d.id, { refresh: false });
        if (++n % 500 === 0) console.log(`documents ${n}/${docs.length}`);
      });
      const arts = await sql<{ id: string }[]>`select id from articles`;
      n = 0;
      await mapLimit(arts, AT_ONCE, async (a) => {
        await indexArticle(a.id, { refresh: false });
        if (++n % 2000 === 0) console.log(`articles ${n}/${arts.length}`);
      });
      await refreshIndices();
      console.log(`reindexed ${docs.length} documents, ${arts.length} articles`);
      break;
    }
    case 'reparse': {
      // Read files again from their stored originals, with the parser as it is now (after an upgrade that reads more,
      // a converter installed, a vision model back). `reparse --all` takes the current edition of every document;
      // `reparse --retry [status…] [--collection id]` every file whose reading is not whole (by default failed,
      // unsupported, needs_ocr and partial); otherwise give version ids. Originals and intake records are not changed.
      const { retryExtraction, versionsToRetry } = await import('./ingest/retry.ts');
      const statuses = ['ok', 'partial', 'needs_ocr', 'encrypted', 'unsupported', 'failed'] as const;
      const at = args.indexOf('--collection');
      const ids = args.includes('--all')
        ? (
            await sql<
              { id: string }[]
            >`select current_version_id as id from documents where current_version_id is not null`
          ).map((r) => r.id)
        : args.includes('--retry')
          ? await versionsToRetry({
              statuses: args.filter((a): a is (typeof statuses)[number] => (statuses as readonly string[]).includes(a)),
              collectionId: at >= 0 ? args[at + 1] : undefined,
            })
          : args.filter((a) => a.startsWith('ver_'));
      const { queued, missing } = await retryExtraction(ids);
      if (missing.length) console.log(`no such version: ${missing.join(' ')}`);
      console.log(`queued ${queued.length} file(s) to be read again; run the worker`);
      break;
    }
    case 'successors': {
      // Where the passages of earlier readings went, for files read again before successors were recorded
      // (ingest/successors.ts). Each reading records its own as it is linked; this is for those before.
      const { recordSuccessors } = await import('./ingest/successors.ts');
      const versions = await sql<{ id: string }[]>`
        select distinct s.created_version_id as id from segments s join document_versions v on v.id = s.created_version_id
        where s.kind <> 'figure' and not exists (select 1 from version_segments vs where vs.segment_id = s.id)`;
      let found = 0;
      for (const v of versions) found += await sql.begin((tx) => recordSuccessors(tx, v.id));
      console.log(`${found} passage(s) of earlier readings placed in ${versions.length} edition(s)`);
      break;
    }
    case 'quality': {
      // `quality backfill [--collection id] [--dry-run] [--limit n] [--again] [ver_…]`: passage flags, extraction status
      // and printed page numbers for versions read before they were recorded, by reading the stored original again
      // (no model asked; passage text, keys and ids unchanged). Versions done already are left alone unless --again.
      if (args[0] !== 'backfill')
        throw new Error('usage: cli quality backfill [--collection id] [--dry-run] [--limit n] [--again] [ver_…]');
      // No migration is applied from here: the services apply them when they start.
      const [found] = await sql<
        { ready: boolean }[]
      >`select to_regclass('public.passage_quality') is not null as ready`;
      if (!found?.ready)
        throw new Error(
          'passage_quality does not exist yet: migration 029 is applied when the API or the worker starts',
        );
      const { backfillQuality } = await import('./ingest/quality-backfill.ts');
      const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
      const limit = opt('--limit');
      const r = await backfillQuality({
        collectionId: opt('--collection'),
        versionIds: args.filter((a) => a.startsWith('ver_')),
        dryRun: args.includes('--dry-run'),
        again: args.includes('--again'),
        limit: limit ? Number(limit) : undefined,
        onVersion: (v) => {
          const flags = Object.entries(v.flags)
            .map(([f, n]) => `${f} ${n}`)
            .join(', ');
          const labels = v.page_labels ? `  printed page numbers ${v.page_labels}` : '';
          console.log(
            `${v.version_id}  ${v.from.padEnd(7)}  ${`${v.status ?? '-'}${v.reason ? ` (${v.reason})` : ''}`.padEnd(28)}  ${v.flagged}/${v.passages} flagged${flags ? ` (${flags})` : ''}${labels}  ${v.filename}${v.error ? `\n    not read again: ${v.error}` : ''}`,
          );
        },
      });
      const flagged = r.versions.filter((v) => v.flagged).length;
      console.log(
        `${r.dry_run ? 'dry run, nothing written: ' : ''}${r.versions.length} version(s), ${flagged} with flagged passages, ${r.versions.filter((v) => v.from === 'stored').length} from stored passages only; intake records filled: ${r.intake_filled}`,
      );
      break;
    }
    case 'rewrite': {
      // Write articles afresh (not as an amendment). Give article or topic ids.
      const { enqueue } = await import('./tasks/queue.ts');
      const { BAND } = await import('./tasks/schedule.ts');
      const given = args.filter((a) => a.startsWith('art_') || a.startsWith('top_'));
      const topics = new Set(given.filter((a) => a.startsWith('top_')));
      const arts = given.filter((a) => a.startsWith('art_'));
      if (arts.length)
        for (const r of await sql<{ topic_id: string }[]>`select topic_id from articles where id in ${sql(arts)}`)
          topics.add(r.topic_id);
      // Asked for by the operator at the command line: an order, done before the queue's own work.
      for (const id of topics)
        await enqueue('write', id, { topicId: id, force: true, fresh: true }, { priority: BAND.order });
      console.log(`queued ${topics.size} page(s) to be written afresh; run the worker`);
      break;
    }
    case 'understand': {
      // Read documents whole (compile/memo.ts) and give their pages what they rely on elsewhere in
      // the document (compile/context.ts). `understand --all` takes every document not yet read
      // under the current instructions; otherwise give document ids. Queued as upkeep.
      const { documentsToUnderstand, queueUnderstanding } = await import('./compile/context.ts');
      const ids = args.includes('--all')
        ? await documentsToUnderstand(Number.MAX_SAFE_INTEGER)
        : args.filter((a) => a.startsWith('doc_'));
      for (const id of ids) await queueUnderstanding(id);
      console.log(`queued ${ids.length} document(s) to be read whole; run the worker`);
      break;
    }
    case 'edition-names': {
      // Pages of what an edition changed that share a name with another of their source, or
      // whose name says nothing of their edition, renamed in place (compile/edition-names.ts).
      //   edition-names [doc_…]
      const { settleEditionNames } = await import('./compile/edition-names.ts');
      const ids = args.filter((a) => a.startsWith('doc_'));
      for (const r of await settleEditionNames(ids.length ? ids : undefined))
        console.log(`${r.topicId}  ${r.from}  →  ${r.to}`);
      break;
    }
    case 'sections': {
      // Section pages planned under an earlier rule that the rule for pages of their own
      // (compile/page-rule.ts) would not make now (compile/fold.ts). Each document is planned
      // again without changing anything; a model call per window of each. With --propose, each
      // such page is proposed for folding into its overview, for an administrator to decide.
      //   sections [--propose] [--out file] [--all | doc_…]
      const { reviewSections } = await import('./compile/fold.ts');
      const ids = args.includes('--all')
        ? (
            await sql<
              { id: string }[]
            >`select distinct document_id as id from topics where kind = 'section' and status = 'active' and document_id is not null order by 1`
          ).map((r) => r.id)
        : args.filter((a) => a.startsWith('doc_'));
      const { documents, proposed } = await reviewSections(ids, { propose: args.includes('--propose') });
      for (const d of documents) {
        const gone = d.sections.filter((s) => !s.kept);
        console.log(
          `${d.title}: ${d.sections.length} section page(s), ${gone.length} not made now; now ${d.pages.length} page(s), ${d.held_by_overview} passage(s) held by the overview`,
        );
        for (const s of gone)
          console.log(`  - ${s.name} (${s.tokens} tokens): ${s.why}${s.reason ? ` — ${s.reason}` : ''}`);
      }
      const all = documents.flatMap((d) => d.sections);
      console.log(
        `\n${documents.length} document(s): ${all.length} section page(s), ${all.filter((s) => !s.kept).length} not made under the rule now; ${documents.reduce((n, d) => n + d.pages.length, 0)} page(s) now${args.includes('--propose') ? `; ${proposed} fold proposal(s) recorded` : ''}`,
      );
      const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : undefined;
      if (out) await (await import('node:fs/promises')).writeFile(out, JSON.stringify(documents, null, 2));
      break;
    }
    case 'profile': {
      // What each source is (ingest/profile.ts) and how it stands to others (ingest/relations.ts), for sources taken in
      // before profiles, or read under an older prompt. Given document ids, done here and now, one after another;
      // `profile --all` queues every source whose current edition has no profile of the current prompt, for the worker.
      const { PROFILE_PROMPT } = await import('./ingest/profile.ts');
      if (args.includes('--all')) {
        const { enqueue } = await import('./tasks/queue.ts');
        const { BAND } = await import('./tasks/schedule.ts');
        const due = await sql<{ id: string; collection_id: string }[]>`
          select d.id, d.collection_id from documents d left join document_profiles p on p.version_id = d.current_version_id
          where d.current_version_id is not null and (p.version_id is null or p.prompt_version <> ${PROFILE_PROMPT}) order by d.created_at`;
        for (const d of due)
          await enqueue('profile', d.id, { documentId: d.id }, { priority: BAND.upkeep, scope: d.collection_id });
        console.log(`queued ${due.length} source(s) to be profiled and related; run the worker`);
        break;
      }
      const { profileTask } = await import('./ingest/profile-task.ts');
      for (const id of args.filter((a) => a.startsWith('doc_'))) {
        const r = await profileTask({ documentId: id });
        console.log(id, JSON.stringify(r));
      }
      break;
    }
    case 'twins': {
      // Concepts that stand twice under two names: listed, and joined with --merge.
      // --pages: pages across sources made twice on the same question (compile/duplicates.ts) instead.
      const { findTwins, mergePages } = await import('./compile/resolve.ts');
      const merge = args.includes('--merge');
      if (args.includes('--pages')) {
        const { findSamePages, keeps } = await import('./compile/duplicates.ts');
        const pairs = await findSamePages();
        const gone = new Set<string>();
        let joined = 0;
        for (const t of pairs) {
          const [into, from] = keeps(t.a, t.b);
          // One that went into another page in this run is compared again, as what it is then, by the next run.
          const done =
            merge &&
            t.same &&
            !gone.has(into.id) &&
            !gone.has(from.id) &&
            (await mergePages(from.id, into.id, 'synthesis'));
          if (done) {
            gone.add(from.id);
            joined++;
          }
          console.log(
            `${t.same ? (done ? 'joined   ' : 'same     ') : 'different'}  ${from.name} (${from.id}${from.published ? ', published' : ''})  →  ${into.name} (${into.id}${into.published ? ', published' : ''})  — ${t.shared} documents in common`,
          );
        }
        const same = pairs.filter((t) => t.same).length;
        console.log(
          `${pairs.length} pair(s) compared, ${same} the same page${same ? (merge ? `: ${joined} joined; run the worker, and run again for those left` : '; run again with --merge to join them') : ''}`,
        );
        break;
      }
      const twins = await findTwins(merge);
      for (const t of twins)
        console.log(
          `${t.same ? 'same     ' : 'different'}  ${t.a.name} (${t.a.id}, ${t.a.documents} documents)  ~  ${t.b.name} (${t.b.id}, ${t.b.documents} documents)  — ${t.shared} passages in common`,
        );
      const same = twins.filter((t) => t.same).length;
      console.log(
        `${twins.length} pair(s) compared, ${same} the same thing${same ? (merge ? ': joined; run the worker' : '; run again with --merge to join them') : ''}`,
      );
      break;
    }
    case 'discover': {
      // One bounded round of finding pages across sources (compile/discover-cli.ts): --dry to only look.
      const { discoverCommand } = await import('./compile/discover-cli.ts');
      process.exitCode = await discoverCommand(args);
      break;
    }
    case 'status': {
      const docs = await sql`
        select d.title, d.doc_type, d.rule_no,
               (select count(*)::int from document_versions v where v.document_id = d.id and v.status = 'linked') as versions,
               (select count(*)::int from version_segments vs where vs.version_id = d.current_version_id) as segments
        from documents d order by d.title`;
      console.table(docs);
      break;
    }
    case 'eval': {
      // Measure search quality: queries through the real search as one viewer, compared with a saved run.
      // eval [--as login|guest] [--queries file] [--auto n] [--keyword-only] [--out file] [--baseline file] [--tolerance x] [--misses n]
      // eval suite [--expect file] [--run file] [--out dir] [--areas a,b]: the evaluation suite over the demo corpus (eval/suite).
      if (args[0] === 'suite') {
        const { suiteCommand } = await import('./eval/suite/index.ts');
        process.exitCode = await suiteCommand(args.slice(1));
        break;
      }
      // eval understanding [--keep] [--out file]: two made-up documents read whole, in a database of their own (eval/understanding-run.ts).
      if (args[0] === 'understanding') {
        const { understandingCommand } = await import('./eval/understanding-run.ts');
        process.exitCode = await understandingCommand(args.slice(1));
        break;
      }
      // eval rag <questions|run> [...]: KiWi against plain RAG on this wiki's documents (eval/rag/run.ts, docs/COMPARISON.md).
      if (args[0] === 'rag') {
        const { ragCommand } = await import('./eval/rag/run.ts');
        process.exitCode = await ragCommand(args.slice(1));
        break;
      }
      const { evalCommand } = await import('./eval/run.ts');
      process.exitCode = await evalCommand(args);
      break;
    }
    case 'demo': {
      // demo <run|summary>: the demo pipeline over examples/demo, in the demo's own database (pnpm demo sets it).
      const { demoCommand } = await import('./demo/run.ts');
      process.exitCode = await demoCommand(args);
      break;
    }
    case 'sample': {
      // sample load <dir> [--yes]: the prepared demo wiki into an empty installation, readable without a model (pnpm demo:sample).
      const { sampleCommand } = await import('./demo/sample.ts');
      process.exitCode = await sampleCommand(args);
      break;
    }
    case 'coverage': {
      // How much of what the sources say the published pages carry, found without a model, and the documents whose
      // overview holds more than one page carries; with --replan those are planned again (eval/coverage.ts).
      //   coverage [--out file] [--documents file] [--replan [--all | doc_…]]
      const { coverageCommand } = await import('./eval/coverage.ts');
      process.exitCode = await coverageCommand(args);
      break;
    }
    case 'audit': {
      // What is wrong with the published pages, found without a model: audit [--examples n] [--out file] [--pages file] [--baseline file]
      const { auditCommand } = await import('./eval/audit.ts');
      process.exitCode = await auditCommand(args);
      break;
    }
    case 'check': {
      // Whether the database, search and every configured model and service answer: check [--json]
      const { checkCommand } = await import('./check.ts');
      process.exitCode = await checkCommand(args);
      break;
    }
    case 'web': {
      // Web sources: web <list|add|run [--dry-run]|retry|check> (web/cli.ts). Runs are the worker's; nothing is fetched here but a dry run's robots.txt.
      const { webCommand } = await import('./web/cli.ts');
      process.exitCode = await webCommand(args);
      break;
    }
    case 'remove': {
      // Take sources away for good, as the trash does when it empties: remove <doc_…>… [--yes]. Their pages, the
      // revisions of other pages that were shown them, what the community said resting on them, and their files go.
      const ids = args.filter((a) => a.startsWith('doc_'));
      if (!args.includes('--yes'))
        throw new Error(`remove deletes ${ids.length} source(s) for good; pass --yes to confirm`);
      const { removeDocument } = await import('./ingest/remove.ts');
      let gone = 0;
      for (const id of ids) {
        const r = await removeDocument(id, 'cli');
        if (r) gone++;
        console.log(`${r ? 'removed' : 'not found'} ${id}`);
      }
      console.log(`${gone} of ${ids.length} source(s) removed`);
      break;
    }
    case 'pages': {
      // Pages for the passages of laid-out files (HWP, HWPX) read before their reading noted them: found by their
      // words in the pages as the reader lays each file out (ingest/passage-pages.ts). No text changes; no model.
      const { placePassages } = await import('./ingest/passage-pages.ts');
      const { sql: db } = await import('./db.ts');
      const versions = await db<{ id: string; title: string }[]>`
        select distinct v.id, d.title from document_versions v join documents d on d.id = v.document_id
        join version_segments vs on vs.version_id = v.id
        where v.format in ('hwp', 'hwpx') and vs.page_start is null order by d.title`;
      let placed = 0;
      let unplaced = 0;
      for (const v of versions) {
        const r = await placePassages(v.id);
        placed += r.placed;
        unplaced += r.unplaced;
        console.log(`${v.title}: ${r.placed} placed${r.unplaced ? `, ${r.unplaced} not found` : ''}`);
      }
      console.log(`${versions.length} file version(s): ${placed} passage(s) placed, ${unplaced} not found`);
      break;
    }
    case 'reconsider': {
      // Editions read against what is known, now: reconsider <document or version id>... [--again]. What came in before
      // the knowledge loop began is read only when asked (knowledge/upkeep.ts): reading a collection at once is a choice.
      const { queueReconsider } = await import('./knowledge/upkeep.ts');
      const { sql: db } = await import('./db.ts');
      const again = args.includes('--again');
      for (const id of args.filter((a) => !a.startsWith('--'))) {
        const [v] = await db<{ id: string; title: string }[]>`
          select v.id, d.title from document_versions v join documents d on d.id = v.document_id
          where v.id = ${id} or (d.id = ${id} and v.id = d.current_version_id)`;
        if (!v) {
          console.log(`not found ${id}`);
          continue;
        }
        await queueReconsider(v.id, { again, delayMs: 0 });
        console.log(`queued ${v.title} (${v.id})`);
      }
      break;
    }
    case 'claims': {
      // A piece of content read for its claims, now: claims <page|post|answer> <id>.
      const { readClaims } = await import('./knowledge/claims.ts');
      const [type, id] = args;
      if (!type || !id || !['page', 'post', 'answer'].includes(type)) {
        console.log('usage: claims <page|post|answer> <id>');
        process.exitCode = 1;
        break;
      }
      console.log(JSON.stringify(await readClaims(type as 'page' | 'post' | 'answer', id)));
      break;
    }
    case 'figures': {
      // Pictures read with older instructions, read again in place: figures [--dry] [--again]. One now read as decoration is
      // no longer offered (ingest/reread-figures.ts). Files are not parsed again; passages keep their words.
      const { rereadFigures } = await import('./ingest/reread-figures.ts');
      const dry = args.includes('--dry');
      const r = await rereadFigures({ dry, again: args.includes('--again'), say: (line) => console.log(line) });
      console.log(
        dry
          ? `${r.due} picture(s) read with older instructions`
          : `${r.read} of ${r.due} picture(s) read again: ${r.decoration} decoration (no longer offered, ${r.documents} document(s) indexed again)${r.failed ? `, ${r.failed} not read` : ''}`,
      );
      break;
    }
    case 'export': {
      // What one person may read, as a ZIP: export --as <login> [--collection <id>]... [--originals] [--out file]
      const { exportCommand } = await import('./api/export.ts');
      process.exitCode = await exportCommand(args);
      break;
    }
    default:
      console.log(
        'usage: cli <migrate|reset --yes|seed|ingest [--collection name [--readers all|members|login,…]] <files…>|user add <login>|work [--only kinds]|reindex [--drop]|reparse <--all|--retry [status…] [--collection id]|ver_…>|successors|quality backfill [--collection id] [--dry-run] [--limit n] [--again] [ver_…]|rewrite <art_…|top_…>|understand <--all|doc_…>|sections [--propose] [--out file] <--all|doc_…>|edition-names [doc_…]|twins [--merge]|discover [--dry|--write] [--candidates n] [--seed s] [--starts a,b]|status|eval [--as login|guest] [--baseline file] [--out file]|eval suite [--out dir]|eval rag <questions|import <table.csv>|run> [--as login|guest] [--n n] [--seed s] [--arms a,b] [--budget n] [--out path]|demo <run|summary>|sample load <dir> [--yes]|audit [--out file] [--baseline file]|check [--json]|export --as login [--collection id]… [--originals] [--out file]|remove <doc_…>… --yes|web <list|add|run [--dry-run]|retry|check>>',
      );
  }
}

try {
  await main();
} finally {
  await sql.end();
}
