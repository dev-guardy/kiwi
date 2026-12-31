/**
 * Stand-ins for the two services the pipeline talks to over HTTP, living in the test
 * process: an OpenAI-compatible model server whose replies are computed from the
 * request, and a search engine that accepts everything and finds nothing.
 *
 * The model server plays every role the compiler asks for. The request does not say
 * which role it is (the purpose is only written to the call log), so the role is read
 * from the instructions, the way a model would: from the system prompt, or, for the calls
 * that share one system prompt and open with the sources (compile/prompts.ts, sourcesFirst),
 * from the task that follows the sources. Each reply is a pure function of the request:
 * the same pipeline run gives the same pages.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Role =
  | 'ingest.profile'
  | 'ingest.relate'
  | 'ingest.people'
  | 'ingest.records'
  | 'ingest.title'
  | 'knowledge.extract'
  | 'drive.file'
  | 'drive.arrange'
  | 'drive.weed'
  | 'compile.memo'
  | 'compile.mention'
  | 'compile.outline'
  | 'compile.attach'
  | 'compile.resolve'
  | 'compile.write.section'
  | 'compile.write.concept'
  | 'compile.write.doc'
  | 'compile.write.changes'
  | 'compile.patch'
  | 'compile.verify'
  | 'compile.amend'
  | 'compile.lead'
  | 'compile.editorial'
  | 'review.check'
  | 'patrol.conflicts'
  | 'patrol.weigh'
  | 'compile.differs'
  | 'compile.related'
  | 'search.plan'
  | 'search.table';

/** A sentence the writer makes up, with no source given: the pipeline must not publish it. */
export const UNCITED_SENTENCE = '이 문장은 원문 어디에도 근거가 없이 집필자가 지어낸 문장이다.';
/** A figure that is in no source, pinned on a real one: the pipeline must not publish it either. */
export const INVENTED_FIGURE = '987654원';

function roleOf(system: string): Role {
  // A question read for the searches it takes, before an assistant's search (search/plan.ts).
  if (system.includes('{"searches":')) return 'search.plan';
  // A question about the sources themselves, as a query over the wiki's list of them (tables/catalogue.ts).
  if (system.includes('뽑는 SQL을 쓴다')) return 'search.table';
  // Another agent's review of a change before it is published (review/task.ts).
  if (system.includes('"removal_unjustified"')) return 'review.check';
  // Disagreements between documents a page draws on (compile/conflicts.ts).
  if (system.includes('서로 다른 문서가 같은 물음에 다르게 답할 만한 곳')) return 'patrol.conflicts';
  // One such place by itself; one part of a section on differences; one source listed as related
  // (compile/conflicts.ts, compile/write/differences.ts, compile/write/related.ts).
  if (system.includes('두 자료에서 뽑은 구절이 같은 것을 다르게 말하는지')) return 'patrol.weigh';
  if (system.includes('자료들이 서로 다르게 말하는 것을 독자에게 알리는 자리이다')) return 'compile.differs';
  if (system.includes('"관련 원문"으로 [원문]을 걸어 두어도 되는지')) return 'compile.related';
  // The editors deciding about candidates across documents (compile/editorial.ts).
  if (system.includes('{"editorial":')) return 'compile.editorial';
  if (system.includes('"stated_relations"')) return 'ingest.profile';
  if (system.includes('{"pairs":')) return 'ingest.relate';
  // Who does what where, for the phone book and the calendar, in prose and in a table (people/read.ts, people/columns.ts).
  if (system.includes('{"as_of":') && system.includes('"people":')) return 'ingest.people';
  if (system.includes('{"rows":"people","columns":')) return 'ingest.people';
  // Things that happened, reported case by case (records/read.ts).
  if (system.includes('"건별 기록"') || system.includes("'건별 기록'") || system.includes('"cases": false'))
    return 'ingest.records';
  // What the words taken for a title are (ingest/run-on-title.ts).
  if (system.includes('어떤 말이 문서에서 무엇인지 말한다')) return 'ingest.title';
  // What a page states, kept to know which of it a new source bears on (knowledge/claims.ts).
  if (system.includes('{"claims":[')) return 'knowledge.extract';
  // Keeping the sources in folders (drive/librarian.ts, drive/weed.ts).
  if (system.includes('{"files":[')) return 'drive.file';
  if (system.includes('"axes"')) return 'drive.arrange';
  if (system.includes('{"sources":[{"source":')) return 'drive.weed';
  if (system.includes('"depends"')) return 'compile.memo';
  if (system.includes('{"judgements":')) return 'compile.mention';
  if (system.includes('"assign"')) return 'compile.attach';
  if (system.includes('"sections"')) return 'compile.outline';
  if (system.includes('"decisions"')) return 'compile.resolve';
  if (system.includes('"edits"')) return 'compile.amend';
  // The verifier answers line by line with a verdict each (compile/claims.ts, VerifyReply).
  if (system.includes('{"lines":') && system.includes('"verdict"')) return 'compile.verify';
  if (system.includes('<add section=')) return 'compile.patch';
  if (system.includes('첫머리(요약)를 다시 쓴다')) return 'compile.lead';
  if (system.includes('<article>')) {
    if (system.includes('종합 글을 쓴다')) return 'compile.write.concept';
    if (system.includes('개요 글을 쓴다')) return 'compile.write.doc';
    if (system.includes('달라진 내용을 정리하는 글')) return 'compile.write.changes';
    return 'compile.write.section';
  }
  throw new Error(`the stub model does not know this role: ${system.slice(0, 80)}`);
}

/** Numbered pieces as the planner is shown them: "[3] 제3조(…) (약 40토큰)" followed by the text. */
function plannerPieces(user: string, after: string): Array<{ n: number; text: string }> {
  const body = user.slice(user.indexOf(after) + after.length);
  const out: Array<{ n: number; text: string }> = [];
  for (const line of body.split('\n')) {
    const head = /^\[(\d+)\] .* \(약 \d+토큰\)$/.exec(line);
    if (head) out.push({ n: Number(head[1]), text: '' });
    else if (out.length && !line.startsWith('### ')) out[out.length - 1]!.text += `${line}\n`;
  }
  return out;
}

/** The chapters the planner is shown ("### 제2장 출입 허가" before its pieces), each with the numbers of its pieces; pieces before the first go with it. */
function plannerChapters(user: string, after: string): Array<{ title: string; pieces: number[] }> {
  const body = user.slice(user.indexOf(after) + after.length);
  const out: Array<{ title: string; pieces: number[] }> = [];
  const before: number[] = [];
  for (const line of body.split('\n')) {
    const chapter = /^### (.*)$/.exec(line);
    if (chapter) out.push({ title: chapter[1]!.split(' > ').pop()!.trim(), pieces: out.length ? [] : before });
    const head = /^\[(\d+)\] .* \(약 \d+토큰\)/.exec(line);
    if (head) (out.length ? out[out.length - 1]!.pieces : before).push(Number(head[1]));
  }
  return out.filter((c) => c.pieces.length);
}

/** Sources as the writer is shown them: "[S2] 제2조(…) — 제1장" followed by the text, under "## 자료:" lines. */
function writerSources(user: string): Array<{ n: number; lines: string[] }> {
  const start = user.indexOf('[원문]\n');
  if (start === -1) return [];
  const rest = user.slice(start + 5);
  const end = /\n\n\[(?:작업|그림 안내|링크 가능한 글|편집자 지시|이전 판)\]/.exec(rest);
  const out: Array<{ n: number; lines: string[] }> = [];
  for (const line of (end ? rest.slice(0, end.index) : rest).split('\n')) {
    const head = /^\[S(\d+)\]/.exec(line);
    if (head) out.push({ n: Number(head[1]), lines: [] });
    else if (line.startsWith('## 자료:')) continue;
    else if (out.length && line.trim()) out[out.length - 1]!.lines.push(line.trim());
  }
  return out;
}

export interface StubModelOptions {
  /** Names the planner proposes as concepts wherever a piece mentions them. */
  concepts: string[];
}

function reply(role: Role, user: string, o: StubModelOptions): string {
  switch (role) {
    case 'compile.editorial':
      // Every candidate held: the end-to-end run writes no page across documents of its own accord.
      return JSON.stringify({ editorial: [] });
    case 'ingest.profile': {
      // The reader of a document's cover: its first line is the title, the document a regulation in Korean.
      const cover = user.slice(user.indexOf('[표지]\n') + 5).split('\n')[0] ?? '';
      const line = /^\[(\d+|-)\](?: p\.\d+)?(?: ×[\d.]+)?(?: h\d)? (.+)$/.exec(cover);
      const at = Number(line?.[1]) || 1;
      return JSON.stringify({
        kinds: [{ label: 'regulation', c: 0.9, s: [at] }],
        ...(line ? { title: { v: line[2]!.trim(), c: 0.9, s: [at] } } : {}),
        languages: { v: ['ko'], c: 0.9, s: [at] },
      });
    }
    case 'search.plan':
      // Every question the run asks is one thing asked of some part of a document: searched as it stands.
      return JSON.stringify({ searches: [user.trim()], whole: false });
    case 'search.table':
      // And none of them is about the sources themselves.
      return JSON.stringify({ asks: '', of: '내용', sql: null });
    case 'ingest.relate': {
      // Two documents compared: none of the pairs the pipeline shows are related beyond what its rules settle.
      const pairs = [...user.matchAll(/^\[쌍 (\d+)\]$/gm)].map((m) => ({
        pair: Number(m[1]),
        relation: 'none',
        c: 0.9,
        reasons: '',
        evidence: [],
      }));
      return JSON.stringify({ pairs });
    }
    // The runs look nobody up, count no cases and leave the sources where they are put: nothing is found to say of any.
    case 'ingest.people':
      return JSON.stringify({ as_of: null, people: [], units: [], roles: [], duties: [], rows: 'none', columns: [] });
    case 'ingest.records':
      return JSON.stringify({ cases: false, ranges: [] });
    case 'ingest.title':
      return JSON.stringify({ is: 'headline' });
    case 'knowledge.extract':
      return JSON.stringify({ claims: [] });
    case 'drive.file':
      return JSON.stringify({ files: [], strained: false, why: '' });
    case 'drive.arrange':
      return JSON.stringify({ keep: true, folders: [], files: [] });
    case 'drive.weed':
      return JSON.stringify({ sources: [] });
    case 'compile.memo': {
      // The reader of a whole document: the window is one part; a piece that says what a term
      // means ("X"란 …) defines it, and every other piece of the window that uses the term
      // depends on that piece; a piece that names an annex depends on the piece of that name.
      const pieces = plannerPieces(user, '[이번에 읽을 부분]\n');
      const outline = [...user.slice(0, user.indexOf('[이번에 읽을 부분]')).matchAll(/^\[(\d+)\] ([^—\n]*)/gm)].map(
        (m) => ({ n: Number(m[1]), label: m[2]!.trim() }),
      );
      const terms = pieces.flatMap((p) =>
        [...p.text.matchAll(/["“]([^"”]+)["”](?:이)?란/g)].map((m) => ({ term: m[1]!, segment: p.n })),
      );
      const depends = [
        ...pieces.flatMap((p) =>
          terms
            .filter((t) => t.segment !== p.n && p.text.includes(t.term))
            .map((t) => ({ segment: p.n, on: [t.segment], kind: 'definition', note: `${t.term}의 뜻` })),
        ),
        ...pieces.flatMap((p) =>
          [...p.text.matchAll(/별표 ?(\d+)/g)]
            .map((m) => outline.find((o) => o.n !== p.n && o.label.replace(/\s/g, '').startsWith(`별표${m[1]}`)))
            .filter((o): o is { n: number; label: string } => !!o)
            .map((o) => ({ segment: p.n, on: [o.n], kind: 'reference', note: o.label })),
        ),
      ];
      return JSON.stringify({
        about: pieces.length ? [{ text: '문서의 목적을 밝힌다.', segments: [pieces[0]!.n] }] : [],
        scope: [],
        terms,
        parts: pieces.length ? [{ segments: pieces.map((p) => p.n), role: '문서의 본문이다.' }] : [],
        findings: [],
        figures: [],
        dates: [],
        depends,
      });
    }
    case 'compile.outline': {
      // A document in chapters gets a page for each chapter. Otherwise every piece goes into one
      // of two pages: the first two pieces, and the rest.
      const pieces = plannerPieces(user, '[조각]\n');
      const chapters = plannerChapters(user, '[조각]\n');
      const head = pieces.slice(0, 2).map((p) => p.n);
      const tail = pieces.slice(2).map((p) => p.n);
      return JSON.stringify({
        sections:
          chapters.length > 1
            ? chapters.map((c) => ({ title: c.title, summary: `${c.title}을 다룬다.`, segments: c.pieces }))
            : [
                { title: '목적과 지정', summary: '목적과 담당자의 지정을 다룬다.', segments: head },
                ...(tail.length
                  ? [{ title: '운영 절차', summary: '주기, 보고, 보관 절차를 다룬다.', segments: tail }]
                  : []),
              ],
        concepts: o.concepts
          .map((name) => ({
            name,
            aliases: [],
            summary: `${name}에 관한 규정이다.`,
            segments: pieces.filter((p) => p.text.includes(name)).map((p) => p.n),
          }))
          .filter((c) => c.segments.length > 0),
        skip: [],
      });
    }
    case 'compile.attach': {
      // New pieces join the last existing page.
      const topics = user
        .slice(user.indexOf('[기존 글]\n') + 7, user.indexOf('[새 조각]'))
        .split('\n')
        .filter((l) => /^\d+\. /.test(l)).length;
      return JSON.stringify({
        assign: plannerPieces(user, '[새 조각]\n').map((p) => ({ segment: p.n, topic: topics })),
        concepts: [],
        skip: [],
      });
    }
    // The stub reviewer finds nothing to say: a review that passes.
    case 'review.check':
      return JSON.stringify({ items: [] });
    case 'compile.resolve':
      return JSON.stringify({ decisions: [] });
    // The stub finds no disagreement.
    case 'patrol.conflicts':
      return JSON.stringify({ conflicts: [] });
    case 'patrol.weigh':
    case 'compile.differs':
      return JSON.stringify({ is: 'differ' });
    case 'compile.related':
      return JSON.stringify({ tells: '', is: 'about' });
    case 'compile.mention':
      // Every passage that names a concept is about it: the scans attach what they find, as they did before the gate.
      return JSON.stringify({
        judgements: [...user.matchAll(/^\[(\d+)\] /gm)].map((m) => ({ n: Number(m[1]), about: true, why: '' })),
      });
    case 'compile.write.section':
    case 'compile.write.concept':
    case 'compile.write.doc':
    case 'compile.write.changes': {
      // One line of the page for each line of each source, citing it; plus two lines no source supports.
      const title = /^제목: (.*)$/m.exec(user)?.[1] ?? '제목';
      const sources = writerSources(user);
      const lines = sources.flatMap((s) => s.lines.map((l) => `- ${l} [S${s.n}]`));
      return [
        '<article>',
        `<title>${title}</title>`,
        '<aliases></aliases>',
        `<summary>${sources[0]?.lines[0] ?? title} [S${sources[0]?.n ?? 1}]</summary>`,
        `<questions>${title}의 내용은 무엇인가 | ${title} 기준</questions>`,
        '<categories>시험</categories>',
        '<body>',
        '## 내용',
        '',
        UNCITED_SENTENCE,
        '',
        `- 위반하면 과태료 ${INVENTED_FIGURE}을 낸다. [S${sources[0]?.n ?? 1}]`,
        ...lines,
        '</body>',
        '</article>',
      ].join('\n');
    }
    case 'compile.patch':
      return '<add section="내용">\n</add>';
    case 'compile.verify': {
      // A verifier that passes every line as a fact and quotes for each passage a line cites
      // the line's own words where the passage holds them, and else the passage's first line
      // (a lead in words of its own still rests on something the passage says). What it passes
      // that no passage says, a figure made up, is left for the checks in code to catch.
      const sources = new Map(writerSources(user).map((s) => [s.n, s.lines]));
      const page = user.slice(user.lastIndexOf('[글]\n') + 4);
      const lines = [...page.matchAll(/^L(\d+)(?: \([^)]*\))?: (.*)$/gm)].map((m) => {
        const text = m[2]!.replace(/\s*\((?:코드 대조|근거 번호 없음)[^)]*\)\s*$/, '');
        const cites = [...new Set([...text.matchAll(/\[S(\d+)\]/g)].map((c) => Number(c[1])))];
        const words = text
          .replace(/\s*\[S\d+\]/g, '')
          .replace(/^\s*(?:[-*+]|\d{1,2}[.)])\s+/, '')
          .trim();
        const quotes = cites.flatMap((s) => {
          const said = sources.get(s) ?? [];
          const quote = said.some((l) => l.includes(words)) ? words : said[0];
          return quote ? [{ s, quote: quote.slice(0, 150) }] : [];
        });
        return { line: Number(m[1]), verdict: 'ok', kind: 'fact', problem: null, quotes, why: '' };
      });
      return JSON.stringify({ lines });
    }
    case 'compile.lead': {
      // The writer above copies its lead from the first line of the page, so every page comes here once:
      // a lead in words of its own, resting on the first source the page cites.
      const title = /^제목: (.*)$/m.exec(user)?.[1] ?? '제목';
      return `${title}의 내용을 정리한 글이다. [S${/\[S(\d+)\]/.exec(user)?.[1] ?? 1}]`;
    }
    case 'compile.amend': {
      // The editor: a line citing a changed clause is replaced by the clause's new wording, a line whose clause
      // is gone is deleted, a new clause is added at the end. Every other line is left alone.
      const article = [
        ...user
          .slice(user.indexOf('[지금의 글]\n'), user.indexOf('[바뀐 원문]'))
          .matchAll(/^L(\d+)(?: \(요약\))?: (.*)$/gm),
      ].map((m) => ({ n: Number(m[1]), text: m[2]! }));
      const last = Math.max(0, ...article.map((l) => l.n));
      const wording = (t: string) =>
        t
          .replace(/^-\s+/, '')
          .replace(/\s*\[[SO]\d+\]/g, '')
          .trim();
      const edits: Array<Record<string, unknown>> = [];
      const changed = user.slice(user.indexOf('[바뀐 원문]\n') + 8);
      for (const block of changed.split(/\n\n(?=\(\d+\) (?:수정|삭제|신설|추가): )/)) {
        const kind = /^\(\d+\) (수정|삭제|신설|추가): /.exec(block)?.[1];
        const citing = [...(/^이 원문을 인용한 줄: (.*)$/m.exec(block)?.[1] ?? '').matchAll(/L(\d+)/g)]
          .map((m) => Number(m[1]))
          .filter((n) => n > 0);
        const between = (from: RegExp, to?: RegExp) => {
          const a = from.exec(block);
          if (!a) return [];
          const rest = block.slice(a.index + a[0].length);
          const b = to?.exec(rest);
          return (b ? rest.slice(0, b.index) : rest)
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
        };
        if (kind === '수정') {
          const s = /→ S(\d+)/.exec(block)![1];
          const was = between(/\[개정 전 O\d+\]\n/, /\n\[개정 후 S\d+\]/);
          const now = between(/\[개정 후 S\d+\]\n/, /\n\[개정으로 빠진 줄\]/);
          for (const n of citing) {
            const at = was.indexOf(wording(article.find((l) => l.n === n)!.text));
            if (at === -1 || now.includes(was[at]!)) edits.push({ action: 'keep', line: n });
            else if (was.length === now.length)
              edits.push({ action: 'replace', line: n, text: `- ${now[at]} [S${s}]` });
            else edits.push({ action: 'delete', line: n });
          }
          // Wording the clause gained that no line of the page says yet.
          const said = new Set(article.map((l) => wording(l.text)));
          if (was.length !== now.length)
            for (const l of now)
              if (!said.has(l) && !was.includes(l))
                edits.push({ action: 'insert', after: citing.at(-1) ?? last, text: `- ${l} [S${s}]` });
        } else if (kind === '삭제') {
          for (const n of citing) edits.push({ action: 'delete', line: n });
        } else if (kind) {
          const s = /: S(\d+)/.exec(block)![1];
          for (const l of between(/\[S\d+\]\n/)) edits.push({ action: 'insert', after: last, text: `- ${l} [S${s}]` });
        }
      }
      return JSON.stringify({ edits, summary: null });
    }
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  let raw = '';
  for await (const chunk of req) raw += (chunk as Buffer).toString();
  return raw;
}

const listen = (
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ server: Server; url: string }> =>
  new Promise((done) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () =>
      done({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
    );
  });

export interface StubModel {
  url: string;
  /** Every call answered, in order, by role. */
  calls: Role[];
  /** What the calls were asked, for looking at when a test fails. */
  requests: Array<{ role: Role; user: string; reply: string }>;
  close: () => Promise<void>;
}

export async function startStubModel(o: StubModelOptions): Promise<StubModel> {
  const calls: Role[] = [];
  const requests: StubModel['requests'] = [];
  const { server, url } = await listen((req, res) => {
    void (async () => {
      try {
        if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
          res
            .writeHead(404, { 'content-type': 'application/json' })
            .end(JSON.stringify({ error: { message: 'not found' } }));
          return;
        }
        const body = JSON.parse(await readBody(req)) as {
          messages: Array<{ role: string; content: unknown }>;
          max_tokens?: number;
        };
        // What several calls begin with, sent ahead of them for one token of reply (llm/ahead.ts): no role's work.
        if (body.max_tokens === 1) {
          res.writeHead(200, { 'content-type': 'application/json' }).end(
            JSON.stringify({
              choices: [{ message: { role: 'assistant', content: '.' }, finish_reason: 'length' }],
              usage: { prompt_tokens: 1, completion_tokens: 1 },
            }),
          );
          return;
        }
        const system = String(body.messages.find((m) => m.role === 'system')?.content ?? '');
        const user = String(body.messages.find((m) => m.role === 'user')?.content ?? '');
        // A shared system prompt names no role: the task after the sources does.
        const task = user.indexOf('\n\n[작업]\n');
        const role = roleOf(task === -1 ? system : user.slice(task));
        const content = reply(role, user, o);
        calls.push(role);
        requests.push({ role, user, reply: content });
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
            usage: { prompt_tokens: Math.ceil(user.length / 2), completion_tokens: Math.ceil(content.length / 2) },
          }),
        );
      } catch (e) {
        // 400: a mistake in the stub or in what it was sent is not something to retry.
        res
          .writeHead(400, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: { message: e instanceof Error ? e.message : String(e) } }));
      }
    })();
  });
  return { url, calls, requests, close: () => new Promise((done) => server.close(() => done())) };
}

/** A search engine that takes every write and answers every search with nothing. */
export async function startStubSearch(): Promise<{ url: string; writes: number; close: () => Promise<void> }> {
  const state = { url: '', writes: 0, close: async () => {} };
  const { server, url } = await listen((req, res) => {
    void (async () => {
      const raw = await readBody(req);
      const path = req.url ?? '';
      const send = (body: unknown) =>
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.method === 'HEAD') return void res.writeHead(200).end(); // every index is already there
      if (path.startsWith('/_bulk')) {
        state.writes++;
        return send({ errors: false, items: [] });
      }
      if (path.includes('/_delete_by_query')) return send({ deleted: 0 });
      if (path.startsWith('/_msearch'))
        return send({
          responses: raw
            .split('\n')
            .filter(Boolean)
            .filter((_, i) => i % 2 === 1)
            .map(() => ({ hits: { hits: [] } })),
        });
      if (path.includes('/_search')) return send({ hits: { hits: [] } });
      send({});
    })();
  });
  state.url = url;
  state.close = () => new Promise((done) => server.close(() => done()));
  return state;
}
