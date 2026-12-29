export const shell = {
  'shell.home': 'KiWi home',
  'shell.skip': 'Skip to content',
  'shell.nav': 'Main',
  'shell.sections': 'Go to',
  'shell.working_one': '{n} agent at work',
  'shell.working_other': '{n} agents at work',
  'shell.queued_one': '{n} task in progress',
  'shell.queued_other': '{n} tasks in progress',
  'shell.signIn': 'Sign in',
  'shell.signInHint': 'Sign in to also search the sources and pages you have access to',

  'nav.documents': 'Sources',
  'nav.recent': 'Recent changes',
  'nav.office': 'Office',
  'nav.files': 'Files',

  'spaces.title': 'Spaces',
  'space.switch': 'Switch space',
  'space.all': 'All spaces',
  'space.out': 'Back to the wiki',
  'space.nowhere': 'No space here for you',
  'space.nowhere.body': 'It was removed, or you are not among its members. Whoever runs it can add you.',

  'theme.title': 'Theme',
  'theme.toLight': 'Switch to the light theme',
  'theme.toDark': 'Switch to the dark theme',

  'user.account': 'Account: {name}',
  'user.loginAdmin': '{login} · administrator',
  'user.admin': 'Admin',
  'user.upload': 'Upload files',
  'user.export': 'Export pages (ZIP)',
  'user.export.hint': 'Every page you may read, as Markdown files in one ZIP archive',
  'user.signOut': 'Sign out',

  'gate.signIn.title': 'Sign in to open this page',
  'gate.signIn.body':
    'Uploading files and following their progress needs an account. Searching and reading pages does not.',
  'gate.adminsOnly.title': 'Files are uploaded by administrators',
  'gate.adminsOnly.body':
    'Only administrators upload sources. If you have a file that belongs here, pass it to an administrator.',

  'gate.admin.title': 'This page is for administrators',
  'gate.admin.body': 'Ask an administrator for any change.',
  'gate.admin.guest': 'Sign in with an administrator account to open it.',
  'gate.files.title': 'The source drive is for administrators',
  'gate.files.body': 'Sources open as their original files from search, at the page where the words are.',

  'notFound.title': 'There is no page at this address',
  'notFound.body': '<b>{path}</b> may have been mistyped, or the page may have been moved or removed.',
  'notFound.search': 'Search for it instead',
  'notFound.links': 'Places to go',
  'notFound.docs': 'All sources',
  'notFound.recent': 'Recent changes',
  'notFound.home': 'Home',

  'shell.down.title': 'The server is not answering',
  'shell.down.body':
    'It may be restarting, or the connection may have dropped. This page tries again by itself every few seconds.',
  'shell.pageFailed.title': 'This screen could not be shown',
  'shell.pageFailed.body': 'Something went wrong while drawing this screen. If trying again does not help, reload.',
  'shell.pageFailed.missing':
    'The file for this screen did not arrive. The connection may have dropped for a moment, or a new version may have been installed. Reloading fetches it again.',
  'shell.pageFailed.offline': 'You are offline. It loads again by itself once you are back online.',
  'shell.pageFailed.reload': 'Reload',
  'shell.toTop': 'Back to the top',

  'searchbox.placeholder.short': 'Search',
  'searchbox.placeholder': 'Search pages, files, people, dates',
  'searchbox.placeholder.space': 'Search or ask this space',
  'searchbox.label': 'Search',
  'searchbox.clear': 'Clear',
} as const;
