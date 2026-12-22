import type { admin as en } from '../en/admin';

/*
 * 자료는 올리거나 모은 원본이고, 글은 위키가 자료로 쓴 설명입니다(docs/GLOSSARY.md). ‘문서’라는 말은
 * 어느 쪽에도 쓰지 않습니다. 실행기는 작업이 도는 자리, 에이전트는 편집 주체입니다.
 */
export const admin: Record<keyof typeof en, string> = {
  'admin.working': '처리 중…',
  'admin.dis.status.acknowledged': '확인함',
  'admin.dis.status.resolved': '정리 중',
};
