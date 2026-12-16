import type { exporting as en } from '../en/export.ts';

export const exporting: Record<keyof typeof en, string> = {
  'export.originalsAdmins': '원본 파일은 관리자만 내보낼 수 있음',
  'export.tooLarge':
    '내보낼 내용이 약 {size} MB로 허용된 {max} MB보다 큼. 자료 묶음을 줄이거나 원본 파일을 빼고 다시 내보내기',
};
