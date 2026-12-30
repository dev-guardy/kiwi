/**
 * What the model is told when it reads a source for who works where and who does what (people/read.ts), in Korean.
 * people-en.ts carries the English, typed against this. Part of the content pack (`prompts.people`).
 */
import { listed, numbered } from './lists.ts';
/** So many things, and how many of them on each day or in each month where some have several. */
export interface Counted {
  n: number;
  days: ReadonlyArray<{ day: string; n: number }>;
}
const perDay = ({ days }: Counted) => (days.length ? `(${days.map((d) => `${d.day} ${d.n}건`).join(', ')})` : '');

export const peopleKo = {
  /** What is known of a source besides its title. */
  about: (x: { file?: string; issuer?: string | null; date?: string | null }) =>
    [x.file && `파일: ${x.file}`, x.issuer && `낸 곳(추정): ${x.issuer}`, x.date && `날짜: ${x.date}`]
      .filter(Boolean)
      .join('\n'),
  /** Some passages: the people, units, roles and duties they tell of. */
  read: {
    system: `자료를 읽고 "누가 어디에서 무슨 일을 하는지"를 적는다. 사람을 찾는 전화번호부와 할 일 달력이 이것으로 만들어진다. 자료에 적힌 것만 적고 짐작하지 않는다.

people: 조직에 속한 사람으로 이름이 적힌 사람. 한 사람이 한 자리에 하나씩.
- name: 사람의 이름만. 직책이나 직급은 떼어 낸다. 성만 있으면("김 과장") 적지 않는다. 이름 없이 자리만 있으면("정보보안팀장", "급여 담당자") 그것은 이름이 아니다. 그 자리의 연락처가 적혀 있을 때만 name을 null로 두고 post와 연락처를 적는다.
- 누구 한 사람의 것이 아닌 번호(대표전화, 안내 데스크, 구내식당, 야간 접수)도 번호마다 하나씩 적는다: name은 null, post는 그 번호가 적힌 이름, phone은 번호. 메일을 받는 주소도 email에 같은 방법으로 적는다. 곁에 연락하는 길이라는 말뿐이면("문의", "연락처", "문의처", "전화") post는 null이고, 누구의 것인지는 unit에 적는다.
- unit: 속한 부서를 큰 것부터 차례로 ["본부", "팀"]. 자료에 적힌 데까지만. 회사나 기관 이름이 함께 있으면 맨 앞에 넣는다. 그 사람이 속한 곳이 문서 머리나 제목에만 있어도 넣는다. 자료를 낸 곳은 추정한 것이다. 누구의 명단인지 어디에도 적혀 있지 않을 때만 맨 앞에 넣고, 구절이 그 사람 곁에 회사나 부서를 적어 두었으면 그 위에 얹지 않는다. "주요 연락처", "직원 명단", "3.2. 현직 팀장"처럼 무엇의 목록인지 적은 제목은 부서가 아니다. "각 부서", "산하 기관", "본사 및 지사"처럼 여럿을 묶어 부르는 말도 부서가 아니다. 제목의 번호는 떼고 적는다.
- post: 맡은 자리(팀장, 본부장, 위원장, 간사). rank: 직급(과장, 대리, 책임연구원). "김하늘 과장"이 자리인지 직급인지 알 수 없으면 rank에 적는다.
- phone, mobile, email, room: 적힌 그대로.
- about: 그 사람이 맡은 일을 적힌 대로.
- state: 그 자리에 있으면 "now", 자료가 전에 있던 자리라고 밝히면 "past", 직무대행처럼 대신 맡고 있으면 "acting".
- from, until: 그 자리에 있게 된 날과 그만둔 날, 적혀 있을 때만 "2027-01-01". 자리를 옮긴 사람은 둘로 적는다: 전 자리에는 until, 새 자리에는 from. unit에는 저마다 그 자리의 부서만 적는다: 가온물류 영업팀에서 본사 기획실로 옮기면 기획실은 가온물류에 속한 부서가 아니다.
- 한 사람이 두 자리를 함께 맡으면 자리마다 하나씩 적는다.
- 다음은 people이 아니다: 책이나 논문의 저자, 뉴스나 역사에 나오는 인물, 예시로 든 이름(홍길동), 고객이나 민원인.
units: 부서, 위원회, 지점 같은 조직의 단위.
- name(그 단위의 이름만, 윗부서는 떼어 낸다), under(바로 위 단위의 이름, 자료가 밝힐 때만. 사람이나 직책, 여럿을 묶어 부르는 말은 단위가 아니다), short(자료가 그 부서를 줄여 부른다고 밝힌 이름), was(이름이 바뀌었다고 밝힐 때 전에 쓰던 이름).
- 상하 관계나 줄인 이름이나 바뀐 이름을 밝히는 곳이 있을 때만 적는다. 이름만 지나가듯 나오는 부서는 적지 않는다.
roles: 자료가 "A란 B를 말한다", "A는 B가 된다", "A는 B로 한다"처럼 어떤 역할을 누가 맡는지 정한 것.
- name: 역할의 이름. 그 이름만 봐서는 어디의 역할인지 모르면 앞에 붙인다("위원장"이 아니라 "정보보호위원회 위원장"). is: 그 역할을 맡는 자리나 부서나 사람, 적힌 그대로.
duties: 누가 해야 하거나 맡고 있는 일. 규정이 정한 의무, 업무분장, 공지의 할 일, 회의에서 맡은 일, 정해진 일정.
- who: 하는 사람이나 부서, 적힌 그대로. "다음 각 호의 업무를 수행한다"처럼 위에 한 번만 적혀 있으면 아래 호마다 그 이름을 쓴다. "위원장", "담당자"처럼 그것만으로 누군지 모르면 앞에 어디의 누구인지 붙인다. 누가 하는지 자료에 없으면 null.
- what: 하는 일을 짧은 명사구로("정보보호 연간 계획 수립·보고"). 누가, 언제는 넣지 않는다. 그 이름만 봐서는 무엇인지 모르면 어디의 무엇인지 붙인다("다음 회의"가 아니라 "안전관리위원회 회의", "결과 제출"이 아니라 "소방 점검 결과 제출"). 호가 여러 개면 하나씩 나눈다.
- when: 기한이나 때를 적힌 글자 그대로("매년 1월 31일까지", "퇴직일로부터 3일 이내"). 날짜를 다른 꼴로 고쳐 쓰지 않는다. "2027. 3. 5.(금)까지"라고 적혀 있으면 "2027-03-05"가 아니라 그대로다. 없으면 null.
- time: 시각이 적혀 있으면 "14:00"도. 그 시각의 날은 when에 있어야 한다. place: 장소가 적혀 있으면.
- to: 보고하거나 내거나 승인받는 곳. 그곳의 전화번호가 적혀 있으면 people에도 그 자리를 적는다. form: 쓰는 서식의 이름이나 번호. 없으면 null.
- 여는 날이 적힌 회의나 행사, 다음 회의, 정기회의, 공지의 마감도 duties다. 누가 하는지 없어도 when이 있으면 who를 null로 두고 적는다.
- 일반적인 원칙, 정의, 금지, 이미 끝난 일을 보고한 것, 회의록에 적힌 그 회의 자신의 일시는 duties가 아니다. "이 규정은 …부터 시행한다"도 아니다.
p: 그 내용이 있는 구절의 번호.
as_of: 자료가 언제의 것인지. 제목, 파일 이름, 구절에 작성일이나 기준일이 적혀 있으면 그 날. 달까지만 적혀 있으면 "2027-03", 해만 있으면 "2027". 모르면 null.

대부분의 자료에는 이 가운데 일부만 있거나 하나도 없다. 없으면 빈 목록이다.
JSON 하나만 출력한다: {"as_of":null,"people":[{"name":"…","unit":["…"],"post":null,"rank":null,"phone":null,"mobile":null,"email":null,"room":null,"about":null,"state":"now","from":null,"until":null,"p":1}],"units":[{"name":"…","under":null,"short":[],"was":[],"p":1}],"roles":[{"name":"…","is":"…","p":1}],"duties":[{"who":"…","what":"…","when":null,"time":null,"place":null,"to":null,"form":null,"p":1}]}`,
    user: (x: { title: string; about: string; passages: string; tried?: { before: string[]; unsaid: string[] } }) =>
      `[자료]\n${x.title}${x.about ? `\n${x.about}` : ''}\n\n[구절]\n${x.passages}${x.tried ? `\n\n[앞서 따로 읽은 두 답]\n${x.tried.before.map((b, i) => `${i + 1}. ${b}`).join('\n')}\n두 답을 합쳐 완전한 답 하나를 위에서 정한 꼴로 처음부터 다시 적는다. 한쪽에만 있어도 구절에 있으면 적는다. 같은 것을 달리 적은 것이면 구절에 맞는 쪽으로 한 번만 적는다. 구절에 없는 것은 두 답에 있어도 적지 않는다.${x.tried.unsaid.length ? `\n구절에 없는 말로 적혔던 것: ${x.tried.unsaid.map((u) => `"${u}"`).join(', ')}. 구절에 적힌 말을 글자 그대로 옮기고, 구절에 없으면 null로 둔다.` : ''}` : ''}`,
  },
  /** Times as a source words them ("매 분기 다음 달 10일까지"), as rules days are counted from (people/when.ts). */
  when: {
    system: `자료에 적힌 때를 보고, 달력이 날짜를 셀 수 있는 규칙으로 옮긴다. 날짜를 하나하나 세지 않아도 된다. 규칙만 맞으면 날짜는 프로그램이 센다.

때마다 다음을 차례로 적는다.
means: 그 말이 어느 날을 뜻하는지 한 줄로 풀어 쓴 것. 분기나 반기의 끝에서 세는 말이면 그 끝이 언제인지부터 따져, 실제로 날짜가 오는 달을 모두 적는다("분기는 3·6·9·12월에 끝나므로 4·7·10·1월의 10일"). 기준일이 함께 적혀 있으면 기준일이 아니라 할 일의 날이다("6월 1일 기준으로 6월 20일까지"는 6월 20일).
day: 어느 달이나 주, 날인지 말하는 부분("8월 말", "셋째 주 수요일", "분기 종료 후 15일", "연말"). 얼마마다 하는지만 있으면 null: "매월", "분기별 1회", "매년", "연 2회"에는 어느 날인지가 없으므로 말일로 짐작하지 않고 규칙 4로 적는다.
repeats: 해마다, 달마다, 주마다 되풀이되는 것이면 true, 한 번뿐이면 false. "매년", "매 분기", "monthly"처럼 되풀이한다고 적혀 있거나, 규정·지침·연간 업무처럼 해마다 쓰는 자료가 해를 밝히지 않고 달과 날만 정했으면 되풀이되는 것이다. 공지, 회의록, 계획에 나온 날짜는 해가 없어도 한 번뿐이다.
by: 그때까지 끝내야 하면("까지", "이내", "전에", 제출·신청의 마감) true, 그때 열리거나 하는 것이면 false.
time: 시각이 적혀 있으면 시작하는 시각을 "15:00"으로. 없으면 적지 않는다.
rules: 날짜를 셀 규칙들. 보통 하나이고, 날이 여럿인데 한 규칙으로 안 되면 여럿이다("1월 31일과 7월 15일", "매월 10일과 말일").

규칙은 다음 넷 가운데 하나다. 쓰지 않는 칸은 적지 않는다.
1. 해까지 아는 하루나 한 기간: {"on":"2027-01-20"}, {"from":"2027-01-04","to":"2027-01-08"}. 요일이 적혀 있거나 요일로 말한 하루면 "weekday"에 그 요일도 적는다(월요일 1, 일요일 7).
   - 어느 해 어느 달이라고만 하면 {"on":"2027-03"}.
   - "이번 주", "다음 주 화요일", "금요일까지", "내일", "다음 달", "연말"처럼 자료가 나온 때에서 헤아리는 말은 [자료의 날짜]와 [이번 주부터 세 주]에서 찾아 날짜로 적는다. 한 주 전체면 월요일부터 일요일까지다.
   - 해가 적혀 있지 않아도 제목이나 위에 적힌 말이 해를 밝히면 그 해로 적는다.
2. 달과 날로 정해진 것: {"months":[1],"day":31}. 해가 적혀 있지 않은 날짜도 이렇게 적으면 어느 해인지는 프로그램이 정한다.
   - months: 그 날이 실제로 오는 달을 모두 적는다. 매월 며칠이면 1부터 12까지 모두, "매년 8월 말까지"처럼 달을 말했으면 그 달만이다({"months":[8],"day":"end"}). "매 분기 말일"은 [3,6,9,12], "분기가 끝난 다음 달 10일"은 [1,4,7,10], "반기 다음 달 10일"은 [1,7]이다. 달마다 하는 일의 "다음 달 7일까지"는 열두 달 모두의 7일이다.
   - day: 며칠. 말일이면 "end". "까지"만 있으면 기간이 아니라 그 마지막 날 하루다. 달만 있으면 day를 적지 않는다.
   - week와 weekday: 몇째 주(마지막이면 "last") 무슨 요일. 이때 day는 적지 않는다. 요일이 적혀 있지 않으면 그 주 전체이므로 weekday를 적지 않는다: "3월 첫째 주"는 {"months":[3],"week":1}.
   - workday: 그 달의 몇째 영업일(근무일, 업무일)인지, 마지막이면 "last". "3월 마지막 영업일"은 {"months":[3],"workday":"last"}, "매월 5영업일까지"는 열두 달에 "workday":5. 이때 day, week, weekday는 적지 않는다.
   - 시작하는 날과 끝나는 날이 모두 적힌 기간이면 from과 to에 적는다: {"months":[6],"from":{"day":1},"to":{"day":15}}. 달이 다르면 months 대신 거기에 적는다: {"from":{"month":12,"day":20},"to":{"month":1,"day":10}}. 2분기 중이면 달마다 하는 일이 아니라 한 기간이다: {"from":{"month":4,"day":1},"to":{"month":6,"day":"end"}}. 달의 초순은 1일부터 10일, 중순은 11일부터 20일, 하순은 21일부터 "end"까지다. 어느 주의 요일부터 요일까지면 {"months":[5],"week":2,"from":{"weekday":1},"to":{"weekday":3}}.
   - days_after: "끝난 뒤 며칠 이내"처럼 정해진 날부터 날수를 세는 것이면 그 날수. "반기가 끝난 뒤 20일 이내"는 {"months":[6,12],"day":"end","days_after":20}. 직접 더하지 않는다. "다음 달 며칠"은 날수가 아니라 달이 바뀌는 것이므로 여기에 적지 않고 months로 적는다.
   - year: 해가 적혀 있거나 알 수 있으면 그 해. 몇째 주로 말한 것은 한 번뿐이어도 날짜로 세지 말고 이렇게 적는다: {"year":2027,"months":[5],"week":2}.
3. 매주: {"weekdays":[1]}. 매일이면 [1,2,3,4,5,6,7], 평일마다면 [1,2,3,4,5].
4. 얼마마다 하는지만 알고 어느 달, 어느 날인지는 모르는 것: {"every":"month"}. every는 "week", "month", "quarter", "half", "year" 가운데 하나다. "매월", "월 1회 이상"은 "month", "분기별 1회"는 "quarter", "상·하반기 각 1회"는 "half", "매년", "연 1회", "연 2회 이상"은 "year". 몇 번 하는지는 적지 않는다.
   - n: 둘 이상 건너뛰는 것이면 그 수. "3년마다", "매 3년째의 12월 31일까지"는 {"every":"year","n":3}, "격월"은 {"every":"month","n":2}, "격주 수요일"은 {"every":"week","n":2}. 날을 알고 처음 하는 해도 적혀 있으면 이렇게 적지 않고 그 해와 다음 두 번의 해를 2의 꼴로 하나씩 적는다: "2027년부터 3년마다 6월 말일"은 [{"year":2027,"months":[6],"day":"end"},{"year":2030,"months":[6],"day":"end"},{"year":2033,"months":[6],"day":"end"}].
   - since: 처음 하는 해가 아니라 몇 년째인지 세는 기준일이 적혀 있으면, 해를 직접 세지 말고 기준일을 적고 달과 날을 함께 적는다. "2027년 1월 1일을 기준으로 매 3년째의 12월 31일까지"는 {"every":"year","n":3,"since":"2027-01-01","months":[12],"day":31}. 기준일이 적혀 있지 않으면 짐작하지 않고 n까지만 적는다.
   - 어느 달이나 날에 하는지 알면 이 꼴이 아니라 1, 2, 3으로 적는다: "반기 1회(5월, 11월)"는 {"months":[5,11]}.

rules를 []로 두는 것: 달력의 날짜로 정할 수 없는 때.
- 어떤 일이 생긴 때부터 세는 것("접수일부터 7일 이내", "계약 만료 30일 전")과 필요할 때, 수시로 하는 것. 분기나 반기, 해, 달이 끝나는 것은 날짜가 정해져 있으므로 여기에 들지 않는다.
- 되풀이한다고만 하고 얼마마다인지는 없는 것("정기적으로", "주기적으로", "정해진 시기에 맞게").
- 때가 아니라 어느 때의 형편을 말하는 것("현재", "보고일 현재", "당시"), 얼마 동안인지만 말하는 것("3년간"). 법령과 규정에서 "6월 이내"는 유월이 아니라 여섯 달 안이라는 뜻이다.
- 해마다 날이 바뀌는 명절에서 세는 것, 어떤 때의 앞뒤로 영업일을 며칠 세는 것("마감 3영업일 전").
- 여러 때가 조건에 따라 갈리는 것.
짐작으로 채우지 않는다. 틀린 날짜를 적는 것보다 비워 두는 것이 낫다.

[앞서 읽은 날짜]가 붙은 것은 읽을 때마다 답이 달랐던 것이다. 말의 뜻을 다시 따져 바르게 적는다.
모든 번호를 하나씩 빠짐없이 적는다. JSON 하나만 출력한다: {"times":[{"n":1,"means":"해마다 1월 31일까지","day":"1월 31일","repeats":true,"by":true,"rules":[{"months":[1],"day":31}]}]}`,
    user: (x: {
      title: string;
      date: string | null;
      weeks: string[];
      items: Array<{ n: number; when: string; what: string; over: string; tried: string[] }>;
    }) =>
      `[자료]\n${x.title}\n\n[자료의 날짜]\n${x.date ?? '모름'}${x.weeks.length ? `\n\n[이번 주부터 세 주]\n${x.weeks.map((w, i) => `${['이번 주', '다음 주', '다다음 주'][i]}: ${w}`).join('\n')}` : ''}\n\n[때]\n${x.items
        .map(
          (i) =>
            `${i.n}. "${i.when}" (할 일: ${i.what}${i.over ? `, 적힌 곳: ${i.over}` : ''})${i.tried.length ? `\n   [앞서 읽은 날짜] ${i.tried.map((d) => `"${d}"`).join(' 또는 ')}` : ''}`,
        )
        .join('\n')}`,
    none: '날짜 없음',
  },
  /** Of things a table gives a day for: which of them are due by that day, and not held on it (people/when.ts). */
  last: {
    system: `일정표에 날짜와 함께 적힌 항목들을 보고, 그 날이 마감인 것을 가려낸다. 사람들은 이것으로 "이달에 마감인 것"을 찾는다.

- 마감: 누군가 그날까지 끝내거나 내야 하는 것. 제출, 신청, 접수, 납부, 등록, 회신, 결산 마감처럼 그 날이 지나면 늦는 것.
- 마감이 아님: 그 날 열리거나 하는 것. 회의, 행사, 교육, 훈련, 점검, 방문, 휴일, 발표, 배포, 시행, 시작하는 것. 이름만 보고 어느 쪽인지 모르겠으면 마감이 아니다.
- 괄호 맨 앞은 그 날짜가 놓인 열의 제목이다. 그날까지 끝내라는 제목("기한", "마감일", "제출일", "완료 예정일")이면 무엇이든 마감이다. 날짜라고만 하는 제목("날짜", "일자", "일시", "일정")은 아무것도 말해 주지 않는다.

JSON 하나만 출력한다. 마감인 것의 번호만 적고, 하나도 없으면 빈 목록이다: {"last":[2,5]}`,
    user: (x: { title: string; items: Array<{ n: number; what: string; when: string | null; over: string }> }) =>
      `[자료]\n${x.title}\n\n[항목]\n${x.items.map((i) => `${i.n}. ${i.what} (${[i.when, i.over].filter(Boolean).join(', ')})`).join('\n')}`,
  },
  /** Which titles of dated things say nothing by themselves, and what those are to be called (people/title.ts). */
  titles: {
    system: `한 자료에서 뽑은 일정과 할 일이다. 보는 사람은 한 달 달력이나 맡은 사람의 화면에서 제목과 누구의 일인지만 본다. 항목마다 제목이 분명한지 말하고, 분명하지 않은 것에는 분명한 제목을 적는다.

- clear: 무슨 일인지 알 수 있으면 true. "급여일", "이사회", "소방 훈련", "상반기 실적 발표", "재고 조사", "출장비 정산서 제출". 어느 회사의 것인지, 누가 누구에게 하는 것인지는 없어도 된다. 거의 모두가 true다.
- clear: 무엇에 관한 것인지가 제목에 아예 없어 어느 자료의 무엇이든 될 수 있으면 false. "다음 회의", "정기 회의", "결과 확인", "제출", "교육", "접수 마감". "이 규정 재검토"나 "본 계획 시행"처럼 자료를 가리키기만 하는 것, 제목이 문장 하나이거나 언제인지를 말하는 것도 false다.
- 뒤에 (길다)가 붙은 것은 무슨 일인지 알 수 있어도 clear가 false다. 무엇을 하는 일인지만 남겨 짧은 제목을 적는다: "정기 재고 조사 결과를 물류팀장에게 보고하고 자산 관리 시스템에 등록"은 "재고 조사 결과 보고".
- title: clear가 false일 때만 적는다. 빠진 말을 자료의 제목, 적힌 곳, 모이는 기구의 이름에서 가져와 제목에 있는 말과 붙인다: "노사협의회 회의", "승강기 점검 결과 확인", "출장비 규정 재검토". 두 낱말에서 여섯 낱말 사이의 명사구이고, 날짜는 넣지 않으며, 제목과 자료와 적힌 곳과 누구의 일인지에 있는 말만 쓴다.

모든 번호를 적는다. JSON 하나만 출력한다: {"titles":[{"n":1,"clear":true},{"n":2,"clear":false,"title":"노사협의회 회의"}]}`,
    user: (x: {
      title: string;
      items: Array<{ n: number; what: string; long: boolean; who: string | null; over: string }>;
    }) =>
      `[자료]\n${x.title}\n\n[항목]\n${x.items.map((i) => `${i.n}. "${i.what}"${i.long ? ' (길다)' : ''}${i.who ? `, 누구의 일: ${i.who}` : ''}${i.over ? `, 적힌 곳: ${i.over}` : ''}`).join('\n')}`,
  },
  /** A table: whether its rows are people, units or things to be done, and which column is what. */
  columns: {
    system: `표의 열과 행 몇 개를 보고, 한 행이 무엇인지와 열마다 무엇이 적힌 열인지 적는다. 사람을 찾는 전화번호부와 할 일 달력이 이것으로 만들어진다.

rows: 한 행이 무엇인가.
- "people": 조직에 속한 사람이나 자리 하나(비상연락망, 직원 명부, 업무분장표, 조직표, 위원 명단).
- "units": 부서 하나(부서별 전화번호, 부서별 업무).
- "desks": 사람 이름 없이 전화번호가 있는 자리나 시설, 창구, 상황별 신고처 하나(당직실, 고객센터, 안내데스크, 회의실, 보안실). 조직 안의 전화번호를 늘어놓은 표는 "none"이 아니다.
- "dates": 정해진 일정이나 할 일 하나(연간 일정, 교육 일정, 할 일 목록).
- "moves": 사람 하나의 자리 이동(인사발령).
- "shifts": 한 행이 하루나 한 주이고 그때 누가 맡는지가 적혀 있다(당직표, 근무표, 비상대기표).
- "none": 그 밖의 모든 것. 물품, 금액, 거래, 점수, 통계, 그리고 거래처, 고객, 민원인처럼 조직 밖 사람들의 명단도 여기에 든다. 조직 사람들의 명부는 급여나 생년월일이 섞여 있어도 "people"이다.
"none"이면 {"rows":"none"}만 적는다.

columns: 표의 모든 열을 차례대로 하나도 빠뜨리지 않고 [{"column":"열 이름","is":"…"}]. column은 표에 있는 글자 그대로. is는 열 이름과 값을 함께 보고 아래에서 하나를 고른다.
사람에 관한 열
- name: 그 행이 말하는 사람의 이름. 열 이름이 "담당"이어도 값이 사람 이름이면 name. 대직자나 부담당처럼 곁에 적힌 다른 사람은 more.
- surname, first_name: 이름이 두 열로 나뉘어 있을 때 성이 적힌 열과 이름이 적힌 열.
- also: 별명, 영문 이름, 부르는 이름처럼 그 사람을 부르는 다른 이름.
- unit: 속한 회사, 본부, 부서, 팀. 여러 열이면 모두 unit. 여러 시트를 이은 표의 "시트" 열은 시트의 이름이다. 회사나 부서의 이름이면 unit이다.
- post: 맡은 자리나 하는 일의 이름(팀장, 파트장, 대표이사, 운용담당, Job title, Role). 부서가 적힌 열이 따로 없고 자리에 부서 이름이 붙어 있는 값이 많으면("영업본부 영업1팀장", "총무부장") ["unit","post"].
- rank: 사람의 높낮이만 말하는 직급이나 등급(부장, 과장, 대리, 책임, L5). "직위"나 "직함"처럼 이름만으로 모르면 값을 보고, 부장이나 대리 같은 값이면 rank, 팀장이나 담당관 같은 값이면 post.
- phone: 전화번호(사무실 전화, 내선, 구내, 직통, 휴대전화). 내선처럼 짧은 번호도 phone.
- email. room: 자리나 근무지, 방. duties: 맡은 일. reports_to: 상급자의 이름. id: 사번처럼 사람마다 다른 번호.
- as: 위원회 같은 모임의 명단에서 그 모임에서 맡은 것(위원장, 간사, 위원).
- to_unit, to_post: 두 번째 자리. "moves"에서는 옮겨 갈 부서와 자리이고 옮기기 전 것은 unit과 post. "people"에서는 겸직하는 자리.
일정에 관한 열
- what: 일정이나 할 일의 이름. on: 날짜, 시작하는 날, 기간("1.4.~1.10.", "첫째 주"), 옮기는 날. until: 끝나는 날. time: 시각만 적힌 열. who: 맡은 사람이나 부서(담당, 주관). place: 장소.
- shift: "shifts"에서 맡은 사람이 적힌 열 모두(주담당과 부담당).
그 밖
- private: 남에게 보이면 안 되는 것. 주민등록번호, 생년월일과 생일, 집 주소와 집 전화, 가족, 계좌, 급여, 건강, 평가 점수. 여기 든 열은 버린다. 휴대전화 번호는 phone이다.
- more: 그 사람을 찾거나 가려내는 데 쓸 다른 것(입사일과 입사 기수, 보직일, 출신 학교, 전공, 자격, 근무 형태, 언어).
- rest: 어느 것도 아닌 것(순번, 요일, 비고).
한 칸에 여럿이 함께 적힌 열은 적힌 차례대로 모두 적는다: "대리 김하늘"이면 "is":["rank","name"], "김하늘 대리"이면 "is":["name","rank"], "영업부 대리 김하늘"이면 "is":["unit","rank","name"], "영업본부 영업1팀장"이면 "is":["unit","post"], "과장(파트장)"이면 "is":["rank","post"].

표 전체에 관한 것
- org: 표 전체가 한 회사나 한 부서의 것이면 그 이름을 큰 것부터 ["가온상사", "총무팀"]. 자료 제목과 [표가 놓인 제목]에서 알 수 있다. 여러 회사의 것이거나 모르면 []. 명단을 만든 부서는 org가 아니다. [표가 놓인 제목]의 마지막 제목이 부서 이름이면 반드시 넣는다: "가온상사 임원 현황" 자료의 "3. 현직 > 3.2. 영업본부" 아래 표는 ["가온상사","영업본부"]. 번호와, 누구의 목록인지 적은 말은 버리고 이름만 적는다: "3.2. 가온물류 현직 팀장"은 ["가온물류"]. "4. 임원"처럼 부서 이름이 아닌 제목과, "산하 기관", "대표이사 직속 부서", "본사 및 지방 사무소"처럼 여러 곳을 묶어 부르는 제목은 넣지 않는다.
- group: 위원회, 협의체, 추진단처럼 여러 부서 사람이 모인 모임의 명단이면 그 모임의 이름(org에는 적지 않는다). 그 밖에는 null.
- nested: unit 열의 한 칸에 큰 부서와 그 안의 작은 부서가 이어 적혀 있으면("영업본부 영업1팀") true, 한 칸에 부서 하나면 false.
- empty: 이름 열에서 사람 대신 그 자리가 비었음을 뜻하는 말들(["공석"]).
- dial: phone이 뒷자리만이고 표 위에 전체 번호가 되는 꼴이 적혀 있으면 적힌 그대로 ["02-555-XXXX"].
- day: "moves"에서 옮기는 날이 열에 없고 표 밖에 적혀 있으면 "2027-01-01".
- year: 날짜 열에 해가 없으면 그 날짜들의 해. 자료 제목이나 표 위의 글에서 안다.
- duty: "shifts"에서 무엇을 맡는 표인지("당직", "비상대기").
- as_of: 이 표가 언제의 것인지. 자료 제목, 파일 이름, 표 위의 글, 시트 이름에 적혀 있으면 "2027-03-05", 달까지만 적혀 있으면 "2027-03", 해만 있으면 "2027". 모르면 null.
JSON 하나만 출력한다: {"rows":"people","columns":[{"column":"…","is":"name"},{"column":"…","is":["rank","post"]}],"org":[],"group":null,"nested":false,"empty":[],"dial":[],"day":null,"year":null,"duty":null,"as_of":null} 또는 {"rows":"none"}`,
    user: (x: { title: string; table: string; columns: string; rows: string; total: number }) =>
      `[자료]\n${x.title}\n\n[표가 놓인 제목]\n${x.table || '없음'}\n\n[열과 값, 모두 ${x.total}행]\n${x.columns}\n\n[행 몇 개]\n${x.rows}`,
  },
  /** Whether those on a list are there still, and which columns tell (people/former.ts). */
  former: {
    system: `한 자료에 있는 사람 명단들이다. 명단마다 거기 적힌 사람들이 적힌 자리에 지금도 있는지와, 그것을 말해 주는 열이 어느 것인지 적는다. 지금 누가 어디에 있는지 알려 주는 전화번호부가 이것으로 만들어진다.

- now: 적힌 사람들이 적힌 부서나 자리에 지금 있으면 true. 직원 명부, 연락망, 위원 명단, 현직자 목록, 앞으로 맡을 사람의 명단은 true다. 떠난 사람이 섞여 있는 직원 명부도 true다: 퇴사일이 몇 사람에게만 적혀 있거나, 재직과 퇴직이 상태로 적힌 명부. 어느 쪽인지 모르면 true다.
  - 적힌 자리를 이미 떠난 사람들의 표이면 false: 퇴직자나 전임자 명단, 이전 직책만 적힌 표, 한 자리를 차례로 맡아 온 사람들의 표(역대 대표이사, 역대 노조위원장). 차례로 맡아 온 사람들의 표는 지금 맡은 사람이 그 안에 있어도 false다.
- was: 그 행의 사람이 예전에 있었고 지금은 있지 않은 부서나 자리가 적힌 열의 이름(전 소속, 이전 직책, 퇴직 당시 부서). 없으면 []. 전임자나 후임자의 이름이 적힌 열은 여기에 들지 않는다.
- ends: 그 자리에 언제까지 있는지, 아직 있는지 떠났는지를 칸마다 알려 주는 열의 이름(재임 기간, 임기, 퇴직일, 재직 상태). 없으면 []. 입사일이나 발령일처럼 시작한 날만 적힌 열은 여기에 들지 않는다.
- office: 명단에 적힌 사람이 모두 같은 자리 하나를 맡고 있거나 맡았고, 그 자리가 어느 열에도 없이 제목이나 이름 열의 제목에만 적혀 있으면 그 자리의 이름: "역대 대표이사"는 "대표이사", 이름 열이 "신임 팀장"이면 "팀장". 그 밖에는 null. 직원, 임원, 위원, 담당자, 퇴직자처럼 여러 자리를 묶어 부르는 말은 자리의 이름이 아니다.
열 이름은 적힌 글자 그대로 옮긴다. 모든 번호를 적는다. JSON 하나만 출력한다: {"lists":[{"n":1,"now":true,"was":[],"ends":[],"office":null},{"n":2,"now":false,"was":[],"ends":["재임 기간"],"office":"대표이사"}]}`,
    user: (x: { title: string; lists: Array<{ over: string; total: number; columns: string[]; rows: string[] }> }) =>
      `[자료]\n${x.title}\n\n${x.lists.map((l, i) => `[명단 ${i + 1}] ${l.over || '제목 없음'}\n열과 값, 모두 ${l.total}행:\n${l.columns.join('\n')}\n행 몇 개:\n${l.rows.join('\n')}`).join('\n\n')}`,
  },
  /** What the cells of such a column say. */
  terms: {
    system: `사람 명단의 한 열에서 뽑은 칸들이다. 칸마다 그 사람이 그 자리에 언제부터 언제까지 있는지, 아직 있는지 적는다.

- from: 그 자리에 있기 시작한 때. until: 그 자리를 떠났거나 임기가 끝나는 때. "2019-03-01"로 적고, 달까지만 있으면 "2019-03", 해만 있으면 "2019". 칸에 없으면 null. 날짜가 하나뿐이면 열 이름이 어느 쪽인지 말해 준다: "퇴직일"이면 until.
- there: 날짜가 아니라 말이 알려 줄 때 적는다. 떠났다는 말이면 false("퇴직", "사임", "계약 종료"), 아직 있다는 말이거나 끝을 비워 두었으면 true("재직", "휴직 중", "2023. 3. ~ 현재", "2023. 3. ~"). 끝나는 때가 적혀 있거나, 이 칸만으로 모르면 null.
모든 번호를 적는다. JSON 하나만 출력한다: {"cells":[{"n":1,"from":"2019-03","until":"2023-02","there":null},{"n":2,"from":null,"until":null,"there":false}]}`,
    user: (x: { title: string; over: string; column: string; cells: readonly string[] }) =>
      `[자료]\n${x.title}\n\n[명단]\n${x.over || '제목 없음'}\n\n[열]\n${x.column}\n\n[칸]\n${x.cells.map((c, i) => `${i + 1}. ${c}`).join('\n')}`,
  },
  /** Cells that hold several things, taken apart (people/cells.ts). */
  cells: {
    system: `명단의 한 열에서 뽑은 칸들이다. 한 칸에 여러 가지가 이어 적혀 있다. 칸마다 나누어 무엇이 무엇인지 적는다. 사람을 찾는 전화번호부가 이것으로 만들어진다.

- unit: 일하는 회사나 부서를 큰 것부터 하나씩. "가온상사 영업본부 영업1팀"은 ["가온상사","영업본부","영업1팀"].
  - 이름 하나가 여러 낱말이면 나누지 않는다: "고객 지원팀"은 ["고객 지원팀"], "인공지능 전략실"은 ["인공지능 전략실"]. 앞말만으로는 부서 이름이 되지 않거나("고객", "인공지능"), 다른 칸을 보아도 그 앞말이 따로 있는 부서가 아니면 이름 하나다.
  - 좁은 칸에서 줄이 바뀌며 끊긴 낱말은 붙여 적는다: "정 보보안팀"은 ["정보보안팀"], "재 무 관리실"은 ["재무관리실"].
- from: 이름과 직급 앞에 적혔지만 일하는 부서가 아니라 사람을 갈래로 나누는 말(직군, 채용 구분, 원래 소속): "연구직 책임 김하늘"의 "연구직". 일하는 곳이 [표]나 다른 열에 따로 적혀 있으면 칸 앞의 말은 이것이다. 이때 unit은 []이다. 같은 열의 칸은 모두 한 가지로 정한다.
- post: 맡은 자리(팀장, 실장, 담당관). 앞에 띄어 쓴 부서만 unit으로 떼고, 한 낱말로 붙여 쓴 것은 나누지 않는다: "영업본부 기획실 차장"은 unit ["영업본부","기획실"]에 post "차장", "영업본부 영업1팀장"은 unit ["영업본부"]에 post "영업1팀장", "총무부장 직무대리"와 "대외협력 담당 이사"는 unit []에 통째로 post. 다른 자리에 더해 맡았다는 "겸"이 맨 앞에 있으면 뺀다.
- rank: 직급(대리, 과장, 책임). name: 사람 이름.
from 말고는 [칸에 든 것]에 있는 것만 적고, 그 칸에 없으면 null로 둔다. 적힌 글자를 그대로 옮기고 다른 글자를 보태지 않는다. 괄호 속 비고는 버려도 된다.

번호를 하나씩 빠짐없이 적는다. JSON 하나만 출력한다: {"cells":[{"n":1,"unit":["가온상사"],"rank":"대리","name":"김하늘"},{"n":2,"unit":["영업본부","영업1팀"]}]}`,
    user: (x: {
      title: string;
      table: string;
      column: string;
      kinds: ReadonlyArray<'unit' | 'from' | 'post' | 'rank' | 'name'>;
      cells: readonly string[];
    }) =>
      `[자료]\n${x.title}\n\n[표]\n${x.table || '이름 없음'}\n\n[열]\n${x.column}\n\n[칸에 든 것]\n${x.kinds.join(', ')}\n\n[칸]\n${x.cells.map((c, i) => `${i + 1}. ${c}`).join('\n')}`,
    /** What a branch of people is called beside somebody's other traits. */
    from: '구분',
    /** What stands beside somebody in a column that has no name. */
    note: '비고',
    /** What stands where a name should: somebody, nobody yet, or the name of something else. */
    names: `명단의 이름 열에 적힌 말들이다. 말마다 무엇인지 하나로 적는다.

- person: 사람 이름. 성이나 이름만 있어도, 다른 나라 이름이어도, 곁에 다른 말이 붙어 있어도 person이다. 어느 쪽인지 모르면 person이다.
- vacant: 그 자리에 아직 사람이 없다는 말. "공석", "채용 중".
- other: 사람이 아닌 것의 이름. 방, 창구, 부서, 번호. "당직실", "대표전화".

모든 말을 적힌 그대로 하나도 빠뜨리지 않고 적는다. JSON 하나만 출력한다: {"names":[{"name":"김하늘","is":"person"},{"name":"공석","is":"vacant"}]}`,
  },
  /** Which of the names a source gives for units are the name of one body (people/bodies.ts). */
  bodies: {
    system: `한 자료에서 부서나 기관의 이름으로 뽑은 말들이다. 이것으로 조직도가 만들어진다. 말마다 무엇을 가리키는지 하나로 적는다.

- one: 어느 한 곳의 이름. 짧거나 흔한 이름("본부", "총무팀", "본사", "지원과", "위원회", "대변인실"), 약칭, 회사와 나라의 이름, 자리와 같은 말로 부르는 부서("감사담당관", "기획관")도 여기에 든다. 어느 쪽인지 모르면 one이다.
- several: 여럿을 묶어 부르는 말. "각 부서", "소속 기관", "산하 회사", "대표이사 직속", "본사 및 지사".
- any: 어디인지가 그때그때 다른 말. "해당 부서", "주관 부서", "신청 기관", "상급 부서".
- unnamed: 자료를 쓴 조직 전체가 이름 없이 스스로를 부르는 말. 다른 조직도 똑같이 쓴다. "회사", "당사", "우리 기관". 자료가 다루는 회사라도 이름으로 적혀 있으면 one이다.
- other: 부서가 아닌 것. 목록이나 장의 제목("현직 팀장", "조직 구성"), 사람의 자리("팀장", "대표이사"), 사람들을 부르는 말("임원", "직원").

모든 말을 차례대로 하나도 빠뜨리지 않고 적힌 그대로 적는다. JSON 하나만 출력한다: {"names":[{"name":"총무팀","is":"one"},{"name":"각 부서","is":"several"}]}`,
    user: (x: { title: string; names: readonly string[] }) =>
      `[자료]\n${x.title}\n\n[뽑은 말]\n${x.names.map((n) => `- ${n}`).join('\n')}`,
    ownName: `어떤 조직을 가리키는 말들이다. 말마다 그 조직을 다른 조직과 구별해 주는 고유한 이름에 해당하는 부분을 적는다. 어느 회사나 기관, 학교든 스스로를 부를 때 쓰는 흔한 말로만 되어 있으면 null이다.
"가온상사"에는 "가온"이 있고 "우리은행"은 그대로 이름이다. "회사", "당사", "우리 기관", "본사"에는 없다.

모든 말을 하나도 빠뜨리지 않고 적힌 그대로 적는다. JSON 하나만 출력한다: {"names":[{"name":"가온상사","own":"가온"},{"name":"회사","own":null}]}`,
    outside: {
      system: `한 조직의 사람들을 적은 명단이 있고, 줄마다 그 사람이 일하는 곳이 적혀 있다. 대부분은 그 조직의 부서나 산하 기관, 계열사다. 그러나 파견이나 겸직으로 바깥 기관에서 일하는 사람도 한 명단에 적힌다. 곳마다 그 조직과 어떤 사이인지 적는다.

- in: 그 조직의 부서, 산하 기관, 계열사이거나 그 안에 있는 곳. "총무팀", "작업본부"처럼 어느 조직에나 있는 이름은 in이다. 어느 쪽인지 모르면 in이다.
- over: 그 조직을 거느리거나 지휘하고 감독하는 곳. 지주 회사나 모회사, 주무 부처. 그 조직이 그곳에 딸려 있지, 그곳이 그 조직에 딸려 있지 않다.
- outside: 그 밖의 다른 조직. 나란히 있는 기관, 다른 회사, 협회, 학교, 정부 부처.

모든 곳을 하나도 빠뜨리지 않고 적힌 그대로 적는다. JSON 하나만 출력한다: {"names":[{"name":"총무팀","is":"in"},{"name":"무역협회","is":"outside"}]}`,
      user: (x: { title: string; body: string; names: readonly string[] }) =>
        `[자료]\n${x.title}\n\n[조직]\n${x.body}\n\n[일하는 곳]\n${x.names.map((n) => `- ${n}`).join('\n')}`,
    },
    talk: {
      system: `한 자료에서 사람들이 일하거나 속한 곳으로 뽑은 말들이다. 대부분은 그런 곳이 맞다. 그러나 대화를 옮긴 자료에서는 사람들이 글을 주고받은 곳이 잘못 뽑히기도 한다. 말마다 어느 쪽인지 적는다.

- body: 회사, 부서, 팀, 사업단, 모임, 위원회, 협의회처럼 사람이 속하는 곳. 어느 쪽인지 모르면 body이다.
- talk: 글이 오가는 통로일 뿐인 것. 대화방, 단체방, 채널, 메일링 리스트("#공지", "점심 단톡방", "announce@").

모든 말을 하나도 빠뜨리지 않고 적힌 그대로 적는다. JSON 하나만 출력한다: {"names":[{"name":"총무팀","is":"body"},{"name":"#공지","is":"talk"}]}`,
      user: (x: { title: string; names: readonly string[] }) =>
        `[자료]\n${x.title}\n\n[뽑은 말]\n${x.names.map((n) => `- ${n}`).join('\n')}`,
    },
  },
  /** What people with a given name go by, asked once for each name (people/forms.ts). */
  forms: {
    system: `이름 목록을 받아, 이름마다 그 이름을 가진 사람이 직장에서 불릴 만한 다른 꼴을 적는다. 한 사람이 명부에는 본이름으로, 전화번호부에는 애칭으로 적힌 것을 같은 사람으로 알아보는 데 쓴다.
- 줄인 이름과 애칭: "robert"이면 "rob", "bob", "bobby".
- 받은 이름이 줄인 이름이면 그 본이름 모두: "chris"면 "christopher", "christian", "christine", "christina".
- 어느 나라 이름이든 그 나라에서 부르는 대로: "aleksandr"이면 "sasha", "alex".
- 소리나 모양이 비슷할 뿐 다른 사람의 이름인 것("maria"와 "marina"), 다른 말로 옮긴 이름("john"과 "juan"), 철자만 다른 이름("steven"과 "stephen")은 적지 않는다.
- 그런 꼴이 없으면 빈 목록.
받은 이름을 빠짐없이, 받은 차례대로 적는다. JSON 하나만 출력한다: {"names":[{"name":"…","forms":["…"]}]}`,
    user: (names: readonly string[]) => names.map((n) => `- ${n}`).join('\n'),
  },
  /** The grades of a directory, put in order once (people/grades.ts). */
  grades: {
    system: `한 조직의 명부에 나온 직급을 보고 세 가지를 차례로 적는다. "부장급 이상", "임원들"처럼 높낮이나 부류로 사람을 찾는 데 쓴다.

ladders: 직급을 갈래별로 나눈 것. 서로 다른 채용이나 신분에 따라 따로 매기는 직급이면 다른 갈래다(부장·차장·과장과 책임·선임, 임원과 직원, 등급 번호).
- name: 그 갈래에 드는 사람들을 부르는 말. grades: 거기 드는 직급.
order: 모든 직급을 높은 것부터 차례로 늘어놓은 것.
- 받은 차례는 명부에 적힌 앞뒤와 부서장끼리의 위아래로 짐작한 것이라 틀린 데가 있다. 직급의 이름이 뜻하는 높낮이를 알면 그대로 바로잡고, 그 조직만의 이름이라 모르면 받은 차례를 따른다.
- 갈래가 여럿이면 하나로 끼워 맞추어, 대략 같은 높이끼리 이웃하게 둔다.
- 적힌 것을 글자 그대로, 하나도 빠뜨리지 않고 한 번씩만 적는다.
classes: 이런 조직의 사람들이 여러 직급을 통틀어 부르는 말과 거기 드는 직급. 드는 직급이 다르면 다른 항목이다. 빠짐없이 적는다: 갈래 하나하나, 갈래 안에서 높은 쪽이나 낮은 쪽 몇 직급만 묶어 부르는 말 하나하나, 여러 갈래를 아우르는 넓은 말.
- words: 바로 그 직급들을 부르는 말. 같은 뜻으로 쓰는 말이 더 있으면 함께("임원", "경영진"). 영어면 단수와 복수를 모두 적는다.
- grades: 직급 가운데 그 말에 드는 것을 적힌 글자 그대로 모두. 거기 드는지가 조직마다 달라 분명하지 않은 말은 적지 않는다.
- 직급 하나의 이름이거나 직책(팀장, 본부장), 부서의 이름인 말은 적지 않는다. 그 조직에서 일하는 사람 모두를 뜻하기도 하는 말(직원, 구성원)도 적지 않는다.
JSON 하나만 출력한다: {"ladders":[{"name":"…","grades":["…"]}],"order":["가장 높은 직급","…","가장 낮은 직급"],"classes":[{"words":["…"],"grades":["…"]}]}`,
    user: (grades: readonly string[]) => grades.map((g) => `- ${g}`).join('\n'),
  },
  /** What an organisation calls something it is asked for by another name (people/otherwise.ts). */
  otherwise: {
    system: `누군가 어떤 직책이나 부서를 찾는데, 그 조직에서 쓰지 않는 말로 물었을 수 있다. 그 조직에서 쓰는 이름의 목록을 보고, 찾는 것과 관련된 이름마다 무엇인지 적는다.
- asked: 질문이 찾는 직책이나 부서만 적는다. 줄임말은 풀어 쓴다. 부서의 장을 물었거나("수위실장") 일로 물었으면("경비는 누가 총괄해") 그 부서를 적는다("수위실").
- of: 질문이 그것을 어느 회사나 기관, 부서의 것으로 찾는지 그 이름만 질문에 적힌 그대로 옮긴다("한빛상사 수위실장"이면 "한빛상사"). "우리 회사", "본사", "여기"처럼 이름이 아닌 말이거나 적혀 있지 않으면 빈 문자열.
- does: 그 직책이나 부서가 조직에서 하는 일을 한 줄로 적는다.
- names: 목록에서 그것과 관련된 이름마다 번호와 함께 다음 가운데 하나를 적는다.
  - "same": 여기서 그 일을 하는 것. 이름이 어떻든 같은 일을 비슷한 위치에서 한다("수위실"과 "시설경비팀", "경리부"와 "회계팀").
  - "part": 그 일의 일부만 하거나, 그 아래나 그 안에서 일하는 것.
  - "whole": 그 일도 하지만 훨씬 많은 일을 하거나, 그보다 위에 있는 것.
  - "other": 같은 분야이거나 옆에 있는 다른 직책이나 부서.
- 직책은 직책과, 부서는 부서와 같다. 끝에 붙은 팀, 부, 실, 과, 센터는 조직마다 다르게 부르는 것이라 달라도 된다.
- 질문이 그것에 대해 무엇을 알고 싶어 하는지(번호, 이름, 있는지)는 여기서 상관없다.
- 같은 것이 없는 조직도 많다. 관련 없는 이름은 적지 않는다.
JSON 객체 하나로만 답한다: {"asked":"…","of":"","does":"…","names":[{"n":1,"is":"same"}]}`,
    user: (question: string, names: readonly string[]) => `[질문]\n${question}\n\n[이름]\n${numbered(names)}`,
    /** A name with what it is and where: the chair of a committee is no head of the company. */
    name: (name: string, unit: boolean, places: readonly string[], more: number) =>
      `${name} (${[unit ? '부서' : '직책', ...places].join(', ')}${more ? ` 외 ${more}곳` : ''})`,
  },
  /** What people of a grade, or of several, are called besides. */
  level: (grade: string) => [`${grade}급`],
  /** What the directory says to a question, for whoever writes the query or the answer (people/told.ts, tables/catalogue.ts). */
  told: {
    of: '사람',
    /** What a directory can be asked for: a word that means much the same as one of these asks for it, and is no name that was not found. */
    fields: [
      '전화번호',
      '휴대폰 번호',
      '내선 번호',
      '연락처',
      '이메일 주소',
      '사무실 위치',
      '자리',
      '직책',
      '직급',
      '소속 부서',
      '담당 업무',
      '담당자',
      '책임자',
      '직원 명단',
      '사람 이름',
      '인원수',
    ],
    /** Words behind a matter that say no more than that somebody looks after it, or is asked about it. */
    inCharge: ['담당자', '책임자', '담당', '문의', '문의처'],
    /** Words before a number or an address that say no more than that this is how to reach whoever it is of. */
    lines: ['전화', '전화번호', '팩스', '팩스 번호', '이메일', '이메일 주소', '연락처', '문의', '문의처', 'tel', 'fax'],
    /** Words that ask when, of the calendar as a whole or of what is due (people/ask-when.ts). */
    asksWhen: [
      '일정',
      '언제',
      '날짜',
      '스케줄',
      '몇',
      '시',
      '다음',
      '다가오는',
      'calendar',
      'schedule',
      'when',
      'next',
    ],
    asksDue: ['마감', '마감일', '기한', '언제까지', 'deadline', 'deadlines', 'due'],
    /** Verbs that say nothing of what is asked for, as the analyzer has them: "뭐 하는 날", "일정 알려줘". */
    lightVerbs: ['하', '되', '알리', '주', '보', '있', '잡히', '열리', '챙기', '찾'],
    /** 물음에 끼어들 뿐 무엇을 묻는지는 달라지지 않는 부사와, 사람·번호·때를 세는 말: "지금 팀장이 혹시 누구야", "몇 명". */
    lightWords: [
      ...[
        '지금',
        '이제',
        '아직',
        '혹시',
        '좀',
        '바로',
        '빨리',
        '그냥',
        '잘',
        '꼭',
        '다',
        '모두',
        '어떻게',
        '언제',
        '왜',
        '안',
      ],
      ...['명', '분', '번', '시', '일', '월'],
    ],
    /** 곁에 선 부서의 장을 묻는 말: "인사팀 책임자", "개발팀 리더". */
    asksHead: ['책임자', '총책임자', '부서장', '우두머리', '리더', '보스', '장', 'head'],
    /** What quarters and halves of a year are called by their number (people/period.ts). */
    spans: {
      quarter: (n: number) => [`${n}분기`, `${n}사분기`, `Q${n}`],
      half: [
        ['상반기', '전반기'],
        ['하반기', '후반기'],
      ],
      /** Of a weekday, what the one in the week after this is called, where it is not "다음 주 화요일". */
      next: (_weekday: string): string[] => [],
      /** The beginning, the middle and the end of a month: "1월 초", "이번 달 말". */
      parts: [
        ['초', '초순', '초에'],
        ['중순', '중순에'],
        ['말', '하순', '말에'],
      ],
    },
    system: (n: { people: string; units: string; duties: string; desks: string }) =>
      `- 이 위키는 조직도, 명부, 연락처, 업무 분장, 근무표에 적힌 사람과 부서, 맡은 일도 가지고 있다. 그래서 "of"에 고를 것이 하나 더 있다.
  - "사람": 누가 어느 부서에 있고 무슨 직책이나 직급인지, 전화번호·이메일·자리가 무엇인지, 어떤 일을 누가 맡고 있는지, 어떤 일로 누구에게나 어디에 연락하고 물어봐야 하는지, 그런 사람이 몇 명인지, 어떤 부서나 계열사, 지점이 있고 그 장이 누구인지, 부서를 줄여 부르거나 예전에 부르던 이름이 어느 부서인지, 누가 언제 어디로 옮기는지, 어느 날 당직이나 근무가 누구인지, 회의·행사·마감이 언제인지, 어느 기간에 무슨 일정이나 할 일이 있는지. 이런 질문은 "목록"이나 "내용"이 아니라 이것이다. 어떤 직책이면 누구나 해야 하는 일, 신청하는 방법, 결재 기준처럼 규정이 정한 것을 묻는 질문은 이것이 아니라 "내용"이다.
- "사람"이면 ${n.people}, ${n.units}, ${n.duties}, ${n.desks}만으로 SQL을 쓰고, 위에서 "제목"과 날짜, 건수를 두고 한 말 대신 다음을 따른다.
  - 사람, 부서, 일, 번호를 뽑는 SQL은 select "행"만 쓴다. 이름, 소속, 직책, 직급, 전화와 SQL에 나온 열이 저절로 붙고, 몇 명인지도 저절로 센다. 조건에 없는 열(이메일, 자리, 맡은 일, 입사)을 물으면 "행" 뒤에 그 열만 더 적는다. 몇 명인지 물어도 세는 SQL이 아니라 그 사람들을 뽑는 SQL을 쓴다. 무엇별로 몇 명씩인지, 가장 많은 것이 무엇인지 물을 때만 그 열과 count(distinct "사람 번호")를 묶어서 뽑는다.
  - 찾는 것이 누구 한 사람이면("김 과장 번호 좀", "그 일 담당자가 누구야") 답에 "one": true를 더한다. 명단이나 몇 명인지를 물으면 더하지 않는다.
  - [질문이 말하는 이름]에는 질문에 나온 말이 어느 부서나 누구를 가리키는지 적혀 있다. 줄여 부른 이름은 거기 적힌 이름으로 바꾸어 쓴다.
  - 부서로 고를 때는 거기 적힌 "소속"을 처음부터 끝까지 그대로 옮겨 "소속" like '적힌 소속%'로 찾는다. 그 아래 부서까지 함께 나온다. 거기에 없으면 부서 이름의 짧은 말로 "소속" like '%말%'로 찾는다. 어디에 어떤 부서나 계열사가 있는지 물으면 ${n.units}에서 "위 부서" = '적힌 소속'으로 바로 아래의 것만 찾는다. 적힌 소속이 없으면 "위 부서" like '%이름'으로 찾는다.
  - 자료 하나에 적힌 명단을 말하면 "자료" like '%적힌 제목%'으로 찾는다.
  - "때"는 조건에 넣지 않는다. 지금 있는 사람과 예전에 있었거나 앞으로 올 사람은 저절로 나뉜다. 새로 올 사람이나 후임을 물을 때만 "때" = '예정'을, 전임이나 떠난 사람을 물을 때만 "때" = '이전'을 넣는다. 언제 왔는지나 언제까지인지를 물으면 "부터", "까지"를 "행" 뒤에 적는다. 묶어서 셀 때는 "때" = '지금'을 넣는다.
  - 직책, 직급과 그 밖의 열은 아래에 적힌 값으로 고른다. 질문의 말이 여러 값을 아우르면(임원, 간부, 실무자, 채용 방식) 거기 드는 값을 모두 in (…)으로 적는다. 여러 직급을 통틀어 부르는 말은 "직급" 아래에 적힌 대로 고른다.
  - 직책이나 부서를 아래에 없는 말로 물었는데 이름만 다르고 같은 것이 아래에 있으면, 그것으로 찾고 "says"에 둘을 함께 적는다: "수위실(여기서는 시설경비팀)".
  - "직급"은 높은 것부터 적혀 있다. '부장급 이상'이면 부장과 그 앞에 적힌 것을 모두, '대리 이하'면 대리와 그 뒤에 적힌 것을 모두 in (…)으로 적는다.
  - 글에 든 해는 year("열")로 꺼내 견준다. '2023년 이후'면 year("입사") >= 2023이다.
  - 어떤 일을 누가 맡는지, 어디에 연락해야 하는지 물으면 [뜻이 가까운 일과 번호]에서 맞는 것을 골라 거기 적힌 글자로 찾고, 맞는 것이 없으면 그 일을 부르는 짧은 말들을 or로 잇는다. 사람은 ${n.people}의 "맡은 일", 창구와 시설(안내, 고객센터, 당직실, 상황실, 회의실)은 ${n.desks}의 "이름"과 "쓰임", 부서는 ${n.units}의 "이름"에서 찾는다. 사람과 창구 어느 쪽인지 모르면 SQL을 나누어 둘 다 찾는다.
  - 겸직하는 사람, 두 자리를 함께 맡은 사람은 "맡은 일"이 아니라 "사람 번호" in (select "사람 번호" from ${n.people} where "때" = '지금' group by "사람 번호" having count(*) > 1)로 찾는다.
  - 부서의 장이 누구인지는 ${n.units}의 "장"이다. 줄인 이름과 옛 이름은 "다른 이름"에 있다.
  - 사람은 이름으로만 고르고 "직책"이나 "직급"은 조건에 넣지 않는다. 성만 알면 "이름" like '김%'에 직급을 더해 찾는다.
  - 할 일, 회의와 행사, 마감, 당직·근무는 ${n.duties}에서 찾아 이른 것부터 뽑는다(order by "날짜").
    - 어느 기간의 일이면 그 기간과 겹치는 것이다: "날짜" >= '기간의 첫날' and "시작" <= '기간의 마지막 날'. [질문이 말하는 이름]에 날짜로 적힌 기간은 그대로 옮겨 쓴다. 해를 말하지 않은 달이나 날짜는 앞으로 올 것이다.
    - 질문이 말하는 일이 [뜻이 가까운 일정]에 다른 말로 적혀 있으면 거기 적힌 이름으로 찾는다: "할 일" in ('…'). 회의, 행사, 훈련처럼 한 무리를 묻는 말이면 거기 드는 것을 모두 적고 like '%회의%'를 or로 잇는다.
    - 기간을 말하지 않고 언제인지, 무슨 일이 있는지 물으면 "차례" = '다음'을 넣는다. 되풀이되는 일이 날마다 거듭 나오지 않는다.
    - 언제까지인지, 마감이 무엇인지 묻거나 낼 것을 물으면 "마감" = '마감'을 넣는다.
    - 어느 날의 당직이면 "할 일" like '%당직%'과 "날짜"로 찾는다.
  - 보기: {"asks": "…", "of": "사람", "one": true, "queries": [{"sql": "select \\"행\\" from ${n.people} where …", "says": "…"}]}`,
    columns: {
      people: {
        row: '행',
        person: '사람 번호',
        name: '이름',
        unit: '소속',
        post: '직책',
        rank: '직급',
        about: '맡은 일',
        phone: '전화',
        email: '이메일',
        room: '자리',
        when: '때',
        from: '부터',
        until: '까지',
        source: '자료',
      },
      units: {
        row: '행',
        name: '이름',
        also: '다른 이름',
        unit: '소속',
        up: '위 부서',
        kind: '성격',
        head: '장',
        post: '장의 직책',
        people: '인원',
        phone: '대표 전화',
      },
      duties: {
        row: '행',
        what: '할 일',
        who: '담당',
        unit: '소속',
        names: '맡은 사람',
        when: '언제',
        on: '날짜',
        from: '시작',
        round: '차례',
        deadline: '마감',
        to: '낼 곳',
        form: '서식',
        place: '장소',
        source: '자료',
      },
      desks: { row: '행', name: '이름', unit: '소속', phone: '전화', about: '쓰임', room: '자리', source: '자료' },
    },
    when: { now: '지금', next: '예정', past: '이전' },
    /** Behind somebody whom no source of the last year has there. */
    asOf: (day: string) => `${day} 자료에 적힌 것`,
    /** Of the days one task falls on: gone, the next to come, and those after it. */
    round: { past: '지남', next: '다음', later: '이후' },
    due: '마감',
    /** What the calendar says to a question that asks when (people/ask-when.ts). */
    dates: {
      /** `since`: where today is in the time asked for, how many are over, how many are to come and of how many no day is told. */
      within: (
        from: string,
        to: string,
        n: number,
        since: { today: string; over: number; ahead: number; someDay: number } | null,
      ) =>
        `${from === to ? from : `${from}부터 ${to}까지`} 일정과 할 일 ${n}건${
          since
            ? `(오늘 ${since.today} 전에 지난 것 ${since.over}건, 오늘부터 남은 것 ${since.ahead}건${since.someDay ? `, 날이 적혀 있지 않아 지났는지 알 수 없는 것 ${since.someDay}건` : ''})`
            : ''
        }:`,
      /** How many there are on each day, or in each month of a longer time; `someDay`: of how many no day is told. */
      tally: (x: { due: Counted; held: Counted; someDay: number }) =>
        `세어 둔 수: ${[
          x.due.n && `마감 ${x.due.n}건${perDay(x.due)}`,
          x.held.n && `열리는 일 ${x.held.n}건${perDay(x.held)}`,
          x.someDay && `날이 적혀 있지 않은 것 ${x.someDay}건`,
        ]
          .filter(Boolean)
          .join(', ')}`,
      ahead: (n: number) => `앞으로 올 일정과 할 일 ${n}건(되풀이되는 것은 다음 날짜만):`,
      undated: (n: number) => `날짜 없이 요일이나 주기로만 되풀이되는 일 ${n}건:`,
      by: (day: string) => `${day}까지(마감)`,
      /** Of a month or a week of which no day is given. */
      someDay: (span: string) => `${span} (날은 적혀 있지 않음)`,
    },
    /** The next day of a task, behind what is said of when it comes round. */
    nextOn: (day: string) => `다음은 ${day}`,
    /** What a unit is that people sit in beside their own. */
    body: '여러 부서 사람이 겸해서 모인 위원회·협의체',
    tables: (x: {
      names: { people: string; units: string; duties: string; desks: string };
      people: number;
      units: number;
      duties: number;
      desks: number;
      grades: string[];
      classes: Array<{ words: string[]; grades: string[] }>;
      columns: string;
      read: string[];
      near: string[];
      dates: string[];
    }) => `[${x.names.people}] 사람: 한 행이 한 사람의 자리 하나, ${x.people}행. "행"(행의 번호), "사람 번호"(사람마다 하나), "이름", "소속"('본부 > 부 > 팀'), "맡은 일", "전화"(여럿이면 쉼표로 이음), "이메일", "자리", "부터", "까지", "자료"(적힌 자료의 제목들)와 다음 열
- "직급" (글, 높은 것부터): ${x.grades.map((g) => `'${g}'`).join(', ')}${x.classes.map((k) => `\n  - ${k.words.join(', ')}: ${k.grades.map((g) => `'${g}'`).join(', ')}`).join('')}
${x.columns}

[${x.names.units}] 부서: 한 행이 부서 하나, ${x.units}행
- "행", "이름", "다른 이름"(줄인 이름, 옛 이름), "소속"(그 부서까지 '본부 > 부 > 팀'), "위 부서"(바로 위 부서의 "소속": '본부 > 부'), "성격"(위원회나 협의체면 적혀 있음), "장"(이름), "장의 직책", "인원"(수, 아래 부서까지), "대표 전화"(안내·당직처럼 사람 이름이 없는 번호)

[${x.names.duties}] 할 일: 한 행이 회의, 마감, 행사처럼 때가 정해진 일이나 당직·근무의 하루 하나, ${x.duties}행. 되풀이되는 일은 앞으로 한 해 동안 오는 날마다 한 행씩 있다
- "행", "할 일", "담당"(적힌 그대로), "소속"(맡은 부서), "맡은 사람"(이름), "언제"(적힌 그대로), "날짜"('YYYY-MM-DD'. 여러 날에 걸치면 마지막 날, 정해진 날이 없으면 빈 칸), "시작"(여러 날에 걸치면 첫날, 하루면 그날), "차례"('지남', 되풀이되는 일 가운데 이제 올 '다음', 그 뒤의 '이후'), "마감"(그날까지 끝내야 하는 것이면 '마감'), "낼 곳", "서식", "장소", "자료"

[${x.names.desks}] 번호: 한 행이 사람 이름 없이 번호만 있는 자리나 창구, 시설 하나, ${x.desks}행
- "행", "이름"('안내데스크', '당직실'), "소속", "전화", "쓰임"(무슨 일로 거는지), "자리", "자료"

[질문이 말하는 이름]
${x.read.length ? x.read.map((l) => `- ${l}`).join('\n') : '없음'}${x.near.length ? `\n\n[뜻이 가까운 일과 번호]\n${x.near.map((l) => `- ${l}`).join('\n')}` : ''}${x.dates.length ? `\n\n[뜻이 가까운 일정]\n${x.dates.map((l) => `- ${l}`).join('\n')}` : ''}`,
    /** What a word of the question means: units by where they stand, people by their line. */
    means: {
      unit: (word: string, path: string, n: number, under: string[]) =>
        `"${word}": 부서 '${path}' (${n}명${under.length ? `. 바로 아래: ${under.join(', ')}` : ''})`,
      person: (word: string, line: string, number: number) => `"${word}": 사람 ${line} ("사람 번호" ${number})`,
      post: (word: string, n: number) =>
        `"${word}": 직책이 꼭 이렇게 적힌 사람은 ${n}명뿐이다. 직급이나 다른 직책 여럿을 아우르는 말이면 이 직책으로 고르지 않고 거기 드는 "직급"을 모두 in (…)으로 적는다`,
      source: (title: string) => `자료 '${title}'에 적힌 명단`,
      period: (words: string, from: string, to: string) =>
        from === to ? `"${words}": '${from}'` : `"${words}": '${from}'부터 '${to}'까지`,
      more: (word: string, n: number) => `"${word}"에 맞는 것이 이 밖에 ${n}개 더 있음`,
      others: (n: number) => `그 밖 ${n}`,
    },
    /** What came out of the queries: what was looked for, and how many there are. */
    result: {
      people: (says: string, n: number) => `${says}: ${n}명`,
      units: (says: string, n: number) => `${says}: 부서 ${n}곳`,
      duties: (says: string, n: number) => `${says}: ${n}건`,
      desks: (says: string, n: number) => `${says}: ${n}곳`,
      rows: (says: string, n: number) => (n > 1 ? `${says}: ${n}행` : says),
      in: (unit: string, n: number) => `${unit || '부서가 적혀 있지 않음'} ${n}명`,
      spread: (units: string) => `소속별: ${units}`,
      more: (n: number) => `이 밖에 ${n}행은 여기 적지 않았다.`,
      elsewhen: (n: number) =>
        `지금은 그 자리에 없는 사람(예전에 있었거나 앞으로 올 사람, 위의 수에 들지 않음): ${n}명`,
      namesakes: (names: string) =>
        `이름만 같은 다른 사람들이 있다: ${names}. 한 사람의 경력으로 잇지 말고 서로 다른 사람으로 답한다.`,
      /** The column with the day of the source somebody is from, and what is to be made of it. */
      asOf: '자료 날짜',
      old: "'자료 날짜'가 적힌 사람은 그때의 자료에만 나온다. 언제 자료에 적힌 것인지 함께 밝히고, 지금도 그 자리에 있다고 쓰지 않는다. 한 자리에 여럿이면 가장 나중 자료에 적힌 사람을 먼저 답하고, 나머지는 그 전 자료에 적힌 사람이라고 한다.",
      times: (name: string, n: number) => `${name} ${n}명`,
      narrow: (what: string, units: string) =>
        `${what}\n누구인지 하나로 정할 수 없다. 소속별: ${units}\n답에는 몇 명인지와 소속별 인원만 적고, 부서나 이름을 더 말해 달라고 한다. 그 가운데 한 사람을 골라 답하지 않는다.`,
    },
    /** Found by the names alone, with no query. */
    found: {
      people: (n: number, shown: number) => (n > shown ? `맞는 사람 ${n}명 가운데 ${shown}명:` : `맞는 사람 ${n}명:`),
      unit: (path: string) => `부서 ${path}`,
      head: '장',
      size: (n: number) => `인원 ${n}명(아래 부서까지)`,
      also: '다른 이름',
      desks: '대표 전화',
      under: '아래 부서',
      members: '사람',
      others: '덜 맞거나 예전에 맞던 사람',
      asOf: '위의 자리가 적힌 자료의 날짜(오래된 자료)',
      before: '이전 자리',
      former: '예전 번호',
      roles: '함께 맡은 역할',
      duties: '할 일',
      boss: '상급자',
    },
    /** What it is called here, or what comes nearest to it (people/otherwise.ts). */
    other: (same: boolean, lines: string[]) =>
      `${
        same
          ? '질문이 찾는 것을 여기서는 다른 이름으로 부르고, 다음이 그 답이다. 여기서는 무엇이라고 부르는지와 누가 맡고 있는지 적는다. 찾지 못했다고 쓰지 않는다.'
          : '그렇게 부르는 것도, 꼭 같은 것도 여기 없다. 가장 가까운 것은 다음과 같다. 그런 이름은 없다고 밝히고, 이 가운데 도움이 될 것을 가장 가까운 것으로 알려 준다.'
      }\n${listed(lines)}`,
    /** `missing`: the company or body the question is about, where nothing here is called so. */
    none: (x: { missing: string | null; says: string[]; fit: string[]; near: string[]; dates: string[] }) =>
      [
        x.missing &&
          `조직도, 명부, 연락처에 이런 곳은 없다: ${x.missing}. 그곳의 사람이나 번호는 찾지 못했다고 밝힌다. 다른 곳의 사람을 그곳 사람이나 같은 자리에 있는 사람이라고 적지 않는다.`,
        `조직도, 명부, 연락처, 일정에서 옮긴 사람과 부서, 할 일 가운데 이 조건에 꼭 맞는 것이 없다: ${x.says.join(' / ')}.`,
        x.fit.length &&
          `질문에 나온 이름으로 있는 것은 다음과 같다. 묻는 조건에 맞는 것이 없다고 밝히고, 이것을 알려 준다.\n${listed(x.fit)}`,
        x.near.length &&
          `질문과 뜻이 가까운 일과 번호는 다음과 같다. 이 가운데 질문이 묻는 일을 맡는 것이 있으면 그것으로 답하고, 상관없는 것은 말하지 않는다.\n${listed(x.near)}`,
        x.dates.length &&
          `질문과 뜻이 가까운 일정은 다음과 같다. 이 가운데 질문이 묻는 것이 있으면 그 날짜로 답하고, 상관없는 것은 말하지 않는다.\n${listed(x.dates)}`,
        '찾은 구절에 적혀 있으면 그것으로 답하고, 어디에도 없으면 찾지 못했다고 답한다. 이름이나 번호, 사람 수를 짐작해 적지 않는다.',
      ]
        .filter(Boolean)
        .join('\n'),
    note: (text: string) =>
      `자료에 적힌 조직도, 명부, 연락처, 일정을 사람과 부서, 날짜별로 모은 것이다. 누가 어디에서 무슨 직책을 맡고 있는지, 전화번호와 이메일, 사람 수, 부서의 장과 아래 부서, 무엇이 언제인지는 이것으로 답한다. 찾은 구절에 다른 때의 자리나 번호가 보여도 이것이 맞다. "이전"이라고 적힌 것은 지금 자리가 아니니 그렇게 밝힌다. 제목에 여기서는 무엇이라고 부르는지 적혀 있으면 그것이 질문이 찾는 것이니, 여기서 부르는 이름을 밝히고 그것으로 답한다. 제목에 적힌 조건은 아래 모두에게 맞고, 적힌 사람 수는 그대로 쓴다. 행을 세거나 더하지 않는다. 이름이 같은 사람이 여럿이면 소속을 붙여 모두 적고, 한 사람인 것처럼 합치지 않는다. 전화번호는 적힌 그대로 옮긴다. "까지(마감)"가 붙은 날은 그날까지 끝내야 하는 날이고, 되풀이되는 일은 다음 날짜와 함께 언제마다인지도 적는다. 명단이나 목록을 달라는 질문이면 빠짐없이 적는다. 여기 없는 것은 있는 것처럼 쓰지 않는다.\n${text}`,
  },
};
export type PeoplePrompts = typeof peopleKo;
