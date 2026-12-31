import { simulate, withLayout, type ReplicaFile } from '@penpot-tools/penpot-edit';
import { planMarkupImport } from '../import.ts';
import { pageObjects, type Rec } from '../shapes.ts';
import { cardFile, sameSizeText } from './helpers.ts';

/** Import `markup` below the card and run Penpot's layout pass, as executeWrite does. */
export async function importLaidOut(markup: string, renderer?: 'svg' | 'wasm') {
  const { file } = cardFile();
  const plan = await planMarkupImport({
    file,
    pageId: file.pageId,
    markup,
    position: { x: 0, y: 800 },
    build: { autoLoadFonts: false },
  });
  const intents = plan.intents ? { intents: plan.intents } : {};
  const planned = simulate(file, plan.changes, intents).post;
  const lay = await withLayout(file, plan.changes, {
    measureText: sameSizeText as never,
    ...(renderer ? { renderer } : {}),
    ...intents,
  });
  const after = simulate(file, lay.changes, intents).post;
  return { file, plan, planned, after, pageId: file.pageId };
}

/** The first layer of the page with this name. */
export const named = (f: ReplicaFile, pageId: string, name: string): Rec =>
  Object.values(pageObjects(f, pageId as never)).find((o) => o['name'] === name)!;
