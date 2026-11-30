export interface Match {
  score: number;
  positions: number[];
}

const MAX_QUERY = 128;

function isBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  const previous = text[index - 1] ?? "";
  const current = text[index] ?? "";
  return /[\s\-_./:·]/.test(previous) || (/[a-z]/.test(previous) && /[A-Z]/.test(current));
}

export function fuzzyMatch(query: string, text: string): Match | null {
  const needle = query.trim().slice(0, MAX_QUERY).toLocaleLowerCase();
  if (needle === "") return { score: 0, positions: [] };
  const haystack = text.toLocaleLowerCase();
  const direct = haystack.indexOf(needle);
  if (direct !== -1) {
    const positions = Array.from({ length: needle.length }, (_, index) => direct + index);
    const score = 1000 - direct + (isBoundary(text, direct) ? 200 : 0) + needle.length * 10;
    return { score, positions };
  }
  const positions: number[] = [];
  let score = 0;
  let from = 0;
  let previous = -2;
  for (const character of needle) {
    if (character === " ") continue;
    let found = previous >= 0 && from === previous + 1 && haystack[from] === character ? from : -1;
    for (let index = from; found === -1 && index < haystack.length; index += 1) {
      if (haystack[index] === character && isBoundary(text, index)) found = index;
    }
    if (found === -1) found = haystack.indexOf(character, from);
    if (found === -1) return null;
    score += 10;
    if (found === previous + 1) score += 15;
    if (isBoundary(text, found)) score += 20;
    score -= Math.min(found - from, 10);
    positions.push(found);
    previous = found;
    from = found + 1;
  }
  return { score, positions };
}

export function rank<T>(
  items: readonly T[],
  query: string,
  text: (item: T) => string,
): { item: T; match: Match }[] {
  const ranked: { item: T; match: Match; order: number }[] = [];
  items.forEach((item, order) => {
    const match = fuzzyMatch(query, text(item));
    if (match) ranked.push({ item, match, order });
  });
  ranked.sort((a, b) => b.match.score - a.match.score || a.order - b.order);
  return ranked.map(({ item, match }) => ({ item, match }));
}
