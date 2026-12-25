/**
 * How every app's assistant checks its work. An app marks the tools that show
 * pictures (`looks`) and says in their descriptions what they cover; the way
 * of working is the same everywhere, for its own chat and for other apps.
 */
export function lookingRules(tools: readonly { name: string; looks?: true }[]): string {
  const names = tools.filter(({ looks }) => looks).map(({ name }) => name);
  if (names.length === 0) return '';
  return [
    `Check your work by looking at it. These tools show you pictures: ${names.join(', ')}.`,
    'After you change something that can be seen, look at it: first all of it in a grid, then alone what seems off.',
    'Fix that and look again. Stop when it is right. Looking changes nothing, so do it without asking.',
    'What cannot be seen, check by reading it back. Never say that you checked something you did not look at or read back,',
    'and say so when you could not check.',
  ].join('\n');
}
