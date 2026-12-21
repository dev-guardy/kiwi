/**
 * The suite's report, three ways: a table on the terminal, a Markdown file for a pull request
 * or an issue, and one self-contained HTML file in which the lines for people to judge stand
 * next to the source passages they rest on.
 */
import type { CheckResult, Status } from './types.ts';

export interface RunInfo {
  at: string;
  database: string;
  model: string;
  vision: boolean;
  cost: {
    calls: number;
    tokens: number;
    usd: number;
    /** Calls the provider reported no cost for (cost_usd null): the total is then a lower bound. */
    unreported?: number;
    byPhase: Array<{ name: string; calls: number; tokens: number; usd: number; capped?: boolean }>;
    /** The evaluation's own judge (writing.claims_agree), not part of the demo's cost. */
    judge?: { calls: number; usd: number };
  };
  capped?: string;
  complete?: boolean;
}

const MARK: Record<Status, string> = { pass: 'PASS', fail: 'FAIL', not_implemented: 'N/I', skipped: 'SKIP' };
const MAX_EVIDENCE = 40;

export function counts(results: CheckResult[]): Record<Status, number> {
  const c: Record<Status, number> = { pass: 0, fail: 0, not_implemented: 0, skipped: 0 };
  for (const r of results) c[r.status]++;
  return c;
}

export function table(results: CheckResult[]): string {
  const rows = results.map((r) => [MARK[r.status], r.id, r.summary]);
  const w0 = 4;
  const w1 = Math.max(...rows.map((r) => r[1]!.length));
  const c = counts(results);
  return [
    ...rows.map((r) => `${r[0]!.padEnd(w0)}  ${r[1]!.padEnd(w1)}  ${r[2]}`),
    '',
    `${c.pass} pass, ${c.fail} fail, ${c.not_implemented} not implemented, ${c.skipped} skipped`,
  ].join('\n');
}

const usd = (n: number) => `US$${n.toFixed(4)}`;

export function markdown(results: CheckResult[], info: RunInfo): string {
  const c = counts(results);
  const out: string[] = [
    '# KiWi evaluation suite',
    '',
    `Run ${info.at} against \`${info.database}\` · writer model \`${info.model}\` · vision model ${info.vision ? 'configured' : 'not configured'}`,
    '',
    `**${c.pass} pass, ${c.fail} fail, ${c.not_implemented} not implemented, ${c.skipped} skipped.** Model cost of the demo run: ${usd(info.cost.usd)} (${info.cost.calls} calls, ${info.cost.tokens.toLocaleString('en')} tokens, as recorded in llm_calls${info.cost.unreported ? `; ${info.cost.unreported} calls reported no cost, so this is a lower bound` : ''}).${info.cost.judge?.calls ? ` The evaluation's judge cost ${usd(info.cost.judge.usd)} more (${info.cost.judge.calls} calls).` : ''}${info.capped ? ` The run stopped at its cost cap: ${info.capped}.` : ''}${info.complete === false ? ' The demo run did not finish; checks of the phases it did not reach are skipped.' : ''}`,
    '',
    '| Phase | Calls | Tokens | Cost |',
    '| --- | ---: | ---: | ---: |',
    ...info.cost.byPhase.map(
      (p) =>
        `| ${p.name}${p.capped ? ' (capped)' : ''} | ${p.calls} | ${p.tokens.toLocaleString('en')} | ${usd(p.usd)} |`,
    ),
    '',
    '| Result | Check | Summary |',
    '| --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${MARK[r.status]} | \`${r.id}\` ${r.meaning === 'model' ? '(model)' : ''} | ${r.summary.replace(/[\\|]/g, '\\$&')} |`,
    ),
    '',
    '"(model)": the check is about what the writer wrote; it means something only with a real model.',
    '',
  ];
  for (const r of results) {
    out.push(`## ${MARK[r.status]} ${r.title}`, '', `\`${r.id}\` · ${r.summary}`, '');
    for (const e of r.evidence.slice(0, MAX_EVIDENCE))
      out.push(`- ${e.ok === undefined ? '' : e.ok ? '[ok] ' : '[x] '}**${e.label}**: ${e.detail}`);
    if (r.evidence.length > MAX_EVIDENCE) out.push(`- … ${r.evidence.length - MAX_EVIDENCE} more (see report.json)`);
    if (r.judge?.length)
      out.push('', `${r.judge.length} line(s) for people to judge are shown with their sources in report.html.`);
    out.push('');
  }
  return out.join('\n');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function html(results: CheckResult[], info: RunInfo): string {
  const c = counts(results);
  const color: Record<Status, string> = {
    pass: '#1f7a4d',
    fail: '#b3261e',
    not_implemented: '#7a5a00',
    skipped: '#5f6368',
  };
  const badge = (s: Status) => `<span class="badge" style="background:${color[s]}">${MARK[s]}</span>`;
  const rows = results
    .map(
      (r) =>
        `<tr><td>${badge(r.status)}</td><td><a href="#${esc(r.id)}"><code>${esc(r.id)}</code></a>${r.meaning === 'model' ? ' <small>(model)</small>' : ''}</td><td>${esc(r.summary)}</td></tr>`,
    )
    .join('');
  const sections = results
    .map((r) => {
      const ev = r.evidence
        .map(
          (e) =>
            `<li class="${e.ok === undefined ? 'info' : e.ok ? 'ok' : 'bad'}"><b>${esc(e.label)}</b>: ${esc(e.detail)}</li>`,
        )
        .join('');
      const judge = (r.judge ?? [])
        .map(
          (j) =>
            `<div class="pair"><div><div class="cap">Written on “${esc(j.page)}”</div><p>${esc(j.line)}</p><div class="note">${esc(j.note)}</div></div><div><div class="cap">Source · ${esc(j.sourceLabel)}</div><pre>${esc(j.source)}</pre></div></div>`,
        )
        .join('');
      return `<section id="${esc(r.id)}"><h2>${badge(r.status)} ${esc(r.title)}</h2><p><code>${esc(r.id)}</code> · ${esc(r.summary)}</p>${ev ? `<ul>${ev}</ul>` : ''}${judge ? `<h3>For people to judge (${r.judge!.length})</h3>${judge}` : ''}</section>`;
    })
    .join('');
  const phases = info.cost.byPhase
    .map(
      (p) =>
        `<tr><td>${esc(p.name)}${p.capped ? ' (capped)' : ''}</td><td>${p.calls}</td><td>${p.tokens.toLocaleString('en')}</td><td>${usd(p.usd)}</td></tr>`,
    )
    .join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>KiWi evaluation suite</title>
<style>
body{font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;margin:2rem auto;max-width:1100px;padding:0 1rem;color:#1f1f1f}
table{border-collapse:collapse;margin:1rem 0}td,th{border-bottom:1px solid #e3e3e3;padding:.35rem .6rem;text-align:left;vertical-align:top}
.badge{color:#fff;border-radius:4px;padding:1px 6px;font-size:12px;font-weight:600}
section{border-top:1px solid #ddd;margin-top:1.5rem}li.bad{color:#8c1d18}li.info{color:#555}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:1rem;border:1px solid #e3e3e3;border-radius:6px;padding:.75rem;margin:.75rem 0}
.cap{font-size:12px;color:#666;margin-bottom:.25rem}.note{font-size:13px;color:#7a5a00}pre{white-space:pre-wrap;margin:0;font:13px/1.45 ui-monospace,monospace;background:#f6f6f6;padding:.5rem;border-radius:4px}
</style></head><body>
<h1>KiWi evaluation suite</h1>
<p>Run ${esc(info.at)} against <code>${esc(info.database)}</code> · writer model <code>${esc(info.model)}</code> · vision model ${info.vision ? 'configured' : 'not configured'}</p>
<p><b>${c.pass} pass, ${c.fail} fail, ${c.not_implemented} not implemented, ${c.skipped} skipped.</b> Model cost of the demo run: ${usd(info.cost.usd)} (${info.cost.calls} calls, ${info.cost.tokens.toLocaleString('en')} tokens${info.cost.unreported ? `; ${info.cost.unreported} calls reported no cost, so this is a lower bound` : ''}).${info.cost.judge?.calls ? ` The evaluation's judge cost ${usd(info.cost.judge.usd)} more (${info.cost.judge.calls} calls).` : ''}${info.capped ? ` Stopped at its cost cap: ${esc(info.capped)}.` : ''}</p>
<table><tr><th>Phase</th><th>Calls</th><th>Tokens</th><th>Cost</th></tr>${phases}</table>
<table><tr><th></th><th>Check</th><th>Summary</th></tr>${rows}</table>
<p><small>(model): about what the writer wrote; meaningful only with a real model.</small></p>
${sections}
</body></html>
`;
}
