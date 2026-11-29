/**
 * An inline `<svg>` lands the same in import and in patch: one builder
 * (html-to-penpot `buildSvgShapes`: a clipping board, fit / crop warnings),
 * the same token rules for its paints (a token only in inactive sets draws
 * its value and links, one warning; a translucent paint is not linked).
 */
import { describe, expect, it } from 'vitest';
import {
  applyChanges,
  planTokens,
  simulate,
  type ReplicaFile,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import { makeFile } from '@penpot-tools/penpot-edit/testing';
import { planMarkupImport } from '../import.ts';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { sameSizeText } from './helpers.ts';

function withTokens<F extends ReplicaFile>(file: F): F {
  applyChanges(
    file,
    planTokens(file, [
      {
        op: 'create-set',
        name: 'on',
        tokens: [{ name: 'color.on', type: 'color', value: '#ff0000' }],
      },
      {
        op: 'create-set',
        name: 'extra',
        tokens: [{ name: 'color.only-off', type: 'color', value: '#00ff00' }],
      },
      { op: 'create-theme', group: 'M', name: 'A', sets: ['on'] },
      { op: 'activate-theme', theme: 'M/A' },
    ]).changes,
  );
  return file;
}

async function viaImport(svg: string) {
  const file = withTokens(makeFile());
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup: svg,
    position: { x: 0, y: 0 },
    build: { autoLoadFonts: false },
  });
  const objects = pageObjects(simulate(file, plan.changes).post, file.pageId);
  return { objects, warnings: plan.warnings };
}

async function viaPatch(svg: string) {
  const file = withTokens(makeFile());
  const base = await toEditableMarkup(file, [], { pageId: file.pageId });
  const plan = await planMarkupPatch({
    file,
    pageId: file.pageId,
    target: 'page',
    markup: `${base}\n${svg.replace('style="', 'style="position:absolute;left:0;top:0;')}`,
    measureText: sameSizeText,
  });
  const objects = pageObjects(simulate(file, plan.changes).post, file.pageId);
  return { objects, warnings: plan.warnings, plan };
}

const byName = (objects: Record<string, Rec>, n: string) =>
  Object.values(objects).find((o) => o['name'] === n)!;
const pick = (s: Rec) => ({
  type: s['type'],
  fills: s['fills'],
  strokes: s['strokes'],
  appliedTokens: s['appliedTokens'] ?? null,
  showContent: s['showContent'] ?? null,
  width: s['selrect'] ? (s['selrect'] as Rec)['width'] : null,
  height: s['selrect'] ? (s['selrect'] as Rec)['height'] : null,
});
/** The svg warnings, without the per-mode element prefix. */
const svgWarnings = (ws: readonly string[]) =>
  ws
    .flatMap((w) => w.split(/; (?=svg: )/))
    .flatMap((w) => {
      const m = /(svg: .*?)\.?$/.exec(w);
      return m ? [m[1]!] : [];
    });

const INACTIVE =
  '<svg data-name="New" viewBox="0 0 10 10" style="width:10px;height:10px"><path data-name="Dot" d="M0 0H10V10H0Z" fill="var(--color-only-off, #123456)"/></svg>';
const FIT =
  '<svg data-name="Wide" viewBox="0 0 10 10" style="width:20px;height:10px"><path data-name="In" d="M0 0H10V10H0Z" fill="#111111"/><path data-name="Out" d="M5 5H15V15H5Z" fill="#222222"/></svg>';
const TRANSLUCENT =
  '<svg data-name="Glass" viewBox="0 0 10 10" style="width:10px;height:10px"><path data-name="Pane" d="M0 0H10V10H0Z" fill="var(--color-on, #000)" fill-opacity="0.4"/></svg>';

describe('inline <svg>: import and patch agree', () => {
  it('a token only in an inactive set: its value drawn and linked, one warning, both modes', async () => {
    const note =
      'token "color.only-off" is in no active set or theme: the svg paint uses its value #00ff00 and links it';
    for (const run of [viaImport, viaPatch]) {
      const { objects, warnings } = await run(INACTIVE);
      const dot = byName(objects, 'Dot');
      expect(dot['fills'], run.name).toEqual([{ fillColor: '#00ff00', fillOpacity: 1 }]);
      expect(dot['appliedTokens'], run.name).toEqual({ fill: 'color.only-off' });
      const about = warnings.filter((w) => w.includes('only-off'));
      expect(about, run.name).toHaveLength(1);
      expect(about[0], run.name).toContain(note);
    }
  });

  it('a new <svg> in a patch is a clipping board like import, with the same fit and crop warnings', async () => {
    const imp = await viaImport(FIT);
    const pat = await viaPatch(FIT);
    for (const n of ['Wide', 'In', 'Out'])
      expect(pick(byName(pat.objects, n)), n).toEqual(pick(byName(imp.objects, n)));
    expect(byName(pat.objects, 'Wide')).toMatchObject({ type: 'frame', showContent: false });
    expect(svgWarnings(pat.warnings)).toEqual(svgWarnings(imp.warnings));
    expect(svgWarnings(pat.warnings).join('\n')).toMatch(/crops 1 layer/);
    // the new root's id is the one the plan reports
    expect(pat.plan.rootIds).toContain(byName(pat.objects, 'Wide')['id'] as Uuid);
  });

  it('a translucent var() paint keeps its opacity and is not linked, both modes', async () => {
    for (const run of [viaImport, viaPatch]) {
      const { objects, warnings } = await run(TRANSLUCENT);
      const pane = byName(objects, 'Pane');
      expect(pane['fills'], run.name).toEqual([{ fillColor: '#ff0000', fillOpacity: 0.4 }]);
      expect(pane['appliedTokens'] ?? null, run.name).toBeNull();
      expect(warnings.join('\n'), run.name).toContain('translucent, not linked');
    }
  });
});
