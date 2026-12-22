import type { Complete } from '../index';
import { account } from './ko/account';
import { admin } from './ko/admin';
import { agents } from './ko/agents';
import { article } from './ko/article';
import { common } from './ko/common';
import { document } from './ko/document';
import { drive } from './ko/drive';
import { edit } from './ko/edit';
import { editing } from './ko/editing';
import { files } from './ko/files';
import { home } from './ko/home';
import { knowledge } from './ko/knowledge';
import { login } from './ko/login';
import { mock } from './ko/mock';
import { office } from './ko/office';
import { recent } from './ko/recent';
import { review } from './ko/review';
import { search } from './ko/search';
import { shell } from './ko/shell';
import { social } from './ko/social';
import { web } from './ko/web';

export const ko: Complete = {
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
};
