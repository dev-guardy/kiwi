/**
 * Words the synthetic wiki is written from. The point is not prose anyone would read: it is
 * that titles, names and passages repeat the way an organisation's documents do, so that a
 * search term matches a realistic share of the corpus (a few words are everywhere, most are
 * rare) and the Korean analyzer has real morphemes to split.
 */

/** A small seeded generator (mulberry32): the same seed fills the same wiki, row for row. */
export class Rng {
  private a: number;
  constructor(seed: number) {
    this.a = seed >>> 0;
  }
  next(): number {
    this.a = (this.a + 0x6d2b79f5) | 0;
    let t = Math.imul(this.a ^ (this.a >>> 15), 1 | this.a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
  between(lo: number, hi: number): number {
    return lo + this.int(hi - lo + 1);
  }
  pick<T>(list: readonly T[]): T {
    return list[this.int(list.length)]!;
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  /** An index in [0, n) where low indexes come up far more often (roughly Zipf with exponent 1). */
  zipf(n: number): number {
    return Math.min(n - 1, Math.floor((n + 1) ** this.next() - 1));
  }
  /** An id in the shape the application makes: 16 characters of Crockford base32. */
  id(prefix: string): string {
    let out = '';
    for (let i = 0; i < 16; i++) out += ID_ALPHABET[this.int(32)];
    return `${prefix}_${out}`;
  }
}
const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

export const ORGS = [
  '가람시',
  '가람시의회',
  '동부구',
  '서부구',
  '남부구',
  '북부구',
  '중앙구',
  '교통국',
  '도시계획국',
  '정보통신담당관',
  '대변인실',
  '재난안전대책본부',
  '보건소',
  '인재개발원',
  '상수도사업본부',
  '소방재난본부',
  '도로관리사업소',
  '감사위원회',
  '시설관리공단',
  '가람교통공사',
  '복지재단',
  '가람도시모빌리티연구소',
  '가람연구원',
  '공원녹지사업소',
  '차량등록사업소',
  '인사과',
  '기획조정실',
  '자치행정과',
  '교통정책과',
  '정보화담당관실',
  '회계과',
  '보건복지국',
  '감사관실',
  '법무담당관실',
] as const;

export const DOC_TYPES = [
  { word: '훈령', type: 'regulation', authority: 75 },
  { word: '예규', type: 'regulation', authority: 70 },
  { word: '지침', type: 'regulation', authority: 60 },
  { word: '규정', type: 'regulation', authority: 70 },
  { word: '지시', type: 'regulation', authority: 60 },
  { word: '매뉴얼', type: 'manual', authority: 50 },
  { word: '업무편람', type: 'manual', authority: 45 },
  { word: '계획', type: 'report', authority: 40 },
  { word: '결과 보고', type: 'report', authority: 35 },
  { word: '추진 현황', type: 'report', authority: 35 },
  { word: 'Guide', type: 'manual', authority: 45 },
  { word: 'Policy', type: 'regulation', authority: 60 },
] as const;

/** Subjects: the nouns titles, clause headings and concept names are compounded from. */
export const NOUNS = [
  '정보보호',
  '개인정보',
  '기록물',
  '보안',
  '인사',
  '예산',
  '회계',
  '감사',
  '계약',
  '조달',
  '물자',
  '장비',
  '시설',
  '안전',
  '교육',
  '훈련',
  '당직',
  '비상근무',
  '휴가',
  '출장',
  '여비',
  '수당',
  '급여',
  '복무',
  '징계',
  '포상',
  '평가',
  '승진',
  '전보',
  '채용',
  '퇴직',
  '연금',
  '정보체계',
  '전산망',
  '사이버',
  '암호',
  '인증',
  '접근통제',
  '백업',
  '재난',
  '복구',
  '점검',
  '검열',
  '감찰',
  '민원',
  '공개',
  '비공개',
  '문서',
  '결재',
  '보고',
  '회의',
  '위원회',
  '심의',
  '의결',
  '협의',
  '위임',
  '전결',
  '대결',
  '서식',
  '대장',
  '목록',
  '통계',
  '분석',
  '연구개발',
  '시험평가',
  '품질',
  '규격',
  '표준',
  '정비',
  '수리',
  '보급',
  '수송',
  '급식',
  '피복',
  '의무',
  '진료',
  '방역',
  '위생',
  '환경',
  '에너지',
  '차량',
  '운행',
  '배차',
  '항공기',
  '정류장',
  '주차',
  '화기',
  '통신',
  '전파',
  '주파수',
  '위성',
  '영상',
  '촬영',
  '출입',
  '경계',
  '초소',
  '순찰',
  '경비',
  '방호',
  '대피',
  '소방',
  '화재',
  '폭발물',
  '위험물',
  '유해물질',
  '폐기물',
  '재활용',
  '자산',
  '재고',
  '불용',
  '매각',
  '임대',
  '사용료',
  '수입',
  '지출',
  '결산',
  '집행',
  '이월',
  '전용',
  '보조금',
  '출연금',
  '위탁',
  '용역',
  '공사',
  '설계',
  '감리',
  '준공',
  '하자',
  '보증',
  '입찰',
  '낙찰',
  '제안서',
  '협상',
  '원가',
  '정산',
  '검수',
  '납품',
  '지체상금',
  '분쟁',
  '소송',
  '법무',
  '규제',
  '개정',
  '제정',
  '폐지',
  '시행',
  '경과조치',
  '적용범위',
  '정의',
  '목적',
  '책임',
  '권한',
  '의무사항',
  '절차',
  '기준',
  '기한',
  '예외',
  '벌칙',
  '인권',
  '고충',
  '상담',
  '성희롱',
  '갑질',
  '청렴',
  '부패',
  '신고',
  '보호',
  '포상금',
  '홍보',
  '보도',
  '취재',
  '공보',
  '대외협력',
  '국제',
  '파견',
  '연수',
  '유학',
  '학위',
  '자격',
  '면허',
  '경력',
  '근무성적',
  '다면평가',
  '역량',
  '직무',
  '직위',
  '정원',
  '녹지',
  '조직',
  '기구',
  '동원',
  '예비군',
  '병역',
  '하천',
  '소집',
  '면제',
  '도로',
  '복직',
  '휴직',
  '육아',
  '출산',
  '가족돌봄',
  '장애',
  '보훈',
  '유공',
  '추모',
] as const;

/** English terms that sit beside the Korean ones in real documents: systems, acronyms, units. */
export const TERMS = [
  'CCTV',
  'VPN',
  'PKI',
  'ERP',
  'KPI',
  'SLA',
  'API',
  'USB',
  'GPS',
  'RFID',
  'IoT',
  'AI',
  'DB',
  'LAN',
  'WAN',
  'DMZ',
  'OTP',
  'SSO',
  'BCP',
  'DRP',
  'ISMS',
  'DOCK',
  'R&D',
  'MOU',
  'TF',
  'PM',
  'QA',
  'QC',
  'GIS',
  'BIM',
  'ITS',
  'RD-200',
  'Q-2',
  'EV-21',
  'UAV',
  'EMP',
  'Zero Trust',
  'Data Lake',
  'Cloud',
  'Backup',
  'Firewall',
  'Patch',
  'Audit Log',
  'Help Desk',
  'Dashboard',
  'Workflow',
  'Checklist',
] as const;

const VERBS = [
  '수립한다',
  '시행한다',
  '보고한다',
  '승인한다',
  '점검한다',
  '기록한다',
  '보관한다',
  '통보한다',
  '제출한다',
  '확인한다',
  '지정한다',
  '관리한다',
  '유지한다',
  '금지한다',
  '제한한다',
  '위임한다',
  '협의한다',
  '심의한다',
  '평가한다',
  '개선한다',
  '폐기한다',
  '이관한다',
] as const;

const ACTORS = [
  '시장은',
  '구청장은',
  '처리과의 장은',
  '담당자는',
  '보안담당관은',
  '감사관은',
  '위원회는',
  '소속 직원은',
  '관리책임자는',
  '계약담당공무원은',
] as const;

const PERIODS = [
  '연 1회 이상',
  '분기별로',
  '매월 말일까지',
  '7일 이내에',
  '14일 이내에',
  '30일 이내에',
  '지체 없이',
  '사전에',
  '다음 연도 1월 31일까지',
  '반기별로',
] as const;

/** One sentence of a clause: who does what with which matter, and when. */
export function sentence(rng: Rng, about: readonly string[]): string {
  const subject = about.length && rng.chance(0.7) ? rng.pick(about) : rng.pick(NOUNS);
  const other = rng.chance(0.25) ? rng.pick(TERMS) : rng.pick(NOUNS);
  switch (rng.int(4)) {
    case 0:
      return `${rng.pick(ACTORS)} ${subject} 업무에 관한 ${other} 계획을 ${rng.pick(PERIODS)} ${rng.pick(VERBS)}.`;
    case 1:
      return `${subject}에 관하여 이 규정에서 정하지 아니한 사항은 ${other} 관련 규정에 따른다.`;
    case 2:
      return `${rng.pick(ACTORS)} ${subject} 현황을 ${other} 대장에 ${rng.pick(VERBS)}. 다만, ${rng.pick(NOUNS)} 사유가 있는 경우에는 그러하지 아니하다.`;
    default:
      return `${subject}의 ${rng.pick(NOUNS)} 기준은 ${rng.between(1, 90)}${rng.pick(['일', '개월', '년', '회', '명', '%'])}${rng.pick(['로', ' 이상으로', ' 이내로'])} 하며, ${rng.pick(ACTORS)} 이를 ${rng.pick(VERBS)}.`;
  }
}

/** A two-noun name such as "정보보호 점검" or "CCTV 운영": a document's subject, a clause heading, a concept. */
export function compound(rng: Rng): string {
  const head = rng.chance(0.12) ? rng.pick(TERMS) : NOUNS[rng.zipf(NOUNS.length)]!;
  let tail = rng.pick(NOUNS);
  while (tail === head) tail = rng.pick(NOUNS);
  return `${head} ${tail}`;
}
