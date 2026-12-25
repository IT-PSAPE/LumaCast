/**
 * One line of text safe to show a person: what an outside app calls itself, or
 * what it wants to change. Both are untrusted, so control and direction-changing
 * characters go, and a long value cannot push the rest of a sentence away.
 */
export function plainText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  // Far more than is ever shown, so a huge value is not scanned in full.
  const text = value.slice(0, maxLength * 4).replace(/[\p{C}\s]+/gu, ' ').trim();
  const characters = [...text];
  return characters.length <= maxLength ? text : `${characters.slice(0, maxLength - 1).join('').trimEnd()}…`;
}
