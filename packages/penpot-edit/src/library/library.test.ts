import { describe, expect, it } from 'vitest';
import { applyChanges } from '../apply/index.ts';
import { simulate } from '../simulate.ts';
import { makeFile, objectsOf, rect, seed } from '../testing/index.ts';
import type { ReplicaFile } from '../types.ts';
import { planApplyToken } from '../tokens/apply.ts';
import { textShape, withTokens } from '../tokens/testing.ts';
import { planLibrary } from './ops.ts';

type Rec = Record<string, any>;

function post(file: ReplicaFile, changes: unknown[]) {
  const f = structuredClone(file);
  applyChanges(f, changes as never);
  return f;
}

function setup() {
  const file = makeFile();
  const r = rect({ name: 'Box', x: 0, y: 0, width: 50, height: 50 });
  const t = textShape({ name: 'Title', x: 0, y: 100 });
  seed(file, file.pageId, [r, t]);
  withTokens(
    file,
    { s: { 'c.x': ['color', '#123456'], 'f.size': ['font-size', '18'] } },
    { activeSets: ['s'] },
  );
  const tokened = post(
    file,
    planApplyToken(file, [
      { pageId: file.pageId, shapeIds: [r.id, t.id], token: 'c.x' },
      { pageId: file.pageId, shapeIds: [t.id], token: 'f.size' },
    ]).changes,
  );
  return { file: tokened, pageId: file.pageId, r, t };
}

describe('planLibrary: colours', () => {
  it('adds a colour and applies it with refId/refFile, unapplying the fill token', () => {
    const { file, pageId, r, t } = setup();
    const added = planLibrary(file, {
      op: 'add-color',
      name: 'Primary',
      path: 'Brand',
      color: 'rgba(51, 102, 255, 0.8)',
    });
    const f1 = post(file, added.changes);
    const color = Object.values(f1.data.colors!)[0]!;
    expect(color).toMatchObject({ name: 'Primary', path: 'Brand', color: '#3366ff', opacity: 0.8 });

    const applied = planLibrary(f1, {
      op: 'apply-color',
      color: 'Brand / Primary',
      pageId,
      shapeIds: [r.id, t.id],
    });
    const f2 = post(f1, applied.changes);
    const o = objectsOf(f2, pageId) as Record<string, Rec>;
    expect(o[r.id]!['fills'][0]).toEqual({
      fillColor: '#3366ff',
      fillOpacity: 0.8,
      fillColorRefId: color.id,
      fillColorRefFile: file.id,
    });
    expect(o[r.id]!['appliedTokens']).toBeUndefined();
    const leaf = o[t.id]!['content'].children[0].children[0].children[0];
    expect(leaf['fills'][0]).toMatchObject({ fillColorRefId: color.id, fillColor: '#3366ff' });
    expect(o[t.id]!['appliedTokens']).toEqual({ fontSize: 'f.size' });

    // stroke
    const st = post(
      f1,
      planLibrary(f1, {
        op: 'apply-color',
        color: color.id,
        to: 'stroke',
        pageId,
        shapeIds: [r.id],
      }).changes,
    );
    expect((objectsOf(st, pageId)[r.id] as Rec)['strokes'][0]).toMatchObject({
      strokeColor: '#3366ff',
      strokeOpacity: 0.8,
      strokeColorRefId: color.id,
      strokeColorRefFile: file.id,
      strokeAlignment: 'inner',
    });

    // inverse
    const sim = simulate(f1, applied.changes);
    applyChanges(sim.post, sim.inverse);
    expect(objectsOf(sim.post, pageId)).toEqual(objectsOf(f1, pageId));
  });

  it('updating a colour syncs the shapes that use it; rename and delete', () => {
    const { file, pageId, r } = setup();
    const f1 = post(
      file,
      planLibrary(file, { op: 'add-color', name: 'Primary', color: '#3366ff' }).changes,
    );
    const id = Object.keys(f1.data.colors!)[0]!;
    const f2 = post(
      f1,
      planLibrary(f1, { op: 'apply-color', color: id, pageId, shapeIds: [r.id] }).changes,
    );
    const upd = planLibrary(f2, { op: 'update-color', color: 'Primary', value: '#ff0000' });
    const f3 = post(f2, upd.changes);
    expect(f3.data.colors![id]!.color).toBe('#ff0000');
    expect((objectsOf(f3, pageId)[r.id] as Rec)['fills'][0]).toMatchObject({
      fillColor: '#ff0000',
      fillColorRefId: id,
    });
    const ren = post(
      f3,
      planLibrary(f3, { op: 'rename-color', color: id, name: 'Accent', path: 'Brand/Hot' }).changes,
    );
    expect(ren.data.colors![id]).toMatchObject({
      name: 'Accent',
      path: 'Brand / Hot',
      color: '#ff0000',
    });
    const del = planLibrary(f3, { op: 'delete-color', color: id });
    expect(post(f3, del.changes).data.colors![id]).toBeUndefined();
    expect(del.warnings.join()).toMatch(/still reference/);
    expect(() => planLibrary(ren, { op: 'delete-color', color: 'Brand/Hot/Acent' })).toThrow(
      /library colour "Brand\/Hot\/Acent" not found; did you mean "Brand \/ Hot \/ Accent"/,
    );
  });
});

describe('planLibrary: typographies', () => {
  it('adds a typography (fonts resolved) and applies it to a text', () => {
    const { file, pageId, t } = setup();
    const add = planLibrary(file, {
      op: 'add-typography',
      name: 'Heading',
      fontFamily: 'Inter',
      fontWeight: 700,
      fontSize: 32,
      lineHeight: 1.1,
    });
    const f1 = post(file, add.changes);
    const typo = Object.values(f1.data.typographies!)[0]!;
    expect(typo).toMatchObject({
      name: 'Heading',
      fontId: 'gfont-inter',
      fontFamily: 'Inter',
      fontVariantId: '700',
      fontWeight: '700',
      fontSize: '32',
      lineHeight: '1.1',
      letterSpacing: '0',
      textTransform: 'none',
    });

    const ap = planLibrary(f1, {
      op: 'apply-typography',
      typography: 'Heading',
      pageId,
      shapeIds: [t.id],
    });
    const f2 = post(f1, ap.changes);
    const s = objectsOf(f2, pageId)[t.id] as Rec;
    const para = s['content'].children[0].children[0];
    expect(para).toMatchObject({
      fontId: 'gfont-inter',
      fontSize: '32',
      typographyRefId: typo.id,
      typographyRefFile: file.id,
    });
    expect(para.children[0]).toMatchObject({
      fontId: 'gfont-inter',
      fontVariantId: '700',
      typographyRefId: typo.id,
    });
    // a typography asset unapplies the typography tokens, keeps the fill token
    expect(s['appliedTokens']).toEqual({ fill: 'c.x' });
    expect(s['positionData']).toBeUndefined();
    expect(ap.textsToMeasure).toHaveLength(1);

    // editing the typography rewrites the texts that use it
    const upd = post(
      f2,
      planLibrary(f2, { op: 'update-typography', typography: typo.id, fontSize: 40 }).changes,
    );
    expect(
      (objectsOf(upd, pageId)[t.id] as Rec)['content'].children[0].children[0].children[0][
        'fontSize'
      ],
    ).toBe('40');
  });
});
