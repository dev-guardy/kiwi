/**
 * A person correcting what a source is and how it stands to others (api/sources-admin.ts):
 * its title and other fields, its relations, editions joined wrongly or kept apart wrongly.
 */
export const sources = {
  'sources.missing': 'The source was not found.',
  'sources.field.unknown': 'A source has no such field.',
  'sources.field.invalid': 'The value is not valid: {reason}',
  'sources.relation.missing': 'The relation was not found.',
  'sources.relation.status': 'Say confirmed, uncertain or rejected.',
  'sources.relation.kind': 'Not a kind of relation between sources.',
  'sources.relation.side': 'The source the relation is said of must be one of the two.',
  'sources.split.notLinked': 'Only a version that is part of a source can be taken out of it.',
  'sources.split.onlyEdition': 'This is the only version of its source: there is nothing to take it out of.',
  'sources.merge.same': 'A source cannot be made a version of itself.',
  'sources.merge.otherCollection':
    'Sources in different collections have different readers, so they cannot become one source.',
  'sources.merge.hasPages':
    'Pages are written from this source ({pages}) or cite it ({citing}), so it stays a source of its own. It is now recorded as a version of the other source.',
  // A source's kind in the reader's words (ingest/kinds.ts); a kind outside the vocabulary is shown as named.
  'sources.kind.regulation': 'Regulation',
  'sources.kind.law': 'Law',
  'sources.kind.guideline': 'Guideline',
  'sources.kind.directive': 'Directive',
  'sources.kind.analyst_report': 'Analyst report',
  'sources.kind.research_paper': 'Research paper',
  'sources.kind.report': 'Report',
  'sources.kind.plan': 'Plan',
  'sources.kind.slide_deck': 'Slide deck',
  'sources.kind.minutes': 'Minutes',
  'sources.kind.manual': 'Manual',
  'sources.kind.training_material': 'Training material',
  'sources.kind.contract': 'Contract',
  'sources.kind.notice': 'Notice',
  'sources.kind.form': 'Form',
  'sources.kind.letter': 'Letter',
  'sources.kind.memo': 'Memo',
  'sources.kind.data_table': 'Data table',
  'sources.kind.press_release': 'Press release',
  'sources.kind.document': 'Document',
  'sources.kind.other': 'Other',
} as const;
