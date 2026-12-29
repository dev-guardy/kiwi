import { describe, expect, it } from 'vitest';
import { find } from '../src/people/find.ts';
import { partsPlain } from '../src/people/parts.ts';
import { asHeld, bareOf } from '../src/people/posts.ts';
import { joins, plain, wordsOf } from '../src/people/short.ts';
import { answered, headOf, placesOf, unitAt, unitNamed } from '../src/people/view.ts';
import { knownOf } from './helpers/people.ts';

const at = (person: string, units: string[], post: string) => ({ person, units: ['Larkfield', ...units], post });
const staff = knownOf({
  staff: {
    title: 'Larkfield staff list',
    issuer: 'Larkfield',
    seats: [
      at('Mara Quill', ['Sales'], 'Head of Sales'),
      at('Ivo Brandt', ['Sales'], 'Sales Manager'),
      at('Lena Fry', ['Sales'], 'Senior Sales Engineer'),
      at('Odile Marsh', ['Finance', 'Payroll'], 'Payroll Manager'),
      at('Tess Okoro', ['Finance', 'Payroll'], 'Payroll Clerk'),
      at('Ben Osei', ['Finance'], 'Chief Financial Officer'),
      at('Pia Lund', ['Operations', 'Warehouse'], 'Warehouse Manager'),
      at('Gus Weir', ['Operations', 'Warehouse'], 'Forklift Operator'),
      at('Ana Reyes', ['Operations'], 'VP Operations'),
      at('Kofi Mensah', ['Operations', 'Maintenance'], 'Maintenance Engineer'),
      at('Jo Lindqvist', ['People Operations'], 'Director, People Operations'),
      at('Rui Costa', ['Human Resources'], 'HR Manager'),
      at('Will Turner', ['Human Resources'], 'Recruiter'),
      { units: ['Larkfield'], person: null, post: 'Front desk', phones: ['555-0100'] },
    ],
  },
});
for (const n of staff.parts.keys()) staff.parts.set(n, partsPlain(n));

describe('a post as its unit has it written', () => {
  const unit = unitAt(staff, 'larkfield>finance');
  const other = unitAt(staff, 'larkfield>sales');
  const seat = (post: string, document_id = 'list', of = unit) => ({ post, unit: of, document_id });
  const written = (post: string, ...beside: ReturnType<typeof seat>[]) => asHeld([seat(post), ...beside])(seat(post));

  it('is in full where a source has the first letters of it', () => {
    expect(written('CFO', seat('Chief Financial Officer', 'chart'))).toBe('Chief Financial Officer');
    expect(written('A.', seat('Auditor'))).toBe('Auditor');
    expect(written('AUDITOR', seat('Auditor'), seat('Auditor'))).toBe('Auditor');
  });

  it('is as it stands where the letters may be of two, of another unit, or one letter of another source', () => {
    expect(written('VP', seat('Vice President'), seat('Vendor Planner'))).toBe('VP');
    expect(written('CFO', seat('Chief Financial Officer', 'list', other))).toBe('CFO');
    expect(written('A.', seat('Auditor', 'chart'))).toBe('A.');
    expect(written('A.', seat('Auditor'), seat('Accountant'))).toBe('A.');
  });
});

/** The words of an English question as they are heard, their plurals told by hand here for want of an engine. */
const ask = (q: string) => {
  const heard = wordsOf(q).map((w) => {
    const said = w.replace(/['’]s$/, '');
    return [
      w,
      {
        stems: [said, said.replace(/(?<=[^s])s$/, '')].filter((x) => x !== w),
        asking: joins(said),
      },
    ] as const;
  });
  staff.directory.heard.set(q, new Map(heard));
  for (const w of [q, ...wordsOf(q)]) staff.parts.set(w, partsPlain(w));
  return q;
};
const found = (q: string) => {
  const { people, now, whole } = answered(staff, ask(q), 50);
  return whole
    ? people
        .slice(0, now)
        .map((p) => p.name)
        .sort()
    : [];
};

describe('a post with the name of its unit in it', () => {
  it.each([
    ['head of sales', 'Mara Quill'],
    ["who's the head of sales?", 'Mara Quill'],
    ['sales manager', 'Ivo Brandt'],
    ['manager of payroll', 'Odile Marsh'],
    ['HR manager', 'Rui Costa'],
    ['human resources manager', 'Rui Costa'],
    ['director of people operations', 'Jo Lindqvist'],
    ['vp operations', 'Ana Reyes'],
    ['sales engineer', 'Lena Fry'],
  ])('is found however it is said: %s', (q, who) => {
    expect(found(q)).toEqual([who]);
  });

  it('is one post in all the units that have one', () => {
    expect(found('managers')).toEqual(['Ivo Brandt', 'Odile Marsh', 'Pia Lund', 'Rui Costa']);
    // The most of them are held alone, one in each unit: that post heads a unit.
    expect(headOf(staff, unitAt(staff, 'Payroll')!)?.person.name).toBe('Odile Marsh');
    expect(headOf(staff, unitAt(staff, 'Warehouse')!)?.person.name).toBe('Pia Lund');
  });

  it('is taken apart in Korean where a unit and a post are written together', () => {
    const k = knownOf({
      list: {
        seats: [
          { units: ['가온상사', '영업팀'], person: '김하늘', post: '영업팀장' },
          { units: ['가온상사', '생산부'], person: '박서준', post: '생산부장' },
          { units: ['가온상사', '인사팀'], person: '이도윤', post: '팀장' },
        ],
      },
    });
    expect(k.resolved.people.map((p) => p.places[0]!.bare)).toEqual(['팀장', '부장', '팀장']);
    k.parts.set('팀장', ['팀', '장']);
    expect(
      find(k.directory, '팀장')
        .people.map((h) => h.card.person.name)
        .sort(),
    ).toEqual(['김하늘', '이도윤']);
  });

  it('stays as it is where it names no unit', () => {
    const parts = new Map([['Sales', ['Sales']]]);
    const written = { posts: new Map([['clerk', 'Clerk']]), parts, joins };
    expect(bareOf('Forklift Operator', unitAt(staff, 'Warehouse'), written)).toBe('Forklift Operator');
    expect(bareOf('Sales', unitAt(staff, 'Sales'), written)).toBe('Sales');
    expect(bareOf('Clerk', null, written)).toBe('Clerk');
  });
});

describe('a post by a part of it', () => {
  it('is found by a word of it, and by its first letters', () => {
    expect(found('forklift')).toEqual(['Gus Weir']);
    expect(found('CFO')).toEqual(['Ben Osei']);
    expect(found('chief financial officer')).toEqual(['Ben Osei']);
  });

  it('is of all kinds of them where it is said of several, and of whoever is called just that where of one', () => {
    expect(found('engineers')).toEqual(['Kofi Mensah', 'Lena Fry']);
    expect(found('engineer')).toEqual(['Kofi Mensah']);
  });

  it('is what a search is after by itself, as a desk is by a piece of its name', () => {
    expect(find(staff.directory, ask('CFO')).called).toBe(true);
    expect(find(staff.directory, ask('desk')).called).toBe(true);
    expect(find(staff.directory, ask('Payroll')).called).toBe(false);
  });
});

describe('small words', () => {
  it('are nobody in a sentence, and somebody by themselves', () => {
    expect(found('who will run payroll')).not.toContain('Will Turner');
    expect(found('will')).toEqual(['Will Turner']);
    expect(plain("Will Turner's")).toBe('willturners');
    expect(found("Will Turner's")).toEqual(['Will Turner']);
  });

  it('are kept together where an apostrophe is of the word', () => {
    expect(wordsOf(`who's "O'Brien"? the 'desk'`)).toEqual(["who's", "O'Brien", 'the', 'desk']);
  });
});

describe('somebody with two places', () => {
  it('is shown at the one that was asked for', () => {
    const k = knownOf({
      list: {
        seats: [{ units: ['가온상사', '경영지원본부'], person: '백지호', post: '본부장', phones: ['010-1111-2222'] }],
      },
      board: {
        seats: [{ units: ['가온상사', '정보보호협의회'], person: '백지호', post: '위원', phones: ['010-1111-2222'] }],
      },
    });
    const place = (q: string) => answered(k, q, 9).people.map((p) => [p.post, p.path.at(-1)?.name]);
    expect(k.resolved.people).toHaveLength(1);
    expect(place('위원')).toEqual([['위원', '정보보호협의회']]);
    expect(place('본부장')).toContainEqual(['본부장', '경영지원본부']);
  });

  it('has one, where one of the lists says the post and not where it is', () => {
    const phones = ['010-1111-2222'];
    const where = (...seats: Array<{ units: string[]; post: string }>) => {
      const k = knownOf(
        Object.fromEntries(seats.map((s, i) => [`list ${i}`, { seats: [{ ...s, person: '백지호', phones }] }])),
      );
      return placesOf(k, k.directory.cards[0]!).map((p) => [
        p.path.map((u) => u.name).join(' > '),
        p.post,
        p.sources.length,
      ]);
    };
    const [there, nowhere] = [
      { units: ['가온상사'], post: '대표이사' },
      { units: [], post: '대표이사' },
    ];
    expect(where(there, nowhere)).toEqual([['가온상사', '대표이사', 2]]);
    expect(where(nowhere, there)).toEqual([['가온상사', '대표이사', 2]]);
    expect(where(there, { units: [], post: '이사회 의장' })).toHaveLength(2);
  });
});

describe('whoever heads a unit', () => {
  const company = (name: string, ...rest: Array<[string, string[], string]>) => ({
    title: `${name} phone book`,
    seats: rest.map(([person, units, post]) => ({ person, units: [name, ...units], post })),
  });
  const books = {
    energy: company(
      'Larkfield Energy',
      ['Nils Archer', ['Executive Office'], 'Managing Director'],
      ['Ada Bloom', ['Finance'], 'Finance Director'],
      ['Tim Cole', ['Finance'], 'Accountant'],
      ['Vera Dunn', ['Engineering'], 'Head of Engineering'],
      ['Hugo Ellis', ['Engineering'], 'Site Engineer'],
      ['Iris Frost', ['Information Technology'], 'Head of Information Technology'],
      ['Omar Gale', ['Information Technology'], 'Support Analyst'],
    ),
    retail: company(
      'Larkfield Retail',
      ['Paula Hart', ['Executive Office'], 'Managing Director'],
      ['Sam Irons', ['Finance'], 'Finance Director'],
      ['Lucy Jarvis', ['Finance'], 'Accountant'],
      ['Dirk Kane', ['IT'], 'IT Manager'],
      ['Emma Lowe', ['IT', 'Infrastructure'], 'Infrastructure Manager'],
      ['Finn Moss', ['IT', 'Infrastructure'], 'Support Analyst'],
      ['Greta Nash', ['Stores'], 'Head of Stores'],
    ),
    logistics: company(
      'Larkfield Logistics',
      ['Otto Perry', ['Warehouse'], 'Head of Warehouse'],
      ['Rosa Quinn', ['Warehouse'], 'Operative'],
      ['Seth Rowe', ['Finance'], 'Finance Director'],
      ['Tara Stone', ['Transport'], 'Head of Transport'],
    ),
  };
  const group = knownOf(books);
  for (const n of group.parts.keys()) group.parts.set(n, partsPlain(n));
  const heads = (q: string) => {
    for (const w of [q, ...wordsOf(q)]) group.parts.set(w, partsPlain(w));
    const heard = wordsOf(q).map((w) => [w, { stems: [] as string[], asking: joins(w) }] as const);
    group.directory.heard.set(q, new Map(heard));
    const { people, now, named } = answered(group, q, 20);
    return named === wordsOf(q).join(' ') ? people.slice(0, now).map((p) => p.name) : null;
  };

  it('is found by a word for that, where no post is called so', () => {
    expect(heads('head of finance')).toEqual(['Ada Bloom', 'Sam Irons', 'Seth Rowe']);
    expect(heads('head of warehouse')).toEqual(['Otto Perry']);
  });

  it('has a unit by all of its name that is its own, and by the first letters of one that is written out', () => {
    expect(find(group.directory, 'Energy').units.map((u) => u.unit.name)).toEqual(['Larkfield Energy']);
    expect(heads('head of energy')).toEqual(['Nils Archer']);
    expect(heads('head of IT')?.sort()).toEqual(['Dirk Kane', 'Iris Frost']);
  });

  it('is nobody where the words name no unit for certain', () => {
    expect(heads('head office')).toBeNull();
    expect(heads('team lead')).toBeNull();
  });

  it('is whom the list of a company begins with, and not the head of its first department', () => {
    const of = (unit: string) => headOf(group, unitAt(group, unit)!)?.person.name;
    expect(of('Larkfield Energy')).toBe('Nils Archer');
    expect(of('Larkfield Retail')).toBe('Paula Hart');
    expect(of('Larkfield Logistics')).toBeUndefined();
  });

  it('is the one whose post has the name of the unit, though a unit in it has a manager as well', () => {
    expect(headOf(group, unitAt(group, 'IT')!)?.person.name).toBe('Dirk Kane');
  });

  it('is told by the post they hold, where the chart of next year has no more than their name', () => {
    const heads = ['Nils Archer', 'Paula Hart'].map((person, i) => ({
      person,
      units: [['Larkfield Energy', 'Larkfield Retail'][i]!],
      listed: false,
      from: '2027-02-01',
    }));
    const k = knownOf({ ...books, chart: { date: '2027-01-03', seats: heads } });
    expect(unitNamed(k, unitAt(k, 'Larkfield Energy')!).head).toMatchObject({
      name: 'Nils Archer',
      post: 'Managing Director',
      when: 'now',
    });
  });
});

describe('a word of what somebody does', () => {
  it('is met from where a word begins, and by no letters in the middle of one', () => {
    const k = knownOf({
      desk: { seats: [{ person: 'Felix Marsh', units: ['Service Desk'], about: 'laptops and hardware' }] },
    });
    const by = (q: string) => find(k.directory, q).people.map((h) => h.card.person.name);
    expect(by('laptop')).toEqual(['Felix Marsh']);
    expect(by('hardware')).toEqual(['Felix Marsh']);
    expect(by('R&D')).toEqual([]);
  });
});
