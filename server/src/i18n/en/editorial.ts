/**
 * What the AI editors looked at and decided about pages that draw on several sources
 * (compile/discover.ts, compile/editorial.ts), as an administrator reads it (api/editorial.ts).
 * `{what}` is a source or page title, or the words for one this reader may not open.
 */
export const editorial = {
  'editorial.start.new_material': 'New or changed source: {what}',
  'editorial.start.near_page': 'Closely related to a page: {what}',
  'editorial.start.thin_page': 'A page that rests on few or old sources: {what}',
  'editorial.start.under_used': 'A source few have read or cited: {what}',
  'editorial.start.conflict': 'Sources disagree on a page: {what}',
  'editorial.start.rich_no_page': 'Many closely related passages and no page covering them, around {what}',
  'editorial.start.isolated': 'Not connected to anything yet: {what}',
  'editorial.start.search_gap': 'Searched {searches} times by {searchers} people, and nothing was opened',
  'editorial.start.sample': 'A sample of sources not looked at yet: {what}',
  'editorial.start.page_rule': 'Planned again: {what}',
  'editorial.restrictedSource': 'a source you cannot open',
  'editorial.restrictedPage': 'a page you cannot open',
  'editorial.unwritten': 'a page not written yet',
  'editorial.removed': 'something removed since',

  'editorial.done.new_page': 'Started a new page from {n} independent sources.',
  'editorial.done.extend': 'Added sources to an existing page, which is written again.',
  'editorial.done.converted':
    'Proposed as a new page. An existing page already draws on most of its sources, so that page was extended instead.',
  'editorial.done.dated_section':
    'Added what later sources say to an existing page, by date, beside what earlier ones said.',
  'editorial.done.link': 'Linked the pages as “see also”, without writing either again.',
  'editorial.done.fold': 'Folded the page into its source’s overview, which is written again.',
  'editorial.fold.proposed':
    'Proposed folding {from} into {into}: {reason}. Nothing changes until an administrator accepts.',
  'editorial.fold.accepted': 'Folded {from} into {into}, accepted by {name}.',
  'editorial.fold.dismissed': 'Proposed folding {from} into {into}; dismissed by {name}.',
  'editorial.fold.why.aside': 'it is about the source itself (a notice, contacts, its own history), not its subject',
  'editorial.fold.why.untrusted': 'it rests only on tables whose numbers were not read reliably',
  'editorial.fold.why.overview': 'the overview can say what it says',
  'editorial.fold.why.short': 'it is too short to explain anything on its own',
  'editorial.fold.why.whole': 'the whole source fits one page: its overview carries all of it',
  'editorial.fold.why.unplaced': 'no part of it stands as a page of its own',
  // 'page', 'needed': the block holding most of it is a page of the new plan, but no page of that plan holds half of it.
  'editorial.fold.why.page': 'what it says is spread over several other pages',
  'editorial.fold.why.needed': 'what it says is spread over several other pages',
  'editorial.proposed':
    'Proposed joining {from} into {into}: one thing under two names. Nothing changes until an administrator accepts.',
  'editorial.accepted': 'Joined {from} into {into}, accepted by {name}.',
  'editorial.dismissed': 'Proposed joining {from} into {into}; dismissed by {name}.',
  'editorial.held': 'Held by the editors. It is looked at again when its sources change.',
  'editorial.refusal.below_assertiveness':
    'Held: the editors were less sure ({confidence}) than the setting asks ({needed}). It is looked at again when its sources change.',
  'editorial.refusal.not_wanted':
    'Not written: the editors did not find both a reader who would look for it and enough evidence.',
  'editorial.refusal.covered': 'Not written: an existing page already explains it.',
  'editorial.refusal.no_title': 'Not written: no title was proposed.',
  'editorial.refusal.thin': 'Not written: it needs passages from {needed} independent sources, and has them from {n}.',
  'editorial.refusal.title_taken': 'Not written: another page already has this title or name.',
  'editorial.refusal.not_extendable': 'Not done: only a page drawing on several sources can be extended.',
  'editorial.refusal.nothing_new': 'Not done: the page already rests on these passages.',
  'editorial.refusal.undated': 'Not done: the date of the later sources is not known.',
  'editorial.refusal.no_pages': 'Not done: a link needs two pages.',
  'editorial.refusal.not_mergeable': 'Not proposed: only two concept pages can be joined.',
  'editorial.refusal.gone': 'Not joined: one of the two pages has been joined to another or withdrawn since.',
  'editorial.refusal.reverted': 'Undone by an operator after it was carried out.',
  'editorial.refusal.failed': 'Failed while being carried out. It is looked at again when its sources change.',
  'editorial.refusal.unknown': 'Not done.',
  'editorial.missing': 'That proposal was not found. It may have been removed with one of its sources.',
  'editorial.decided': 'This proposal has already been answered.',

  // The reply format's names of the editors' actions, as they are said inside a reason (api/decision-text.ts).
  'editorial.code.new_page': 'new page',
  'editorial.code.dated_section': 'dated section',
  'editorial.code.extend': 'extension',
  'editorial.code.link': 'link',
  'editorial.code.merge': 'merge',
  'editorial.code.hold': 'hold',
} as const;
