import type { Fill } from '@penpot-tools/converter/types';
import type { PickedComputedStyle } from '../types';
import { parseColor } from '../build/css';
import { gradientFillFromBackgroundImage, splitTopLevel, type GradientBox } from './gradients';

/**
 * Extract Penpot fills from `background-color` and `background-image`.
 *
 * Penpot paints `fills` last-to-first (the first fill is on top, see
 * `shapes/fills.cljs`), CSS paints the first `background-image` layer on top
 * and `background-color` under all of them. So the order is the CSS layer
 * order followed by the colour.
 *
 * `warnings` (optional) receives every layer that could not be mapped.
 */
export function fillsFromComputed(
  style: PickedComputedStyle,
  box?: GradientBox,
  warnings?: string[],
): Fill[] {
  const fills: Fill[] = [];

  const layers = splitTopLevel(
    style.backgroundImage && style.backgroundImage !== 'none' ? style.backgroundImage : '',
  );
  const sizes = splitTopLevel(style.backgroundSize ?? '');
  const repeats = splitTopLevel(style.backgroundRepeat ?? '');
  layers.forEach((layer, i) => {
    if (layer === 'none') return;
    if (/^url\(/i.test(layer)) {
      warnings?.push(
        'background-image url() is not converted (upload it with upload_media and use <img data-penpot-media-id>)',
      );
      return;
    }
    if (/^repeating-/i.test(layer)) {
      warnings?.push(`${layer.split('(')[0]} is not supported by Penpot; drawn once, not repeated`);
      const g = gradientFillFromBackgroundImage(layer.replace(/^repeating-/i, ''), box);
      if (g) fills.push(g);
      return;
    }
    const g = gradientFillFromBackgroundImage(layer, box);
    if (!g) {
      warnings?.push(
        `background layer "${layer.slice(0, 40)}" is not supported (only linear/radial gradients)`,
      );
      return;
    }
    const size = sizes[i % Math.max(1, sizes.length)];
    const repeat = repeats[i % Math.max(1, repeats.length)];
    if (
      size &&
      size !== 'auto' &&
      size !== 'auto auto' &&
      size !== '100% 100%' &&
      size !== 'cover'
    ) {
      warnings?.push(
        `background-size "${size}" on a gradient is not supported; the gradient fills the whole shape`,
      );
    } else if (repeat && size && size !== 'auto' && repeat !== 'repeat' && repeat !== 'no-repeat') {
      warnings?.push(`background-repeat "${repeat}" is ignored`);
    }
    fills.push(g);
  });

  const solid = parseColor(style.backgroundColor);
  if (solid && solid.opacity > 0) {
    fills.push({ fillColor: solid.hex, fillOpacity: solid.opacity });
  }

  return fills;
}
