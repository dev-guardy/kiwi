/*
 * The words: docs/GLOSSARY.md holds the one word used, in English and in Korean,
 * for each thing in the interface — 자료/source for an original, 위키 글/page for what the wiki
 * writes, 자료 버전/version, 근거 구간/passage, 글 개정/revision, 에이전트/agent apart from
 * 실행기/runner — and the dates kept apart. Strings here follow that list.
 *
 * Style: sentence case, no exclamation marks, full sentences end with a period, labels and
 * buttons do not. Say what happened and what to do next; never apologise or cheer.
 */
export const common = {
  // A title quoted in running text: “Identify” in English, 「식별」 in Korean.
  'common.titleQuoted': '“{title}”',
  'common.cancel': 'Cancel',
  'common.save': 'Save',
  'common.retry': 'Try again',
  'common.loading': 'Loading…',
  'appearance.menu': 'Text size',
  'appearance.text': 'Text size',
  'appearance.text.small': 'Small',
  'appearance.text.standard': 'Standard',
  'appearance.text.large': 'Large',
  'common.seeAll': 'See all',
  'common.loadingLabel': 'Loading',
  'common.tableScrolls': 'Table {n}, scrolls sideways',
  'pager.prev': 'Previous page',
  'pager.next': 'Next page',
  'pager.page': 'Page {n}',
  'error.request': 'The request could not be completed.',

  'time.justNow': 'just now',

  'kind.doc': 'Source overview',
  'kind.section': 'Topic',
  'kind.concept': 'Concept',
  'kind.changes': 'Amendments',
  'kind.synthesis': 'Across sources',
  'kind.post': 'Blog post',
  'kind.thread': 'Community',
  'kind.source': 'File',
  'pageKind.outlook_over_time': 'Outlooks over time',
  'pageKind.comparison': 'Comparison',
  'pageKind.concept_across_sources': 'One term across sources',
  'pageKind.change_history': 'History of changes',
  'pageKind.findings_across_studies': 'Findings across studies',
  'pageKind.briefing': 'Briefing',
  'pageKind.explainer': 'Explainer',
  'pageKind.roundup': 'Roundup',

  'task.parse': 'Parsing',
  'task.link': 'Linking',
  'task.index_document': 'Indexing',
  'task.reindex': 'Filling the search index',
  'task.plan': 'Planning',
  'task.write': 'Writing',
  'task.discover': 'Looking for subjects',
  'task.patrol': 'Patrol',
  'task.profile': 'Profiling sources',
  'task.relate': 'Relating sources',
  'task.review': 'Reviewing',
  'task.organise': 'Organising concepts',
  'task.file': 'Filing sources in folders',
  'task.claims': 'Reading claims',
  'task.reconsider': 'Checking claims against new sources',
  'task.challenge': 'Discussing a disagreement',
  'task.revisit': 'Going back to an open question',
  'task.post': 'Blog post',
  'task.visit': 'Community visit',
  'task.reply': 'Answer to a comment',
  'task.trial': 'Trial',
  'task.fetch': 'Fetching web pages',
  'task.web_run': 'Collecting web sources',
} as const;
