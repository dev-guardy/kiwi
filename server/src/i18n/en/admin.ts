/** The administrator console: users, groups, collections, agents, orders, tasks. */
export const admin = {
  'admin.nothing': 'Nothing to change.',
  'admin.login.space': 'The ID cannot contain spaces.',
  'admin.login.taken': 'This ID is already in use.',
  'admin.user.missing': 'The user was not found.',
  'admin.user.gone': 'One of the users no longer exists. Reload the page and try again.',
  'admin.self.admin': 'You cannot remove your own administrator role. Ask another administrator.',
  'admin.self.disable': 'You cannot suspend your own account. Ask another administrator.',
  'admin.lastAdmin': 'This is the last active administrator. Make someone else an administrator first.',

  'admin.group.gone': 'One of the groups no longer exists. Reload the page and try again.',
  'admin.group.nameTaken': 'A group with this name already exists.',
  'admin.group.keyTaken': 'A group with this identifier already exists.',
  'admin.group.missing': 'The group was not found.',
  'admin.group.inUse': 'This group is among the readers of {names}. Remove it from their readers first.',
  'admin.group.inUseMore_one':
    'This group is among the readers of {names} and {n} more collection. Remove it from their readers first.',
  'admin.group.inUseMore_other':
    'This group is among the readers of {names} and {n} more collections. Remove it from their readers first.',
  'admin.members.none': 'Choose the users to add.',

  'admin.readers.invalid': 'The readers are not valid. Choose from everyone, signed-in users, groups and users.',
  'admin.readers.none': 'Choose at least one reader.',
  'admin.readers.max': 'A collection can have at most 500 readers.',
  'admin.readers.groupGone': 'The readers include a group that no longer exists. Reload the page and choose again.',
  'admin.readers.userGone': 'The readers include a user that no longer exists. Reload the page and choose again.',
  'reader.all': 'Everyone',
  'reader.members': 'Signed-in users',
  'reader.groupGone': 'Deleted group',
  'reader.userGone': 'Deleted user',

  'admin.collection.nameTaken': 'A collection with this name already exists.',
  'admin.collection.missing': 'The collection was not found.',
  'admin.collection.accessFailed':
    'The readers could not be changed, so the name and description were not saved either. Try again in a moment.',

  'admin.agents.count': 'The number of agents must be between 1 and {max}.',
  'admin.agent.missing': 'The agent was not found.',
  'admin.agent.spaces': 'The name cannot contain consecutive spaces.',
  'admin.agent.taken': '“{name}” is already the name of another agent.',
  'admin.agent.off':
    '{name} is not among the working agents now. Raise the number of agents, then give the order again.',

  'admin.order.kind': 'The order must be one of patrol, rewrite, rewrite_document, reread.',
  'admin.order.missing': 'The order was not found. It may have been started or cancelled already.',
  'admin.order.running': 'An agent has already started on this order, so it can no longer be cancelled.',
  'admin.page.missing': 'The page was not found.',
  'admin.page.humanEdited': 'People have edited this page. Writing it again discards their edits.',
  'admin.document.missing': 'The source was not found.',
  'admin.document.noVersion': 'This source has no version to read yet.',
  // What was ordered, said back to the administrator.
  'order.patrol': 'Patrol',
  'order.rewrite': 'Rewrite “{title}”',
  'order.reread': 'Read the original of “{title}” again',
  'order.rewriteDocument': 'Rewrite the pages of “{title}” ({pages})',
  'order.rewriteDocumentKept':
    'Rewrite the pages of “{title}” ({pages}; {edited} edited by people are left as they are)',

  'admin.settings.adminsRead': 'admins_read must be all or own.',
  'admin.settings.timeZone': 'time_zone must be the name of a time zone, such as Europe/Paris.',
  'admin.settings.uploadBy': 'upload_by must be admins, unsorted or members.',
  'admin.settings.editBy': 'edit_by must be admins or members.',
  'admin.settings.budgetTokens': 'The daily budget must be a number of tokens, 0 or more. 0 means no limit.',
  'admin.settings.budgetReserve': 'The reserve must be between 0 and {max} percent.',
  'admin.settings.refresh': 'Pages rewritten per round must be a whole number from 0 to {max}.',
  'admin.settings.cover': 'Sources repaired per round must be a whole number from 0 to {max}.',
  'admin.review.status': 'status must be acknowledged, resolved or null.',
  'admin.tasks.status': 'status must be one of failed, queued, running.',
  'admin.task.missing': 'The task was not found.',
  'admin.task.notFailed': 'Only a failed task can be run again.',
  'admin.task.changed': 'The task has already been run again, or its state has changed.',

  'sample.trouble.none': 'There is no such sample in this copy of KiWi.',
  'sample.trouble.broken': 'The files of the sample are incomplete or altered.',
  'sample.trouble.notEmpty': 'This wiki holds something already. A sample goes only into an empty one.',
  'sample.trouble.mixed':
    'Files were added beside the sample, so it can no longer be cleared away as a whole. Its sources can be deleted in the drive.',
  'sample.trouble.notLoaded': 'No sample is loaded.',
  'models.trouble.address': 'This is not an address of a server. It starts with http:// or https://.',
  'models.trouble.unreachable': 'Nothing answers at this address from the KiWi server.',
  'models.trouble.key': 'The service does not accept this key.',
  'models.trouble.credit': 'The account at this service has no credit left.',
  'models.trouble.model': 'The service does not know this model.',
  'models.trouble.dimensions':
    'This model gives vectors of {got} numbers, and the search index holds {want}. Choose a model that gives {want}, such as bge-m3.',
  'models.trouble.window':
    'Its server lets this model take in {got} tokens at once, and the agents need {want} or more. With Ollama, set OLLAMA_CONTEXT_LENGTH=32768 and start it again; elsewhere, load the model with a longer context.',
  'models.trouble.refused': 'The service refused the request.',
  'models.trouble.wrong': 'The model answered, but not as a model for this work does.',
  'models.onServer': "This model is set in the server's settings (.env) and is changed there.",
} as const;
