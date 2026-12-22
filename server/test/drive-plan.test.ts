/** The rules a folder tree is kept by, whatever its collection holds (drive/plan.ts). Pure. */
import { describe, expect, it } from 'vitest';
import { namedReason } from '../src/drive/named.ts';
import {
  catchAll,
  countOps,
  type Desired,
  depthOf,
  type FileNode,
  type Filing,
  FOLDER_DEPTH_MAX,
  type FolderNode,
  folderName,
  planFiling,
  planReorganise,
  readArrangement,
  type StatedFolder,
} from '../src/drive/plan.ts';

const folder = (id: string, parent: string | null, name: string, fixed = false): FolderNode => ({
  id,
  parent,
  name,
  about: '',
  fixed,
});
const file = (id: string, at: string | null, fixed = false): FileNode => ({ id, folder: at, fixed });
const say = (f: string, o: Partial<Filing> = {}): Filing => ({
  file: f,
  folder: null,
  create: null,
  confidence: 0.9,
  reason: '',
  ...o,
});
const want = (key: string, parent: string | null, name: string, was: string | null = null) => ({
  key,
  parent,
  name,
  about: '',
  was,
});

describe('a folder name', () => {
  it('is one trimmed line, and nothing that normalises to nothing or runs on', () => {
    expect(folderName('  Field   manuals \n')).toBe('Field manuals');
    expect(folderName('Vehicles/Robots')).toBe('Vehicles/Robots');
    expect(folderName('\t\u0007')).toBeNull();
    expect(folderName('···')).toBeNull();
    expect(folderName('x'.repeat(61))).toBeNull();
  });

  it('lies as deep as its chain of parents, and a broken chain ends where it breaks', () => {
    const parents: Record<string, string | null> = { a: null, b: 'a', c: 'b', loop: 'loop' };
    const of = (id: string) => parents[id];
    expect(depthOf(of, null)).toBe(0);
    expect(depthOf(of, 'c')).toBe(3);
    expect(depthOf(of, 'loop')).toBe(1);
  });
});

describe('a folder of what fits nowhere', () => {
  it('is named by its first word or by being only a word for material, in either content language', () => {
    for (const name of [
      '기타',
      '기타 규정',
      '그 외 자료',
      'Other',
      'Misc · old',
      'Miscellaneous',
      '자료',
      'Documents',
      'Unsorted',
    ])
      expect(catchAll(name), name).toBe(true);
    for (const name of [
      '기타소득 신고',
      '일반 행정',
      '공통 규정',
      'Otherwise noted',
      'General ledger',
      '자료 수집 지침',
    ])
      expect(catchAll(name), name).toBe(false);
  });

  it('is never made: what it would hold stays at its level, and one of the agents there already is emptied', () => {
    const plan = planFiling(
      [folder('regs', null, 'Rules')],
      [
        say('f1', { create: { parent: 'regs', name: '기타 규정', about: '' } }),
        say('f2', { create: { parent: 'regs', name: '기타 규정', about: '' } }),
      ],
      0.6,
    );
    expect(plan).toEqual({
      create: [],
      place: [
        { file: 'f1', folder: 'regs', reason: '', note: 'catch_all' },
        { file: 'f2', folder: 'regs', reason: '', note: 'catch_all' },
      ],
    });
    const tree = [
      folder('regs', null, 'Rules'),
      folder('rest', 'regs', '기타 규정'),
      folder('mine', null, 'Other', true),
    ];
    const files = [file('a', 'rest'), file('b', 'rest'), file('c', 'mine')];
    const ops = planReorganise(tree, files, {
      folders: [
        want('r', null, 'Rules', 'regs'),
        want('x', 'r', '기타 규정', 'rest'),
        want('m', null, 'Other', 'mine'),
      ],
      files: [
        { file: 'a', folder: 'x' },
        { file: 'b', folder: 'x' },
        { file: 'c', folder: 'm' },
      ],
    });
    expect(ops).toEqual([
      { op: 'move_file', file: 'a', folder: 'regs' },
      { op: 'move_file', file: 'b', folder: 'regs' },
      { op: 'remove', folder: 'rest' },
    ]);
    // Kept in the tree stated with its sources left unnamed, or not stated at all: emptied all the same, a person's
    // placement in it apart.
    const kept = planReorganise(
      [...tree, folder('leftover', null, 'Misc')],
      [...files, file('d', 'leftover'), file('e', 'leftover', true)],
      { folders: [want('r', null, 'Rules', 'regs'), want('x', 'r', '기타 규정', 'rest')], files: [] },
    );
    expect(kept).toEqual([
      { op: 'move_file', file: 'a', folder: 'regs' },
      { op: 'move_file', file: 'b', folder: 'regs' },
      { op: 'move_file', file: 'd', folder: null },
      { op: 'remove', folder: 'rest' },
    ]);
  });
});

describe('filing what arrived', () => {
  const tree = [folder('ops', null, 'Operations'), folder('hr', null, 'Personnel'), folder('leave', 'hr', 'Leave')];

  it('puts a source where the agent said, and one it is unsure of or sent nowhere directly under the collection', () => {
    const plan = planFiling(
      tree,
      [
        say('f1', { folder: 'leave' }),
        say('f2', { folder: 'leave', confidence: 0.3 }),
        say('f3', { folder: 'gone' }),
        say('f4'),
      ],
      0.6,
    );
    expect(plan.create).toEqual([]);
    expect(plan.place).toEqual([
      { file: 'f1', folder: 'leave', reason: '' },
      { file: 'f2', folder: null, reason: '', note: 'unsure' },
      { file: 'f3', folder: null, reason: '', note: 'unknown_folder' },
      { file: 'f4', folder: null, reason: '' },
    ]);
  });

  it('makes one folder for the sources that share it, and uses the folder of that name that is there', () => {
    const make = (name: string, parent: string | null = null) => ({ parent, name, about: 'What it gathers.' });
    const plan = planFiling(
      tree,
      [
        say('f1', { create: make('Procurement') }),
        say('f2', { create: make('procurement ') }),
        say('f3', { create: make('PERSONNEL') }),
        say('f4', { create: make('Travel', 'hr') }),
      ],
      0.6,
    );
    expect(plan.create).toEqual([
      { key: 'new_1', parent: null, name: 'Procurement', about: 'What it gathers.' },
      // A level that is divided already gets another folder for one source that fits none of those there.
      { key: 'new_2', parent: 'hr', name: 'Travel', about: 'What it gathers.' },
    ]);
    expect(plan.place).toEqual([
      { file: 'f3', folder: 'hr', reason: '' },
      { file: 'f1', folder: 'new_1', reason: '' },
      { file: 'f2', folder: 'new_1', reason: '' },
      { file: 'f4', folder: 'new_2', reason: '' },
    ]);
  });

  it('does not divide a flat level for one source, and does once several share a folder there', () => {
    const one = planFiling([], [say('f1', { create: { parent: null, name: 'Contracts', about: '' } })], 0.6);
    expect(one).toEqual({ create: [], place: [{ file: 'f1', folder: null, reason: '', note: 'alone' }] });
    const some = planFiling(
      [],
      [
        say('f1', { create: { parent: null, name: 'Contracts', about: '' } }),
        say('f2', { create: { parent: null, name: 'Contracts', about: 'Agreements signed.' } }),
        // Beside a folder that several sources share, a folder for one is a division like it.
        say('f3', { create: { parent: null, name: 'Audits', about: '' } }),
      ],
      0.6,
    );
    expect(some.create.map((c) => [c.name, c.about])).toEqual([
      ['Contracts', 'Agreements signed.'],
      ['Audits', ''],
    ]);
  });

  it('keeps to the depth and to names that are names', () => {
    let deep: FolderNode[] = [];
    for (let i = 1; i <= FOLDER_DEPTH_MAX; i++)
      deep = [...deep, folder(`d${i}`, i === 1 ? null : `d${i - 1}`, `L${i}`)];
    const last = `d${FOLDER_DEPTH_MAX}`;
    const plan = planFiling(
      deep,
      [
        say('f1', { create: { parent: last, name: 'Deeper', about: '' } }),
        say('f2', { create: { parent: 'd1', name: '   ', about: '' } }),
        say('f3', { create: { parent: 'nowhere', name: 'Elsewhere', about: '' } }),
        say('f3', { folder: 'd1' }),
      ],
      0.6,
    );
    expect(plan.place).toEqual([
      { file: 'f1', folder: last, reason: '', note: 'too_deep' },
      { file: 'f2', folder: 'd1', reason: '', note: 'bad_name' },
      // A parent that is not there is the collection; the source is named once.
      { file: 'f3', folder: 'new_1', reason: '' },
    ]);
    expect(plan.create).toEqual([{ key: 'new_1', parent: null, name: 'Elsewhere', about: '' }]);
  });
});

describe('a tree stated anew', () => {
  it('changes nothing when the tree stated is the tree there is', () => {
    const tree = [folder('a', null, 'Alpha'), folder('b', 'a', 'Beta')];
    const files = [file('f1', 'a'), file('f2', 'b')];
    const same: Desired = {
      folders: [want('x', null, 'Alpha', 'a'), want('y', 'x', 'Beta')],
      files: [
        { file: 'f1', folder: 'x' },
        { file: 'f2', folder: 'y' },
      ],
    };
    expect(planReorganise(tree, files, same)).toEqual([]);
  });

  it('puts an owner level over folders by subject when a second owner arrives, keeping the folders that are there', () => {
    // One owner's material by subject; then another owner's on the same subjects.
    const tree = [folder('hr', null, 'Personnel'), folder('sup', null, 'Supply')];
    const files = [file('a1', 'hr'), file('a2', 'hr'), file('a3', 'sup'), file('b1', null), file('b2', null)];
    const ops = planReorganise(tree, files, {
      folders: [
        want('A', null, 'Northern branch'),
        want('B', null, 'Southern branch'),
        want('Ahr', 'A', 'Personnel', 'hr'),
        want('Asup', 'A', 'Supply', 'sup'),
        want('Bhr', 'B', 'Personnel'),
      ],
      files: [
        { file: 'b1', folder: 'Bhr' },
        { file: 'b2', folder: 'Bhr' },
      ],
    });
    expect(ops).toEqual([
      { op: 'create', key: 'A', parent: null, name: 'Northern branch', about: '' },
      { op: 'create', key: 'B', parent: null, name: 'Southern branch', about: '' },
      { op: 'create', key: 'Bhr', parent: 'B', name: 'Personnel', about: '' },
      { op: 'move_folder', folder: 'hr', parent: 'A' },
      { op: 'move_folder', folder: 'sup', parent: 'A' },
      { op: 'move_file', file: 'b1', folder: 'Bhr' },
      { op: 'move_file', file: 'b2', folder: 'Bhr' },
    ]);
    expect(countOps(ops)).toEqual({ created: 3, renamed: 0, moved_folders: 2, moved_files: 2, removed: 0 });
  });

  it('renames a folder it continues, takes one of the same name and place for the one there, and describes it', () => {
    const tree = [folder('a', null, 'Chips'), folder('b', null, 'Cars')];
    const files = [file('f1', 'a'), file('f2', 'b')];
    const ops = planReorganise(tree, files, {
      folders: [
        { key: 'x', parent: null, name: 'Semiconductors', about: 'Memory and logic makers.', was: 'a' },
        { key: 'y', parent: null, name: 'cars', about: 'Car makers and their suppliers.', was: null },
      ],
      files: [],
    });
    expect(ops).toEqual([
      { op: 'rename', folder: 'a', name: 'Semiconductors' },
      { op: 'describe', folder: 'a', about: 'Memory and logic makers.' },
      // Named as the folder there is, in other letters: that folder, and its name as a person reads it stays.
      { op: 'rename', folder: 'b', name: 'cars' },
      { op: 'describe', folder: 'b', about: 'Car makers and their suppliers.' },
    ]);
  });

  it('leaves what a person made or placed: the folder keeps its name and place, the source its folder', () => {
    const tree = [folder('mine', null, 'My picks', true), folder('auto', null, 'Reports')];
    const files = [file('f1', 'mine', true), file('f2', 'auto'), file('f3', 'auto')];
    const ops = planReorganise(tree, files, {
      folders: [want('x', null, 'Selected', 'mine'), want('y', null, 'Reports', 'auto'), want('z', 'x', 'Quarterly')],
      files: [
        { file: 'f1', folder: 'y' },
        { file: 'f2', folder: 'z' },
        { file: 'f3', folder: 'z' },
      ],
    });
    expect(ops).toEqual([
      // Built under the person's folder, which is neither renamed nor described; the person's source stays in it.
      { op: 'create', key: 'z', parent: 'mine', name: 'Quarterly', about: '' },
      { op: 'move_file', file: 'f2', folder: 'z' },
      { op: 'move_file', file: 'f3', folder: 'z' },
      { op: 'remove', folder: 'auto' },
    ]);
  });

  it('makes no folder for nothing or for one source alone at a flat level, and takes away what it empties', () => {
    const tree = [folder('old', null, 'Mixed'), folder('sub', 'old', 'Leftovers')];
    const files = [file('f1', 'sub'), file('f2', 'sub'), file('f3', 'old')];
    const ops = planReorganise(tree, files, {
      folders: [want('p', null, 'Policies'), want('e', null, 'Empty one'), want('s', 'p', 'Single')],
      files: [
        { file: 'f1', folder: 'p' },
        { file: 'f2', folder: 'p' },
        { file: 'f3', folder: 's' },
      ],
    });
    expect(ops).toEqual([
      { op: 'create', key: 'p', parent: null, name: 'Policies', about: '' },
      { op: 'move_file', file: 'f1', folder: 'p' },
      { op: 'move_file', file: 'f2', folder: 'p' },
      // The one source of a folder that alone would divide its level goes to that folder's parent.
      { op: 'move_file', file: 'f3', folder: 'p' },
      { op: 'remove', folder: 'sub' },
      { op: 'remove', folder: 'old' },
    ]);
  });

  it('never moves a folder under itself, deeper than the tree goes, or onto a name that is taken', () => {
    const tree = [folder('a', null, 'A'), folder('b', 'a', 'B'), folder('c', null, 'C'), folder('c2', 'a', 'C')];
    const files = [file('f1', 'a'), file('f2', 'b'), file('f3', 'c'), file('f4', 'c2')];
    const ops = planReorganise(tree, files, {
      folders: [
        want('B', null, 'B', 'b'),
        // Under what is still below it when it is looked at: after B has moved out, A may go under B.
        want('A', 'B', 'A', 'a'),
        // A folder named C is already where this one would go.
        want('C', 'A', 'C', 'c'),
      ],
      files: [],
    });
    expect(ops).toEqual([
      { op: 'move_folder', folder: 'b', parent: null },
      { op: 'move_folder', folder: 'a', parent: 'b' },
    ]);
    // Stated in a loop, or with a parent that is not stated: under the collection.
    const loop = planReorganise([], [file('f1', null), file('f2', null), file('f3', null), file('f4', null)], {
      folders: [want('x', 'y', 'X'), want('y', 'x', 'Y'), want('z', 'missing', 'Z')],
      files: [
        { file: 'f1', folder: 'x' },
        { file: 'f2', folder: 'x' },
        { file: 'f3', folder: 'z' },
        { file: 'f4', folder: 'z' },
      ],
    });
    expect(loop.filter((o) => o.op === 'create').map((o) => (o.op === 'create' ? [o.name, o.parent] : null))).toEqual([
      ['X', null],
      ['Z', null],
    ]);
  });

  it('folds a folder stated twice into one and a folder too deep into its parent, and ignores what it does not know', () => {
    let tree: FolderNode[] = [];
    for (let i = 1; i <= FOLDER_DEPTH_MAX; i++)
      tree = [...tree, folder(`d${i}`, i === 1 ? null : `d${i - 1}`, `L${i}`)];
    const last = `d${FOLDER_DEPTH_MAX}`;
    const files = [file('f1', null), file('f2', null), file('f3', null), file('f4', last), file('f5', null)];
    const ops = planReorganise(tree, files, {
      folders: [
        ...tree.map((t, i) => want(`k${i + 1}`, i === 0 ? null : `k${i}`, t.name, t.id)),
        want('deep', `k${FOLDER_DEPTH_MAX}`, 'Deeper still'),
        want('t1', null, 'Twins'),
        want('t2', null, 'twins'),
      ],
      files: [
        { file: 'f1', folder: 'deep' },
        { file: 'f2', folder: 't1' },
        { file: 'f3', folder: 't2' },
        { file: 'f5', folder: 'no such key' },
        { file: 'no such file', folder: 't1' },
        // Named twice: the first stands.
        { file: 'f2', folder: null },
      ],
    });
    expect(ops).toEqual([
      { op: 'create', key: 't1', parent: null, name: 'Twins', about: '' },
      { op: 'move_file', file: 'f1', folder: last },
      { op: 'move_file', file: 'f2', folder: 't1' },
      { op: 'move_file', file: 'f3', folder: 't1' },
    ]);
  });
});

describe('reading the tags of a stated tree', () => {
  const stated = (
    key: string,
    was: number | null,
    parent: string | null = null,
    name = `Folder ${key}`,
  ): StatedFolder => ({
    key,
    parent,
    name,
    about: '',
    was,
  });
  const existing = [
    { id: 'fa', name: 'Transport' },
    { id: 'fb', name: 'Personnel' },
    { id: 'fc', name: 'Complaints' },
  ];

  it('refuses a tree whose own numbers are not the numbers of the folders there are', () => {
    // The model kept F1–F3 but numbered them 1–3 in an order of its own: "3" is its third folder and F3 at once.
    expect(
      readArrangement([stated('1', 3), stated('2', 1), stated('3', 2)], [{ file: 1, folder: '3' }], existing),
    ).toBeUndefined();
    // Without saying which folder each continues: their names say it.
    const byName = [stated('3', null, null, 'Transport'), stated('x', null, null, 'Complaints')];
    expect(readArrangement(byName, [{ file: 1, folder: '3' }], existing)).toBeUndefined();
    expect(readArrangement(byName, [{ file: 1, folder: 'x' }], existing)).toBeDefined();
    // A number no folder there has is the model's own.
    expect(readArrangement([stated('a', 1), stated('7', null)], [{ file: 1, folder: '7' }], existing)).toBeDefined();
    expect(readArrangement([stated('3', 1), stated('b', 3)], [], existing)).toBeDefined();
    expect(readArrangement([stated('3', 1), stated('b', 3, '3')], [], existing)).toBeUndefined();
  });

  it('refuses a folder said to be one folder and named as another', () => {
    expect(readArrangement([stated('F3', null, null, 'Transport')], [], existing)).toBeUndefined();
    expect(readArrangement([stated('F3', 2)], [], existing)).toBeUndefined();
    expect(readArrangement([stated('q', 3, null, 'Personnel')], [], existing)).toBeUndefined();
    // Renamed: the name of no folder there is.
    expect(readArrangement([stated('F3', null, null, 'Complaints and requests')], [], existing)?.folders[0]?.was).toBe(
      'fc',
    );
  });

  it('reads a folder by its own tag, by the number of the folder it continues and by the folder it is named as', () => {
    const read = readArrangement(
      [stated('F1', 1), stated('new1', null, 'F1'), stated('a', 2), stated('c', null, null, 'Complaints')],
      [
        { file: 1, folder: 'new1' },
        { file: 2, folder: 'f 1' },
        { file: 3, folder: '2' },
        { file: 4, folder: 'F2' },
        { file: 5, folder: null },
        { file: 6, folder: 'nowhere' },
        { file: 7, folder: 'F3' },
      ],
      existing,
    );
    expect(read).toEqual({
      folders: [
        { key: 's0', parent: null, name: 'Folder F1', about: '', was: 'fa' },
        { key: 's1', parent: 's0', name: 'Folder new1', about: '', was: null },
        { key: 's2', parent: null, name: 'Folder a', about: '', was: 'fb' },
        { key: 's3', parent: null, name: 'Complaints', about: '', was: null },
      ],
      files: [
        { file: 1, folder: 's1' },
        { file: 2, folder: 's0' },
        { file: 3, folder: 's2' },
        { file: 4, folder: 's2' },
        { file: 5, folder: null },
        { file: 6, folder: '?nowhere' },
        { file: 7, folder: 's3' },
      ],
    });
  });

  it('takes a folder tagged with a number for the folder of that number', () => {
    expect(readArrangement([stated('F3', null)], [], existing)?.folders[0]?.was).toBe('fc');
    // A number past the folders there are continues none.
    expect(readArrangement([stated('F9', 9)], [], existing)?.folders[0]?.was).toBeNull();
  });

  it('leaves a name two folders share alone while nothing is placed by it', () => {
    const folders = [stated('a', 2), stated('b', 2)];
    expect(readArrangement(folders, [{ file: 1, folder: 'a' }], existing)).toBeDefined();
    expect(readArrangement(folders, [{ file: 1, folder: 'F2' }], existing)).toBeUndefined();
  });
});

describe('the reasons in the drive’s record', () => {
  const listed = {
    folders: ['규정', '인사·복무', 'Security frameworks'],
    sources: ['출장비 규정', '구별 견인 데이터'],
  };
  it.each([
    ['공무 출장은 F2(인사·교육·복무) 폴더에 해당함.', '공무 출장은 인사·교육·복무 폴더에 해당함.'],
    ['규정 묶음(F1) 아래에 두되 F1 바로 아래에 둔다.', '규정 묶음 아래에 두되 ‘규정’ 바로 아래에 둔다.'],
    ["F2 '인사·복무' 폴더에 같은 자료가 2건 있음.", "'인사·복무' 폴더에 같은 자료가 2건 있음."],
    ["새로 들어온 '출장비 규정'(N1)을 추가함.", "새로 들어온 '출장비 규정'을 추가함."],
    ['N2(구별 견인 자료)은 지역별 자료임.', '구별 견인 자료는 지역별 자료임.'],
    ['N1과 같은 연속 간행물.', '‘출장비 규정’과 같은 연속 간행물.'],
    ['N2와 F2가 가까움.', '‘구별 견인 데이터’와 ‘인사·복무’가 가까움.'],
    ['It fits the framework folder (F3) and F3 only.', 'It fits the framework folder and ‘Security frameworks’ only.'],
    // Not a number of the list, or not a number of a list at all.
    ['F9 폴더와 F-15, JADC2, SDF2는 그대로 둔다.', 'F9 폴더와 F-15, JADC2, SDF2는 그대로 둔다.'],
  ])('says %s by name', (said, read) => expect(namedReason(said, listed)).toBe(read));
});
