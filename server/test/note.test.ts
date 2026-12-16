import { describe, expect, it } from 'vitest';
import { changeBetween } from '../src/compile/note.ts';
import { config } from '../src/config.ts';
import { PACKS } from '../src/content/index.ts';
import { modelFor, type Stage, stageOf } from '../src/llm/client.ts';

const { en, ko } = PACKS;

const before = {
  summary: '휴가는 연 21일이다.[@s1]',
  body: ['## 종류', '', '연가와 공가가 있다.[@s1]', '', '## 절차', '', '부서장에게 신청한다.[@s2]'].join('\n'),
};

describe('what a revision changed, said from the two texts', () => {
  it('names the sections that came, went and were reworded', () => {
    const after = {
      summary: before.summary,
      body: ['## 종류', '', '연가, 공가, 특별휴가가 있다.[@s1]', '', '## 기간', '', '연 21일이다.[@s3]'].join('\n'),
    };
    const c = changeBetween(before, after);
    expect(c).toMatchObject({ added: ['기간'], removed: ['절차'], reworded: ['종류'], recited: 0, lead: false });
    expect(ko.words.note.change(c)).toBe('‘기간’ 절 추가, ‘절차’ 절 삭제, ‘종류’ 절 고침');
    expect(en.words.note.change(c)).toBe('Added “기간”, removed “절차”, revised “종류”');
  });

  it('counts sections once they are too many to name', () => {
    const c = changeBetween({ summary: 'a', body: '' }, { summary: 'a', body: '## A\n\na\n\n## B\n\nb\n\n## C\n\nc' });
    expect(ko.words.note.change(c)).toBe('절 3개 추가');
    expect(en.words.note.change(c)).toBe('Added 3 sections');
  });

  it('tells a changed citation from changed words', () => {
    const after = { summary: before.summary, body: before.body.replace('[@s2]', '[@s9]') };
    const c = changeBetween(before, after);
    expect(c).toMatchObject({ added: [], removed: [], reworded: [], recited: 1, lead: false });
    expect(ko.words.note.change(c)).toBe('근거 표시 고침');
  });

  it('says nothing when a reader would see nothing differ', () => {
    const respaced = { summary: `${before.summary} `, body: before.body.replace('연가와 공가가', '연가와  공가가') };
    const c = changeBetween(before, respaced);
    expect(ko.words.note.change(c)).toBe('');
    expect(en.words.note.change(c)).toBe('');
  });

  it('counts tables, pictures and quoted passages that came or went', () => {
    const after = {
      summary: '휴가는 연 20일이다.[@s1]',
      body: `${before.body}\n\n| 구분 | 일수 |\n| --- | --- |\n| 연가 | 21 |\n\n{{원문:fig1}}\n\n{{원문:s2}}`,
    };
    const c = changeBetween(before, after, (id) => id === 'fig1');
    expect(c).toMatchObject({ tables: 1, figures: 1, quotes: 1, lead: true });
    expect(ko.words.note.change(c)).toBe(
      '‘절차’ 절 고침, 표 1개 추가, 그림 1장 추가, 원문 인용 1개 추가, 첫 문단 고침',
    );
    expect(en.words.note.change(c)).toBe(
      'Revised “절차”, added 1 table, added 1 figure, added 1 quoted passage, revised the lead',
    );
    const back = changeBetween(after, before, (id) => id === 'fig1');
    expect(back).toMatchObject({ tables: -1, figures: -1, quotes: -1 });
  });

  it('puts the reason before the change, and stands on either alone', () => {
    expect(ko.words.note.detail(ko.words.note.why.refresh, '첫 문단 고침')).toBe('작성 지침 갱신: 첫 문단 고침');
    expect(en.words.note.detail(en.words.note.why.order, 'Wording unchanged; sources updated')).toBe(
      'Ordered by an administrator: wording unchanged; sources updated',
    );
    expect(ko.words.note.detail('', '첫 문단 고침')).toBe('첫 문단 고침');
    expect(en.words.note.detail(en.words.note.why.review, '')).toBe('Second check');
  });
});

describe('the model a call runs on', () => {
  it('sorts calls into the four stages by what they are for', () => {
    expect(stageOf('compile.verify')).toBe('verify');
    for (const p of ['compile.outline', 'compile.attach', 'compile.resolve', 'ingest.profile', 'ingest.relate'])
      expect(stageOf(p)).toBe('plan');
    expect(stageOf('answer')).toBe('answer');
    for (const p of ['compile.write.section', 'compile.patch', 'compile.amend', 'compile.lead', 'patrol.conflicts'])
      expect(stageOf(p)).toBe('write');
  });

  it('falls back from the stage’s own model to the strong one, then to the default', () => {
    // The configuration is read once from the environment; a test sets it as an operator would have.
    const llm = config.llm as {
      model: string;
      strongModel: string | undefined;
      stage: Record<Stage, string | undefined>;
    };
    const saved = { strong: llm.strongModel, stage: { ...llm.stage } };
    try {
      llm.stage = { write: undefined, verify: undefined, plan: undefined, answer: undefined };
      llm.strongModel = 'strong';
      expect(modelFor('write')).toBe(llm.model);
      expect(modelFor('answer')).toBe(llm.model);
      expect(modelFor('verify')).toBe('strong');
      expect(modelFor('plan')).toBe('strong');
      llm.stage.verify = 'checker';
      expect(modelFor('verify')).toBe('checker');
      expect(modelFor('plan')).toBe('strong');
    } finally {
      llm.strongModel = saved.strong;
      llm.stage = saved.stage;
    }
  });
});
