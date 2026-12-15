/**
 * `previewMarkup`: the converter's HTML of what a plan would produce, from
 * the simulated file. For dry runs when Penpot's own renderer is not
 * available; always approximate.
 */
import { convertShape, type ConverterContext } from '@penpot-tools/converter';
import { extractTokens, tokensToCss } from '@penpot-tools/converter/tokens';
import type { Shape } from '@penpot-tools/converter/types';
import { simulate, type ReplicaFile, type Uuid, type WritePlan } from '@penpot-tools/penpot-edit';
import { DEFAULT_IMAGE_URL } from './serialize.ts';
import { pageObjects, rootIdOf } from './shapes.ts';

export interface PreviewOptions {
  pageId: Uuid;
  resolveImageUrl?: (id: string) => string;
  /** The renderer the gradients are stored for (default wasm): drawn as it draws them. */
  renderer?: 'wasm' | 'svg';
}

export interface MarkupPreview {
  /** Body HTML of the resulting subtree(s). */
  html: string;
  /** `:root { --token: value }` for the tokens the HTML references. */
  tokensCss: string;
  approximate: true;
  /** The simulated file (for an editable re-read: `toEditableMarkup(file, rootIds)`). */
  file: ReplicaFile;
}

export async function previewMarkup(
  plan: WritePlan,
  file: ReplicaFile,
  opts: PreviewOptions,
): Promise<MarkupPreview> {
  const post = simulate(file, plan.changes).post;
  const objects = pageObjects(post, opts.pageId) as unknown as Record<string, Shape>;
  const tokens = extractTokens(objects);
  const ctx: ConverterContext = {
    resolveImageUrl: opts.resolveImageUrl ?? DEFAULT_IMAGE_URL,
    tokens,
    format: false,
    ...(opts.renderer ? { renderer: opts.renderer } : {}),
  };
  const rootId = rootIdOf(objects as never);
  const ids = plan.rootIds.length ? plan.rootIds : [rootId];
  let html = '';
  for (const id of ids) {
    const s = objects[id];
    if (s) html += (await convertShape(s, objects, ctx)).html;
  }
  return { html, tokensCss: tokensToCss(tokens), approximate: true, file: post };
}
