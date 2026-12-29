import { describe, expect, it } from 'vitest';
import { withoutUnshown, withUnshown } from '../src/compile/unshown.ts';

/** Passages k1, k2 are of a source that is worked from and not shown; o1 is of one anybody may open. */
const unshown = { passages: new Set(['k1', 'k2']), editions: new Set(['e1']) };
const PAGE = [
  'Orders are placed in the morning [@k1].',
  '',
  '## Deliveries',
  '',
  'A van leaves at nine.[@k1][@o1] It is back by noon.[@k2]',
  '- Two drivers{{개정:e1}}[@k1]',
  '- {{삭제:e1}}',
  '',
  '{{원문:k1}}',
  '',
  '{{원문:o1}}',
  '',
  '## Route table',
  '',
  '{{원문:k2}}',
  '',
  '## Contacts',
  '',
  '| Desk | Hours | Source |',
  '| --- | --- | --- |',
  '| Counter | 9–12 | [@k1] |',
  '| Yard | 8–17 | [@k1][@k2] |',
].join('\n');

const SHOWN = [
  'Orders are placed in the morning.',
  '',
  '## Deliveries',
  '',
  'A van leaves at nine.[@o1] It is back by noon.',
  '- Two drivers',
  '',
  '{{원문:o1}}',
  '',
  '## Contacts',
  '',
  '| Desk | Hours |',
  '| --- | --- |',
  '| Counter | 9–12 |',
  '| Yard | 8–17 |',
].join('\n');

describe('a page written from a source that is not shown', () => {
  it('is served without a mark of it: no citation, no passage shown whole, no heading or column left empty', () => {
    expect(withoutUnshown(PAGE, unshown)).toBe(SHOWN);
  });

  it('is served as it is to whoever is shown everything', () => {
    expect(withoutUnshown(PAGE, { passages: new Set() })).toBe(PAGE);
  });

  it('keeps a column where a row cites something that is shown', () => {
    const table = '| Desk | Source |\n| --- | --- |\n| Counter | [@k1] |\n| Yard | [@o1] |';
    expect(withoutUnshown(table, unshown)).toBe('| Desk | Source |\n| --- | --- |\n| Counter | |\n| Yard | [@o1] |');
  });

  it('keeps an empty column that was empty all along', () => {
    const table = '| Desk | Notes |\n| --- | --- |\n| Counter[@k1] | |';
    expect(withoutUnshown(table, unshown)).toBe('| Desk | Notes |\n| --- | --- |\n| Counter | |');
  });
});

describe('an edit of it', () => {
  const edit = (from: string, to: string) => {
    expect(SHOWN).toContain(from);
    return withUnshown(PAGE, unshown, SHOWN.replace(from, to));
  };

  it('puts every mark back where nothing was changed', () => {
    expect(withUnshown(PAGE, unshown, SHOWN)).toBe(PAGE);
  });

  it('puts them back on both sides of the words that were changed', () => {
    expect(edit('leaves at nine', 'leaves at ten')).toBe(PAGE.replace('leaves at nine', 'leaves at ten'));
    expect(edit('back by noon', 'back before noon')).toBe(PAGE.replace('back by noon', 'back before noon'));
    expect(edit('Counter | 9–12', 'Counter | 9–13')).toBe(PAGE.replace('Counter | 9–12', 'Counter | 9–13'));
  });

  it('puts them back around lines that were added or taken away', () => {
    expect(edit('- Two drivers', '- Two drivers\n- One helper')).toBe(
      PAGE.replace('- {{삭제:e1}}', '- {{삭제:e1}}\n- One helper'),
    );
    expect(edit('- Two drivers\n', '')).toBe(PAGE.replace('- Two drivers{{개정:e1}}[@k1]\n- {{삭제:e1}}\n', ''));
  });

  it('lets a source go with a page that was written anew', () => {
    expect(withUnshown(PAGE, unshown, 'Nothing here yet.')).not.toContain('A van');
    expect(withUnshown('One line.[@k1]', unshown, 'Quite another matter')).toBe('Quite another matter');
  });

  it('puts back everything, whatever the page', () => {
    const lines = PAGE.split('\n');
    for (let seed = 1; seed <= 300; seed++) {
      let x = seed;
      const next = (n: number) => {
        x = (x * 48271) % 2147483647;
        return x % n;
      };
      const page = Array.from({ length: 1 + next(14) }, () => lines[next(lines.length)]!).join('\n');
      expect(withUnshown(page, unshown, withoutUnshown(page, unshown)), page).toBe(page);
    }
  });
});
