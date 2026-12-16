/** Deciding about the agents' work: proposals, a page's mode, the pause. What a refused request says. */
export const review = {
  'review.missing': 'That proposal was not found. It may have been removed with one of its sources.',
  'review.decided': 'This proposal has already been decided.',
  'review.stale':
    'The page changed after this proposal was written. Approving it would undo that change. Have it written again for the page as it is now.',
  'review.locked':
    'This page is locked against AI editing, and nothing in this proposal answers a change to a source it cites. Unlock the page to have it written again.',
  'review.reasonNeeded':
    'Pick a reason for turning this down, or write your own. The agents are given it the next time they write this page.',
  'review.evidenceChanged':
    'One of the sources this proposal newly cites has changed or been removed since it was written. Have it written again from the sources as they are now.',
  'review.nothingTaken': 'Choose at least one change to publish.',
  'review.lockedRebuild': 'This page is locked against AI editing. Unlock it before ordering a rewrite.',
  'review.badMode': 'Choose automatic, review first, locked, or the wiki setting.',
  'review.pauseReason': 'Say why the agents are being paused. Everyone who sees them idle reads it.',
} as const;
