import { describe, expect, it } from 'vitest';
import { frame, group, makeFile, rect, seed, uuid } from '../testing/index.ts';
import { textShape, withTokens } from '../tokens/testing.ts';
import type { Shape, Uuid } from '../types.ts';
import {
  contrastRatio,
  isDefaultName,
  lintDesign,
  lintDesignAsync,
  type LintCheck,
} from './index.ts';
import { parseHex } from './color.ts';

type Rec = Record<string, unknown>;

/** A path-like vector shape (what an SVG import makes). */
const vector = (o: Parameters<typeof rect>[0]) =>
  ({ ...rect(o), type: 'path', content: [] }) as unknown as Shape;

function page(shapes: Shape[]) {
  const file = makeFile();
  seed(file, file.pageId, shapes);
  return file;
}

function lint(shapes: Shape[], check: LintCheck, mutate?: (f: ReturnType<typeof page>) => void) {
  const file = page(shapes);
  mutate?.(file);
  return lintDesign(file, { pageId: file.pageId, checks: [check] }).issues;
}

const text = (
  o: Parameters<typeof textShape>[0] & { color?: string; size?: number; weight?: number },
) =>
  textShape({
    ...o,
    leaf: {
      ...(o.color ? { fills: [{ fillColor: o.color, fillOpacity: 1 }] } : {}),
      ...(o.size ? { fontSize: String(o.size) } : {}),
      ...(o.weight ? { fontWeight: String(o.weight) } : {}),
      ...o.leaf,
    },
  });

describe('contract', () => {
  it('counts shapes and returns no issues on an empty page', () => {
    const file = makeFile();
    expect(lintDesign(file, { pageId: file.pageId })).toEqual({ issues: [], checked: 0 });
  });

  it('limits to rootIds and to the requested checks', () => {
    const a = frame({ name: 'Board', x: 0, y: 0, width: 100, height: 100 });
    const b = frame({ name: 'Board 2', x: 200, y: 0, width: 100, height: 100 });
    const r = rect({ name: 'Rectangle', parentId: a.id, frameId: a.id });
    const file = page([a, b, r]);
    const only = lintDesign(file, { pageId: file.pageId, rootIds: [a.id] });
    expect(only.checked).toBe(2);
    expect(only.issues.map((i) => i.name).sort()).toEqual(['Board', 'Rectangle']);
    expect(only.issues[0]!.path).toMatch(/^Board/);
    expect(lintDesign(file, { pageId: file.pageId, checks: ['contrast'] }).issues).toEqual([]);
    expect(() => lintDesign(file, { pageId: file.pageId, checks: ['nope' as LintCheck] })).toThrow(
      /unknown check/,
    );
  });
});

describe('unnamed-layer', () => {
  it('recognises tool default names', () => {
    for (const n of [
      'Rectangle',
      'Board',
      'Board 3',
      'Group',
      'div',
      'Path',
      'Ellipse',
      'Text',
      'Rect-1',
      'Text-4',
      'Rectangle copy',
      'Group (2)',
      '',
    ])
      expect(isDefaultName(n), n).toBe(true);
    for (const n of [
      'Hero',
      'CTA button',
      'Button',
      'Header',
      'Board of directors',
      'Icons / Star',
      // short names someone typed, not html-to-penpot's lower-case tag names
      'A',
      'P',
      'Li',
      'Div 2',
    ])
      expect(isDefaultName(n), n).toBe(false);
    for (const n of ['a', 'p', 'li', 'div 2', 'span-3']) expect(isDefaultName(n), n).toBe(true);
  });

  it('flags default names, suggests one from the text, skips inner icon paths', () => {
    const b = frame({ name: 'Board', x: 0, y: 0, width: 300, height: 100 });
    const t = text({ name: 'Text', text: 'Sign in', parentId: b.id, frameId: b.id });
    const g = group({ name: 'Arrow', parentId: b.id, frameId: b.id });
    const inner = rect({ name: 'Path', parentId: g.id, frameId: b.id });
    const named = rect({ name: 'Background', parentId: b.id, frameId: b.id });
    const issues = lint([b, t, g, inner, named], 'unnamed-layer');
    expect(issues.map((i) => [i.name, i.severity, i.fix])).toEqual([
      ['Board', 'info', 'Sign in board'],
      ['Text', 'info', 'Sign in'],
    ]);
  });

  it('skips the inner paths of an artwork board', () => {
    const icon = frame({ name: 'Search icon', x: 0, y: 0, width: 24, height: 24 });
    const p = vector({ name: 'path', parentId: icon.id, frameId: icon.id });
    const card = frame({ name: 'Card', x: 100, y: 0, width: 100, height: 100 });
    const r = rect({ name: 'Rectangle', parentId: card.id, frameId: card.id });
    const t = text({ name: 'Title', text: 'Hi' });
    (t as unknown as Rec)['parentId'] = card.id;
    expect(lint([icon, p, card, r, t], 'unnamed-layer').map((i) => i.name)).toEqual(['Rectangle']);
  });

  it('a text-free card (background, avatar, divider) is UI, not artwork', () => {
    const card = frame({ name: 'Profile card', x: 0, y: 0, width: 300, height: 120 });
    const at = { parentId: card.id, frameId: card.id };
    const bg = rect({ name: 'Rectangle', x: 0, y: 0, width: 300, height: 120, ...at });
    const avatar = rect({
      name: 'Ellipse',
      x: 16,
      y: 16,
      width: 48,
      height: 48,
      ...at,
      type: 'circle',
    });
    const divider = vector({ name: 'Path', x: 16, y: 80, width: 268, height: 1, ...at });
    const shapes = [card, bg, avatar, divider];
    expect(lint(shapes, 'unnamed-layer').map((i) => i.name)).toEqual([
      'Rectangle',
      'Ellipse',
      'Path',
    ]);
    // a card with a background and one divider: a tie, still UI at card size
    expect(lint([card, bg, divider], 'unnamed-layer').map((i) => i.name)).toEqual([
      'Rectangle',
      'Path',
    ]);
    // the same rect + path at icon size is an icon (a check box)
    const icon = frame({ name: 'Check icon', x: 400, y: 0, width: 24, height: 24 });
    const box = rect({
      name: 'Rectangle',
      x: 400,
      y: 0,
      width: 24,
      height: 24,
      parentId: icon.id,
      frameId: icon.id,
    });
    const tick = vector({
      name: 'Path',
      x: 404,
      y: 6,
      width: 16,
      height: 12,
      parentId: icon.id,
      frameId: icon.id,
    });
    expect(lint([icon, box, tick], 'unnamed-layer')).toEqual([]);
    // mostly paths, any size: artwork; an svg-raw anywhere: artwork
    const art = frame({ name: 'Hills', x: 0, y: 200, width: 400, height: 200 });
    const hill = (n: number) =>
      vector({
        name: 'Path',
        x: n * 50,
        y: 250,
        width: 200,
        height: 100,
        parentId: art.id,
        frameId: art.id,
      });
    const sky = rect({
      name: 'Rectangle',
      x: 0,
      y: 200,
      width: 400,
      height: 200,
      parentId: art.id,
      frameId: art.id,
    });
    expect(lint([art, sky, hill(0), hill(1)], 'unnamed-layer')).toEqual([]);
    const raw = {
      ...rect({ name: 'svg-raw', parentId: card.id, frameId: card.id }),
      type: 'svg-raw',
    } as unknown as Shape;
    expect(lint([card, bg, avatar, raw], 'unnamed-layer')).toEqual([]);
  });

  it('skips shapes inside component copies (names come from the main)', () => {
    const b = frame({
      name: 'Card',
      x: 0,
      y: 0,
      width: 300,
      height: 100,
      shapeRef: uuid(),
      componentRoot: true,
    });
    const r = rect({ name: 'Rectangle', parentId: b.id, frameId: b.id, shapeRef: uuid() });
    expect(lint([b, r], 'unnamed-layer')).toEqual([]);
  });
});

describe('contrast', () => {
  it('computes WCAG ratios', () => {
    expect(contrastRatio(parseHex('#000')!, parseHex('#fff')!)).toBeCloseTo(21, 5);
    expect(contrastRatio(parseHex('#777777')!, parseHex('#ffffff')!)).toBeCloseTo(4.48, 2);
  });

  it('passes dark text on a light board, fails light grey on white', () => {
    const b = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 100 });
    const ok = text({
      name: 'Title',
      text: 'Title',
      x: 10,
      y: 10,
      color: '#1d1d1f',
      parentId: b.id,
      frameId: b.id,
    });
    const bad = text({
      name: 'Hint',
      text: 'Hint',
      x: 10,
      y: 40,
      color: '#aaaaaa',
      parentId: b.id,
      frameId: b.id,
    });
    const issues = lint([b, ok, bad], 'contrast');
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      name: 'Hint',
      severity: 'error',
      attr: 'fill',
      relatedId: b.id,
    });
    expect(issues[0]!.message).toMatch(/^contrast 2\.32:1 < 4\.5:1 \(#aaaaaa on #ffffff, 14px\)/);
  });

  it('uses the AA large-text threshold (warning between 3 and 4.5)', () => {
    const b = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 100 });
    // #888 on white = 3.54:1
    const small = text({
      name: 'Small',
      x: 0,
      y: 0,
      color: '#888888',
      size: 14,
      parentId: b.id,
      frameId: b.id,
    });
    const large = text({
      name: 'Large',
      x: 0,
      y: 30,
      color: '#888888',
      size: 24,
      parentId: b.id,
      frameId: b.id,
    });
    const bold = text({
      name: 'Bold',
      x: 0,
      y: 60,
      color: '#888888',
      size: 19,
      weight: 700,
      parentId: b.id,
      frameId: b.id,
    });
    const issues = lint([b, small, large, bold], 'contrast');
    expect(issues.map((i) => [i.name, i.severity])).toEqual([['Small', 'warning']]);
  });

  it('finds the background under the text: a sibling rect, blended translucency, the page', () => {
    const b = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 100 });
    const btn = rect({
      name: 'Button bg',
      x: 0,
      y: 0,
      width: 120,
      height: 40,
      parentId: b.id,
      frameId: b.id,
      fills: [{ fillColor: '#111111', fillOpacity: 1 }],
    });
    const label = text({
      name: 'Label',
      x: 10,
      y: 10,
      color: '#222222',
      parentId: b.id,
      frameId: b.id,
    });
    let issues = lint([b, btn, label], 'contrast');
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ name: 'Label', relatedId: btn.id });
    expect(issues[0]!.message).toContain('on #111111');

    // 50% black over white = #808080 → white text 3.95:1 (normal size → warning)
    const veil = rect({
      name: 'Veil',
      x: 0,
      y: 0,
      width: 300,
      height: 100,
      parentId: b.id,
      frameId: b.id,
      fills: [{ fillColor: '#000000', fillOpacity: 0.5 }],
    });
    const white = text({
      name: 'White',
      x: 10,
      y: 10,
      color: '#ffffff',
      parentId: b.id,
      frameId: b.id,
    });
    issues = lint([b, veil, white], 'contrast');
    expect(issues[0]).toMatchObject({ name: 'White', severity: 'warning' });
    expect(issues[0]!.message).toContain('on #000000 @ 50% (≈ #808080)');

    // a text on the bare canvas uses the page background
    const onCanvas = text({ name: 'Canvas', x: 0, y: 0, color: '#eeeeee' });
    issues = lint([onCanvas], 'contrast', (f) => {
      (f.data.pagesIndex[f.pageId] as unknown as Rec)['options'] = { background: '#ffffff' };
    });
    expect(issues[0]).toMatchObject({ name: 'Canvas', severity: 'error' });
  });

  it('names the translucent text colour with its alpha and the composited colour', () => {
    const b = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 100 });
    const faded = text({
      name: 'Faded',
      x: 10,
      y: 10,
      color: '#000000',
      parentId: b.id,
      frameId: b.id,
    });
    (faded as unknown as Rec)['opacity'] = 0.3;
    const thin = text({
      name: 'Thin',
      x: 10,
      y: 40,
      parentId: b.id,
      frameId: b.id,
      leaf: { fills: [{ fillColor: '#000000', fillOpacity: 0.3 }] },
    });
    const issues = lint([b, faded, thin], 'contrast');
    expect(issues.map((i) => i.message)).toEqual([
      'contrast 2.11:1 < 4.5:1 (#000000 @ 30% (≈ #b3b3b3) on #ffffff, 14px)',
      'contrast 2.11:1 < 4.5:1 (#000000 @ 30% (≈ #b3b3b3) on #ffffff, 14px)',
    ]);
  });

  it('skips gradients and images under the text with an info', () => {
    const hero = rect({
      name: 'Hero',
      x: 0,
      y: 0,
      width: 300,
      height: 100,
      fills: [{ fillColorGradient: { type: 'linear', stops: [] }, fillOpacity: 1 }],
    });
    const t = text({ name: 'Headline', x: 10, y: 10, color: '#ffffff' });
    const issues = lint([hero, t], 'contrast');
    expect(issues).toEqual([
      expect.objectContaining({
        name: 'Headline',
        severity: 'info',
        message: 'not checked: text over a gradient ("Hero")',
      }),
    ]);
  });

  it('reads fills top first: fills[0] is the one Penpot paints on top', () => {
    const grad = { fillColorGradient: { type: 'linear', stops: [] }, fillOpacity: 1 };
    const card = (fills: unknown[]) =>
      rect({ name: 'Card', x: 0, y: 0, width: 300, height: 100, fills: fills as never });
    const t = text({ name: 'Label', x: 10, y: 10, color: '#eeeeee' });
    // an opaque colour on top hides the gradient under it
    expect(lint([card([{ fillColor: '#ffffff', fillOpacity: 1 }, grad]), t], 'contrast')).toEqual([
      expect.objectContaining({ name: 'Label', severity: 'error' }),
    ]);
    // a gradient on top of the colour is what shows
    expect(lint([card([grad, { fillColor: '#ffffff', fillOpacity: 1 }]), t], 'contrast')).toEqual([
      expect.objectContaining({ name: 'Label', severity: 'info' }),
    ]);
  });

  it('ignores hidden texts and whitespace-only runs', () => {
    const t = text({ name: 'Ghost', text: '   ', color: '#ffffff' });
    const h = text({ name: 'Hidden', color: '#ffffff', leaf: {} });
    (h as unknown as Rec)['hidden'] = true;
    expect(lint([t, h], 'contrast')).toEqual([]);
  });
});

describe('text-overflow', () => {
  it('flags a fixed text whose position data exceeds its box', () => {
    const t = text({ name: 'Body', x: 0, y: 0, width: 100, height: 20, growType: 'fixed' });
    (t as unknown as Rec)['positionData'] = [
      { x: 0, y: 20, width: 90, height: 20, text: 'line one' },
      { x: 0, y: 40, width: 80, height: 20, text: 'line two' },
      { x: 0, y: 60, width: 3, height: 20, text: ' ' },
    ];
    const issues = lint([t], 'text-overflow');
    expect(issues).toEqual([
      expect.objectContaining({
        name: 'Body',
        severity: 'warning',
        message: 'text overflows its box: 40px of text in a 20px tall box',
        fix: 'growType: auto-height (or height ≥ 40)',
      }),
    ]);
  });

  it('tolerates sub-line differences and ignores auto texts and trailing empty paragraphs', () => {
    const ok = text({ name: 'Fits', x: 0, y: 0, width: 100, height: 14, growType: 'fixed' });
    (ok as unknown as Rec)['positionData'] = [
      { x: 0, y: 17, width: 60, height: 16, text: 'Label' },
    ];
    const empty = text({
      name: 'Trailing',
      x: 0,
      y: 50,
      width: 100,
      height: 20,
      growType: 'fixed',
    });
    (empty as unknown as Rec)['positionData'] = [
      { x: 0, y: 70, width: 30, height: 20, text: 'Title' },
      { x: 0, y: 90, width: 3, height: 20, text: ' ' },
    ];
    const auto = text({
      name: 'Auto',
      x: 0,
      y: 100,
      width: 10,
      height: 10,
      growType: 'auto-width',
    });
    (auto as unknown as Rec)['positionData'] = [
      { x: 0, y: 130, width: 60, height: 30, text: 'Big' },
    ];
    expect(lint([ok, empty, auto], 'text-overflow')).toEqual([]);
  });

  it('flags texts cut or hidden by a clipping board, not by one that shows its content', () => {
    const clip = frame({ name: 'Card', x: 0, y: 0, width: 100, height: 50 });
    const cut = text({
      name: 'Cut',
      x: 60,
      y: 10,
      width: 80,
      height: 20,
      parentId: clip.id,
      frameId: clip.id,
    });
    const out = text({
      name: 'Gone',
      x: 300,
      y: 10,
      width: 80,
      height: 20,
      parentId: clip.id,
      frameId: clip.id,
    });
    const open = frame({ name: 'Open', x: 0, y: 100, width: 100, height: 50, showContent: true });
    const fine = text({
      name: 'Spills',
      x: 60,
      y: 110,
      width: 80,
      height: 20,
      parentId: open.id,
      frameId: open.id,
    });
    const issues = lint([clip, cut, out, open, fine], 'text-overflow');
    expect(issues.map((i) => [i.name, i.severity, i.message, i.relatedId])).toEqual([
      ['Cut', 'error', 'text cut by board "Card" (clips content)', clip.id],
      ['Gone', 'error', 'text outside board "Card" that clips it: invisible', clip.id],
    ]);
  });

  it('measures texts without position data in lintDesignAsync', async () => {
    const t = text({ name: 'Unmeasured', x: 0, y: 0, width: 100, height: 20, growType: 'fixed' });
    delete (t as unknown as Rec)['positionData'];
    const file = page([t]);
    expect(lintDesign(file, { pageId: file.pageId, checks: ['text-overflow'] }).issues).toEqual([]);
    const calls: unknown[] = [];
    const res = await lintDesignAsync(file, {
      pageId: file.pageId,
      checks: ['text-overflow'],
      measure: async (inputs) => {
        calls.push(...inputs);
        return inputs.map(() => ({
          width: 100,
          height: 20,
          contentWidth: 98,
          contentHeight: 60,
          positionData: [],
          warnings: [],
        }));
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ growType: 'fixed', width: 100, height: 20 });
    expect(res.measured).toBe(1);
    expect(res.issues).toEqual([
      expect.objectContaining({
        name: 'Unmeasured',
        message: 'text overflows its box: 60px of text in a 20px tall box',
      }),
    ]);
  });
});

describe('unintended-overlap', () => {
  it('flags a shape fully hidden under an opaque sibling', () => {
    const b = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 200 });
    const chip = rect({
      name: 'Price chip',
      x: 10,
      y: 10,
      width: 40,
      height: 20,
      parentId: b.id,
      frameId: b.id,
    });
    const cover = rect({
      name: 'Photo',
      x: 0,
      y: 0,
      width: 300,
      height: 100,
      parentId: b.id,
      frameId: b.id,
    });
    const issues = lint([b, chip, cover], 'unintended-overlap');
    expect(issues).toEqual([
      expect.objectContaining({
        name: 'Price chip',
        severity: 'warning',
        relatedId: cover.id,
        message: 'hidden under "Photo" (fully covered by an opaque layer above)',
      }),
    ]);
  });

  it('allows backgrounds below, translucent overlays above and layout boards', () => {
    const b = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 200 });
    const bg = rect({
      name: 'Background',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      parentId: b.id,
      frameId: b.id,
    });
    const label = text({ name: 'Label', x: 10, y: 10, parentId: b.id, frameId: b.id });
    const veil = rect({
      name: 'Veil',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      parentId: b.id,
      frameId: b.id,
      fills: [{ fillColor: '#000000', fillOpacity: 0.3 }],
    });
    const flex = frame({ name: 'Row', x: 0, y: 300, width: 300, height: 50, layout: 'flex' });
    const a = text({
      name: 'A',
      x: 0,
      y: 300,
      width: 100,
      height: 20,
      parentId: flex.id,
      frameId: flex.id,
    });
    const c = text({
      name: 'B',
      x: 50,
      y: 300,
      width: 100,
      height: 20,
      parentId: flex.id,
      frameId: flex.id,
    });
    expect(lint([b, bg, label, veil, flex, a, c], 'unintended-overlap')).toEqual([]);
  });

  it('flags partial overlaps: texts as warnings, other leaves as info, top-level boards as warnings', () => {
    const b = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 200 });
    const t1 = text({
      name: 'Title',
      x: 10,
      y: 10,
      width: 100,
      height: 20,
      parentId: b.id,
      frameId: b.id,
    });
    const t2 = text({
      name: 'Price',
      x: 60,
      y: 15,
      width: 100,
      height: 20,
      parentId: b.id,
      frameId: b.id,
    });
    const c1 = rect({
      name: 'Dot A',
      x: 200,
      y: 100,
      width: 40,
      height: 40,
      parentId: b.id,
      frameId: b.id,
      type: 'circle',
    });
    const c2 = rect({
      name: 'Dot B',
      x: 220,
      y: 110,
      width: 40,
      height: 40,
      parentId: b.id,
      frameId: b.id,
      type: 'circle',
    });
    const touching = rect({ name: 'Edge', x: 299, y: 0, width: 50, height: 50 });
    const other = frame({ name: 'Other screen', x: 250, y: 150, width: 300, height: 200 });
    const issues = lint([b, t1, t2, c1, c2, touching, other], 'unintended-overlap');
    expect(issues.map((i) => [i.name, i.severity, i.message])).toEqual([
      ['Price', 'warning', 'overlaps "Title" by 50×15px'],
      ['Other screen', 'warning', 'overlaps "Card" by 50×50px'],
      ['Dot B', 'info', 'overlaps "Dot A" by 20×30px'],
    ]);
  });

  it('does not look inside groups', () => {
    const g = group({ name: 'Icon', x: 0, y: 0, width: 24, height: 24 });
    const p1 = rect({ name: 'Stem', x: 0, y: 0, width: 24, height: 10, parentId: g.id });
    const p2 = rect({ name: 'Head', x: 5, y: 5, width: 10, height: 19, parentId: g.id });
    expect(lint([g, p1, p2], 'unintended-overlap')).toEqual([]);
  });
  it('does not look inside artwork boards (only vector shapes), but checks the board itself', () => {
    // GPT round 2: an SVG-imported wave board gave ~50 `overlaps "path"` infos.
    const card = frame({ name: 'Card', x: 0, y: 0, width: 400, height: 300 });
    const wave = frame({ name: 'Wave', x: 0, y: 0, width: 300, height: 200, parentId: card.id });
    const band = (n: number) =>
      vector({ name: 'path', x: 0, y: n * 20, width: 300, height: 120, parentId: wave.id });
    const label = text({
      name: 'Label',
      text: 'High tide',
      x: 250,
      y: 150,
      width: 100,
      height: 40,
    });
    (label as unknown as Rec)['parentId'] = card.id;
    const issues = lint([card, wave, band(0), band(1), band(2), label], 'unintended-overlap');
    expect(issues).toEqual([]);
    // As a group (the same artwork), the label over it is still reported.
    const g = group({ name: 'Wave', x: 0, y: 0, width: 300, height: 200, parentId: card.id });
    const inG = vector({ name: 'path', width: 300, height: 200, parentId: g.id });
    expect(
      lint([card, g, inG, label], 'unintended-overlap').map((i) => [i.name, i.message]),
    ).toEqual([['Label', 'overlaps "Wave" by 50×40px']]);
    // A board that also holds a text is not artwork: its overlaps count.
    const mixed = frame({ name: 'Mixed', x: 500, y: 0, width: 300, height: 200 });
    const t = text({ name: 'Caption', x: 500, y: 0, width: 100, height: 40 });
    (t as unknown as Rec)['parentId'] = mixed.id;
    const p = vector({ name: 'Shape', x: 520, y: 10, width: 100, height: 100, parentId: mixed.id });
    expect(lint([mixed, t, p], 'unintended-overlap').map((i) => i.name)).toEqual(['Shape']);
  });
});

describe('untokenized-value', () => {
  function tokenized(shapes: Shape[]) {
    const file = page(shapes);
    withTokens(
      file,
      {
        core: {
          'color.brand': ['color', '#3366ff'],
          'color.ink': ['color', '{color.brand}'],
          'color.text': ['color', '#1d1d1f'],
          'radius.m': ['border-radius', '8'],
          'space.m': ['spacing', '16'],
          'rule.hairline': ['stroke-width', '1'],
          'type.body': [
            'typography',
            { fontFamily: 'sourcesanspro', fontSize: '14', fontWeight: '400' },
          ],
        },
      },
      { activeSets: ['core'] },
    );
    return lintDesign(file, { pageId: file.pageId, checks: ['untokenized-value'] }).issues;
  }

  it('folds the stroke widths of an artwork into its line; a UI border keeps its own', () => {
    const wave = group({ name: 'Wave', x: 0, y: 0, width: 300, height: 200 });
    const stroke = (w: number) => [
      { strokeColor: '#3366ff', strokeOpacity: 1, strokeStyle: 'solid', strokeWidth: w },
    ];
    const paths = [1, 1, 1.1].map((w, i) =>
      vector({ name: 'Contour', y: i * 10, parentId: wave.id, fills: [], strokes: stroke(w) }),
    );
    const card = rect({ name: 'Card', x: 400, fills: [], strokes: stroke(1) });
    const issues = tokenized([wave, ...paths, card]);
    expect(issues.map((i) => [i.name, i.severity, i.message])).toEqual([
      [
        'Wave',
        'warning',
        '1 colour and 2 stroke widths in artwork "Wave" not tokenized (3 layers): #3366ff ×3; stroke widths 1px ×2, 1.1px; #3366ff = {color.ink}, 1px = {rule.hairline}: tokens op link-matching links them',
      ],
      expect.arrayContaining(['Card']),
      expect.arrayContaining(['Card']),
    ]);
    expect(issues.filter((i) => i.name === 'Card').map((i) => i.message)).toContain(
      'stroke width 1px not tokenized: use {rule.hairline}; tokens op link-matching links it',
    );
  });

  it('does nothing when the file has no tokens', () => {
    expect(lint([rect({ name: 'Box' })], 'untokenized-value')).toEqual([]);
  });

  it('mixed paddings are matched side by side, each with its fix', () => {
    const card = frame({
      name: 'Card',
      fills: [],
      layout: 'flex',
      layoutFlexDir: 'column',
      layoutGap: { rowGap: 0, columnGap: 0 },
      layoutPadding: { p1: 16, p2: 40, p3: 16, p4: 40 },
    });
    const issues = tokenized([card]);
    expect(issues.map((i) => [i.severity, i.message, i.link])).toEqual([
      [
        'warning',
        'padding 16px on top + bottom not tokenized: use {space.m}; tokens op link-matching links it',
        ['spacing'],
      ],
      ['info', 'padding 40px on right + left not tokenized (no token has this value)', undefined],
    ]);
  });

  it('suggests the token whose resolved value matches exactly', () => {
    const r = rect({
      name: 'Box',
      fills: [{ fillColor: '#3366FF', fillOpacity: 1 }],
      r1: 8,
      r2: 8,
      r3: 8,
      r4: 8,
    });
    const other = rect({ name: 'Odd', fills: [{ fillColor: '#123456', fillOpacity: 1 }] });
    const issues = tokenized([r, other]);
    expect(issues.map((i) => [i.name, i.severity, i.attr, i.message, i.fix])).toEqual([
      [
        'Box',
        'warning',
        'fill',
        // color.ink = {color.brand}: the alias is the one to use.
        'fill #3366ff not tokenized: use {color.ink} (or color.brand); tokens op link-matching links it',
        'color.ink',
      ],
      [
        'Box',
        'warning',
        'radius',
        'radius 8px not tokenized: use {radius.m}; tokens op link-matching links it',
        'radius.m',
      ],
      ['Odd', 'info', 'fill', 'fill #123456 not tokenized (no token has this value)', undefined],
    ]);
  });

  it('accepts applied tokens and library colours, flags layout spacing and text', () => {
    const bound = rect({
      name: 'Bound',
      fills: [{ fillColor: '#3366ff', fillOpacity: 1 }],
      appliedTokens: { fill: 'color.brand' },
    });
    const lib = rect({
      name: 'Lib',
      fills: [{ fillColor: '#3366ff', fillOpacity: 1, fillColorRefId: uuid() }],
    });
    const row = frame({
      name: 'Row',
      fills: [],
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 4, columnGap: 16 },
      layoutPadding: { p1: 16, p2: 16, p3: 16, p4: 16 },
      appliedTokens: { p1: 'space.m', p2: 'space.m', p3: 'space.m', p4: 'space.m' },
    });
    const label = text({ name: 'Label', color: '#1d1d1f', parentId: row.id, frameId: row.id });
    const issues = tokenized([bound, lib, row, label]);
    expect(issues.map((i) => [i.name, i.attr, i.fix])).toEqual([
      ['Row', 'layoutGap', 'space.m'],
      ['Label', 'typography', 'type.body'],
      ['Label', 'fill', 'color.text'],
    ]);
  });

  it('prefers tokens that match under every theme; a dark-only match has no fix', () => {
    // The independent run: Dark active, a title coloured #2a211c (Light's
    // ink) was told to use color.surface — white in Light.
    const title = text({ name: 'Card title', color: '#2a211c' });
    const card = rect({ name: 'Card', fills: [{ fillColor: '#ff5500', fillOpacity: 1 }] });
    const file = page([title, card]);
    withTokens(
      file,
      {
        core: { 'color.accent': ['color', '#ff5500'] },
        'mode/light': {
          'color.surface': ['color', '#ffffff'],
          'color.ink': ['color', '#2a211c'],
        },
        'mode/dark': {
          'color.surface': ['color', '#2a211c'],
          'color.ink': ['color', '#f3e9de'],
        },
      },
      {
        themes: { 'Mode/Light': ['core', 'mode/light'], 'Mode/Dark': ['core', 'mode/dark'] },
        activeThemes: ['Mode/Dark'],
      },
    );
    const issues = lintDesign(file, { pageId: file.pageId, checks: ['untokenized-value'] }).issues;
    const t = issues.find((i) => i.name === 'Card title')!;
    expect(t.severity).toBe('warning');
    expect(t.fix).toBeUndefined();
    expect(t.message).toBe(
      'text colour #2a211c not tokenized: {color.surface} (Mode/Light: #ffffff) matches in Mode/Dark only; same value as {color.ink} in Mode/Light (theme-specific: no fix)',
    );
    // A token with the same value in every theme is a safe fix.
    const c = issues.find((i) => i.name === 'Card')!;
    expect([c.severity, c.fix]).toEqual(['warning', 'color.accent']);
  });

  it('skips shapes inside component copies', () => {
    const copy = rect({
      name: 'Copy',
      shapeRef: uuid(),
      fills: [{ fillColor: '#3366ff', fillOpacity: 1 }],
    });
    expect(tokenized([copy])).toEqual([]);
  });
  it('collapses the colours of one artwork into one line on the artwork', () => {
    const wave = group({ name: 'Wave', x: 0, y: 0, width: 300, height: 200 });
    const paints = ['#a4dfcd', '#a4dfcd', '#86c6b2', '#3366ff', '#1d1d1f'];
    const paths = paints.map((c, i) =>
      vector({
        name: 'path',
        y: i * 10,
        parentId: wave.id,
        fills: [{ fillColor: c, fillOpacity: 1 }],
      }),
    );
    // One colour in an icon stays a normal line.
    const icon = frame({ name: 'Icon', x: 400, y: 0, width: 24, height: 24, fills: [] });
    const glyph = vector({
      name: 'Glyph',
      parentId: icon.id,
      frameId: icon.id,
      fills: [{ fillColor: '#123456', fillOpacity: 1 }],
    });
    const issues = tokenized([wave, ...paths, icon, glyph]);
    expect(issues.map((i) => [i.name, i.severity, i.message])).toEqual([
      [
        'Wave',
        'warning',
        '4 colours in artwork "Wave" not tokenized (5 layers): #a4dfcd ×2, #86c6b2, #3366ff, #1d1d1f; #3366ff = {color.ink}, #1d1d1f = {color.text}: tokens op link-matching links them',
      ],
      ['Glyph', 'info', 'fill #123456 not tokenized (no token has this value)'],
    ]);
  });

  it('skips the chrome Penpot gives a variant container, not what the user changed', () => {
    // Opus round 4: `stroke #bb97d8 not tokenized` and `radius 20px` on every set.
    const chrome = {
      fills: [],
      strokes: [
        {
          strokeColor: '#bb97d8',
          strokeOpacity: 1,
          strokeWidth: 2,
          strokeAlignment: 'inner',
          strokeStyle: 'solid',
        },
      ],
      r1: 20,
      r2: 20,
      r3: 20,
      r4: 20,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 20 },
      layoutPadding: { p1: 30, p2: 30, p3: 30, p4: 30 },
      isVariantContainer: true,
    } as unknown as Partial<Shape>;
    const set = frame({ name: 'Button', ...chrome });
    const restyled = frame({
      name: 'Chip',
      x: 400,
      ...chrome,
      strokes: [{ strokeColor: '#3366ff', strokeOpacity: 1, strokeWidth: 1 }],
      r1: 8,
      r2: 8,
      r3: 8,
      r4: 8,
      layoutPadding: { p1: 16, p2: 16, p3: 16, p4: 16 },
    } as unknown as Partial<Shape>);
    // The same values on a plain board are design values.
    const plain = frame({ name: 'Card', x: 800, ...chrome, isVariantContainer: false });
    const issues = tokenized([set, restyled, plain]);
    expect(issues.filter((i) => i.name === 'Button')).toEqual([]);
    expect(issues.filter((i) => i.name === 'Chip').map((i) => i.attr)).toEqual([
      'strokeColor',
      'strokeWidth',
      'radius',
      'layoutPadding',
    ]);
    expect(issues.filter((i) => i.name === 'Card').map((i) => i.attr)).toEqual([
      'strokeColor',
      'strokeWidth',
      'radius',
      'layoutGap',
      'layoutPadding',
    ]);
  });

  it('does not report paints that cannot show', () => {
    // Opus round 4: `#000000 ×5 in artwork "Curve"`: SVG grid lines carry the
    // default black fill, which a straight line never paints.
    const curve = frame({ name: 'Curve', x: 0, y: 0, width: 300, height: 200, fills: [] });
    const line = (y: number) =>
      ({
        ...rect({
          name: 'path',
          y,
          height: 0.01,
          parentId: curve.id,
          frameId: curve.id,
          fills: [{ fillColor: '#000000', fillOpacity: 1 }],
          strokes: [{ strokeColor: '#e6ebed', strokeOpacity: 1, strokeWidth: 1 }],
        }),
        type: 'path',
        content: `M20,${y}L300,${y}`,
      }) as unknown as Shape;
    const area = {
      ...rect({
        name: 'area',
        parentId: curve.id,
        frameId: curve.id,
        fills: [{ fillColor: '#3366ff', fillOpacity: 1 }],
        strokes: [{ strokeColor: '#123456', strokeOpacity: 1, strokeWidth: 0 }],
      }),
      type: 'path',
      content: 'M0,0C10,40,20,40,30,0Z',
    } as unknown as Shape;
    const faded = rect({
      name: 'Faded',
      x: 400,
      opacity: 0,
      fills: [{ fillColor: '#abcdef', fillOpacity: 1 }],
    });
    const issues = tokenized([curve, line(10), line(20), area, faded]);
    expect(issues.map((i) => i.message)).toEqual([
      '2 colours and 1 stroke width in artwork "Curve" not tokenized (3 layers): #e6ebed ×2, #3366ff; stroke widths 1px ×2; #3366ff = {color.ink}, 1px = {rule.hairline}: tokens op link-matching links them',
    ]);
    expect(issues[0]!.link).toEqual(['color', 'stroke-width']);
  });

  it('names the token of a translucent paint and why it is not linked', () => {
    const wave = group({ name: 'Wave', x: 0, y: 0, width: 300, height: 200 });
    const paths = [
      { fillColor: '#3366ff', fillOpacity: 1 },
      { fillColor: '#3366ff', fillOpacity: 0.73 },
    ].map((f, i) => vector({ name: 'path', y: i * 10, parentId: wave.id, fills: [f] }));
    const veil = rect({
      name: 'Veil',
      x: 400,
      fills: [{ fillColor: '#1d1d1f', fillOpacity: 0.5 }],
    });
    const issues = tokenized([wave, ...paths, veil]);
    expect(issues.map((i) => [i.name, i.severity, i.message, i.link])).toEqual([
      [
        'Wave',
        'warning',
        '2 colours in artwork "Wave" not tokenized (2 layers): #3366ff, #3366ff @ 73%; #3366ff = {color.ink}: tokens op link-matching links them; translucent #3366ff @ 73% ~ {color.ink}: a colour token sets the paint\'s opacity too (100%), so link-matching leaves it; a token with that alpha would link',
        ['color'],
      ],
      [
        'Veil',
        'info',
        "fill #1d1d1f @ 50% not tokenized: {color.text} has its colour at 100%; a colour token sets the paint's opacity too (100%), so link-matching leaves it; a token with that alpha would link",
        undefined,
      ],
    ]);
  });

  it('names the theme aliases that also hold the value next to a theme-safe fix', () => {
    const line = rect({ name: 'Line', fills: [{ fillColor: '#0b6f6a', fillOpacity: 1 }] });
    const file = page([line]);
    withTokens(
      file,
      {
        core: { 'color.sea.600': ['color', '#0b6f6a'], 'color.sea.400': ['color', '#3aa39b'] },
        'theme/light': { 'color.accent': ['color', '{color.sea.600}'] },
        'theme/dark': { 'color.accent': ['color', '{color.sea.400}'] },
      },
      {
        themes: { 'Mode/Light': ['core', 'theme/light'], 'Mode/Dark': ['core', 'theme/dark'] },
        activeThemes: ['Mode/Light'],
      },
    );
    const [issue] = lintDesign(file, { pageId: file.pageId, checks: ['untokenized-value'] }).issues;
    expect([issue!.fix, issue!.message]).toEqual([
      'color.sea.600',
      'fill #0b6f6a not tokenized: use {color.sea.600}; tokens op link-matching links it; also equals theme alias {color.accent} (to follow theme switches: tokens op apply it)',
    ]);
  });
});

describe('outside-parent', () => {
  const run = (shapes: Shape[]) =>
    lint(shapes, 'outside-parent').map((i) => [i.name, i.severity, i.message]);

  it('flags a flow child that sticks out of its layout board', () => {
    const row = frame({
      name: 'Row',
      x: 0,
      y: 0,
      width: 100,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'row',
    });
    const ok = rect({
      name: 'Fits',
      x: 0,
      y: 0,
      width: 50,
      height: 40,
      parentId: row.id,
      frameId: row.id,
    });
    const wide = rect({
      name: 'Wide',
      x: 50,
      y: 0,
      width: 80,
      height: 41,
      parentId: row.id,
      frameId: row.id,
    });
    expect(run([row, ok, wide])).toEqual([
      ['Wide', 'warning', 'sticks out of layout board "Row" (30px right): the overflow is clipped'],
    ]);
  });

  it('flags absolute children cut by, or outside, the board that clips them', () => {
    const b = frame({ name: 'Card', x: 0, y: 0, width: 100, height: 100 });
    const inside = rect({
      name: 'In',
      x: 10,
      y: 10,
      width: 20,
      height: 20,
      parentId: b.id,
      frameId: b.id,
    });
    const cut = rect({
      name: 'Cut',
      x: 90,
      y: 10,
      width: 20,
      height: 20,
      parentId: b.id,
      frameId: b.id,
    });
    const gone = rect({
      name: 'Gone',
      x: 150,
      y: 10,
      width: 20,
      height: 20,
      parentId: b.id,
      frameId: b.id,
    });
    const free = frame({ name: 'Free', x: 300, y: 0, width: 100, height: 100, showContent: true });
    const out = rect({
      name: 'Out',
      x: 380,
      y: 0,
      width: 40,
      height: 20,
      parentId: free.id,
      frameId: free.id,
    });
    expect(run([b, inside, cut, gone, free, out])).toEqual([
      ['Gone', 'error', 'outside board "Card" that clips it: invisible'],
      ['Cut', 'warning', 'clipped by board "Card" (10px right cut off)'],
    ]);
  });

  it('an artwork board (an imported svg) crops its drawing on purpose: info', () => {
    const svg = frame({ name: 'Wave illustration', x: 0, y: 0, width: 100, height: 50 });
    const sky = vector({
      name: 'sky',
      x: 0,
      y: -20,
      width: 100,
      height: 40,
      parentId: svg.id,
      frameId: svg.id,
    });
    expect(run([svg, sky])).toEqual([
      [
        'sky',
        'info',
        'cropped by artwork board "Wave illustration" (20px above cut off, like an svg viewport)',
      ],
    ]);
  });

  it('counts a text by its line boxes and without hanging trailing spaces', () => {
    // Opus round 2: "Summary" (340 = its board) was 2.45px out because of
    // the space after "is"; a 40px value at line-height 1.1 was 3.8px out
    // above and below because of the font's content area.
    const col = frame({
      name: 'Hero copy',
      x: 0,
      y: 0,
      width: 340,
      height: 110,
      layout: 'flex',
      layoutFlexDir: 'column',
    });
    const summary = text({ name: 'Summary', x: 0, y: 0, width: 340, height: 44 });
    const seg = (o: Rec) => ({ fontSize: '15', lineHeight: '1.47', height: 19.53, x: 0, ...o });
    (summary as unknown as Rec)['parentId'] = col.id;
    (summary as unknown as Rec)['positionData'] = [
      seg({ y: 20.74, width: 342.45, text: 'High water at 14:22. Your best paddling window is ' }),
      seg({ y: 42.74, width: 61, text: 'builds in.' }),
    ];
    const value = text({ name: 'Value', x: 0, y: 44, width: 120, height: 44 });
    (value as unknown as Rec)['parentId'] = col.id;
    (value as unknown as Rec)['positionData'] = [
      {
        x: 0,
        y: 44 + 22 + 26,
        width: 110,
        height: 52,
        fontSize: '40',
        lineHeight: '1.1',
        text: '1.8',
      },
    ];
    // A word that is wider than the board is still out.
    const long = text({ name: 'Long', x: 0, y: 88, width: 340, height: 22 });
    (long as unknown as Rec)['parentId'] = col.id;
    (long as unknown as Rec)['positionData'] = [
      seg({ y: 108.74, width: 380, text: 'Supercalifragilisticexpialidocious-and-more ' }),
    ];
    expect(run([col, summary, value, long])).toEqual([
      [
        'Long',
        'warning',
        'sticks out of layout board "Hero copy" (31px right): the overflow is clipped',
      ],
    ]);
  });

  it('flags fill children Penpot can only give their min size in a hugging parent', () => {
    const row = frame({
      name: 'Toolbar',
      x: 0,
      y: 0,
      width: 200,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutItemHSizing: 'auto',
      layoutItemVSizing: 'auto',
    });
    const kid = (name: string, o: Rec) =>
      rect({ name, width: 80, height: 40, parentId: row.id, frameId: row.id, ...o });
    const grow = kid('Grow', { layoutItemHSizing: 'fill' });
    const tall = kid('Tall', { layoutItemVSizing: 'fill', layoutItemMinH: 40 });
    const fixed = kid('Fixed', {});
    // Across: one fill child next to a fixed one stretches to it, fine.
    expect(run([row, grow, tall, fixed])).toEqual([
      [
        'Grow',
        'warning',
        'fills width in "Toolbar" that hugs width: Penpot collapses it (no min width)',
      ],
    ]);
    // Across with every child filling: sized by the mins.
    const all = [grow, tall, fixed].map((k) => ({ ...k, layoutItemVSizing: 'fill' }) as Shape);
    expect(run([row, ...all]).filter((i) => /height/.test(String(i[2])))).toEqual(
      ['Grow', 'Tall', 'Fixed'].map((n) => [
        n,
        'info',
        'fills height in "Toolbar" that hugs height: Penpot sizes it by min heights (40px), not its content',
      ]),
    );
  });

  it('an absolute item of a layout board is checked against the clip, not the flow', () => {
    const row = frame({ name: 'Row', x: 0, y: 0, width: 100, height: 40, layout: 'flex' });
    const badge = rect({
      name: 'Badge',
      x: 90,
      y: -10,
      width: 20,
      height: 20,
      layoutItemAbsolute: true,
      parentId: row.id,
      frameId: row.id,
    });
    expect(run([row, badge])).toEqual([
      ['Badge', 'warning', 'clipped by board "Row" (10px right, 10px above cut off)'],
    ]);
  });
});

describe('ordering', () => {
  it('sorts by severity then page order and carries layer paths', () => {
    const b = frame({ name: 'Board', x: 0, y: 0, width: 100, height: 50 });
    const t = text({
      name: 'Text',
      x: 60,
      y: 10,
      width: 80,
      height: 20,
      color: '#ffffff',
      parentId: b.id,
      frameId: b.id,
    });
    const file = page([b, t]);
    const { issues } = lintDesign(file, { pageId: file.pageId });
    expect(issues.map((i) => i.severity)).toEqual(
      issues
        .map((i) => i.severity)
        .sort(
          (x, y) =>
            ['error', 'warning', 'info'].indexOf(x) - ['error', 'warning', 'info'].indexOf(y),
        ),
    );
    expect(issues.find((i) => i.shapeId === (t.id as Uuid))!.path).toBe('Board / Text');
  });
});

describe('stale-token-value', () => {
  function staleFile(shapes: Shape[]) {
    const file = page(shapes);
    withTokens(
      file,
      {
        core: {
          'color.primary': ['color', '#0b6e8a'],
          'radius.m': ['border-radius', '8'],
          'type.size': ['font-size', '16'],
          'rule.hairline': ['stroke-width', '1'],
        },
      },
      { activeSets: ['core'] },
    );
    return lintDesign(file, { pageId: file.pageId, checks: ['stale-token-value'] }).issues;
  }

  it('strokes: compared by effective side widths, and the message names width and sides', () => {
    const stroke = (o: Rec) => [
      {
        strokeColor: '#d5e3dd',
        strokeOpacity: 1,
        strokeStyle: 'solid',
        strokeAlignment: 'inner',
        ...o,
      },
    ];
    const all = {
      strokeWidthTop: 'rule.hairline',
      strokeWidthRight: 'rule.hairline',
      strokeWidthBottom: 'rule.hairline',
      strokeWidthLeft: 'rule.hairline',
    };
    // a uniform 1px border stored without per-side keys is what the token writes
    const uniform = rect({ name: 'Card', strokes: stroke({ strokeWidth: 1 }), appliedTokens: all });
    const bottomOnly = rect({
      name: 'Rule',
      strokes: stroke({
        strokeWidth: 0,
        strokeWidthTop: 0,
        strokeWidthRight: 0,
        strokeWidthBottom: 1,
        strokeWidthLeft: 0,
      }),
      appliedTokens: all,
    });
    const thick = rect({ name: 'Thick', strokes: stroke({ strokeWidth: 2 }), appliedTokens: all });
    const issues = staleFile([uniform, bottomOnly, thick]);
    expect(issues.map((i) => [i.name, i.message])).toEqual([
      [
        'Rule',
        'out of step with token {rule.hairline} (1 in the active themes): stroke width 1px on bottom → 1px on all sides',
      ],
      [
        'Thick',
        'out of step with token {rule.hairline} (1 in the active themes): stroke width 2px on all sides → 1px on all sides',
      ],
    ]);
  });

  it('flags a layer whose value is not its token value, with the re-apply fix', () => {
    const ok = rect({
      name: 'Ok',
      fills: [{ fillColor: '#0B6E8A', fillOpacity: 1 }],
      r1: 8,
      r2: 8,
      r3: 8,
      r4: 8,
      appliedTokens: {
        fill: 'color.primary',
        r1: 'radius.m',
        r2: 'radius.m',
        r3: 'radius.m',
        r4: 'radius.m',
      },
    });
    const stale = rect({
      name: 'Switch',
      fills: [{ fillColor: '#7a3fb8', fillOpacity: 1 }],
      appliedTokens: { fill: 'color.primary' },
    });
    const label = text({ name: 'See all', color: '#7a3fb8', size: 16 });
    (label as unknown as Rec)['appliedTokens'] = { fill: 'color.primary', fontSize: 'type.size' };
    const issues = staleFile([ok, stale, label]);
    expect(issues.map((i) => [i.name, i.severity, i.message, i.fix])).toEqual([
      [
        'Switch',
        'warning',
        'out of step with token {color.primary} (#0b6e8a in the active themes): fills #7a3fb8 → #0b6e8a',
        're-apply token color.primary',
      ],
      [
        'See all',
        'warning',
        'out of step with token {color.primary} (#0b6e8a in the active themes): text fills #7a3fb8 → #0b6e8a',
        're-apply token color.primary',
      ],
    ]);
  });

  it('is quiet without tokens or for tokens that do not resolve', () => {
    const r = rect({
      name: 'Box',
      fills: [{ fillColor: '#123456', fillOpacity: 1 }],
      appliedTokens: { fill: 'color.missing' },
    });
    expect(staleFile([r])).toEqual([]);
    expect(lint([r], 'stale-token-value')).toEqual([]);
  });
});

describe('broken geometry', () => {
  it('collapsed-layer: a board under 1px with visible layers is an error (old name accepted)', () => {
    const card = frame({ name: 'Card', x: 0, y: 0, width: 300, height: 0.01 });
    const t = text({
      name: 'Title',
      x: 0,
      y: 0,
      width: 100,
      height: 20,
      parentId: card.id,
      frameId: card.id,
    });
    const empty = frame({ name: 'Spacer', x: 400, y: 0, width: 300, height: 0.01, fills: [] });
    const hairline = frame({ name: 'Hairline', x: 800, y: 0, width: 300, height: 0.5 });
    const issues = lint([card, t, empty, hairline], 'collapsed-board' as LintCheck);
    expect(issues.map((i) => [i.check, i.severity, i.name, i.message])).toEqual([
      ['collapsed-layer', 'error', 'Card', 'collapsed to 300×0.01 (height) around 1 visible layer'],
    ]);
  });

  it('collapsed-layer: any visible layer at 0.01, with what took its space', () => {
    // verifier B5 F1: a flex:1 rect squeezed by fixed siblings after a resize
    const row = frame({
      name: 'MRow',
      x: 0,
      y: 0,
      width: 392,
      height: 76,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutGap: { rowGap: 0, columnGap: 8 },
      layoutPadding: { p1: 8, p2: 8, p3: 8, p4: 8 },
    });
    const kid = (name: string, x: number, width: number, extra: Record<string, unknown> = {}) =>
      rect({ name, x, y: 8, width, height: 40, parentId: row.id, frameId: row.id, ...extra });
    const m1 = kid('M1', 48, 80, {
      layoutItemHSizing: 'fill',
      layoutItemMinW: 80,
      layoutItemMargin: { m1: 4, m2: 40, m3: 4, m4: 40 },
    });
    const m2 = kid('M2', 176, 0.01, { layoutItemHSizing: 'fill' });
    const m3 = kid('M3', 184, 100);
    const m4 = kid('M4', 302, 90, { layoutItemMargin: { m1: 10, m2: 10, m3: 10, m4: 10 } });
    // nothing to see: an unpainted spacer, a straight line path, a hidden rect
    const spacer = kid('Spacer', 0, 0.01, { layoutItemHSizing: 'fill', fills: [] });
    const line = rect({ name: 'Rule', x: 0, y: 200, width: 100, height: 0, type: 'path' } as never);
    const gone = rect({ name: 'Gone', x: 0, y: 300, width: 0.01, height: 10, hidden: true });
    const issues = lint([row, m1, m2, m3, m4, spacer, line, gone], 'collapsed-layer');
    expect(issues.map((i) => [i.name, i.message, i.fix])).toEqual([
      [
        'M2',
        'collapsed to 0.01×40 (width): its siblings take the whole width of "MRow" (fixed "M3" 100px, "M4" 90px; min widths of the other fill layers "M1" 80px; gaps and margins 132px: 402 of 376px), so Penpot gives this fill layer its min width',
        'give it a min width (layoutItemMinW), or let a fixed sibling "M3" fill too (layoutItemHSizing: "fill", with a min width) so it shrinks with "MRow"',
      ],
    ]);
  });

  it('collapsed-layer: a fill item of a hugging row is left to outside-parent', () => {
    const row = frame({
      name: 'Hug',
      x: 0,
      y: 0,
      width: 100,
      height: 40,
      layout: 'flex',
      layoutFlexDir: 'row',
      layoutItemHSizing: 'auto',
    });
    const r = rect({
      name: 'Fill',
      x: 0,
      y: 0,
      width: 0.01,
      height: 40,
      parentId: row.id,
      frameId: row.id,
      layoutItemHSizing: 'fill',
    });
    expect(lint([row, r], 'collapsed-layer')).toEqual([]);
    expect(lint([row, r], 'outside-parent').map((i) => i.message)).toEqual([
      'fills width in "Hug" that hugs width: Penpot collapses it (no min width)',
    ]);
  });

  it('outside-parent: fill items of an auto grid row nothing else sizes', () => {
    const cells = (ids: string[]) =>
      Object.fromEntries(
        ids.map((id, i) => {
          const cid = uuid();
          return [
            cid,
            {
              id: cid,
              row: 1,
              column: i + 1,
              rowSpan: 1,
              columnSpan: 1,
              position: 'auto',
              shapes: [id],
            },
          ];
        }),
      );
    const a = frame({ name: 'A', x: 0, y: 0, width: 100, height: 0.01, layoutItemVSizing: 'fill' });
    const b = frame({
      name: 'B',
      x: 100,
      y: 0,
      width: 100,
      height: 0.01,
      layoutItemVSizing: 'fill',
    });
    const g = frame({
      name: 'Grid',
      x: 0,
      y: 0,
      width: 200,
      height: 0.01,
      layout: 'grid',
      layoutGridRows: [{ type: 'auto', value: 1 }],
      layoutGridColumns: [
        { type: 'flex', value: 1 },
        { type: 'flex', value: 1 },
      ],
      layoutGridCells: cells([a.id, b.id]),
    });
    for (const s of [a, b]) Object.assign(s, { parentId: g.id, frameId: g.id });
    const issues = lint([g, a, b], 'outside-parent').filter((i) => /auto row/.test(i.message));
    expect(issues.map((i) => [i.severity, i.name, i.message])).toEqual([
      [
        'warning',
        'A',
        'fills height in the auto row 1 of grid "Grid" that nothing else sizes: Penpot collapses it (no min height)',
      ],
    ]);
    // said once: collapsed-layer leaves it to this line
    expect(lint([g, a, b], 'collapsed-layer')).toEqual([]);
  });

  it('outside-parent: a text spilling out of a board that does not clip', () => {
    const b = frame({ name: 'Box', x: 0, y: 0, width: 50, height: 20, showContent: true });
    const t = text({
      name: 'Long',
      x: 0,
      y: 0,
      width: 120,
      height: 20,
      parentId: b.id,
      frameId: b.id,
    });
    const issues = lint([b, t], 'outside-parent');
    expect(issues.map((i) => i.message)).toContain('text spills out of board "Box" (70px right)');
  });

  it('unintended-overlap: texts of neighbouring cards that collide', () => {
    const page0 = frame({ name: 'Page', x: 0, y: 0, width: 600, height: 200, layout: 'flex' });
    const c1 = frame({
      name: 'Card 1',
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      parentId: page0.id,
      frameId: page0.id,
      layout: 'flex',
    });
    const c2 = frame({
      name: 'Card 2',
      x: 150,
      y: 0,
      width: 200,
      height: 100,
      parentId: page0.id,
      frameId: page0.id,
      layout: 'flex',
    });
    const t1 = text({
      name: 'One',
      x: 0,
      y: 0,
      width: 190,
      height: 20,
      parentId: c1.id,
      frameId: c1.id,
    });
    const t2 = text({
      name: 'Two',
      x: 150,
      y: 0,
      width: 190,
      height: 20,
      parentId: c2.id,
      frameId: c2.id,
    });
    const issues = lint([page0, c1, c2, t1, t2], 'unintended-overlap');
    expect(issues.map((i) => [i.name, i.message])).toEqual([
      ['Two', 'text overlaps text "One" by 40×16.8px'],
    ]);
  });
});
