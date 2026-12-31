/** Titles set in capitals, written as the document writes the same words (ingest/title-case.ts). */
import { describe, expect, it } from 'vitest';
import { chooseTitle, titleWorthReplacing } from '../src/ingest/cover.ts';
import { casedByText, casedFrom, shouted } from '../src/ingest/title-case.ts';

describe('a title set in capitals', () => {
  const own = 'NIST Privacy Framework: A Tool for Improving Privacy through Enterprise Risk Management, Version 1.0';
  it('is told by nearly all its letters', () => {
    expect(shouted('ALDER BRIDGE WORKS ET AL. v. BIRCH')).toBe(true);
    expect(shouted('NIST Privacy Framework')).toBe(false);
    expect(shouted('가람시 기록관리 규정')).toBe(false);
    expect(shouted('가람모빌리티 BUY(유지)')).toBe(false);
  });
  it('is written in the case of the title the file gives itself, as far as the same words go', () => {
    expect(
      casedFrom('NIST PRIVACY FRAMEWORK: A TOOL FOR IMPROVING PRIVACY THROUGH ENTERPRISE RISK MANAGEMENT', [own]),
    ).toBe('NIST Privacy Framework: A Tool for Improving Privacy through Enterprise Risk Management');
  });
  it('is left alone where no title of the file has its words, and a title in case is not touched', () => {
    expect(casedFrom('ZERO TRUST ARCHITECTURE', ['Something else'])).toBe('ZERO TRUST ARCHITECTURE');
    expect(casedFrom('Zero Trust Architecture', [own])).toBe('Zero Trust Architecture');
    expect(casedFrom('가람시 기록관리 규정', [own])).toBe('가람시 기록관리 규정');
  });
  it('is renamed to that case when its source is read again, and a title in case is not set back in capitals', () => {
    expect(titleWorthReplacing('NIST PRIVACY FRAMEWORK', 'NIST Privacy Framework')).toBe(true);
    expect(titleWorthReplacing('NIST Privacy Framework', 'NIST PRIVACY FRAMEWORK')).toBe(false);
    expect(titleWorthReplacing('ALDER WORKS ET AL. v. BIRCH', 'Alder Works et al. v. Birch')).toBe(true);
  });
});

describe('and the document writing its words in its sentences', () => {
  const ruling = [
    'ALDER BRIDGE WORKS ET AL. v. BIRCH, HARBOUR MASTER',
    'Alder Bridge Works runs a ferry. The harbour master of the day, Birch, refused it a berth.',
    'The works were closed. Smith et al. say that the bridge and the harbour are one place.',
  ];
  it('has them as they are written there, the small ones of an English title small', () => {
    expect(casedByText('ALDER BRIDGE WORKS ET AL. v. BIRCH, HARBOUR MASTER', ruling)).toBe(
      'Alder Bridge Works et al. v. Birch, Harbour Master',
    );
  });
  const guide = [
    'The guide is for staff who use a VPN. A VPN is set up by the IT team; it takes a day. Ask the IT desk.',
    'If it fails, call. It is the same for iPhones and for an iPhone lent by the council.',
    'SAFE USE OF THE VPN AND THE IPHONE',
  ];
  it('keeps an acronym, and a name spelled in both cases', () => {
    expect(casedByText('A GUIDE FOR STAFF: THE VPN AND THE IPHONE', [...guide, 'Use it and rest.'])).toBe(
      'A Guide for Staff: The VPN and the iPhone',
    );
  });
  it('takes a long word no sentence has for a name, beside words they do have', () => {
    expect(casedByText('ALDER BRIDGE WORKS v. QUILLON', ruling)).toBe('Alder Bridge Works v. Quillon');
    expect(casedByText('QUILLON FERRIES LIMITED', ruling)).toBe('QUILLON FERRIES LIMITED');
  });
  it('is left as printed where a short word is not in the text, or may be an acronym or a word', () => {
    expect(casedByText('A GUIDE FOR FTSE STAFF', guide)).toBe('A GUIDE FOR FTSE STAFF');
    expect(casedByText('A GUIDE FOR IT STAFF', guide)).toBe('A GUIDE FOR IT STAFF');
  });
  it('takes no address for a sentence, and no two acronyms side by side for words', () => {
    const texts = [
      'The GSA PBS report is at gsa.gov/pbs and the report of the GSA PBS on www.gsa.gov.',
      'It is a report.',
    ];
    expect(casedByText('GSA PBS REPORT', texts)).toBe('GSA PBS REPORT');
  });
  it('does not put a capital before a name that begins small', () => {
    expect(casedByText('IPHONES FOR STAFF', guide)).toBe('iPhones for Staff');
  });
  it('follows the sentences of another language, where a title has no capitals of its own', () => {
    expect(
      casedByText('BAIL DE LOCATION DU LOCAL', [
        'Le bail de location est conclu pour neuf ans. Le local du rez-de-chaussée est loué.',
      ]),
    ).toBe('Bail de location du local');
    expect(
      casedByText('MIETVERTRAG FÜR GESCHÄFTSRÄUME', [
        'Der Mietvertrag ist für zwei Jahre geschlossen. Die Geschäftsräume sind im Hof.',
      ]),
    ).toBe('Mietvertrag für Geschäftsräume');
  });
  it('keeps numbers, initials and what follows an apostrophe', () => {
    expect(
      casedByText("GARAM COUNCIL'S MINUTES 7/15/2025, HALL B", [
        "The council's minutes are kept in the hall. Garam has two halls; the minutes of the Garam council are public.",
      ]),
    ).toBe("Garam Council's Minutes 7/15/2025, Hall B");
  });
  it('leaves a command and the name of a setting as they are', () => {
    const readme = ['Run npm install, then npm test. The api folder has the unknown option of the args.'];
    expect(casedByText('NPM', readme)).toBe('NPM');
    expect(casedByText('ARGS_UNKNOWN_OPTION', readme)).toBe('ARGS_UNKNOWN_OPTION');
  });
  it('writes an English title over a text in another script as an English one', () => {
    const manual = [
      '가람 데이터베이스의 cost 계산은 optimizer 가 한다. rule 이 아니라 cost 로 정한다. based 는 접미사다.',
    ];
    expect(casedByText('COST BASED OPTIMIZER', manual)).toBe('Cost Based Optimizer');
  });
  it('keeps the number of a part, and writes an ordinal small', () => {
    const act = [
      'The first title of the act is on harbours. The committee sat in one session.',
      'It is the 1st of June.',
    ];
    expect(casedByText('TITLE IX—COMMITTEE ON HARBOURS, 1ST SESSION', act)).toBe(
      'Title IX—Committee on Harbours, 1st Session',
    );
  });
  it('is chosen so for the document, its name of the file apart', () => {
    const of = { supportingText: [], cover: [], hints: ['MEETING MINUTES'], filename: 'MINUTES.txt' };
    const texts = ['The minutes of the meeting are read out.', 'The next meeting is in May.'];
    expect(chooseTitle({ ...of, texts }).title).toBe('Meeting Minutes');
    expect(chooseTitle({ ...of, hints: [], texts }).title).toBe('MINUTES');
  });
});
