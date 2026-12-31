/**
 * Layer names for elements without `data-name`.
 *
 * - Texts are named after their content, like Penpot does when a text is
 *   typed (`generate-shape-name` in `common/types/text.cljc`: the plain text,
 *   at most 280 characters). We also collapse whitespace and line breaks so
 *   the name stays on one line.
 * - Other layers: the `id` attribute, else `aria-label`, else the first class
 *   name, else the tag (`Image` for pictures).
 */
import type { MeasuredNode } from '../types';

/** Penpot's maximum length for a name generated from text content. */
export const TEXT_NAME_MAX = 280;

export function textLayerName(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const one = text.replace(/\s+/g, ' ').trim();
  return one ? one.slice(0, TEXT_NAME_MAX) : undefined;
}

/** Plain text of a measured text node (runs first, then `textContent`). */
export function nodeText(node: MeasuredNode): string | undefined {
  if (node.textRuns?.length) return node.textRuns.map((r) => r.text).join('');
  return node.textContent;
}

export function hintName(node: MeasuredNode): string | undefined {
  const h = node.nameHints;
  return h?.id || h?.ariaLabel || h?.className || undefined;
}

export function layerName(node: MeasuredNode, kind: string): string {
  const explicit = node.dataAttrs['data-name'];
  if (explicit) return explicit;
  if (kind === 'text') {
    const t = textLayerName(nodeText(node));
    if (t) return t;
  }
  if (kind === 'image') return 'Image';
  return hintName(node) ?? node.semanticTag;
}

/** A node in a message: `"data-name"`, else `<tag>`. */
export function nodeLabel(node: MeasuredNode): string {
  const name = node.dataAttrs['data-name'];
  return name ? `"${name}"` : `<${node.semanticTag}>`;
}
