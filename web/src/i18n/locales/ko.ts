import type { ReaderWords } from '../index';
import { account } from './ko/account';
import { admin } from './ko/admin';
import { agents } from './ko/agents';
import { article } from './ko/article';
import { calendar } from './ko/calendar';
import { cases } from './ko/cases';
import { common } from './ko/common';
import { document } from './ko/document';
import { drive } from './ko/drive';
import { edit } from './ko/edit';
import { editing } from './ko/editing';
import { home } from './ko/home';
import { knowledge } from './ko/knowledge';
import { login } from './ko/login';
import { office } from './ko/office';
import { people } from './ko/people';
import { recent } from './ko/recent';
import { review } from './ko/review';
import { search } from './ko/search';
import { shell } from './ko/shell';
import { social } from './ko/social';

export const ko: ReaderWords = {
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
};
