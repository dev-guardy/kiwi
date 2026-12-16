/** People editing pages: what a refused edit or revert says. */
export const edit = {
  'edit.signIn': 'Sign in to edit.',
  'edit.adminsOnly': 'On this wiki only administrators can edit pages.',
  'edit.empty': 'The text is empty.',
  'edit.tooLong': '{label} is too long ({max} characters at most).',
  'edit.rawCitation': 'Cite a source by its number in the source list, like [3].',
  'edit.unknownCitation':
    'These numbers are not in the source list: {numbers}. To write a number as it is, escape it like \\[{first}].',
  'edit.unknownMark':
    'There is an amendment mark that was not on the page ({{개정:…}}). Marks that were already there can be moved or removed, not added.',
  'edit.badLink': 'Only http, https and mailto addresses can be linked.',
  'edit.unchanged': 'Nothing was changed.',
  'edit.conflict': 'The page changed while you were editing.',
  'edit.otherSources': 'That revision was written from different sources than the current page. It cannot be restored.',
  'edit.sameText': 'That revision and the current page say the same.',
  'edit.noSection': 'That section is not in the page as it stands, or its heading appears twice.',
  'edit.noRevision': 'That revision was not found.',
} as const;
