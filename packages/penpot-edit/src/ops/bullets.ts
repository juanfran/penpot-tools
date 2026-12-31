/** Bullets of a text's paragraphs (Penpot ≥ 2.21, `listStyleType`): the CSS words for them, and when a copy keeps them. */
import { changedGroups, TEXT_GROUP, textOverrides } from '../apply/text-overrides.ts';

/** CSS list markers without a number: Penpot draws all of them as `disc`. */
const BULLETS = new Set(['disc', 'circle', 'square', 'disclosure-open', 'disclosure-closed']);

/** A bullet of any shape, or the text of a marker (`"- "`). */
export const isBullet = (marker: string): boolean => BULLETS.has(marker) || /^["']/.test(marker);

/**
 * The marker a CSS `list-style-type` or `list-style` asks for (`none`,
 * `disc`, `decimal`, `"- "`…); undefined when it names none (`inherit`,
 * `initial`…).
 */
export function listMarker(css: string): string | undefined {
  const value = css.trim().replace(/url\([^)]*\)/gi, ' ');
  const text = /(["']).*?\1/.exec(value);
  if (text) return text[0];
  const words = value.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.some((w) => /^(inherit|initial|revert|revert-layer|unset)$/.test(w))) return undefined;
  return words.find((w) => w !== 'inside' && w !== 'outside') ?? 'disc';
}

export const COPY_BULLETS_NOTE =
  "bullets on a component copy's text are no override in Penpot: they go when its main's text changes; set them on the main to keep them";

const bulleted = (content: unknown): number => {
  const node = content as { listStyleType?: unknown; children?: unknown[] } | null | undefined;
  return (
    (node?.listStyleType === 'disc' ? 1 : 0) +
    (node?.children ?? []).reduce<number>((n, c) => n + bulleted(c), 0)
  );
};

/**
 * Whether the bullets that `after` adds to a copy's text go with its main's
 * next change: all but those of a copy with letters of its own.
 */
export function losesBullets(
  touched: readonly string[] | null | undefined,
  before: unknown,
  after: unknown,
): boolean {
  if (bulleted(after) <= bulleted(before)) return false;
  return (
    !textOverrides(touched ?? []).has(TEXT_GROUP) && !changedGroups(before, after).has(TEXT_GROUP)
  );
}
