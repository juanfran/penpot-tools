/**
 * `unnamed-layer`: layers still called what the tool named them (`Rectangle`,
 * `Board 3`, `div`, `Rect-1`…). Shapes directly inside a group, bool or
 * artwork board are skipped (the inner paths of an imported icon), unless
 * they are texts.
 */
import { isBoard, type LintContext, type Rec } from './context.ts';
import { textOf } from './text.ts';

/** Penpot / other design tools: matched in any case (`Rectangle`, `board 3`). */
const TOOL_NAMES = [
  'rectangle',
  'rect',
  'board',
  'frame',
  'artboard',
  'group',
  'path',
  'ellipse',
  'circle',
  'text',
  'image',
  'bool',
  'union',
  'difference',
  'intersection',
  'exclude',
  'flatten',
  'svg',
  'vector',
];

/**
 * html-to-penpot names a layer after its tag when it has no data-name, in
 * lower case. Matched only that way: `A`, `P` or `Li` are names someone
 * typed (semantic tags such as `header` or `button` are meaningful and kept).
 */
const TAG_NAMES = [
  'div',
  'span',
  'p',
  'a',
  'img',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
];

const SUFFIX = '(?:[\\s_-]*\\(?\\d+\\)?)?(?:\\s+copy(?:\\s+\\d+)?)?$';
const TOOL_RE = new RegExp(`^(?:${TOOL_NAMES.join('|')})${SUFFIX}`, 'i');
const TAG_RE = new RegExp(`^(?:${TAG_NAMES.join('|')})${SUFFIX}`);

export function isDefaultName(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  const n = name.trim();
  return n === '' || TOOL_RE.test(n) || TAG_RE.test(n);
}

/** A better name: a text's own content, a container's first text. */
function suggestName(ctx: LintContext, s: Rec): string | undefined {
  const firstText = (r: Rec, depth: number): string | undefined => {
    if (r['type'] === 'text') return textOf(r) || undefined;
    if (depth > 4) return undefined;
    for (const c of [...ctx.children(String(r['id']))].reverse()) {
      const t = firstText(c, depth + 1);
      if (t) return t;
    }
    return undefined;
  };
  const t = firstText(s, 0);
  if (!t) return undefined;
  const short = t.length > 32 ? `${t.slice(0, 31).trimEnd()}…` : t;
  return s['type'] === 'text' ? short : `${short} ${isBoard(s) ? 'board' : 'group'}`.trim();
}

export function checkUnnamed(ctx: LintContext): void {
  for (const s of ctx.scope) {
    if (!isDefaultName(s['name'])) continue;
    if (ctx.inCopy(s) && !s['componentRoot']) continue; // the name comes from the main
    const parent = ctx.parent(s);
    const ptype = parent?.['type'];
    if ((ptype === 'group' || ptype === 'bool') && s['type'] !== 'text') continue;
    if (parent && ctx.isArtwork(parent)) continue;
    const fix = suggestName(ctx, s);
    ctx.report('unnamed-layer', 'info', s, `default name "${s['name']}"`, {
      attr: 'name',
      ...(fix ? { fix } : {}),
    });
  }
}
