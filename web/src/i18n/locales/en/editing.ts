/** People's editing beside the agents': section locks, drafts found again, merging, reverts with a reason, maintenance runs. */
export const editing = {
  'locks.lock': 'Lock',
  'locks.unlock': 'Unlock',
  'locks.locked': 'Locked against automatic editing',
  'locks.lockNamed': 'Lock “{heading}” against automatic editing',
  'locks.unlockNamed': 'Unlock “{heading}”',
  'locks.lockedNamed': '“{heading}” is locked against automatic editing',
  'locks.by': 'Locked by {name}',
  'locks.lockTitle': 'Lock “{heading}”?',
  'locks.lockBody':
    'The agents will keep this section word for word. When its sources change, they propose the change for a person to review instead of rewriting it. People can still edit it.',
  'locks.unlockTitle': 'Unlock “{heading}”?',
  'locks.unlockBody': 'From the next update the agents may rewrite this section again. It was locked because:',
  'locks.reason': 'Reason',
  'locks.reasonPlaceholder': 'e.g. Wording agreed with the legal team',
  'locks.reasonNeeded': 'Say why, for whoever reads the lock next.',
  'locks.failed': 'The lock could not be changed. Try again.',
  'locks.panel': 'Locked sections',
  'locks.count_one': '{n} locked',
  'locks.count_other': '{n} locked',
  'locks.none': 'None',
  'locks.panelNote':
    'A locked section keeps its words through the agents’ updates; what they would change in it comes as a proposal.',
  'locks.noSections': 'This page has no headings to lock by.',
  'locks.lost': 'This heading is no longer on the page',
  // A person, to a guest who is not told who (server auth/acl.ts nameShown).
  'people.editor': 'Editor',

  'history.revert_why': 'Why are you reverting?',
  'history.revert_note': 'Note',
  'history.revert_note_optional': 'Note (optional)',
  'history.revert_memo':
    'The agents are told why, and do not make the same change again until a source it rests on has a new edition.',
  'history.revert_needed': 'Pick a reason or write one.',
  'history.undo.standing': 'The agents will not make this change again until a source has a new edition.',
  'history.undo.lapsed': 'A source has a new edition since: the agents may look at this again.',
  'history.undo.lifted': 'Undone in r{seq} by {name}: the change is back, and the agents may make it again.',
  'history.agentThen': 'Wrote as {name}',

  'recent.run.refresh_one': 'Writing instructions changed: {n} page rewritten',
  'recent.run.refresh_other': 'Writing instructions changed: {n} pages rewritten',
  'recent.run.review_one': 'Doubted pages checked again: {n} page revised',
  'recent.run.review_other': 'Doubted pages checked again: {n} pages revised',
  'recent.run.other_one': 'Routine upkeep: {n} page revised',
  'recent.run.other_other': 'Routine upkeep: {n} pages revised',

  'ai.reason.section_locked': 'A locked section would change',
} as const;
