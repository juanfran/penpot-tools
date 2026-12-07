/**
 * Penpot URLs as targets: a link pasted as `fileId` (Penpot's "Copy link",
 * the address bar of the workspace or of view mode) is read for its file,
 * page and boards, and the call goes on as if those ids had been passed.
 *
 * Shapes Penpot produces (frontend `router.cljs`, `ui.cljs`,
 * `copy-link-to-clipboard` in `data/workspace/clipboard.cljs`):
 * - query routes: `/?screen=workspace&team-id=…&file-id=…&page-id=…&board-id=…`
 *   (`board-id` repeated, one per selected board), `/?screen=viewer&file-id=…&page-id=…&frame-id=…&index=0`;
 * - hash routes (Penpot 2.x): `/#/workspace?team-id=…&file-id=…&page-id=…&board-id=…`,
 *   `/#/view?file-id=…&page-id=…&section=interactions&index=0`;
 * - legacy hash paths: `/#/workspace/<project-id>/<file-id>?page-id=…`,
 *   `/#/view/<file-id>?page-id=…`.
 *
 * An explicit URL counts as an explicit `fileId` (`session.ts`): for that
 * call only. Explicit `pageId` / `shapeId` arguments win over the URL's.
 */
import { noteCallWarning } from './call-notices.ts';
import { getPenpotBase } from './penpot-api.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PenpotUrlIds {
  fileId: string;
  pageId?: string;
  /** Boards the link names (`board-id`, view mode `frame-id`), in order. */
  boardIds: string[];
  origin?: string;
  /** View mode `index` given without `frame-id` (not resolved). */
  viewIndex?: string;
}

/** A value passed as `fileId` that is a link, not an id. */
export function looksLikeUrl(v: unknown): v is string {
  // any scheme (refused below unless http/https) or a bare `?…` / `#…` fragment
  return typeof v === 'string' && (/^\s*[a-z][a-z0-9+.-]*:/i.test(v) || /^\s*[?#]/.test(v));
}

/** Every value of every query parameter of `raw`: its search and its hash route's. */
function paramsOf(raw: string): { params: Map<string, string[]>; path: string; origin?: string } {
  const params = new Map<string, string[]>();
  const add = (q: string) => {
    for (const [k, v] of new URLSearchParams(q)) {
      const list = params.get(k) ?? [];
      // `board-id=a,b` and `board-id=a&board-id=b` alike
      list.push(
        ...v
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
      );
      params.set(k, list);
    }
  };
  let url: URL | undefined;
  try {
    url = new URL(raw.trim());
  } catch {
    // a bare `?file-id=…` / `#/workspace?…` fragment
  }
  const search = url ? url.search : (/\?[^#]*/.exec(raw)?.[0] ?? '');
  const hash = url ? url.hash : (/#.*/.exec(raw)?.[0] ?? '');
  add(search.replace(/^\?/, ''));
  const route = hash.replace(/^#/, '');
  const q = route.indexOf('?');
  if (q >= 0) add(route.slice(q + 1));
  const path = (q >= 0 ? route.slice(0, q) : route) || (url?.pathname ?? '');
  return { params, path, ...(url ? { origin: url.origin } : {}) };
}

/** The ids a Penpot link names. Throws when it names no file. */
export function parsePenpotUrl(raw: string): PenpotUrlIds {
  const scheme = /^\s*([a-z][a-z0-9+.-]*):/i.exec(raw)?.[1]?.toLowerCase();
  if (scheme && scheme !== 'http' && scheme !== 'https')
    throw new Error(
      `fileId: a ${scheme}: link is not a Penpot link; pass an http(s) Penpot URL (address bar or "Copy link"), a "?file-id=…" fragment or the file id.`,
    );
  const { params, path, origin } = paramsOf(raw);
  const one = (k: string) => params.get(k)?.find((v) => UUID.test(v));
  let fileId = one('file-id');
  if (!fileId) {
    // legacy `/workspace/<project-id>/<file-id>`, `/view/<file-id>`
    const seg = path.split('/').filter(Boolean);
    const at = seg.findIndex((s) => s === 'workspace' || s === 'view');
    const ids = at >= 0 ? seg.slice(at + 1).filter((s) => UUID.test(s)) : [];
    fileId = seg[at] === 'workspace' ? ids[1] : ids[0];
  }
  if (!fileId)
    throw new Error(
      `fileId: this link names no file (no file-id in it): ${raw.slice(0, 200)}. Open the file in Penpot and copy the address bar or "Copy link", or pass the file id (list_files lists them).`,
    );
  const boards = [...(params.get('board-id') ?? []), ...(params.get('frame-id') ?? [])].filter(
    (v) => UUID.test(v),
  );
  const pageId = one('page-id');
  const index = params.get('index')?.[0];
  return {
    fileId,
    ...(pageId ? { pageId } : {}),
    boardIds: [...new Set(boards)],
    ...(origin ? { origin } : {}),
    ...(index !== undefined && !boards.length ? { viewIndex: index } : {}),
  };
}

/** Argument names each tool takes (recorded when it is registered). */
const toolArgs = new Map<string, ReadonlySet<string>>();

export function recordToolArgs(tool: string, keys: Iterable<string>): void {
  toolArgs.set(tool, new Set(keys));
}

/** The boards of the call's link, when it named several and the tool reads one shape. */
export const URL_BOARDS = Symbol('url boards');

const SHAPE_ARGS = ['shapeId', 'shapeIds', 'selector', 'id', 'ids'];

/**
 * A link passed as `fileId` (in place): its file id replaces it; its page
 * fills `pageId` and its boards fill `shapeIds` (or `shapeId`; several →
 * {@link URL_BOARDS} too) when the tool takes them and the call gave none.
 * What the call could not use is said in a warning.
 */
export function applyPenpotUrl(tool: string, args: unknown): void {
  if (!args || typeof args !== 'object') return;
  const a = args as Record<string | symbol, unknown>;
  // list_files: a library's or a file's link names it
  for (const k of ['consumersOf', 'versionsOf'])
    if (looksLikeUrl(a[k])) a[k] = parsePenpotUrl(a[k]).fileId;
  if (!looksLikeUrl(a['fileId'])) return;
  const keys = toolArgs.get(tool) ?? new Set<string>();
  const ids = parsePenpotUrl(a['fileId']);
  a['fileId'] = ids.fileId;
  const notes: string[] = [];
  const base = getPenpotBase();
  const baseOrigin = (() => {
    try {
      return new URL(base).origin;
    } catch {
      return base;
    }
  })();
  if (ids.origin && ids.origin !== baseOrigin)
    notes.push(`the link is on ${ids.origin}; this server reads ${base}: its ids were used there.`);
  if (ids.pageId && keys.has('pageId')) {
    if (a['pageId'] === undefined) a['pageId'] = ids.pageId;
    else if (a['pageId'] !== ids.pageId)
      notes.push(`pageId ${String(a['pageId'])} given: the link's page ${ids.pageId} not used.`);
  }
  if (ids.viewIndex !== undefined)
    notes.push(
      `the link is a view-mode link without frame-id (index ${ids.viewIndex}): its board is not known; pass shapeId (find or get_page_overview list the boards).`,
    );
  const boards = ids.boardIds;
  if (boards.length) {
    const given = SHAPE_ARGS.filter((k) => a[k] !== undefined);
    if (given.length) {
      notes.push(`${given.join(', ')} given: the link's board(s) ${boards.join(', ')} not used.`);
    } else if (keys.has('shapeIds')) {
      a['shapeIds'] = boards;
    } else if (keys.has('shapeId')) {
      a['shapeId'] = boards[0];
      if (boards.length > 1) {
        a[URL_BOARDS] = boards;
        if (tool !== 'get_screenshot')
          notes.push(
            `the link names ${boards.length} boards (${boards.join(', ')}): ${tool} read the first; pass shapeId for another.`,
          );
      }
    } else {
      notes.push(
        `the link names board(s) ${boards.join(', ')}: ${tool} does not take them from a link; use them as ids${keys.has('ops') ? ' in its ops' : ''}.`,
      );
    }
  }
  for (const n of notes) noteCallWarning(n);
}
