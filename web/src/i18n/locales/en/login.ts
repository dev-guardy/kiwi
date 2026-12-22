export const login = {
  'login.sso.state': 'The sign-in took too long or was started in another window. Try again.',
  'login.sso.denied': 'Sign-in with the organization account was cancelled.',
  'login.sso.token': 'The reply from the organization account server could not be verified. Tell an administrator.',
  'login.sso.provider': 'The organization account server could not be reached. Try again in a moment.',
  'login.sso.identity': 'The organization account did not say who you are. Tell an administrator.',
  'login.sso.login_taken':
    'An account with the same username already exists, so yours could not be linked. Tell an administrator.',
  'login.sso.disabled': 'This account has been disabled. Ask an administrator.',

  'login.failed': 'Sign-in failed.',
  'login.lead': 'Uploaded files become pages, and pages can be searched.',
  'login.lead.guest': 'Sign in to also search the sources and pages you have access to.',
  'login.sso': 'Sign in with your organization account',
  'login.or': 'or',
  'login.adminAccount': 'Administrator account',
  'login.username': 'Username',
  'login.showPassword': 'Show password',
  'login.hidePassword': 'Hide password',
  'login.password': 'Password',
  'login.submit': 'Sign in',
  'login.submitting': 'Signing in…',
  'login.local': 'Sign in with an administrator account',
  'login.continue': 'Continue without signing in',

  // The first person to open a new installation makes its administrator (pages/FirstAdmin.tsx).
  'setup.lead': 'A new wiki. Make its administrator to begin.',
  'setup.login': 'Username',
  'setup.password.hint': '{min} characters or more',
  'setup.submit': 'Create administrator',
  'setup.submitting': 'Creating…',
} as const;
