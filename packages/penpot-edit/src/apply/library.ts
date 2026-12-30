/**
 * Pages, library colors / typographies / media and components. Spec:
 * Penpot `types/pages_list.cljc`, `types/library.cljc`,
 * `types/typographies_list.cljc`, `types/components_list.cljc` and
 * `delete-component` / `restore-component` in `types/file.cljc`.
 *
 * `modifiedAt` stamps that Penpot adds on the server ("touch") are not
 * reproduced: they are server clock values the replica cannot know.
 */
import type {
  AddColorChange,
  AddComponentChange,
  AddPageChange,
  AddTypographyChange,
  DelComponentChange,
  ModComponentChange,
  ModPageChange,
  MovPageChange,
  RestoreComponentChange,
} from '@penpot-tools/penpot-model';
import { cloneFile, writable } from '../clone-file.ts';
import type { Page, ReplicaFile, Uuid } from '../types.ts';
import { getChildrenIds, insertAtIndex, ROOT_ID, type Objects } from './util.ts';
import type { ApplyContext } from './context.ts';

type Rec = Record<string, unknown>;

// --- pages ------------------------------------------------------------------

/** The root frame Penpot puts on every new page (as the JSON API returns it). */
export function makeRootFrame(): Rec {
  return {
    id: ROOT_ID,
    name: 'Root Frame',
    type: 'frame',
    x: 0,
    y: 0,
    width: 0.01,
    height: 0.01,
    rotation: 0,
    selrect: { x: 0, y: 0, width: 0.01, height: 0.01, x1: 0, y1: 0, x2: 0.01, y2: 0.01 },
    points: [
      { x: 0, y: 0 },
      { x: 0.01, y: 0 },
      { x: 0.01, y: 0.01 },
      { x: 0, y: 0.01 },
    ],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    parentId: ROOT_ID,
    frameId: ROOT_ID,
    hideFillOnExport: false,
    r1: 0,
    r2: 0,
    r3: 0,
    r4: 0,
    proportionLock: false,
    proportion: 1,
    strokes: [],
    fills: [{ fillColor: '#FFFFFF', fillOpacity: 1 }],
    shapes: [],
  };
}

export function applyAddPage(file: ReplicaFile, c: AddPageChange, ctx: ApplyContext): void {
  if (c.id && c.name && c.page) return ctx.unsupported('add-page with both id+name and page');
  let page: Rec;
  if (typeof c.name === 'string' && c.id) {
    page = { id: c.id, name: c.name, objects: { [ROOT_ID]: makeRootFrame() } };
  } else if (c.page) {
    page = structuredClone(c.page) as unknown as Rec;
  } else {
    return ctx.skip(c, 'add-page needs id+name or page');
  }
  const id = page['id'] as Uuid;
  const index = page['index'];
  delete page['index'];
  const pages = file.data.pages;
  if (!pages.includes(id)) {
    file.data.pages =
      typeof index === 'number' ? insertAtIndex(pages, index, [id]) : [...pages, id];
  }
  file.data.pagesIndex[id] = page as unknown as Page;
}

export function applyModPage(file: ReplicaFile, c: ModPageChange, _ctx: ApplyContext): void {
  const page = file.data.pagesIndex[c.id] as unknown as Rec | undefined;
  if (!page) return;
  const params = c as unknown as Rec;
  if (typeof params['name'] === 'string') page['name'] = params['name'];
  for (const key of ['background', 'backgroundToken', 'pixelGridColor', 'pixelGridOpacity']) {
    if (!(key in params) || params[key] === undefined) continue;
    const v = params[key];
    if (v === null) delete page[key];
    else if (key === 'pixelGridOpacity' ? typeof v === 'number' : typeof v === 'string')
      page[key] = v;
  }
}

export function applyDelPage(file: ReplicaFile, c: { id: Uuid }): void {
  file.data.pages = file.data.pages.filter((p) => p !== c.id);
  delete file.data.pagesIndex[c.id];
}

export function applyMovPage(file: ReplicaFile, c: MovPageChange): void {
  file.data.pages = insertAtIndex(file.data.pages, c.index, [c.id]);
}

// --- colors / typographies / media -------------------------------------------

function lib(file: ReplicaFile, key: 'colors' | 'typographies' | 'media' | 'components'): Rec {
  const data = file.data as unknown as Rec;
  if (!data[key] || typeof data[key] !== 'object') data[key] = {};
  return data[key] as Rec;
}

export function applyAddColor(file: ReplicaFile, c: AddColorChange): void {
  lib(file, 'colors')[c.color.id] = structuredClone(c.color);
}

export function applyModColor(file: ReplicaFile, c: { color: { id: Uuid } }): void {
  const colors = lib(file, 'colors');
  if (colors[c.color.id]) colors[c.color.id] = structuredClone(c.color);
}

export function applyDelEntry(
  file: ReplicaFile,
  key: 'colors' | 'typographies' | 'media',
  id: Uuid,
): void {
  const data = file.data as unknown as Rec;
  const coll = data[key] as Rec | undefined;
  if (coll) delete coll[id];
}

export function applyAddTypography(file: ReplicaFile, c: AddTypographyChange): void {
  lib(file, 'typographies')[c.typography.id] = structuredClone(c.typography);
}

export function applyModTypography(file: ReplicaFile, c: { typography: { id: Uuid } }): void {
  const typos = lib(file, 'typographies');
  const prev = typos[c.typography.id] as Rec | undefined;
  if (prev) typos[c.typography.id] = { ...prev, ...structuredClone(c.typography) };
}

export function applyAddMedia(file: ReplicaFile, c: { object: { id: Uuid } }): void {
  lib(file, 'media')[c.object.id] = structuredClone(c.object);
}

export function applyModMedia(file: ReplicaFile, c: { object: { id: Uuid } }): void {
  const media = lib(file, 'media');
  const prev = media[c.object.id] as Rec | undefined;
  if (prev) media[c.object.id] = { ...prev, ...structuredClone(c.object) };
}

// --- components -------------------------------------------------------------

/** Kept for callers: the model's change types now carry every field Penpot reads. */
export type ModComponentWire = ModComponentChange;
export type AddComponentWire = AddComponentChange;

export function applyAddComponent(file: ReplicaFile, c: AddComponentWire): void {
  const comp: Rec = {
    id: c.id,
    name: c.name,
    path: c.path,
    mainInstanceId: c.mainInstanceId,
    mainInstancePage: c.mainInstancePage,
  };
  if (c.annotation) comp['annotation'] = c.annotation;
  if (c.variantId) comp['variantId'] = c.variantId;
  if (c.variantProperties) comp['variantProperties'] = structuredClone(c.variantProperties);
  lib(file, 'components')[c.id] = comp;
}

/**
 * Penpot `mod-component`. Quirk kept on purpose: `annotation`, `variantId`
 * and `variantProperties` are *removed* when the change does not carry them.
 */
export function applyModComponent(file: ReplicaFile, c: ModComponentWire): void {
  const comps = lib(file, 'components');
  const comp = comps[c.id] as Rec | undefined;
  if (!comp) return;
  const p = c as unknown as Rec;
  for (const k of ['name', 'path', 'mainInstanceId', 'mainInstancePage', 'modifiedAt']) {
    if (p[k] !== undefined && p[k] !== null) comp[k] = p[k];
  }
  if ('objects' in p && p['objects'] !== undefined) {
    if (p['objects'] === null) delete comp['objects'];
    else comp['objects'] = structuredClone(p['objects']);
  }
  for (const k of ['annotation', 'variantId', 'variantProperties']) {
    if (p[k] === undefined || p[k] === null) delete comp[k];
    else comp[k] = structuredClone(p[k]);
  }
}

export function applyDelComponent(
  file: ReplicaFile,
  c: DelComponentChange & { delta?: unknown },
): void {
  const comps = lib(file, 'components');
  const comp = comps[c.id] as Rec | undefined;
  if (c.skipUndelete || (c as unknown as Rec)['skipUndelete?']) {
    delete comps[c.id];
    return;
  }
  if (!comp) return;
  if (comp['objects'] === undefined || comp['objects'] === null) {
    const page = file.data.pagesIndex[comp['mainInstancePage'] as string];
    const pageObjects = (page?.objects ?? {}) as Objects;
    const mainId = comp['mainInstanceId'] as Uuid;
    const delta = (c.delta ?? { x: 0, y: 0 }) as { x: number; y: number };
    const objects: Rec = {};
    for (const id of [mainId, ...getChildrenIds(pageObjects, mainId)]) {
      const s = pageObjects[id];
      if (!s) continue;
      const copy = structuredClone(s);
      if (delta.x !== 0 || delta.y !== 0) moveShape(copy as unknown as Rec, delta);
      objects[id] = copy;
    }
    comp['objects'] = objects;
  }
  comp['deleted'] = true;
}

function moveShape(s: Rec, d: { x: number; y: number }) {
  if (typeof s['x'] === 'number') s['x'] = (s['x'] as number) + d.x;
  if (typeof s['y'] === 'number') s['y'] = (s['y'] as number) + d.y;
  const sr = s['selrect'] as Rec | undefined;
  if (sr)
    for (const [k, v] of [
      ['x', d.x],
      ['y', d.y],
      ['x1', d.x],
      ['y1', d.y],
      ['x2', d.x],
      ['y2', d.y],
    ] as const) {
      if (typeof sr[k] === 'number') sr[k] = (sr[k] as number) + v;
    }
  const pts = s['points'] as Rec[] | undefined;
  if (pts)
    for (const p of pts) {
      p['x'] = (p['x'] as number) + d.x;
      p['y'] = (p['y'] as number) + d.y;
    }
}

export function applyRestoreComponent(file: ReplicaFile, c: RestoreComponentChange): void {
  const comps = lib(file, 'components');
  const comp = comps[c.id] as Rec | undefined;
  if (!comp) return;
  delete comp['objects'];
  delete comp['deleted'];
  if (c.pageId) comp['mainInstancePage'] = c.pageId;
  if (comp['variantId']) {
    const page = file.data.pagesIndex[comp['mainInstancePage'] as string];
    const main = (page?.objects as Objects | undefined)?.[comp['mainInstanceId'] as string];
    if (main?.variantId) comp['variantId'] = main.variantId;
    else delete comp['variantId'];
  }
}

export function applyPurgeComponent(file: ReplicaFile, c: { id: Uuid }): void {
  delete lib(file, 'components')[c.id];
}

// --- plugin data, guides, flows, grids (accepted so lagged changes apply) -----

/**
 * The record a `set-plugin-data` change writes into (file data, page, shape,
 * library entry), or undefined when it does not exist (Penpot then does
 * nothing). Throws for an object type we do not know.
 */
export function pluginDataTarget(file: ReplicaFile, c: Rec, ctx?: ApplyContext): Rec | undefined {
  const data = file.data as unknown as Rec;
  const oid = c['objectId'] as string;
  switch (c['objectType']) {
    case 'file':
      return data;
    case 'page':
      return (data['pagesIndex'] as Rec | undefined)?.[oid] as Rec | undefined;
    case 'shape':
      return ((file.data.pagesIndex[c['pageId'] as string]?.objects ?? {}) as Rec)[oid] as
        | Rec
        | undefined;
    case 'color':
    case 'typography':
    case 'component': {
      const key =
        c['objectType'] === 'color'
          ? 'colors'
          : c['objectType'] === 'typography'
            ? 'typographies'
            : 'components';
      return (data[key] as Rec | undefined)?.[oid] as Rec | undefined;
    }
    default:
      if (ctx) return ctx.unsupported(`set-plugin-data object-type ${String(c['objectType'])}`);
      throw new Error(`set-plugin-data object-type ${String(c['objectType'])}`);
  }
}

/** Penpot: a value assoc-in's `[:plugin-data ns key]`; nil dissoc's the key (the ns map stays). */
export function applySetPluginData(file: ReplicaFile, c: Rec, ctx: ApplyContext): void {
  let target = pluginDataTarget(file, c, ctx);
  if (!target) return;
  if (Object.isFrozen(target)) {
    // a layer other files share: write on a copy, its plugin data too
    const objects = file.data.pagesIndex[c['pageId'] as string]!.objects as Objects;
    target = writable(objects, c['objectId'] as string) as Rec;
  }
  const data = target['pluginData'];
  if (data && Object.isFrozen(data)) target['pluginData'] = cloneFile(data);
  const ns = c['namespace'] as string;
  const key = c['key'] as string;
  if (c['value'] !== null && c['value'] !== undefined) {
    const pd = (target['pluginData'] ??= {}) as Rec;
    ((pd[ns] ??= {}) as Rec)[key] = c['value'];
  } else {
    const nsMap = (target['pluginData'] as Rec | undefined)?.[ns] as Rec | undefined;
    if (nsMap) delete nsMap[key];
  }
}

/** set-guide / set-flow: `params` null removes the entry (and an empty map). */
export function applyPageMapEntry(file: ReplicaFile, c: Rec, key: 'guides' | 'flows'): void {
  const page = file.data.pagesIndex[c['pageId'] as string] as unknown as Rec | undefined;
  if (!page) return;
  const id = c['id'] as string;
  if (c['params'] === null || c['params'] === undefined) {
    const map = page[key] as Rec | undefined;
    if (!map) return;
    delete map[id];
    if (Object.keys(map).length === 0) delete page[key];
  } else {
    ((page[key] ??= {}) as Rec)[id] = { ...(c['params'] as Rec), id };
  }
}

export function applySetDefaultGrid(file: ReplicaFile, c: Rec): void {
  const page = file.data.pagesIndex[c['pageId'] as string] as unknown as Rec | undefined;
  if (!page) return;
  const gt = c['gridType'] as string;
  if (c['params'] === null || c['params'] === undefined) {
    const map = page['defaultGrids'] as Rec | undefined;
    if (!map) return;
    delete map[gt];
    if (Object.keys(map).length === 0) delete page['defaultGrids'];
  } else {
    ((page['defaultGrids'] ??= {}) as Rec)[gt] = c['params'];
  }
}

export function applySetCommentThreadPosition(file: ReplicaFile, c: Rec): void {
  const page = file.data.pagesIndex[c['pageId'] as string] as unknown as Rec | undefined;
  if (!page) return;
  const map = (page['commentThreadPositions'] ??= {}) as Rec;
  const id = c['commentThreadId'] as string;
  if (c['position'] && c['frameId']) map[id] = { frameId: c['frameId'], position: c['position'] };
  else delete map[id];
}
