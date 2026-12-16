import { describe, expect, it } from 'vitest';
import { rewordings } from '../src/segment/reworded.ts';

describe('the words an amendment changed in a passage', () => {
  it('names what went and what stands in its place, in the order of the text', () => {
    const was =
      '“행정기관”이란 가람시, 시의회, 시직속기관, 소속기관, 각구청 및 그 산하 기관(사업소), 법령에 의하여 행정권한이 있거나 행정권한을 위임 또는 위탁받은 법인․단체 또는 기관을 말한다.';
    const now =
      '“행정기관”이란 가람시청, 시의회, 가람시 직할기관·사업소, 소속기관, 각구청 및 그 산하 기관(사업소), 공공기관, 법령에 의하여 행정권한이 있거나 행정권한을 위임 또는 위탁받은 가람시 소관 법인·단체 또는 기관을 말한다.';
    expect(rewordings(was, now)).toEqual([
      { out: '가람시', in: '가람시청' },
      { out: '시직속기관', in: '가람시 직할기관·사업소' },
      { out: '', in: '공공기관' },
      { out: '', in: '가람시 소관' },
    ]);
  });

  it('shows a clause moved inside a sentence at both of its places', () => {
    const was =
      '② 불법 주차 신고를 처리하는 직원은 신고자의 이름 또는 신고사진(목격자를 포함한다)이나 운영사의 영업 비밀을 다른 사람에게 알려서는 아니 된다.';
    const now =
      '② 불법 주차 신고를 처리하는 직원은 신고자(목격자를 포함한다)의 이름 또는 신고사진이나 운영사의 영업 비밀을 다른 사람에게 알려서는 아니 된다.';
    expect(rewordings(was, now)).toEqual([
      { out: '신고자의', in: '신고자(목격자를 포함한다)의' },
      { out: '신고사진(목격자를 포함한다)이나', in: '신고사진이나' },
    ]);
  });

  it('takes spacing, punctuation, middle dots and the place of a line break for no change', () => {
    expect(
      rewordings('민원 처리 담당자는 접수ㆍ처리 결과를 통지한다.', '민원처리 담당자는 접수·처리 결과를 통지한다'),
    ).toEqual([]);
    // The older file broke the sentence in the middle of a word; the newer one did not.
    expect(
      rewordings(
        '“처리주무부서”란 민원을 처리주무\n부서로 분류하는 권한을 가진 기관을 말한다.',
        '“처리주무부서”란 민원을 처리주무부서로 분류하는 권한을 가진 기관을 말한다.',
      ),
    ).toEqual([]);
  });

  it('does not name list items that only moved up a number', () => {
    const was =
      '1. “민원”이란 민원인이 처분을 요구하는 것을 말한다.\n2. “가람민원 콜센터”란 전화상담 창구를 말한다.\n3. “처리기간”이란 접수한 날부터 7일을 말한다.\n4. “통지”란 결과를 알리는 것을 말한다.';
    const now =
      '1. “민원”이란 민원인이 처분을 요구하는 것을 말한다.\n2. “처리기간”이란 접수한 날부터 10일을 말한다.\n3. “통지”란 결과를 알리는 것을 말한다.';
    expect(rewordings(was, now)).toEqual([
      { out: '“가람민원 콜센터”란 전화상담 창구를 말한다', in: '' },
      { out: '7일을', in: '10일을' },
    ]);
  });

  it('does not name an article or a form that kept its name and changed its number', () => {
    const was =
      '제38조(민원의 종결처리) ① 민원실장은 민원을 종결처리할 수 있다.\n【별지 제20호서식】 종결처리부는 민원실에 둔다.';
    const now =
      '제28조(민원의 종결처리) ① 민원총괄부서의 장은 민원을 종결처리할 수 있다.\n【별지 제15호서식】 종결처리부는 민원실에 둔다.';
    expect(rewordings(was, now)).toEqual([{ out: '민원실장은', in: '민원총괄부서의 장은' }]);
  });

  it('names the same change once, however often the clause makes it', () => {
    const was = '교통과는 계획을 세운다. 결과는 교통과는 보관한다. 그 뒤 교통과는 인가권자에게 통보한다.';
    const now = '교통정책과는 계획을 세운다. 결과는 교통정책과는 보관한다. 그 뒤 교통정책과는 인가권자에게 통보한다.';
    expect(rewordings(was, now)).toEqual([{ out: '교통과는', in: '교통정책과는' }]);
  });

  it('does not compare text laid out letter by letter', () => {
    expect(
      rewordings('제 목 내 용 조 치 할 사 항 감사기간 관리번호', '제 목 내 용 조 치 할 사 항 감사명 관리 번호'),
    ).toBeUndefined();
  });

  it('says a figure changed, and a few words taken out', () => {
    expect(
      rewordings(
        'The committee meets at least twice a year in the main office.',
        'The committee meets at least once a year.',
      ),
    ).toEqual([
      { out: 'twice', in: 'once' },
      { out: 'in the main office', in: '' },
    ]);
  });

  it('leaves a sentence put in or taken out to be told as a sentence', () => {
    const base = '제3조(점검 주기) 시설 점검은 매월 1회 실시한다. 결과는 다음 달 5일까지 보고한다.';
    const more = `${base} 점검 결과 미흡한 사항이 확인된 부서의 장은 통보를 받은 날부터 14일 이내에 개선 계획을 세워 감사관에게 제출하고 그 이행 결과를 분기마다 보고하여야 한다.`;
    expect(rewordings(base, more)).toEqual([]);
    expect(rewordings(more, base)).toEqual([]);
  });

  it('does not name a sentence written anew that kept a few of its words', () => {
    const was =
      '8. “고충민원”이란 민원인이 행정기관에 대하여 처분 등 특정한 행위를 요구하는 사항 중에서 불합리한 행정제도로 인한 불편의 해결을 요구하는 민원을 말한다.';
    const now =
      '8. “소극행정”이란 적극행정 운영규정 제2조제2호에 따른 공무원이 부작위 또는 직무태만 등 특정한 행위를 하지 아니하여 국민의 권익을 침해하는 것을 말한다.';
    const keep =
      '제2조(정의) 이 훈령에서 사용하는 용어의 뜻은 다음과 같다. 1. “민원”이란 민원인이 가람시 기관에 대하여 처분 등 특정한 행위를 요구하는 것을 말한다. ';
    expect(rewordings(keep + was, keep + now)).toEqual([]);
    // Nor the one word two unrelated sentences happen to differ by between words they share.
    const gone =
      '8. “고충민원”이란 불합리한 행정제도로 국민의 권리를 침해하거나 국민에게 불편을 주는 사항의 해결을 요구하는 민원을 말한다.';
    const come =
      '8. “소극행정”이란 공무원이 직무를 태만히 하여 국민의 권익을 침해하거나 국가 재정상 손실을 발생하게 하는 행위를 말한다.';
    expect(rewordings(keep + gone, keep + come)).toEqual([]);
  });

  it('leaves a text written anew to speak for itself', () => {
    expect(
      rewordings(
        '민원실에 2년 이상 근무한 자는 전보 시 우대한다.',
        '가람시 각 부서의 장은 민원 처리 담당자를 보호하기 위한 조치를 하여야 한다.',
      ),
    ).toBeUndefined();
    expect(rewordings('', '무엇이든')).toBeUndefined();
  });
});
