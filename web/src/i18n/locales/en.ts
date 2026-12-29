/**
 * English: the source of truth for which keys exist. Add an area file, then spread it here and in every other locale.
 * These are the words any page may show; those of the keepers' screens alone are in `en-work.ts`.
 */

import { account } from './en/account';
import { admin } from './en/admin';
import { agents } from './en/agents';
import { article } from './en/article';
import { calendar } from './en/calendar';
import { cases } from './en/cases';
import { common } from './en/common';
import { document } from './en/document';
import { drive } from './en/drive';
import { edit } from './en/edit';
import { editing } from './en/editing';
import { home } from './en/home';
import { knowledge } from './en/knowledge';
import { login } from './en/login';
import { office } from './en/office';
import { people } from './en/people';
import { recent } from './en/recent';
import { review } from './en/review';
import { search } from './en/search';
import { shell } from './en/shell';
import { social } from './en/social';

export const en = {
  ...common,
  ...social,
  ...edit,
  ...shell,
  ...home,
  ...knowledge,
  ...search,
  ...login,
  ...cases,
  ...calendar,
  ...people,
  ...recent,
  ...document,
  ...drive,
  ...account,
  ...admin,
  ...office,
  ...article,
  ...review,
  ...agents,
  ...editing,
} as const;
