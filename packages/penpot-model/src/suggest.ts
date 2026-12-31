/**
 * "Did you mean" for a name that matched nothing (a token, a library colour
 * or typography, a component, a `set` prop): the closest few candidates.
 */

/** Edit distance (insert / delete / substitute, adjacent swap = 1). */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}

const fold = (s: string) => s.toLowerCase().replace(/[\s_\-./]+/g, '');

/**
 * Up to `max` candidates close to `want`, best first: the same name
 * ignoring case and separators, one containing the other, the same last
 * segment (`color.primary` ~ `brand.primary`), or within an edit distance
 * of about a third of the name. Ranked by edit distance (a one-letter
 * typo before a longer name containing it).
 */
export function suggestNames(want: string, candidates: Iterable<string>, max = 3): string[] {
  const w = fold(want);
  const last = (s: string) => fold(s.split(/[./]/).pop() ?? s);
  const wl = last(want);
  const scored: Array<{ name: string; score: number }> = [];
  for (const name of new Set(candidates)) {
    if (name === want) continue;
    const c = fold(name);
    const dist = editDistance(w, c);
    const close =
      (w.length >= 3 && (c.includes(w) || w.includes(c))) ||
      (wl.length >= 3 && last(name) === wl) ||
      dist <= Math.max(1, Math.floor(Math.max(w.length, c.length) / 3));
    if (close) scored.push({ name, score: dist });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, max)
    .map((s) => s.name);
}

/** `; did you mean "a", "b"?` ('' when nothing is close). */
export function didYouMeanNames(want: string, candidates: Iterable<string>, max = 3): string {
  const s = suggestNames(want, candidates, max);
  return s.length ? `; did you mean ${s.map((x) => `"${x}"`).join(', ')}?` : '';
}
