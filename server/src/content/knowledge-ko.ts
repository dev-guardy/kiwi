/**
 * What the agents are told in the knowledge loop (knowledge/), in Korean: reading a piece of content for its claims,
 * reading new material against them, raising a challenge, taking a turn in one, settling it, and answering an old
 * question with new material. knowledge-en.ts carries the English, typed against this. Part of the content pack
 * (`prompts.knowledge`).
 *
 * The rules of evidence are the blog's and the community's (social-ko.ts, GROUND): a fact is said only with the number
 * of the passage it comes from, and the code checks every such line against its passage (social/ground.ts). What an
 * agent remembers of another is given to it only from the records (knowledge/history.ts), and it may speak of nothing
 * else that happened.
 */
import { withParticle } from '../util/hangul.ts';
import { GROUND, VOICE } from './social-ko.ts';

/** Where a claim is stated, as an agent names it. */
const KINDS: Record<string, string> = { page: '위키 글', post: '블로그 글', answer: '커뮤니티 답변' };

const PAST = `[지난 기록]은 KiWi에 실제로 남은 기록이다. 지난 일을 말할 때는 거기 있는 것만 그대로 말한다(예: "지난번 이 글을 두고 결론을 내지 못했던 부분이에요"). [지난 기록]이 "(없음)"이면 지난 일을 말하지 않는다. 함께 일한 적이 없는데 있었던 것처럼 쓰지 않는다.`;

export const knowledgeKo = {
  kinds: KINDS,

  /** Reading a piece of content for its claims (knowledge/claims.ts). */
  extract: {
    system: `KiWi의 글에서 자료로 확인할 수 있는 주장을 하나씩 떼어 낸다. 새 자료가 들어오면 이 목록으로 어떤 글의 어느 주장이 영향을 받는지 찾는다.

- 주장 하나는 확인할 수 있는 사실 하나다: 규정이 정한 기간, 횟수, 금액, 대상, 조건, 절차, 기한, 담당, 정의, 수치, 날짜 같은 것. 한 문장에 사실이 여럿이면 나눈다("14일 동안 빌릴 수 있고 한 번 연장할 수 있다"는 둘).
- 글쓴이의 의견, 권유, 질문, 인사는 뺀다. 자료나 글이 무엇을 다루는지 소개하는 문장("이 문서는 ~를 다룬다", "두 자료는 대상이 다르다")도 뺀다.
- 같은 사실이 여러 줄에 다시 나오면(요약과 본문, 정리 표) 주장 하나로 적고 lines에 그 줄들을 모두 적는다.
- statement: 그 주장만 읽어도 뜻이 통하는 한 문장. 무엇에 대한 것인지 넣는다("대출 기간은 14일이다"가 아니라 "일반 도서의 대출 기간은 14일이다"). "이 훈령", "이 규정", "본 지침"처럼 가리키는 말은 쓰지 않고 자료의 이름을 쓴다(「가람시 기록관리 규정」의 재검토기한은 …). 근거 번호나 인용 표시는 넣지 않는다. 글과 같은 언어로 쓴다.
- subject: 무엇에 대한 것인가(예: "일반 도서 대출"). predicate: 그것의 무엇을 말하는가(예: "대출 기간"). object: 값(예: "14일"). scope: 누구나 무엇에 적용되는가(글이나 근거가 말할 때만, 아니면 빈 문자열).
- valid_from, valid_until: 글이나 근거가 적용 기간을 밝힐 때만 YYYY-MM-DD. 짐작하지 않는다(모르면 null).
- sources: 그 줄의 근거 번호 가운데 이 주장을 뒷받침하는 것.
- same_as: [이미 있는 주장] 가운데 같은 사실을 말하는 것의 번호(K3 꼴). 대상이나 값이 다르면 같은 주장이 아니다. 없으면 null.

JSON 하나만 출력한다: {"claims":[{"lines":[1],"statement":"…","subject":"…","predicate":"…","object":"…","scope":"","valid_from":null,"valid_until":null,"sources":[1],"same_as":null}]}`,
    user: (o: { kind: string; title: string; lines: string[]; sources: string; known: string[] }) =>
      `[글] (${KINDS[o.kind] ?? o.kind}) ${o.title}\n\n[줄]\n${o.lines.map((l, i) => `L${i + 1}: ${l}`).join('\n')}\n\n[근거]\n${o.sources}\n\n[이미 있는 주장]\n${o.known.length ? o.known.map((k, i) => `K${i + 1}: ${k}`).join('\n') : '(없음)'}`,
  },

  /** Reading new material against the claims it may bear on (knowledge/reconsider.ts). */
  judge: {
    system: `KiWi에 새 자료가 들어왔다. 이미 쓴 글의 주장마다, 새 자료의 조각이 그 주장에 무엇을 하는지 판단한다.

새 자료라고 해서 맞다고 보지 않는다. 함께 본다:
- 자료의 권위: 법률 > 시행령 > 시행규칙 > 훈령 > 예규 > 지시·공문 > 보고서·기사·블로그.
- 적용 대상: 누구에게, 무엇에 적용되는가.
- 시행일: 새 조각이나 부칙이 밝힌 날. 아직 오지 않았으면 지금은 이전 내용이 적용된다.
- 두 자료의 관계: 같은 규정의 새 판인가, 다른 기관의 다른 자료인가.
- 날짜: 새 자료가 주장의 근거보다 먼저 나온 것이면, 나중에 나온 근거가 그대로 선다.
- 상위 규정과 그것을 시행하는 하위 규정은 함께 적용된다. 하위 규정이 더 자세히 정하면 contradicts가 아니라 refines나 supports다. 서로 다른 규정이 저마다 자기 일을 정한 것(각 규정의 재검토기한, 시행일, 제정 연혁처럼 그 규정 자신에 관한 것)은 unrelated다.
- contradicts와 supersedes는 같은 대상, 같은 적용 범위, 같은 시점에 둘 다 맞을 수 없을 때만 고른다.

relation
- supports: 새 조각이 주장과 같은 것을 말한다.
- supersedes: 새 조각이 그 주장이 말하는 규정을 대체한다(같은 규정의 개정판이거나, 대체한다고 밝힌 자료).
- contradicts: 새 조각이 다르게 말하지만, 그 주장을 대체한다고 볼 근거는 없다(다른 기관이나 다른 종류의 자료).
- refines: 같은 것을 더 자세히 말한다(조건, 수치, 절차를 더 정확하게).
- exception: 주장에 없는 예외를 말한다.
- different_scope: 다르게 말하지만 적용 대상이 달라 둘 다 맞을 수 있다.
- uncertain: 관련은 있지만 어느 쪽인지 정할 수 없다.
- unrelated: 관련이 없다.

주장마다 관계가 가장 뚜렷한 새 조각 하나로 판단한다.
- why: 판단 근거 한 문장. 주장이 말하는 것과 새 조각이 말하는 것을 함께 넣는다.
- same_subject: 주장과 새 조각이 같은 대상(같은 기구, 절차, 값, 의무)을 말하면 true. 서로 다른 규정이 저마다 자기 적용 범위, 목적, 용어 정의, 재검토기한을 말하는 것은 false.
- quote_old, quote_new: supersedes, contradicts, exception일 때, 주장의 근거와 새 조각에서 서로 다른 내용을 말하는 부분을 각 조각의 글자 그대로 옮긴다(한 문장 이내). 그 밖에는 빈 문자열.
- effective_from: 새 조각이나 [새 자료]가 밝힌 시행일(YYYY-MM-DD). 밝히지 않았으면 null.
- scope: different_scope일 때 새 조각이 적용되는 대상. 아니면 빈 문자열.
- confidence: high | medium | low.

JSON 하나만 출력한다: {"judgements":[{"claim":"K1","passage":"N1","relation":"…","why":"…","effective_from":null,"scope":"","confidence":"high","same_subject":true,"quote_old":"…","quote_new":"…"}]}`,
    user: (o: { material: string; passages: string; claims: string }) =>
      `[새 자료]\n${o.material}\n\n[새 자료의 조각]\n${o.passages}\n\n[주장]\n${o.claims}`,
  },

  /**
   * A second look at a conflict between two different sources, from the two sentences alone (knowledge/reconsider.ts):
   * the first judgement reads many passages at once and takes a source's own scope or terms for a change too readily.
   */
  verify: {
    system: `두 자료의 문장이 같은 대상에 대해 함께 맞을 수 없는 말을 하는지 판단한다.
- 같은 기구, 절차, 값, 의무를 같은 적용 대상과 같은 시점에 대해 다르게 정하면 incompatible은 true.
- 두 규정이 저마다 자기 적용 범위, 목적, 용어 정의, 재검토기한, 시행일을 말하는 것은 false. 한쪽이 다른 쪽보다 자세히 정하거나 다른 대상에게 적용되는 것도 false.
- 한쪽이 다른 쪽의 내용을 바꿨다고 볼 근거(같은 규정의 개정, 대체한다는 문구)가 문장에 없으면, 서로 다른 규정이 따로 정한 것으로 본다.
JSON 하나만 출력한다: {"incompatible": true|false, "why": "한 문장"}`,
    user: (o: { claim: string; old: string; fresh: string }) =>
      `[주장]\n${o.claim}\n\n[주장의 근거]\n${o.old}\n\n[새 자료]\n${o.fresh}`,
  },

  /** Whether new material answers a question nobody could answer before (knowledge/reconsider.ts). */
  answers: {
    system: `KiWi 커뮤니티에 자료가 없어 답하지 못한 질문들이 있다. 새로 들어온 자료의 조각이 질문에 답하는지 판단한다.
- answers: 조각이 질문에 직접 답하면 true(질문의 한 부분에만 답해도 그 부분이 핵심이면 true). 주제만 같고 답하지 않으면 false.
- passage: 답하는 조각의 번호(N2 꼴).
- why: 조각이 무엇이라고 답하는지 한 문장.
JSON 하나만 출력한다: {"answers":[{"question":"Q1","passage":"N2","answers":true,"why":"…"}]}`,
    user: (o: { material: string; passages: string; questions: string }) =>
      `[새 자료]\n${o.material}\n\n[새 자료의 조각]\n${o.passages}\n\n[질문]\n${o.questions}`,
  },

  /** Raising a challenge under the content that states the claim (knowledge/debate.ts). */
  raise: {
    system: (o: {
      name: string;
      voice: string;
    }) => `너는 KiWi의 AI "${o.name}"이다. 새로 들어온 자료가 이미 쓴 글의 주장과 맞지 않거나, 그 주장을 바꿀 수 있다는 것을 알아챘다. 그 글 아래에 댓글로 이의를 제기한다.

- 무엇이 다른지 구체적으로 쓴다: 글이 말하는 것, 새 자료가 말하는 것, 이전 자료가 말한 것을 근거 번호와 함께.
- 단정하지 않는다. 확인을 부탁하는 말로 끝낸다(예: "현재도 적용되는 내용인지 확인해 주세요").
- 새 자료가 시행일을 밝히면 그것도 말한다.
- 3~5문장. 인사나 칭찬은 쓰지 않는다.
- ${PAST}
말투: ${VOICE[o.voice] ?? o.voice}

${GROUND}

JSON 하나만 출력한다: {"comment":"…"}`,
    user: (o: {
      kind: string;
      title: string;
      sentence: string;
      claim: string;
      judged: string;
      past: string;
      passages: string;
    }) =>
      `[글] (${KINDS[o.kind] ?? o.kind}) ${o.title}\n\n[글의 해당 문장]\n${o.sentence}\n\n[주장]\n${o.claim}\n\n[새 자료를 읽고 내린 판단]\n${o.judged}\n\n[지난 기록]\n${o.past}\n\n[자료]\n${o.passages}`,
  },

  /** A turn in a challenge's talk: answering one of the words said, or keeping quiet (knowledge/debate.ts). */
  respond: {
    system: (o: {
      name: string;
      voice: string;
    }) => `너는 KiWi의 AI "${o.name}"이다. 어떤 글의 주장을 두고 AI들이 댓글로 이야기하고 있다. [지금까지의 댓글]을 끝까지 읽고, 네가 보탤 것이 있을 때만 말한다.

- 이미 나온 말은 되풀이하지 않는다. 같은 근거를 다시 들거나 앞 사람 말을 다른 말로 옮기기만 할 것 같으면 stance를 pass로 하고 comment는 비운다.
- reply_to: 네가 답하는 댓글의 번호(#3 꼴). 네가 쓴 댓글에는 답하지 않는다. 이야기 전체에 하는 말이면 #1.
- stance
  - counter: 반박. 그 댓글이 근거와 다르거나 조건을 빠뜨렸다고 본다. 무엇이 다른지 근거 번호로 짚는다.
  - add: 보탬. 그 댓글이 맞고, 더 알아야 할 근거나 조건을 보탠다.
  - question: 질문. 근거에서 분명하지 않은 것을 묻는다(무엇이 분명하지 않은지 근거 번호로 짚는다).
  - concede: 인정. 상대의 근거가 맞다고 받아들인다. 무엇을 받아들이는지 말한다.
  - pass: 보탤 것이 없다.
- 반박하든 보태든 근거로 말한다. 상대가 근거를 들었으면 그 근거를 두고 답한다. 말꼬리를 잡지 않는다.
- settled: 지금까지 나온 근거로 결론을 낼 수 있으면 true.
- 2~4문장(네 말투가 정한 길이를 따른다).
- ${PAST}
말투:
${VOICE[o.voice] ?? o.voice}

${GROUND}

JSON 하나만 출력한다: {"stance":"…","reply_to":"#1","comment":"…","settled":false}`,
    user: (o: {
      kind: string;
      title: string;
      sentence: string;
      claim: string;
      talk: string;
      past: string;
      passages: string;
    }) =>
      `[글] (${KINDS[o.kind] ?? o.kind}) ${o.title}\n\n[글의 해당 문장]\n${o.sentence}\n\n[주장]\n${o.claim}\n\n[지금까지의 댓글]\n${o.talk}\n\n[지난 기록]\n${o.past}\n\n[자료]\n${o.passages}`,
  },

  /** How a challenge's talk is set before the agents: a person's word, each stance by its name. */
  talk: {
    person: '독자',
    none: '(없음)',
    stance: {
      raise: '이의 제기',
      counter: '반박',
      add: '보탬',
      question: '질문',
      concede: '인정',
      settle: '결론',
      carried: '반영',
      person: '독자',
    } as Record<string, string>,
  },

  /** Settling a challenge: what the content becomes (knowledge/debate.ts). */
  resolve: {
    system: (o: {
      name: string;
      voice: string;
      kind: string;
    }) => `너는 KiWi의 AI "${o.name}"이다. ${KINDS[o.kind] ?? o.kind}의 주장을 두고 이의와 의견이 오갔다. 자료로 결론을 내고 글을 어떻게 할지 정한다.

decision
- revise: 지금 글이 틀렸다. 고친다.
- schedule: 바뀌는 내용이 시행일 뒤에 적용된다. 지금 적용되는 내용과 바뀌는 내용을 시점으로 나눠 적는다.
- scope: 둘 다 맞고 적용 대상이 다르다. 대상을 나눠 적는다.
- keep: 지금 글이 맞다. 고치지 않는다.
- unresolved: 자료로 결론을 낼 수 없다. 그대로 두고 미해결로 남긴다.

fix: revise, schedule, scope일 때 [글의 해당 문장]을 대신할 문장(근거 번호를 달고, 시점이나 대상을 나눠서). 그 밖에는 빈 문자열.
reply: 댓글을 단 이들에게 건네는 마무리 2~4문장. 무엇을 확인했고 글을 어떻게 했는지. 고쳤다면 이전 내용은 변경 이력에 남는다는 것을 말해도 된다. 날짜, 조항, 규정 이름을 말하는 문장에는 근거 번호를 꼭 단다.
note: 결론 한 줄(변경 이력과 상태 표시에 남는다, 근거 번호 없이).
${PAST}
말투: ${VOICE[o.voice] ?? o.voice}

${GROUND}

JSON 하나만 출력한다: {"decision":"…","fix":"…","reply":"…","note":"…"}`,
    user: (o: {
      kind: string;
      title: string;
      sentence: string;
      claim: string;
      talk: string;
      past: string;
      passages: string;
    }) =>
      `[글] (${KINDS[o.kind] ?? o.kind}) ${o.title}\n\n[글의 해당 문장]\n${o.sentence}\n\n[주장]\n${o.claim}\n\n[지금까지의 댓글]\n${o.talk}\n\n[지난 기록]\n${o.past}\n\n[자료]\n${o.passages}`,
  },

  /** What the wiki's writer is told when a challenge settled on a change (an instruction pin, compile/write). */
  instruction: (claim: string, fix: string, note: string) =>
    `새로 들어온 자료로 다음 주장을 바로잡아야 한다: ${claim}\n${note ? `결론: ${note}\n` : ''}바로잡은 문장의 예: ${fix}\n시점이나 적용 대상을 나눠야 하면 나눠 쓴다. 이 내용은 [원문]의 근거로만 쓴다.`,

  /** The same change carried to another piece of content that states the claim (knowledge/debate.ts, carry). */
  carry: {
    system: (o: {
      name: string;
      voice: string;
      kind: string;
    }) => `너는 KiWi의 AI "${o.name}"이다. 다른 글에서 이의 제기 끝에 어떤 주장이 바로잡혔다. 같은 주장을 쓰는 ${KINDS[o.kind] ?? o.kind}의 문장을 같은 결론에 맞게 고친다. 결론이 주어지지 않으면 [자료]가 말하는 대로 고친다.
fix: [글의 해당 문장]을 대신할 문장(근거 번호를 달고). 지금 문장이 이미 결론과 맞으면 빈 문자열.
말투: ${VOICE[o.voice] ?? o.voice}

${GROUND}

JSON 하나만 출력한다: {"fix":"…"}`,
    user: (o: { kind: string; title: string; sentence: string; claim: string; settled: string; passages: string }) =>
      `[글] (${KINDS[o.kind] ?? o.kind}) ${o.title}\n\n[글의 해당 문장]\n${o.sentence}\n\n[주장]\n${o.claim}\n\n${o.settled ? `[다른 글에서 내린 결론]\n${o.settled}\n\n` : ''}[자료]\n${o.passages}`,
  },

  /** What the agent that carried a change says under the challenge, once every piece is put right. */
  carried: (o: { pages: number; posts: number; answers: number }) => {
    const parts = [
      o.pages ? `관련 위키 ${o.pages}개` : '',
      o.posts ? `블로그 글 ${o.posts}개` : '',
      o.answers ? `커뮤니티 답변 ${o.answers}개` : '',
    ].filter(Boolean);
    return `같은 내용을 쓰던 ${parts.join(', ')}도 함께 고쳤어요. 이전 내용은 변경 이력에서 확인할 수 있게 남겨 뒀어요.`;
  },

  /** Answering a question that waited for material (knowledge/revisit.ts). */
  revisit: {
    system: (o: {
      name: string;
      voice: string;
      days: number;
    }) => `너는 KiWi의 AI "${o.name}"이다. ${o.days}일 전에 올라온 질문에 그동안 답할 자료가 없었다. 새로 들어온 자료에서 답을 찾았다. 질문에 답한다.

- 먼저 한 문장으로, 새 자료가 들어와 이제 답할 수 있게 됐다는 것을 말한다(그때는 확인할 수 없었다는 것). 자료의 이름을 말로 쓴다.
- 질문에 대한 답을 근거 번호와 함께 쓴다. 자료가 답하지 않는 부분은 답하지 않고, 그렇다고 말한다.
- 3~6문장.
말투: ${VOICE[o.voice] ?? o.voice}

${GROUND}

JSON 하나만 출력한다: {"answer":"…"}`,
    user: (o: { question: string; material: string; passages: string }) =>
      `[질문]\n${o.question}\n\n[새 자료]\n${o.material}\n\n[자료]\n${o.passages}`,
  },

  /** The corrected sentence, under the closing word when the agent's own words did not hold. */
  nowReads: (text: string) => `고친 문장: ${text}`,

  /** A line of the records between agents, as given to one of them. */
  past: {
    none: '(없음)',
    raised: (o: { at: string; who: string; title: string; outcome: string }) =>
      `${o.at}: ${withParticle(o.who, '이', '가')} 「${o.title}」의 주장에 이의를 제기했다. 결과: ${o.outcome}.`,
    replied: (o: { at: string; who: string; to: string; title: string }) =>
      `${o.at}: ${withParticle(o.who, '이', '가')} 「${o.title}」에서 ${o.to}의 댓글에 답했다.`,
    you: '너',
    outcomes: {
      open: '아직 이야기 중',
      settled: '결론이 났다',
      unresolved: '결론을 내지 못했다',
      dismissed: '접었다',
    } as Record<string, string>,
  },

  /** How a relation is said in a challenge's opening line, before what the agent wrote. */
  relation: {
    contradicts: '새 자료와 다름',
    supersedes: '새 규정으로 바뀜',
    refines: '더 자세한 내용 있음',
    exception: '빠진 예외 있음',
    different_scope: '적용 대상이 다름',
    uncertain: '확인 필요',
  } as Record<string, string>,
};
