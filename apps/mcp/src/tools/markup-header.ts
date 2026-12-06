/**
 * The first line of `get_html({editable:true})`: where the markup comes
 * from. `write_markup` reads it back, so the agent does not have to repeat
 * the target, and the patch is planned against the revision it read
 * (concurrent edits by others then fail their preconditions instead of
 * being reverted).
 */
import type { EditableMarkupOptions } from '@penpot-tools/markup';

/** Serializer options shared by get_html(editable) and write_markup(patch). Must not diverge. */
export const EDITABLE_OPTIONS: EditableMarkupOptions = { legend: false };

export interface MarkupHeader {
  fileId?: string;
  pageId?: string;
  /** Shape id or `page`. */
  target?: string;
  rev?: number;
  /** Which read this markup is (the server keeps its snapshot; see runtime `readSnapshot`). */
  read?: string;
}

export function markupHeader(h: Required<Omit<MarkupHeader, 'read'>> & { read?: string }): string {
  const read = h.read ? ` read=${h.read}` : '';
  return `<!-- penpot file=${h.fileId} page=${h.pageId} target=${h.target} rev=${h.rev}${read} -->`;
}

const HEADER_RE = /<!--\s*penpot\s+([^>]*?)-->/;

export function parseMarkupHeader(markup: string): MarkupHeader {
  const m = HEADER_RE.exec(markup);
  if (!m) return {};
  const out: MarkupHeader = {};
  for (const part of m[1]!.trim().split(/\s+/)) {
    const [k, v] = part.split('=');
    if (!v) continue;
    if (k === 'file') out.fileId = v;
    else if (k === 'page') out.pageId = v;
    else if (k === 'target') out.target = v;
    else if (k === 'rev' && /^\d+$/.test(v)) out.rev = Number(v);
    else if (k === 'read' && /^[0-9a-f]{4,32}$/.test(v)) out.read = v;
  }
  return out;
}

/**
 * The markup from its header on. Whatever precedes the header (a title line,
 * the agent's own notes) is not markup and is ignored; `dropped` is what was
 * cut, so the caller can warn when it held elements.
 */
export function fromHeader(markup: string): { markup: string; dropped: string } {
  const m = HEADER_RE.exec(markup);
  if (!m || m.index === 0) return { markup, dropped: '' };
  return { markup: markup.slice(m.index), dropped: markup.slice(0, m.index).trim() };
}

/** True when the markup edits existing layers (patch mode). */
export function looksEditable(markup: string): boolean {
  return HEADER_RE.test(markup) || /\sdata-id\s*=/.test(markup);
}

/**
 * Import mode understands `<img data-penpot-media-id>`; the dialect (and the
 * docs) use `<img src="penpot-media:<id>">`. Add the attributes the builder
 * needs (id, size, type) from the file's media (session uploads included);
 * `unknown` lists the ids the file has no media for (nothing to draw).
 */
export function mediaForImport(
  markup: string,
  media: Record<string, { width?: unknown; height?: unknown; mtype?: unknown } | undefined>,
): { markup: string; unknown: string[] } {
  const unknown: string[] = [];
  const out = markup.replace(
    /<img\b([^>]*?)\bsrc\s*=\s*(["'])penpot-media:([0-9a-f-]{36})\2([^>]*)>/gi,
    (all, pre: string, q: string, id: string, post: string) => {
      const m = media[id];
      if (!m) unknown.push(id);
      if (/data-penpot-media-id/i.test(all)) return all;
      const extra = m
        ? ` data-penpot-media-width="${Number(m.width)}" data-penpot-media-height="${Number(m.height)}" data-penpot-media-type="${String(m.mtype)}"`
        : '';
      return `<img${pre}src=${q}penpot-media:${id}${q} data-penpot-media-id="${id}"${extra}${post}>`;
    },
  );
  return { markup: out, unknown: [...new Set(unknown)] };
}

/** `a; b(c; d); e` → declarations, splitting on `;` outside parentheses and quotes. */
function declarations(style: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (const ch of style) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const PLACEMENT = new Set(['position', 'top', 'left', 'right', 'bottom', 'inset']);

/**
 * A header-less patch whose target is its root element's data-id: that
 * markup may have been cut out of page markup (`position:absolute` +
 * `transform:translate(x, y)` on the page) or out of its parent's markup
 * (`left`/`top` in it), and target mode would read those as an offset from
 * where the layer is. Nothing tells which, so the root keeps its place: its
 * position / insets and a leading `translate()` are dropped (`dropped`
 * lists them, to warn) and it is written as target markup has it
 * (`position:relative`).
 */
export function keepRootPlace(markup: string): { markup: string; dropped: string[] } {
  const tag = /<!--[\s\S]*?-->|<([a-zA-Z][\w-]*)\b([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(markup)) && !m[1]);
  if (!m) return { markup, dropped: [] };
  const attrs = m[2]!;
  const style = /\bstyle\s*=\s*(["'])([\s\S]*?)\1/.exec(attrs);
  if (!style) return { markup, dropped: [] };
  const dropped: string[] = [];
  const kept: string[] = [];
  for (const d of declarations(style[2]!)) {
    const i = d.indexOf(':');
    const prop = d.slice(0, i).trim().toLowerCase();
    const value = d.slice(i + 1).trim();
    if (PLACEMENT.has(prop)) {
      if (!(prop === 'position' && /^(relative|static)$/i.test(value))) dropped.push(d);
      continue;
    }
    if (prop === 'transform') {
      const lead = /^translate(?:3d|X|Y)?\([^)]*\)\s*/i.exec(value);
      if (lead) {
        dropped.push(`transform:${lead[0].trim()}`);
        const rest = value.slice(lead[0].length).trim();
        if (rest) kept.push(`transform:${rest}`);
        continue;
      }
    }
    kept.push(d);
  }
  if (!dropped.length) return { markup, dropped };
  const q = style[1]!;
  const styled = `style=${q}${['position:relative', ...kept].join(';')}${q}`;
  const attrsAt = m.index + 1 + m[1]!.length;
  const styleAt = attrsAt + style.index;
  return {
    markup: markup.slice(0, styleAt) + styled + markup.slice(styleAt + style[0].length),
    dropped,
  };
}
