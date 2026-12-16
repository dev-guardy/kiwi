/** What the tools for AI agents (REST and MCP) answer when there is nothing to hand over. */
export const agent = {
  'agent.nothing': 'Nothing was found for “{query}”. Try other wording, or the terms the source text would use.',
  'agent.searchFailed': 'The search could not be completed. Try again in a moment.',
  'agent.noRef':
    'There is nothing at that ref, or it cannot be read. Pass a ref exactly as it came in a search result.',
  'agent.openFailed': 'It could not be opened. Try again in a moment.',
} as const;
