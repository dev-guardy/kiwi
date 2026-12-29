/**
 * The lines a Korean statute, order or internal rule is written in: what heads an article, a chapter, an addendum and an
 * item, and the line that says when a rule was made and by whom. Pure.
 */

/** The letters a list is marked with, in their order: "가." to "하.", and those that go on after them ("거.", "고."). */
export const ITEM_LETTERS = '가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허고노도로모보소오조초코토포호';

// An article is named by its title in brackets, or is a deleted one, which keeps its number and nothing else: "제14조 삭제
// <2011. 5. 24.>", "제14조 <삭제>".
export const ARTICLE =
  /^제\s*(\d+)\s*조(?:\s*의\s*(\d+))?\s*(?:[(（]\s*([^)）]{1,80})\s*[)）]|(?=\s*[<〈［[]?\s*삭\s*제))/;
export const DIVISION = /^제\s*(\d+)\s*(편|장|절|관)(?:\s*의\s*\d+)?(?:\s+|$)(.{0,60})$/;
export const ADDENDUM = /^부\s*칙(?:\s*[<〈(（[].*)?$/;
/**
 * Whether a line opens an addendum. One named after the law it came with runs long ("부칙(법정공고 방식 다양화를 위한
 * 39개 법령의 일부개정에 관한 대통령령) <제36804호,2026.11.10>"): it is known by the number at its end.
 */
export const opensAddendum = (t: string): boolean =>
  ADDENDUM.test(t) &&
  (t.length <= 60 ||
    (t.length <= 300 && /[<〈(（[]\s*[^<〈(（[]{0,20}제\s*[\d-]+\s*호[^>〉)）\]]{0,30}[>〉)）\]]\s*$/.test(t)));
// The heading and its only sentence on one line, as short internal rules are often typed: "부칙 이 내규는 … 시행한다."
export const ADDENDUM_INLINE = /^부\s*칙\s+(?:[①1]\s*)?이\s+[가-힣]{2,6}[은는]\s.{4,}/;
// An item's number or letter is followed by a space, or set straight against the Hangul after it, as a PDF that
// prints no space after its marks has it ("3.단시간근무자", "가.자료보존본부장").
export const PARAGRAPH_START =
  /^(?:[①-⑳㉑-㉟]|\(\d{1,2}\)|\d{1,2}\.(?:\s|(?=[가-힣「『‘“]))|\d{1,2}\)\s|[가나다라마바사아자차카타파하]\.(?:\s|(?=[가-힣「『‘“]))|[가나다라마바사아자차카타파하]\)\s|[-•∙◦○●□■◆◇▶※*]\s?|<[^>]{2,40}>$)/;

/** Whether a line opens an item or a paragraph of its own (a number, a letter, a mark): never the rest of the line above. */
export const opensItem = (text: string): boolean => PARAGRAPH_START.test(text.trim());
export const RULE_TYPES = '훈령|예규|지시|고시|지침|규정|규칙|내규|세칙|준칙|공고|대통령령|총리령|부령|법률';
export const HISTORY = new RegExp(
  `^(?:(제\\s*정|개\\s*정|일부\\s*개정|전부\\s*개정|전문\\s*개정|타법\\s*개정)\\s*)?([가-힣]{2,14}?)\\s*(${RULE_TYPES})\\s*제\\s*([\\d\\s\\-]+?)\\s*호\\s*[(（]\\s*(?:(제\\s*정|개\\s*정|일부\\s*개정|전부\\s*개정|전문\\s*개정|타법\\s*개정)\\s*)?([^)）]*)[)）]`,
);
// The same list written date first, as internal guidelines often do: "개정 2026. 12. 1. 인사팀 내부지침 제9호".
export const HISTORY_DATED = new RegExp(
  `^(제\\s*정|개\\s*정|일부\\s*개정|전부\\s*개정|전문\\s*개정|타법\\s*개정)\\s+(\\d{4}\\s*\\.\\s*\\d{1,2}\\s*\\.\\s*\\d{1,2}\\s*\\.?)\\s+([가-힣][가-힣 ]{1,18}?)\\s*(${RULE_TYPES})\\s*제\\s*([\\d\\-]+)\\s*호\\s*$`,
);
export const REFERENCE =
  /^제\s*\d+\s*조(?:\s*의\s*\d+)?\s*[(（][^)）]*[)）]\s*(?:에|의|을|를|과|와|및|제\s*\d+\s*항|부터|까지|,)/;
