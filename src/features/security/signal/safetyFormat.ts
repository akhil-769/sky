/** Signal shows the 60-digit safety number as 12 groups of 5. */
export function groupDigits(digits: string): string[] {
  if (!/^\d{60}$/.test(digits)) return [];
  return digits.match(/\d{5}/g) ?? [];
}
