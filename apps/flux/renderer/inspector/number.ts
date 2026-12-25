/** What a person typed, as a number: "+0,5", "−3" and "12%" count too. Null when it is none. */
export function readNumber(text: string): number | null {
  const plain = text.trim().replace('−', '-').replace(',', '.').replace(/\s*[%°]$/, '');
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : null;
}
