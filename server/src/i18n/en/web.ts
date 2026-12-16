/** Web intake (api/web-intake.ts): a web source's rules refused, and an address added by hand. */
export const web = {
  'web.missing': 'The web source was not found.',
  'web.invalid': 'Some of the rules need fixing.',
  'web.off': 'The web source is turned off. Turn it on to run it.',
  'web.field.max_depth': 'Link depth',
  'web.field.max_pages': 'Most pages',
  'web.field.max_mb': 'Largest response (MB)',
  'web.field.per_minute': 'Requests per minute',
  'web.field.recheck_hours': 'Check again every (hours)',
  'web.problem.range': '{label}: a whole number from {min} to {max}.',
  'web.problem.name.empty': 'Give the web source a name.',
  'web.problem.name.too_long': 'The name is too long (120 characters at most) or holds characters that cannot be used.',
  'web.problem.mode.invalid': 'Choose "only these pages" or "follow links".',
  'web.problem.origins.empty': 'List at least one site (for example https://www.example.org).',
  'web.problem.origins.too_many': 'At most 20 sites.',
  'web.problem.origins.invalid': '"{value}" is not a site that can be fetched.',
  'web.problem.origins.scheme': '"{value}": only http and https sites can be fetched.',
  'web.problem.origins.credentials': '"{value}": a user name or password cannot be part of the address.',
  'web.problem.origins.odd_address':
    '"{value}": write an IP address as four plain numbers (such as 203.0.113.5), or use the host name.',
  'web.problem.origins.path': '"{value}": a site is a scheme and a host only. Put paths under path prefixes.',
  'web.problem.path_prefixes.invalid':
    '"{value}" is not a path prefix. A prefix starts with "/" and has no "?", "#" or "..".',
  'web.problem.path_prefixes.too_many': 'At most 20 path prefixes.',
  'web.problem.start_urls.empty': 'List at least one address to start from.',
  'web.problem.start_urls.too_many': 'At most 100 start addresses.',
  'web.problem.start_urls.invalid': '"{value}" is not a web address.',
  'web.problem.start_urls.scheme': '"{value}": only http and https addresses can be fetched.',
  'web.problem.start_urls.credentials': '"{value}": a user name or password cannot be part of the address.',
  'web.problem.start_urls.odd_address': '"{value}": write an IP address as four plain numbers, or use the host name.',
  'web.problem.start_urls.port': '"{value}": this port is not one of the listed sites.',
  'web.problem.start_urls.outside': '"{value}" is outside the listed sites and path prefixes.',
  'web.add.invalid':
    'This is not an address that can be fetched: it must start with http:// or https:// and hold no user name or password.',
  'web.add.outside':
    'This address is outside the sites an administrator allowed for this collection, so it cannot be collected here.',
  'web.add.full': 'The web source that allows this address has reached its most pages.',
} as const;
