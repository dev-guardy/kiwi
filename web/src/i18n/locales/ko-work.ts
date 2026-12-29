import type { WorkWords } from '../index';
import { account } from './ko/work/account';
import { admin } from './ko/work/admin';
import { agents } from './ko/work/agents';
import { common } from './ko/work/common';
import { document } from './ko/work/document';
import { drive } from './ko/work/drive';
import { edit } from './ko/work/edit';
import { editing } from './ko/work/editing';
import { files } from './ko/work/files';
import { mock } from './ko/work/mock';
import { office } from './ko/work/office';
import { review } from './ko/work/review';
import { spaces } from './ko/work/spaces';
import { web } from './ko/work/web';

export const koWork: WorkWords = {
  ...common,
  ...edit,
  ...files,
  ...document,
  ...drive,
  ...account,
  ...admin,
  ...office,
  ...mock,
  ...review,
  ...spaces,
  ...web,
  ...agents,
  ...editing,
};
