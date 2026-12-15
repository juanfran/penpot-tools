import type { Fill } from '@penpot-tools/converter/types';
import type { MediaSize, PickedComputedStyle } from '../types';
import { parseColor } from '../build/css';
import { gradientFillFromBackgroundImage, splitTopLevel, type GradientBox } from './gradients';

/**
 * A background layer for a warning: whole up to 100 characters, else its
 * function with the first top-level arguments that fit (never cut inside a
 * nested `rgb(…)`).
 */
export function quoteLayer(layer: string): string {
  if (layer.length <= 100) return layer;
  const m = /^([\w-]+)\(([\s\S]*)\)$/.exec(layer);
  if (!m) return `${layer.slice(0, 60)}…`;
  let args = '';
  for (const a of splitTopLevel(m[2]!)) {
    if (args && args.length + a.length > 60) break;
    args += (args ? ', ' : '') + a;
  }
  return `${m[1]}(${args}, …)`;
}

/**
 * Extract Penpot fills from `background-color` and `background-image`.
 *
 * Penpot paints `fills` last-to-first (the first fill is on top, see
 * `shapes/fills.cljs`), CSS paints the first `background-image` layer on top
 * and `background-color` under all of them. So the order is the CSS layer
 * order followed by the colour.
 *
 * `warnings` (optional) receives every layer that could not be mapped.
 * `url(penpot-media:<id>)` of an image in `media` is an image fill (it
 * covers the box with `background-size: cover`, else it is stretched over it).
 */
export function fillsFromComputed(
  style: PickedComputedStyle,
  box?: GradientBox,
  warnings?: string[],
  media?: Readonly<Record<string, MediaSize>>,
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
      const src = /^url\(\s*["']?([^"')]*)["']?\s*\)/i.exec(layer)?.[1] ?? '';
      const id = /^penpot-media:([0-9a-f-]{36})$/i.exec(src)?.[1];
      const m = id ? media?.[id] : undefined;
      if (!m) {
        warnings?.push(
          `background-image url("${src.startsWith('data:') ? `${src.slice(0, 30)}…` : src}") is not an image of this file: dropped; use url(penpot-media:<id>) (write_markup uploads data:, file and http(s) images itself; upload_media uploads files)`,
        );
        return;
      }
      const size = (sizes[i] ?? sizes[0] ?? 'auto').trim();
      if (size !== 'cover' && !/^100% 100%$/.test(size))
        warnings?.push(
          `background-size "${size}" is not supported: the image is stretched over the box (cover keeps its proportions)`,
        );
      const repeat = (repeats[i] ?? repeats[0] ?? 'repeat').trim();
      if (size !== 'cover' && !/^100% 100%$/.test(size) && !/no-repeat/.test(repeat))
        warnings?.push('background-repeat: Penpot draws the image once');
      fills.push({
        fillOpacity: 1,
        fillImage: {
          id,
          width: m.width,
          height: m.height,
          mtype: m.mtype,
          keepAspectRatio: size === 'cover',
        },
      } as unknown as Fill);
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
        `background layer "${quoteLayer(layer)}" is not supported (only linear/radial gradients): dropped`,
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
