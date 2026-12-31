import type { Page } from '../penpot.types';
import type { ConverterContext } from './types';
import { findRoot, getChildren } from './tree';
import { renderShape } from './shapes/dispatch';

/**
 * Converts a full Penpot `Page` to an HTML string.
 *
 * Renders the root frame's children directly, without wrapping them in the
 * root frame element.
 */
export function renderPage(page: Page, ctx: ConverterContext): string {
  const root = findRoot(page.objects);
  const canvasCtx: ConverterContext = { ...ctx, _isCanvasTopLevel: true };

  return getChildren(root, page.objects)
    .map((child) => renderShape(child, page.objects, canvasCtx))
    .join('');
}
