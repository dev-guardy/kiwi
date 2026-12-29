/** What a source that is not shown is written from as, and the lines written before it was closed held to what they said. */
import { describe, expect, it } from 'vitest';
import {
  bareIn,
  blanked,
  callsHeard,
  callsIn,
  type Hidden,
  heldTo,
  kindOf,
  placesSaid,
  saidOver,
  saysName,
  suspects,
  titled,
} from '../src/compile/unspoken.ts';
import { renderEvidence } from '../src/compile/write/evidence.ts';
import { describeCause } from '../src/compile/write/task.ts';
import type { DocInfo, Ev } from '../src/compile/write/types.ts';
import { prompts, words } from '../src/content/index.ts';
import { namingOf } from '../src/segment/refs.ts';

const guideline: Hidden = {
  title: '가람테크 당직 지침',
  rule_no: '제117호',
  issuer: '총무팀',
  issued: '2026-03-01',
};
const hidden = [guideline];

describe('a line that names a source', () => {
  it('is told by the title or the number, however they are set', () => {
    expect(saysName('「가람테크 당직지침」은 교대를 정한다.', hidden)).toBe(true);
    expect(saysName('훈령 제 117 호에 따라 교대한다.', hidden)).toBe(true);
    expect(saysName('당직 교대는 08시이다.', hidden)).toBe(false);
    // Most of the title is the title; a page about the source is called by it.
    const long = { ...guideline, title: '가람테크 북부 지점 당직 근무 운영 지침' };
    expect(saysName('북부 지점 당직근무 운영 지침은 교대를 정한다.', [long])).toBe(true);
    expect(saysName('운영 지침은 교대를 정한다.', [long])).toBe(false);
    expect(saysName('가람테크 당직 지침은 교대를 정한다.', [{ ...guideline, subject: true }])).toBe(false);
    expect(saysName('훈령 제117호는 교대를 정한다.', [{ ...guideline, subject: true }])).toBe(false);
    // The office that issued it is spoken of for what it does.
    expect(saysName('총무팀이 근무표를 짠다.', hidden)).toBe(false);
  });
  it('is not one that only links to a page, or whose word is an ordinary one', () => {
    expect(saysName('교대 절차는 [[가람테크 당직 지침/교대]]에 있다.', hidden)).toBe(false);
    expect(saysName('교대 절차는 [[가람테크 당직 지침/교대|당직 지침 117]]에 있다.', hidden)).toBe(false);
    expect(saysName('교대 절차는 [[교대|가람테크 당직 지침]]에 있다.', hidden)).toBe(true);
    expect(saysName('명단에 없는 사람', [{ ...guideline, title: '명단', rule_no: '3' }])).toBe(false);
  });
  it('is looked at with every line that does not rest on another source, a person’s and a table’s values left out', () => {
    const lines = [
      '## 가람테크 당직 지침의 교대',
      '교대는 08시이다.[@seg_a]',
      '점심은 12시이다.[@seg_b]',
      '| 구분 | 시각[@seg_a] |',
      '| 가람테크 당직 지침 | 08시[@seg_a] |',
      '{{원문:seg_a}}',
      '당직은 두 명이다.[@seg_a]',
      '| 구분 | 본사 지침 |',
      '',
    ];
    expect(suspects(lines, new Set(['seg_a']), hidden, (l) => l.startsWith('당직은'))).toEqual([0, 1, 4, 7]);
  });
});

describe('words that lead to a source', () => {
  const own = {
    ...guideline,
    naming: namingOf(guideline.title, [
      {
        key: '제2조',
        kind: 'article',
        text: '제2조(교대 장소) ① 교대는 다음 각 호의 장소에서 한다.\n1. 정문\n2. 후문',
      },
      { key: '제4조', kind: 'article', text: '제4조(교대) ① 교대는 08시에 한다.\n② 제2조제1항의 장소에서 한다.' },
    ]),
  };
  const open = ['가온상사 북부 지점 휴가 안내', '가온상사 북부 지점 당직 운영 세칙'];

  it('are a place in it by its number, and not a place in another source', () => {
    expect(placesSaid('제2조제1항의 장소에서 교대한다.[@seg_a]', [own])).toEqual(['제2조제1항']);
    expect(placesSaid('제1항에도 불구하고 휴일은 09시이다.', [own])).toEqual(['제1항']);
    expect(placesSaid('「가온상사 휴가 규정」 제2조는 휴가를 정한다.', [own])).toEqual([]);
    expect(placesSaid('제12조에 따라 쉰다.', [own])).toEqual([]);
    expect(placesSaid('공고 제2026-41호로 알렸다.', [own])).toEqual([]);
    // A row of a table that gives one is looked at like any line.
    expect(suspects(['| 장소 | 제2조제1항의 장소[@seg_a] |'], new Set(['seg_a']), [own])).toEqual([0]);
  });
  it('are not the places of the other sources a line rests on alone', () => {
    const line = '북부 지점 세칙 제2조는 지점에만 적용한다. 본사 지침 제4조제1항은 어디에나 적용한다.[@seg_b]';
    expect(placesSaid(line, [own])).toEqual(['제2조', '제4조제1항']);
    expect(placesSaid(line, [own], new Set(['제2조']))).toEqual(['제4조제1항']);
    expect(placesSaid('제1항에도 불구하고 휴일은 09시이다.[@seg_b]', [own], new Set(['제2조']))).toEqual([]);
  });
  it('are those the model heard, unless they call a source that may be named', () => {
    const line = '본사 지침은 교대를 08시로, 북부 지점 세칙은 09시로 정한다.';
    const heard = ['본사 지침', '북부 지점 세칙', '지침', '없는 말'];
    expect(callsHeard(heard, line, open, [own])).toEqual(['본사 지침']);
  });
  it('are not who issued it, nor what the source itself says', () => {
    const line = '총무팀은 본사 지침으로 정문 앞을 비운다.';
    const says = { ...own, says: '교대는정문앞에서한다' };
    expect(callsHeard(['총무팀은', '본사 지침', '정문 앞'], line, open, [says])).toEqual(['본사 지침']);
  });
  it('are the word for its kind alone in the line it was heard in', () => {
    expect(bareIn(['지침은', '본사 지침'], '지침은 두 곳을 정한다.', ['지침'])).toEqual(['지침']);
    expect(bareIn(['본사 지침'], '본사 지침은 두 곳을 정한다.', ['지침'])).toEqual([]);
  });
  it('are blanked out before a line is written again, the numbers of places left', () => {
    const line = '「가람테크 당직 지침」(제117호) 제2조의 장소는 본사 지침대로 [[가람테크 당직 지침]]에 있다.';
    expect(blanked(line, ['본사 지침'], [own], '〈가림〉')).toBe(
      '〈가림〉 제2조의 장소는 〈가림〉대로 [[가람테크 당직 지침]]에 있다.',
    );
    expect(blanked(line, [], [{ ...own, subject: true }], '〈가림〉')).toBe(line);
  });
  it('are looked for in other lines, at the start of a word', () => {
    expect(callsIn(['본사 지침'], '| 항목 | 본사 지침 | 지점 |', open)).toEqual(['본사 지침']);
    expect(callsIn(['이 규정'], '시장이 규정한 대로 한다.', open)).toEqual([]);
    expect(callsIn(['당직 운영'], '「가온상사 북부 지점 당직 운영 세칙」을 본다.', open)).toEqual([]);
  });
  it('are doubted where the word for what kind of thing it is was found to say nothing', () => {
    expect(kindOf('가람테크 당직 지침(안)')).toBe('지침');
    expect(kindOf('Larkfield Duty Guideline')).toBe('Guideline');
    expect(kindOf('가람테크 근무표 2026')).toBe('');
  });
});

describe('a line put in other words', () => {
  const was = '- 「가람테크 당직 지침」 제4조는 교대 시각을 08시로, 인계를 30분 안으로 정한다.[@seg_a]{{개정:ver_a}}';
  it('keeps how it begins and what it cites', () => {
    expect(heldTo(was, '교대 시각은 08시이고 인계는 30분 안에 한다.[@seg_a]', hidden)).toEqual({
      line: '- 교대 시각은 08시이고 인계는 30분 안에 한다.[@seg_a]{{개정:ver_a}}',
    });
    expect(heldTo(was, '- 교대 시각은 08시이고 인계는 30분 안에 한다.', hidden)).toEqual({
      line: '- 교대 시각은 08시이고 인계는 30분 안에 한다.[@seg_a]{{개정:ver_a}}',
    });
  });
  it('may lose the number and the date of the source, and no other figure', () => {
    expect(heldTo('제117호(2026년 3월 1일)는 휴무를 12일로 한다.', '휴무는 12일이다.', hidden)).toEqual({
      line: '휴무는 12일이다.',
    });
    expect(heldTo(was, '교대 시각은 08시이다.', hidden)).toEqual({ why: 'figures', which: ['30'] });
    expect(heldTo(was, '교대는 08시, 인계는 30분, 휴무는 12일이다.', hidden)).toEqual({
      why: 'figures',
      which: ['12'],
    });
    expect(heldTo('상한은 1,250건이다.', '1,250건까지이다.', hidden)).toEqual({ line: '1,250건까지이다.' });
    // What the source says at a place the line only gave the number of.
    const place = '제2조제1호의 장소는 정문에서 3분 거리 안이다.';
    expect(heldTo('제2조제1호의 장소에 선다.', '정문에서 3분 거리 안에 선다.', hidden, place)).toEqual({
      line: '정문에서 3분 거리 안에 선다.',
    });
    expect(heldTo('제2조제1호의 장소에 선다.', '정문에서 3분 거리 안에 선다.', hidden)).toMatchObject({
      why: 'figures',
    });
  });
  it('is sent back when it still names it, or brings in a link, a citation or a cell', () => {
    expect(heldTo(was, '가람테크 당직 지침상 교대는 08시, 인계는 30분이다.', hidden)).toEqual({ why: 'named' });
    expect(heldTo('교대는 08시이다.', '교대는 08시이다. [[교대 절차]]', hidden)).toEqual({ why: 'shape' });
    expect(heldTo('교대는 08시이다.', '교대는 08시이다.[@seg_z]', hidden)).toEqual({ why: 'shape' });
    expect(heldTo('| 지침 | 08시 |', '| 08시 |', hidden)).toEqual({ why: 'shape' });
  });
  it('may be left with nothing to say', () => {
    expect(heldTo('이 글은 「가람테크 당직 지침」을 정리한 것이다.[@seg_a]', '', hidden)).toEqual({ line: '' });
    expect(heldTo('이 글은 그 지침을 정리한 것이다.[@seg_a]', '[@seg_a]', hidden)).toEqual({ line: '' });
  });
});

describe('what is left of a text', () => {
  it('has no line that has come to say what another says, or what a table has', () => {
    const lines = [
      '요금은 별표 1에 따른다.[@seg_a]',
      '| 방문 | 30,000원 | 12,000원 |',
      '문은 08시에 연다.[@seg_a]',
      '본사 지침은 문을 08시에 열도록 한다.[@seg_a]',
      '요금은 제3조에 따른다.[@seg_a]',
    ];
    const now = new Map([
      [0, '요금은 30,000원이고 보관은 12,000원이다.[@seg_a]'],
      [3, '문은 08시에 연다.[@seg_b]'],
      [4, '요금은 45,000원이고 보관은 12,000원이다.[@seg_a]'],
    ]);
    expect(saidOver(lines, now)).toEqual([0, 3]);
  });
  it('has a title, from how it begins where nothing else is left of it', () => {
    expect(titled('가람테크 당직 지침은 몇 시까지?', '', hidden)).toBe('몇 시까지?');
    expect(titled('가람테크 당직 지침 제117호', '\n교대는 08시에 한다.[@seg_a]', hidden)).toBe('교대는 08시에 한다.');
  });
});

describe('a source that is not shown, as it is written from', () => {
  const doc = (id: string, over: Partial<DocInfo>): DocInfo => ({
    id,
    title: '가온상사 휴가 안내',
    audience_id: 'aud_all',
    level: 0,
    rule_no: '제9호',
    issuer: '인사팀',
    issued: '2026-05-01',
    revision_kind: null,
    ...over,
  });
  const ev = (id: string, document_id: string): Ev => ({
    id,
    document_id,
    label: '제4조',
    path: [],
    text: '교대는 08시에 한다.',
    shown: '교대는 08시에 한다.',
    tokens: 9,
    role: 'current',
  });
  const docs = new Map([
    ['doc_a', doc('doc_a', {})],
    ['doc_b', doc('doc_b', { title: '', rule_no: null, issuer: null, issued: '2026-03-01', kept: guideline.title })],
  ]);

  it('gives the writer its passages and date, and how to write without naming it', () => {
    const told = renderEvidence([ev('seg_a', 'doc_a'), ev('seg_b', 'doc_b')], docs);
    expect(told).toContain('가온상사 휴가 안내');
    expect(told).not.toContain(guideline.title);
    expect(told).toContain('2026-03-01');
    expect(told).toContain(prompts.evidence.kept('S2'));
  });
  it('says nothing more than before where every source is shown', () => {
    const told = renderEvidence([ev('seg_a', 'doc_a')], docs);
    expect(told).not.toContain(prompts.evidence.kept('S1').slice(0, 20));
  });
  it('is not named in the history of a page', () => {
    const cause = (reasons: Array<Record<string, unknown>>) =>
      describeCause(reasons, [ev('seg_a', 'doc_a'), ev('seg_b', 'doc_b')], false, docs).note;
    expect(cause([{ type: 'evidence_added', document_id: 'doc_b' }])).toBe(words.note.rewritten);
    expect(cause([{ type: 'modified', to: 'seg_b', version_id: 'v' }])).toBe(words.note.sourceRevision([], 0));
    expect(cause([{ type: 'modified', to: 'seg_a', version_id: 'v' }])).toContain('가온상사 휴가 안내 제4조');
  });
});
