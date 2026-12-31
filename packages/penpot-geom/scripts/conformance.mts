/**
 * Live conformance check against a local Penpot (devenv).
 *
 *   node packages/penpot-geom/scripts/conformance.mts [--keep]
 *
 * Creates a throwaway file in the test Drafts project, writes rects (several
 * rotations and flips), a group of rotated rects, paths built from SVG `d`
 * strings and a bool shape, lets the backend recompute what it recomputes
 * (`reg-objects`: group selrect, bool content), reads the file back and
 * compares with what this package computes. Deletes the file unless --keep.
 *
 * Shared conformance configuration (penpot-edit/src/testing/conformance-env.ts):
 * PENPOT_BASE_URL (default http://localhost:3450), PENPOT_TOKEN (default: the
 * state file's token), PENPOT_TEST_PROJECT_ID (default: devenv Drafts). The
 * token is never printed.
 */
import { randomUUID } from 'node:crypto';
import { conformanceEnv } from '../../penpot-edit/src/testing/conformance-env.ts';
import { rawSave } from '../../penpot-edit/src/testing/raw-save.ts';
import {
  computeShapeGeometry,
  decomposeShapeGeometry,
  groupGeometry,
  parsePathContent,
  parsePathData,
  pathGeometry,
  pathSelrect,
  resizeShape,
  rotateShape,
  serializePathData,
  svgToShapeSpecs,
  toFloat32Content,
} from '../src/index.ts';

const CONF = conformanceEnv();
const BASE = CONF.baseUrl;
const PROJECT = CONF.projectId;
if (!PROJECT) throw new Error(`set PENPOT_TEST_PROJECT_ID (no default project for ${BASE})`);
const TOKEN: string = CONF.token();
const ZERO = '00000000-0000-0000-0000-000000000000';
const keep = process.argv.includes('--keep');

async function rpc<T = any>(method: string, body: unknown): Promise<T> {
  const res = await fetch(`${BASE}/api/rpc/command/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-client': 'penpot-tools/dev',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${res.status}: ${text.slice(0, 1500)}`);
  return (text ? JSON.parse(text) : null) as T;
}

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (!ok) failures++;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` ${JSON.stringify(detail).slice(0, 800)}`}`,
  );
}
function maxDiff(a: any, b: any): number {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b);
  if (a && b && typeof a === 'object') {
    let m = 0;
    for (const k of Object.keys(a)) if (k in b) m = Math.max(m, maxDiff(a[k], b[k]));
    return m;
  }
  return a === b || (a == null && b == null) ? 0 : Infinity;
}

const file = await rpc('create-file', {
  name: `penpot-geom conformance ${new Date().toISOString()}`,
  projectId: PROJECT,
  features: [
    'components/v2',
    'styles/v2',
    'layout/grid',
    'fdata/objects-map',
    'fdata/path-data',
    'fdata/shape-data-type',
    'design-tokens/v1',
    'variants/v1',
  ],
});
const features: string[] = file.features;
try {
  const full = await rpc('get-file', { id: file.id, features });
  const pageId: string = full.data.pages[0];
  const changes: any[] = [];
  const expected = new Map<string, any>();
  const add = (obj: any) => {
    changes.push({
      type: 'add-obj',
      id: obj.id,
      pageId,
      parentId: obj.parentId,
      frameId: ZERO,
      obj,
    });
  };
  const fills = [{ fillColor: '#4f6bed', fillOpacity: 0.8 }];

  // 1. Rects: rotations and flips.
  const cases = [
    { rotation: 0 },
    { rotation: 30 },
    { rotation: 90 },
    { rotation: 180 },
    { rotation: -45 },
    { rotation: 151.5228645775871 },
    { rotation: 0, flipX: true },
    { rotation: 0, flipY: true },
    { rotation: 30, flipX: true },
    { rotation: 210, flipX: true, flipY: true },
  ];
  cases.forEach((c, i) => {
    const g = computeShapeGeometry({ x: 40 + i * 180, y: 40, width: 120, height: 60, ...c });
    const obj = {
      id: randomUUID(),
      type: 'rect',
      name: `rect ${JSON.stringify(c)}`,
      parentId: ZERO,
      frameId: ZERO,
      ...g,
      fills,
      strokes: [],
    };
    expected.set(obj.id, { kind: 'rect', obj, input: c });
    add(obj);
  });

  // 2. Group of rotated rects: the backend recomputes the group's selrect/points from the children's points.
  const groupId = randomUUID();
  const kids = [
    computeShapeGeometry({ x: 40, y: 300, width: 100, height: 40, rotation: 30 }),
    computeShapeGeometry({ x: 160, y: 320, width: 50, height: 120, rotation: -60, flipX: true }),
  ];
  const group = {
    id: groupId,
    type: 'group',
    name: 'group',
    parentId: ZERO,
    frameId: ZERO,
    ...computeShapeGeometry({ x: 0, y: 0, width: 1, height: 1 }),
    fills: [],
    strokes: [],
    shapes: [] as string[],
  };
  add(group);
  for (const k of kids) {
    const obj = {
      id: randomUUID(),
      type: 'rect',
      name: 'group child',
      parentId: groupId,
      frameId: ZERO,
      ...k,
      fills,
      strokes: [],
    };
    group.shapes.push(obj.id);
    add(obj);
  }
  expected.set(groupId, { kind: 'group', geometry: groupGeometry(kids) });

  // 3. Paths from SVG `d` strings: our parse vs Penpot's parse, our selrect vs content.
  const ds = [
    'M10 10 h 50 v 20 a 10 10 0 0 1 -10 10 Q 20 60 10 40 T 5 20 z',
    'M 100 100 C 120 40 180 40 200 100 S 280 160 300 100',
    'M50,50 A40,25 30 1,0 150,80',
    'm0 0 l10 10 l-5 3 m20 0 l5 5z',
    'M 0 0 L 100 0',
  ];
  ds.forEach((d, i) => {
    const segs = parsePathData(d).map((s) => s);
    const content = parsePathData(d);
    const moved = serializePathData(content.map((s) => s));
    const obj: any = {
      id: randomUUID(),
      type: 'path',
      name: `path ${i}`,
      parentId: ZERO,
      frameId: ZERO,
      ...pathGeometry(content),
      fills,
      strokes: [],
    };
    // Send the raw `d` for half of them so Penpot's own parser runs; ours for the rest.
    obj.content = i % 2 === 0 ? d : moved;
    expected.set(obj.id, { kind: 'path', d, segs });
    add(obj);
  });

  // 4. Paths written as segment arrays, with svgAttrs.fillRule.
  {
    const content = parsePathData('M300 300 h100 v100 h-100 z M325 325 h50 v50 h-50 z');
    const obj: any = {
      id: randomUUID(),
      type: 'path',
      name: 'evenodd',
      parentId: ZERO,
      frameId: ZERO,
      ...pathGeometry(content),
      content,
      fills,
      strokes: [],
      svgAttrs: { fillRule: 'evenodd' },
    };
    expected.set(obj.id, { kind: 'path', segs: content });
    add(obj);
  }

  // 5. Bool: children + placeholder content; reg-objects makes the backend compute content/selrect/points.
  const boolId = randomUUID();
  const bA = computeShapeGeometry({ x: 600, y: 300, width: 100, height: 100 });
  const bB = computeShapeGeometry({ x: 650, y: 350, width: 100, height: 100, rotation: 45 });
  const placeholder = computeShapeGeometry({ x: 0, y: 0, width: 1, height: 1 });
  const bool: any = {
    id: boolId,
    type: 'bool',
    name: 'bool',
    parentId: ZERO,
    frameId: ZERO,
    ...placeholder,
    boolType: 'union',
    content: [],
    fills,
    strokes: [],
    shapes: [],
  };
  delete bool.x;
  delete bool.y;
  delete bool.width;
  delete bool.height;
  add(bool);
  for (const g of [bA, bB]) {
    const obj = {
      id: randomUUID(),
      type: 'rect',
      name: 'bool child',
      parentId: boolId,
      frameId: ZERO,
      ...g,
      fills,
      strokes: [],
    };
    bool.shapes.push(obj.id);
    add(obj);
  }
  expected.set(boolId, { kind: 'bool' });

  // 6. Inline SVG → specs → paths (smoke: accepted and geometry consistent).
  const { specs, warnings } = svgToShapeSpecs(
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>',
    { x: 900, y: 300, width: 96, height: 96 },
    { currentColor: '#112233' },
  );
  if (warnings.length) console.log('svg warnings:', warnings);
  const flat = (s: any): any[] => (s.kind === 'group' ? [s, ...s.children.flatMap(flat)] : [s]);
  for (const s of specs.flatMap(flat)) {
    if (s.kind === 'path') {
      const obj: any = {
        id: randomUUID(),
        type: 'path',
        name: `svg ${s.name}`,
        parentId: ZERO,
        frameId: ZERO,
        ...s.geometry,
        content: s.content,
        fills: s.fills,
        strokes: s.strokes,
      };
      expected.set(obj.id, { kind: 'path', segs: s.content });
      add(obj);
    } else if (s.kind === 'circle' || s.kind === 'rect') {
      const obj: any = {
        id: randomUUID(),
        type: s.kind,
        name: `svg ${s.name}`,
        parentId: ZERO,
        frameId: ZERO,
        ...s.geometry,
        fills: s.fills,
        strokes: s.strokes,
      };
      expected.set(obj.id, { kind: 'rect', obj, input: s.geometry });
      add(obj);
    }
  }

  changes.push({ type: 'reg-objects', pageId, shapes: [groupId, boolId] });
  await rawSave(rpc, {
    id: file.id,
    revn: file.revn ?? 0,
    vern: file.vern ?? 0,
    sessionId: randomUUID(),
    features,
    changes,
  });

  const after = await rpc('get-file', { id: file.id, features });
  const objects = after.data.pagesIndex[pageId].objects;
  for (const [id, exp] of expected) {
    const s = objects[id];
    if (!s) {
      check(`shape ${id} stored`, false);
      continue;
    }
    if (exp.kind === 'rect') {
      const d = maxDiff(
        {
          selrect: exp.obj.selrect,
          points: exp.obj.points,
          transform: exp.obj.transform,
          transformInverse: exp.obj.transformInverse,
        },
        {
          selrect: s.selrect,
          points: s.points,
          transform: s.transform,
          transformInverse: s.transformInverse,
        },
      );
      const back = decomposeShapeGeometry(s);
      const again = computeShapeGeometry(back);
      const rt = maxDiff(
        { points: again.points, transform: again.transform },
        { points: s.points, transform: s.transform },
      );
      check(
        `${s.name}: stored as written (Δ=${d.toExponential(1)}), round-trip (Δ=${rt.toExponential(1)})`,
        d < 1e-4 && rt < 1e-4,
        { s, back },
      );
    } else if (exp.kind === 'group') {
      const d = maxDiff(
        { selrect: exp.geometry.selrect, points: exp.geometry.points },
        { selrect: s.selrect, points: s.points },
      );
      check(
        `group: backend selrect/points == groupGeometry(children) (Δ=${d.toExponential(1)})`,
        d < 1e-4,
        { got: [s.selrect, s.points], exp: exp.geometry },
      );
    } else if (exp.kind === 'path') {
      const stored = parsePathContent(s.content);
      const mine = toFloat32Content(exp.segs ?? parsePathData(exp.d));
      const dc = stored.length === mine.length ? maxDiff(stored, mine) : Infinity;
      const sel = pathSelrect(stored);
      const ds = maxDiff(sel, s.selrect);
      check(
        `${s.name}: content parsed like Penpot (Δ=${dc.toExponential(1)}), selrect matches content (Δ=${ds.toExponential(1)})`,
        dc < 1e-3 && ds < 1e-3,
        { stored: s.content, mine: serializePathData(mine), sel, selrect: s.selrect },
      );
    } else if (exp.kind === 'bool') {
      const content = parsePathContent(s.content);
      const sel = pathSelrect(content);
      const ds = maxDiff(sel, s.selrect);
      check(
        `bool: backend computed content (${content.length} segments), selrect recomputed from it (Δ=${ds.toExponential(1)})`,
        content.length > 4 && ds < 1e-3,
        { content: s.content, selrect: s.selrect, points: s.points },
      );
    }
  }

  // 7. Edits through mod-obj. Geometry values must go in an `assign`
  //    operation: `set` stores the raw JSON map and fails shape validation
  //    (selrect/points/transform are not decoded into Penpot records).
  const target = [...expected.entries()].find(
    ([, e]) => e.kind === 'rect' && e.input.rotation === 30 && !e.input.flipX,
  )![0];
  const stored = objects[target];
  const p1 = rotateShape(stored, 15);
  const patch = { ...p1, ...resizeShape({ ...stored, ...p1 }, 200, 30) };
  const pathTarget = [...expected.entries()].find(
    ([, e]) => e.kind === 'path' && e.d?.startsWith('M 100 100'),
  )![0];
  const storedPath = objects[pathTarget];
  const pathPatch = resizeShape(
    storedPath,
    storedPath.selrect.width * 2,
    storedPath.selrect.height,
  );
  await rawSave(rpc, {
    id: file.id,
    revn: after.revn,
    vern: after.vern ?? 0,
    sessionId: randomUUID(),
    features,
    changes: [
      { type: 'mod-obj', id: target, pageId, operations: [{ type: 'assign', value: patch }] },
      {
        type: 'mod-obj',
        id: pathTarget,
        pageId,
        operations: [{ type: 'assign', value: pathPatch }],
      },
    ],
  });
  const after2 = await rpc('get-file', { id: file.id, features });
  const s2 = after2.data.pagesIndex[pageId].objects[target];
  const exp2 = computeShapeGeometry({
    ...decomposeShapeGeometry({ ...stored, ...p1 }),
    width: 200,
    height: 30,
  });
  check(
    `rect rotate 30→45 + resize to 200×30 via assign: rotation=${s2.rotation}, points[0] kept (Δ=${maxDiff(s2.points[0], p1.points[0]).toExponential(1)})`,
    Math.abs(s2.rotation - 45) < 1e-9 &&
      maxDiff(s2.transform, exp2.transform) < 1e-9 &&
      maxDiff(s2.points[0], p1.points[0]) < 1e-6 &&
      s2.width === 200,
    { s2, exp2 },
  );
  const sp = after2.data.pagesIndex[pageId].objects[pathTarget];
  const spSel = pathSelrect(parsePathContent(sp.content));
  check(
    `path resize ×2 via assign: content scaled (selrect from stored content Δ=${maxDiff(spSel, pathPatch.selrect).toExponential(1)})`,
    maxDiff(spSel, pathPatch.selrect) < 1e-3 &&
      Math.abs(sp.selrect.width - 2 * storedPath.selrect.width) < 1e-6,
    { sp: sp.selrect, spSel },
  );
} finally {
  if (keep) console.log(`kept file ${file.id}`);
  else await rpc('delete-file', { id: file.id });
}
console.log(failures ? `${failures} failure(s)` : 'all checks passed');
process.exit(failures ? 1 : 0);
