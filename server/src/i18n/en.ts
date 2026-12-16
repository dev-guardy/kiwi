/**
 * English: the source of the server's message keys. One sentence is one key; a count
 * has `_one` and `_other`. Text is kept per area under ./en; see ./index.ts.
 */
import { admin } from './en/admin.ts';
import { agent } from './en/agent.ts';
import { agents } from './en/agents.ts';
import { api } from './en/api.ts';
import { edit } from './en/edit.ts';
import { editorial } from './en/editorial.ts';
import { exporting } from './en/export.ts';
import { office } from './en/office.ts';
import { page } from './en/page.ts';
import { review } from './en/review.ts';
import { sources } from './en/sources.ts';
import { web } from './en/web.ts';

export const en = {
  ...api,
  ...admin,
  ...edit,
  ...agent,
  ...office,
  ...page,
  ...exporting,
  ...review,
  ...editorial,
  ...agents,
  ...sources,
  ...web,
} as const;

export type Key = keyof typeof en;
