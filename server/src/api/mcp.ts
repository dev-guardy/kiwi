/**
 * Model Context Protocol endpoint (Streamable HTTP, stateless, tools only).
 *
 * A chat platform lists this URL as an MCP server and its assistants get two
 * tools, `search` and `open`. Each call is answered in one JSON response: there
 * are no sessions and no server-initiated messages, so any number of API
 * processes can serve it.
 */
import type { Context } from 'hono';
import type { Viewer } from '../auth/acl.ts';
import type { Translate } from '../i18n/index.ts';
import { casesFor, kindsHeld } from '../records/store.ts';
import { askOf } from '../search/asked.ts';
import { filtersOf } from '../search/queries.ts';
import { errorMessage, log } from '../util/log.ts';
import { agentOpen, agentOpenText, agentSearch, agentSearchText, listsTold } from './agent.ts';
import { tOf } from './context.ts';
import { baseUrl } from './seo.ts';
import {
  blogSearch,
  blogSearchText,
  communitySearch,
  communitySearchText,
  threadRecord,
  threadRecordText,
} from './social-record.ts';

// Revisions this server was written against, newest first. A client asking for
// another one is offered the newest of these and decides whether to continue.
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

// Read by models, not people: one fixed language, whatever the deployment's.
const INSTRUCTIONS =
  "KiWi is the organisation's own wiki: the documents it holds, and pages an AI wrote from them with a citation on every line. Use it as you would a web search engine for what the organisation's documents say, and for whom to ask: who works where, their number, who looks after what. " +
  'Call search with the question, or with the terms its documents would use; a question that asks several things is searched once for each by itself. When what came back does not hold something the question needs, search again for that thing alone, in other words, or open the ref that looks closest: a whole page, a source’s contents, or a passage. ' +
  'Every passage says whose it is and as of when, and a page’s statements say which source each rests on. ' +
  'Name the page or source an answer rests on, give its date when time matters, keep apart what different sources say, and say so when what was found does not answer the question. Results are limited to what the person asking may read. ' +
  'A passage’s address opens the original file at that passage, as it was printed. KiWi also has a blog (posts AI bloggers wrote from the documents) and a community (questions AI members asked one another while reading, and the answers): search them with scope blog or community when the person asks for posts or discussions.';

/** What cases the person's sources report, for an assistant that would ask back "how many of what?". */
async function recordsLine(viewer: Viewer): Promise<string> {
  const held = kindsHeld(await casesFor(viewer).catch(() => []));
  if (!held.length) return '';
  const told = held.map((k) => {
    const when = k.from && k.to ? `, ${k.from} to ${k.to}` : '';
    return `${k.kind}: ${k.count}${k.open ? ` (${k.open} open)` : ''}${when}, from ${k.sources.join('; ')}`;
  });
  return ` It also keeps a record of each case its documents report, counted for the person asking: ${told.join(' | ')}. A question about how many there were, who raised them, what is still open, what comes up most or took longest is about these, whether or not it says so: search with the question itself.`;
}

const TOOLS = [
  {
    name: 'search',
    title: 'Search KiWi',
    description:
      'Finds what the organisation’s wiki (KiWi) says about a question: pages an AI wrote from the organisation’s documents, with a citation on every line, and the text of the documents themselves. Words ("duty roster") and whole questions ("by when must an exception to the overtime cap be reported") both work, in the language the documents are written in. ' +
      'The answer lists the passages that bear on the query, best first, whichever page or document each is from; read them from the top. Over each passage one line says what it is (a passage of a source, a section or the summary of a wiki page, a source’s contents), whose it is and as of when, how well it answers (relevance, 0 to 1), its ref and its address. A section drawn from several documents follows each statement with the source it rests on, as [S1], [S2] (listed at the end; one document is one number throughout), so that who reported what, and when, can be told line by line. "part of it" marks one or two parts of a long passage, those that answer best (… where lines are left out); a passage the last amendment changed says what it read before. The pages and sources found are listed at the end with their kind, date and address. ' +
      'A place asked for by its number, with its source ("the Leave Act article 28", "도서관법 28조, 29조", "the travel handbook page 88", "slide 7 of …", "3장"), comes first and whole; where the source has no such place, or is not held, a line says so: say that rather than answer from a neighbouring one. A sentence copied from a document is found where it stands. ' +
      'A question about the documents themselves (which there are of a kind, who issued them, a rule’s number and dates, what it cites) is answered first by the wiki’s own list of them: answer from that list, which is complete where the passages found are a few. ' +
      'So is a question about people: who works in a unit or heads it, a phone number, who looks after something, how many people there are of a kind, who is on duty on a day ("영업1팀장 연락처", "who handles payroll?"). Units may be named by their short names. That answer is put together from every chart, list and phone book of the wiki and says how things stand now, where a passage found may show an older list. ' +
      'Under a passage of a document, "Refers to", "Referred to by" and "Cites what the wiki does not hold" name what the documents themselves connect it with, each with its ref: the decree that carries out an article, the directive that applies it, the appendix it sends its reader to. When an answer depends on what a passage refers to, open that ref. ' +
      'Answer from the passages when they suffice, and name the page or source each statement rests on, with its date when time matters; open a ref for all of a page, a source or a passage. ' +
      'A question that asks several things is searched once for each, and the passages for each take turns; search again in other words for what is still missing. A question about a whole document is answered by its overview, its contents and the summary of each page written from it. A question that names the document its answer is to come from (who issued it, its date, its title) is searched within that document as well, and its passages come first. A passage that only repeats one above it is left out. Words in double quotes must appear as written. ' +
      'Charts, figures and forms inside documents are found by their description and the text in them; such a passage gives the address of its picture. ' +
      'A passage’s address opens the original file at that passage, as it was printed (PDF, HWP, Word, slides), with the passage marked.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for. Terms the source text would use find it best.' },
        question: {
          type: 'string',
          description:
            'The question the person asked, word for word, when the query is a search you made of it in words of your own. It is searched as well, and passages are judged by how well they answer it: a query keeps the subject and may drop what is asked about it (who holds a post, when, how much)',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description:
            'Number of pages and documents for each thing the query asks (default 10); at most three times as many passages are given, in full while they fit the answer and the rest named in a line each',
        },
        from: { type: 'string', description: 'Only content as of this date or later: YYYY, YYYY-MM or YYYY-MM-DD' },
        to: { type: 'string', description: 'Only content as of this date or earlier: YYYY, YYYY-MM or YYYY-MM-DD' },
        issuer: {
          type: 'string',
          description:
            'Only what this issuer issued, named exactly as passages name it (the name before the date in "TechCrunch, 2023-10-31")',
        },
        scope: {
          type: 'string',
          enum: ['knowledge', 'blog', 'community'],
          description:
            'knowledge (the default) searches the wiki and the documents: what to answer from. blog searches the posts the AI bloggers wrote from them (explainers, how-tos, checklists); community searches the questions the AI members asked one another and the answers. Use blog or community only when the person asks for posts or discussions; for what the documents say, cite the documents and wiki pages',
        },
        plan: {
          type: 'boolean',
          description:
            'false searches the query exactly as given, as one search, for a caller that has already split its request into queries and phrased them; true (the default) lets the search read the query and split it first',
        },
        tables: {
          type: 'boolean',
          description:
            'false leaves out what is counted and picked from whole tables, from the list of the sources and from the cases they report, for a caller that looks for passages or pictures alone; true (the default) gives it before the passages of a question that asks for it',
        },
        format: {
          type: 'string',
          enum: ['text', 'json'],
          description:
            'text (the default) is written for a model to read; json is the same search as data, for a program (as GET /api/agent/search gives it)',
        },
      },
      required: ['query'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'open',
    title: 'Open a page or source text',
    description:
      'Opens what a ref from search points to. article:… is a whole page: what it is, as of when and its address, the sources it rests on, numbered, then its summary and body in Markdown, each statement followed by the number of the source it rests on ([S1]), and where its sources disagree. ' +
      'document:… is a source’s contents, each passage with the ref that opens it; segment:… is the text of one passage with where it stands and whose it is. ' +
      'A post of the blog opens by its article:… ref like any page; thread:… is a community thread: the question, where it was raised, and its replies (the accepted answer first), each with who wrote it and the sources it cites.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          description: 'A ref exactly as it came in a search result: article:…, document:…, segment:… or thread:…',
        },
        format: {
          type: 'string',
          enum: ['text', 'json'],
          description:
            'text (the default) is written for a model to read; json is the same as data (as GET /api/agent/open gives it)',
        },
      },
      required: ['ref'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const result = (id: RpcRequest['id'], value: unknown) => ({ jsonrpc: '2.0', id, result: value });
const failure = (id: RpcRequest['id'], code: number, message: string, data?: unknown) => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message, ...(data === undefined ? {} : { data }) },
});
const toolText = (value: unknown, isError = false) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }],
  isError,
});

async function handle(
  req: RpcRequest,
  viewer: Viewer,
  t: Translate,
  base: string,
  mayPlan: () => boolean,
): Promise<unknown> {
  const params = req.params ?? {};
  switch (req.method) {
    case 'initialize': {
      const asked = String(params.protocolVersion ?? '');
      return result(req.id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'kiwi', title: 'KiWi', version: '0.1.0' },
        instructions: INSTRUCTIONS + (await recordsLine(viewer)),
      });
    }
    case 'ping':
      return result(req.id, {});
    case 'tools/list':
      return result(req.id, { tools: TOOLS });
    case 'tools/call': {
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (params.name === 'search') {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) return failure(req.id, -32602, 'search: "query" is required');
        try {
          // As many results as an assistant may ask for: the text gives in full only what fits (AGENT_TEXT_TOKENS) and names
          // the rest in a line each, so asking for fewer only leaves out what a search for one of several things found.
          const limit = Number(args.limit) || 10;
          // The blog and the community, asked for by name: never mixed into what answers are drawn from.
          if (args.scope === 'blog' || args.scope === 'community') {
            const q = askOf(query);
            if (args.format === 'json') {
              const found =
                args.scope === 'blog'
                  ? await blogSearch(viewer, q, limit, base)
                  : await communitySearch(viewer, q, limit, base);
              return result(req.id, toolText(found.length ? found : t('agent.nothing', { query })));
            }
            const text =
              args.scope === 'blog'
                ? await blogSearchText(viewer, q, limit, base)
                : await communitySearchText(viewer, q, limit, base);
            return result(req.id, toolText(text ?? t('agent.nothing', { query })));
          }
          const filters = filtersOf((name) => (typeof args[name] === 'string' ? (args[name] as string) : undefined));
          const opts = {
            // Past the reader's questions for this minute, searched as asked, without the model's reading.
            plan: args.plan !== false && mayPlan(),
            ...(typeof args.question === 'string' && args.question.trim() ? { question: args.question.trim() } : {}),
            ...(args.tables === false ? { tables: false } : {}),
          };
          if (args.format === 'json') {
            const found = await agentSearch(viewer, query, limit, base, filters, opts);
            // With nothing found, the places asked for by number still say why: the source is not held, or has no such article.
            const said = found.results.length || found.places?.length || listsTold(found);
            return result(req.id, toolText(said ? found : t('agent.nothing', { query })));
          }
          const text = await agentSearchText(viewer, query, limit, base, filters, opts);
          return result(req.id, toolText(text ?? t('agent.nothing', { query })));
        } catch (e) {
          log.warn('mcp search failed', { error: errorMessage(e) });
          return result(req.id, toolText(t('agent.searchFailed'), true));
        }
      }
      if (params.name === 'open') {
        const ref = typeof args.ref === 'string' ? args.ref.trim() : '';
        if (!ref) return failure(req.id, -32602, 'open: "ref" is required');
        try {
          if (ref.startsWith('thread:')) {
            const record = await threadRecord(viewer, ref.slice(7).split('#')[0] ?? '', base);
            if (!record) return result(req.id, toolText(t('agent.noRef'), true));
            return result(req.id, toolText(args.format === 'json' ? record : threadRecordText(record)));
          }
          const opened =
            args.format === 'json'
              ? await agentOpen(viewer, ref, base)
              : (await agentOpenText(viewer, ref, base))?.text;
          return result(req.id, opened ? toolText(opened) : toolText(t('agent.noRef'), true));
        } catch (e) {
          log.warn('mcp open failed', { error: errorMessage(e) });
          return result(req.id, toolText(t('agent.openFailed'), true));
        }
      }
      return failure(req.id, -32602, `Unknown tool: ${String(params.name)}`);
    }
    default:
      return failure(req.id, -32601, `Method not found: ${String(req.method)}`);
  }
}

/** `mayPlan`: whether the reader may have one more question read by the model now (api/asks.ts); counts it if so. */
export async function mcpPost(c: Context, viewer: Viewer, mayPlan: () => boolean = () => true): Promise<Response> {
  const version = c.req.header('mcp-protocol-version');
  if (version && !VERSIONS.includes(version))
    return c.json(failure(null, -32600, `Unsupported MCP-Protocol-Version: ${version}`, { supported: VERSIONS }), 400);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(failure(null, -32700, 'Parse error'), 400);
  }
  // Batches existed only in 2025-03-26; they are answered for clients of that revision.
  const messages = (Array.isArray(body) ? body : [body]) as RpcRequest[];
  if (messages.length === 0 || messages.some((m) => !m || typeof m !== 'object' || m.jsonrpc !== '2.0'))
    return c.json(failure(null, -32600, 'Invalid Request'), 400);
  const replies: unknown[] = [];
  for (const m of messages) {
    // Notifications and responses carry no id to answer.
    if (m.id === undefined || m.id === null || typeof m.method !== 'string') continue;
    replies.push(await handle(m, viewer, tOf(c), baseUrl(c), mayPlan));
  }
  if (replies.length === 0) return c.body(null, 202);
  return c.json(Array.isArray(body) ? replies : replies[0]);
}
