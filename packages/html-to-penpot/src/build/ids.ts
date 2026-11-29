import type { Uuid } from '@penpot-tools/converter/types';
import type { MeasuredNode } from '../types';
import { newShapeId } from './shape-id';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ZERO = '00000000-0000-0000-0000-000000000000';

export function isUuid(value: string): boolean {
  return UUID_RE.test(value) && value !== ZERO;
}

function label(node: MeasuredNode): string {
  const name = node.dataAttrs['data-name'];
  return name ? `"${name}"` : `<${node.semanticTag}>`;
}

/**
 * One shape id per node. With `preserveIds`, `data-id` (or the legacy
 * `data-penpot-id`) is used when it is a well-formed uuid seen for the first
 * time; anything else gets a fresh id and a warning, so a bad id never
 * silently overwrites another shape.
 */
export function allocateIds(
  nodes: readonly MeasuredNode[],
  opts: { preserveIds?: boolean; reserved?: Iterable<string> } = {},
): { ids: Uuid[]; warnings: string[] } {
  const warnings: string[] = [];
  const seen = new Set<string>([...(opts.reserved ?? [])].map((s) => s.toLowerCase()));
  const ids = nodes.map((node) => {
    if (!opts.preserveIds) return newShapeId();
    const wanted = node.dataAttrs['data-id'] ?? node.preserveId ?? node.dataAttrs['data-penpot-id'];
    if (wanted === undefined) return newShapeId();
    const id = wanted.trim();
    if (!isUuid(id)) {
      warnings.push(
        `${label(node)}: data-id "${wanted}" is not a uuid; created a new shape id instead.`,
      );
      return newShapeId();
    }
    const key = id.toLowerCase();
    if (seen.has(key)) {
      warnings.push(
        `${label(node)}: data-id "${id}" is used more than once; this element got a new shape id (only the first keeps it).`,
      );
      return newShapeId();
    }
    seen.add(key);
    return key as Uuid;
  });
  return { ids, warnings };
}
