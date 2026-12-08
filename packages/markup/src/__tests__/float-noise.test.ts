/**
 * Penpot stores opacities and line heights as float32 values widened to
 * doubles (`0.20000000298023224`, `1.4285714285714286`). The markup prints
 * them rounded; the patch diffs in CSS space, so the rounded text never
 * writes back over the stored value unless that declaration is edited.
 */
import { describe, expect, it } from 'vitest';
import { simulate } from '@penpot-tools/penpot-edit';
import { planMarkupPatch } from '../patch.ts';
import { toEditableMarkup } from '../serialize.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile, modsOf, sameSizeText } from './helpers.ts';

function noisyCard() {
  const { file, ids } = cardFile();
  const objects = pageObjects(file, file.pageId) as Record<string, Rec>;
  const title = objects[ids.title]!;
  const walk = (n: Rec): void => {
    if ('fontSize' in n) n['lineHeight'] = '1.4285714285714286';
    for (const c of (n['children'] as Rec[] | undefined) ?? []) walk(c);
  };
  walk(title['content'] as Rec);
  objects[ids.a]!['fills'] = [{ fillColor: '#000000', fillOpacity: 0.20000000298023224 }];
  objects[ids.b]!['opacity'] = 0.800000011920929;
  return { file, ids };
}

async function setup() {
  const { file, ids } = noisyCard();
  const markup = await toEditableMarkup(file, [], { pageId: file.pageId });
  const plan = (m: string) =>
    planMarkupPatch({
      file,
      pageId: file.pageId,
      target: 'page',
      markup: m,
      measureText: sameSizeText,
    });
  return { file, ids, markup, plan };
}

describe('float noise in the editable markup', () => {
  it('prints rounded values', async () => {
    const { markup } = await setup();
    expect(markup).not.toMatch(/\d\.\d{5,}/);
    expect(markup).toContain('line-height:1.4286');
    expect(markup).toContain('rgba(0, 0, 0, 0.2)');
    expect(markup).toContain('opacity:0.8');
  });

  it('unchanged markup plans nothing', async () => {
    const { markup, plan } = await setup();
    expect((await plan(markup)).changes).toEqual([]);
  });

  it('editing the text keeps the stored line height', async () => {
    const { file, ids, markup, plan } = await setup();
    const p = await plan(markup.replace('>Hello card<', '>Hello there<'));
    expect(modsOf(p.changes, ids.title)).toContain('content');
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    const content = JSON.stringify(post[ids.title]!['content']);
    expect(content).toContain('Hello there');
    expect(content).toContain('"lineHeight":"1.4285714285714286"');
    expect(content).not.toContain('"lineHeight":"1.4286"');
  });

  it('editing another declaration keeps the stored opacity and fill', async () => {
    const { file, ids, markup, plan } = await setup();
    const line = markup.split('\n').find((l) => l.includes(`data-id="${ids.a}"`))!;
    const p = await plan(markup.replace(line, line.replace('height:40px', 'height:44px')));
    expect(modsOf(p.changes, ids.a)).not.toContain('fills');
    // b only moves (the list grew above it)
    expect(modsOf(p.changes, ids.b)).not.toContain('opacity');
    const post = pageObjects(simulate(file, p.changes).post, file.pageId);
    expect(post[ids.a]!['fills']).toEqual([
      { fillColor: '#000000', fillOpacity: 0.20000000298023224 },
    ]);
    expect(post[ids.b]!['opacity']).toBe(0.800000011920929);
  });
});
