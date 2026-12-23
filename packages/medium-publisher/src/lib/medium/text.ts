/** Accent/punctuation-insensitive form used to compare titles across DEV.to and Medium. */
export function normTitle(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function cleanOneLine(value: unknown, max = 600): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Cut at a word boundary, ending with an ellipsis, never exceeding `max`. */
export function truncateWords(value: string, max: number, minCut: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > minCut ? cut.slice(0, space) : cut).trimEnd()}…`;
}
