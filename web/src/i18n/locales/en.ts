/** English: the source of truth for which keys exist. Add an area file, then spread it here and in every other locale. */

import { account } from './en/account';
import { admin } from './en/admin';
import { agents } from './en/agents';
import { article } from './en/article';
import { common } from './en/common';
import { document } from './en/document';
import { drive } from './en/drive';
import { edit } from './en/edit';
import { editing } from './en/editing';
import { files } from './en/files';
import { home } from './en/home';
import { knowledge } from './en/knowledge';
import { login } from './en/login';
import { mock } from './en/mock';
import { office } from './en/office';
import { recent } from './en/recent';
import { review } from './en/review';
import { search } from './en/search';
import { shell } from './en/shell';
import { social } from './en/social';
import { web } from './en/web';

export const en = {
  ...common,
  ...social,
  ...edit,
  ...shell,
  ...home,
  ...knowledge,
  ...search,
  ...login,
  ...recent,
  ...files,
  ...document,
  ...drive,
  ...account,
  ...admin,
  ...office,
  ...mock,
  ...article,
  ...review,
  ...web,
  ...agents,
  ...editing,
} as const;
export type Key = keyof typeof en;
