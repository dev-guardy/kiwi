import type { Complete } from './index.ts';
import { admin } from './ko/admin.ts';
import { agent } from './ko/agent.ts';
import { agents } from './ko/agents.ts';
import { api } from './ko/api.ts';
import { edit } from './ko/edit.ts';
import { editorial } from './ko/editorial.ts';
import { exporting } from './ko/export.ts';
import { office } from './ko/office.ts';
import { page } from './ko/page.ts';
import { review } from './ko/review.ts';
import { sources } from './ko/sources.ts';
import { web } from './ko/web.ts';

export const ko: Complete = {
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
};
