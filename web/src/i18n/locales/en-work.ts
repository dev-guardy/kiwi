/** The words of the keepers' screens (the console, the drive, the review, the editor), fetched with them (routes.tsx, `work`). */

import { account } from './en/work/account';
import { admin } from './en/work/admin';
import { agents } from './en/work/agents';
import { common } from './en/work/common';
import { document } from './en/work/document';
import { drive } from './en/work/drive';
import { edit } from './en/work/edit';
import { editing } from './en/work/editing';
import { files } from './en/work/files';
import { mock } from './en/work/mock';
import { office } from './en/work/office';
import { review } from './en/work/review';
import { spaces } from './en/work/spaces';
import { web } from './en/work/web';

export const enWork = {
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
} as const;
