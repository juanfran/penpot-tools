/**
 * Rotated / flipped boards in patch mode: the editable markup writes their
 * world matrix as `transform: matrix(…)` (children carry none: they are laid
 * out in the board's unrotated frame).
 */
import { describe, expect, it } from 'vitest';
import { applyChanges, planEdit } from '@penpot-tools/penpot-edit';
import { applyToPoint, around, decomposeTransform } from '@penpot-tools/penpot-geom';
import { MarkupError, planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects } from '../shapes.ts';
import { cardFile, charWidthText, sameSizeText } from './helpers.ts';

type P = { x: number; y: number };
type Rec = Record<string, any>;

async function rotatedCard(deg = 30) {
  const { file, ids } = cardFile();
  applyChanges(
    file,
    planEdit(file, { pageId: file.pageId, ops: [{ op: 'rotate', ids: ids.card, to: deg }] })
      .changes,
  );
  const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
  const plan = (m: string, measureText = sameSizeText) =>
    planMarkupPatch({ file, pageId: file.pageId, target: 'page', markup: m, measureText });
  return { file, ids, markup, plan };
}

const objs = (f: any) => pageObjects(f, f.pageId) as Record<string, Rec>;
const close = (a: P, b: P) => {
  expect(a.x).toBeCloseTo(b.x, 2);
  expect(a.y).toBeCloseTo(b.y, 2);
};

describe('rotated boards in patch mode', () => {
  it('the markup carries the matrix and an unchanged round trip writes nothing', async () => {
    const { markup, plan, ids } = await rotatedCard();
    expect(markup).toMatch(/matrix\(0\.866, 0\.5, -0\.5, 0\.866, 0, 0\)/);
    expect(markup).not.toMatch(new RegExp(`data-id="${ids.title}"[^>]*transform`));
    expect((await plan(markup)).changes).toEqual([]);
  });

  it('a text edited inside a rotated board keeps its rotation and its anchored corner', async () => {
    const { file, markup, plan, ids } = await rotatedCard();
    const before = objs(file)[ids.title]!;
    const p = await plan(markup.replace('>Hello card<', '>Hello rotated card<'), charWidthText);
    const post = structuredClone(file);
    applyChanges(post, p.changes);
    const t = objs(post)[ids.title]!;
    expect(t.width).toBeGreaterThan(before.width);
    expect(t.transform).toEqual(before.transform);
    expect(t.rotation).toBe(30);
    // auto-width, start-aligned: the top-left corner stays where it was (in world space)
    close(t.points[0], before.points[0]);
    // and it grows along the board's rotated x axis
    const dir = { x: t.points[1].x - t.points[0].x, y: t.points[1].y - t.points[0].y };
    expect(Math.atan2(dir.y, dir.x) * (180 / Math.PI)).toBeCloseTo(30, 3);
    // the hugging board shrinks (the title is 4px shorter) along its own
    // rotated axis, from its corner, as Penpot resizes it
    const card = objs(post)[ids.card]!;
    close(card.points[0], objs(file)[ids.card]!.points[0]);
    close(card.points[1], objs(file)[ids.card]!.points[1]);
    expect(card.height).toBe(272);
    // the list below the title moves up 4px along the board's y axis
    const a0 = objs(file)[ids.a]!.points[0];
    close(objs(post)[ids.a]!.points[0], {
      x: a0.x + 4 * Math.sin(Math.PI / 6),
      y: a0.y - 4 * Math.cos(Math.PI / 6),
    });
  });

  it('changing the matrix rotates the board and its subtree around the board centre', async () => {
    const { file, markup, plan, ids } = await rotatedCard();
    const card = objs(file)[ids.card]!;
    const c = {
      x: card.selrect.x + card.selrect.width / 2,
      y: card.selrect.y + card.selrect.height / 2,
    };
    const next = markup.replace(
      'matrix(0.866, 0.5, -0.5, 0.866, 0, 0)',
      'matrix(0.7071, 0.7071, -0.7071, 0.7071, 0, 0)',
    );
    const p = await plan(next);
    const post = structuredClone(file);
    applyChanges(post, p.changes);
    const o = objs(post);
    expect(o[ids.card]!.rotation).toBeCloseTo(45, 3);
    // the centre stays, the children turn with the board (15° more)
    const c2 = {
      x: o[ids.card]!.selrect.x + o[ids.card]!.selrect.width / 2,
      y: o[ids.card]!.selrect.y + o[ids.card]!.selrect.height / 2,
    };
    close(c2, c);
    expect(o[ids.title]!.rotation).toBeCloseTo(45, 3);
    const turn = around(
      {
        a: Math.cos(Math.PI / 12),
        b: Math.sin(Math.PI / 12),
        c: -Math.sin(Math.PI / 12),
        d: Math.cos(Math.PI / 12),
        e: 0,
        f: 0,
      },
      c,
    );
    close(o[ids.title]!.points[0], applyToPoint(turn, objs(file)[ids.title]!.points[0]));
    close(o[ids.a]!.points[2], applyToPoint(turn, objs(file)[ids.a]!.points[2]));
    // back to the original markup: back to the original geometry
    const back = await planMarkupPatch({
      file: post,
      pageId: file.pageId,
      target: 'page',
      markup: await toEditableMarkup(post, [], { pageId: file.pageId }).then((m) =>
        m.replace(/matrix\([^)]*\)/, 'matrix(0.866, 0.5, -0.5, 0.866, 0, 0)'),
      ),
      measureText: sameSizeText,
    });
    applyChanges(post, back.changes);
    expect(objs(post)[ids.card]!.rotation).toBeCloseTo(30, 2);
    close(objs(post)[ids.title]!.points[0], objs(file)[ids.title]!.points[0]);
  });

  it('a mirrored matrix is a flip; rotate(Ndeg) works too; removing the transform unrotates', async () => {
    const { file, markup, plan, ids } = await rotatedCard();
    const flipped = await plan(
      markup.replace('matrix(0.866, 0.5, -0.5, 0.866, 0, 0)', 'matrix(-1, 0, 0, 1, 0, 0)'),
    );
    const a = structuredClone(file);
    applyChanges(a, flipped.changes);
    const d = decomposeTransform(objs(a)[ids.card]!.transform as never, objs(a)[ids.card] as never);
    expect(d.flipX !== d.flipY).toBe(true);
    expect(objs(a)[ids.card]!.transform).toMatchObject({ a: -1, d: 1 });
    const viaRotate = await plan(
      markup.replace('matrix(0.866, 0.5, -0.5, 0.866, 0, 0)', 'rotate(90deg)'),
    );
    const b = structuredClone(file);
    applyChanges(b, viaRotate.changes);
    expect(objs(b)[ids.card]!.rotation).toBeCloseTo(90, 3);
    const none = await plan(markup.replace(' matrix(0.866, 0.5, -0.5, 0.866, 0, 0)', ''));
    const c = structuredClone(file);
    applyChanges(c, none.changes);
    expect(objs(c)[ids.card]!.rotation ?? 0).toBeCloseTo(0, 3);
    expect(objs(c)[ids.title]!.rotation ?? 0).toBeCloseTo(0, 3);
  });

  it('a skewed or scaled matrix is refused with a reason', async () => {
    const { markup, plan } = await rotatedCard();
    const err = await plan(
      markup.replace('matrix(0.866, 0.5, -0.5, 0.866, 0, 0)', 'matrix(2, 0, 0, 1, 0, 0)'),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MarkupError);
    expect((err as MarkupError).issues.join('\n')).toMatch(/only rotation and flips/);
  });
});
