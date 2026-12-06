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
