import { randomUUID } from 'node:crypto';
import type { Shadow } from '@penpot-tools/converter/types';
import { BLEND_MODES } from '@penpot-tools/penpot-model';
import type { PickedComputedStyle } from '../types';
import { parseSingleBoxShadow } from './shadows';
import { splitBoxShadowList } from './strokes';

export interface Blur {
  id: string;
  type: 'layer-blur' | 'background-blur';
  value: number;
  hidden: boolean;
}

export interface EffectFields {
  opacity?: number;
  blendMode?: string;
  blur?: Blur;
  backgroundBlur?: Blur;
  hidden?: boolean;
  /** Shadows coming from `filter: drop-shadow()` (appended to box-shadows). */
  filterShadows?: Shadow[];
}

/** Split a `filter` value into `name(args)` functions. */
export function splitFilterFunctions(value: string): Array<{ name: string; args: string }> {
  const out: Array<{ name: string; args: string }> = [];
  const re = /([a-z-]+)\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value))) {
    let depth = 1;
    let j = re.lastIndex;
    for (; j < value.length && depth > 0; j++) {
      if (value[j] === '(') depth++;
      else if (value[j] === ')') depth--;
    }
    out.push({ name: m[1]!.toLowerCase(), args: value.slice(re.lastIndex, j - 1).trim() });
    re.lastIndex = j;
  }
  return out;
}

function px(v: string): number | null {
  const m = v.trim().match(/^(-?\d+(?:\.\d+)?)(px)?$/);
  return m ? Number(m[1]) : null;
}

/**
 * Opacity, blend mode, blurs and visibility. Penpot:
 * - `filter: blur(N)` → layer blur `{ type: 'layer-blur', value: N }`;
 * - `filter: drop-shadow(...)` → a drop shadow (Penpot shadows follow the
 *   shape outline, CSS drop-shadow follows its alpha: same for opaque boxes);
 * - `backdrop-filter: blur(N)` → `backgroundBlur` (Penpot's
 *   `background-blur` feature, on by default since 2.x);
 * - `mix-blend-mode` → `blendMode` (CSS and Penpot share the names);
 * - `visibility: hidden` → `hidden`.
 * Everything else is reported in `warnings`.
 */
export function effectsFromComputed(style: PickedComputedStyle, warnings: string[]): EffectFields {
  const out: EffectFields = {};
  const opacity = Number(style.opacity);
  if (Number.isFinite(opacity) && opacity < 1) out.opacity = Math.max(0, opacity);

  const blend = style.mixBlendMode;
  if (blend && blend !== 'normal') {
    if ((BLEND_MODES as readonly string[]).includes(blend)) out.blendMode = blend;
    else warnings.push(`mix-blend-mode "${blend}" has no Penpot equivalent`);
  }

  if (style.filter && style.filter !== 'none') {
    for (const f of splitFilterFunctions(style.filter)) {
      if (f.name === 'blur') {
        const v = px(f.args || '0');
        if (v !== null)
          out.blur = { id: randomUUID(), type: 'layer-blur', value: v, hidden: false };
        else warnings.push(`filter blur(${f.args}) is not a px length`);
      } else if (f.name === 'drop-shadow') {
        const s = parseSingleBoxShadow(f.args);
        if (s) (out.filterShadows ??= []).push(s);
        else warnings.push(`filter drop-shadow(${f.args}) could not be parsed`);
      } else {
        warnings.push(`filter ${f.name}() has no Penpot equivalent`);
      }
    }
  }

  const backdrop = style.backdropFilter;
  if (backdrop && backdrop !== 'none') {
    for (const f of splitFilterFunctions(backdrop)) {
      const v = f.name === 'blur' ? px(f.args || '0') : null;
      if (v !== null) {
        out.backgroundBlur = { id: randomUUID(), type: 'background-blur', value: v, hidden: false };
      } else {
        warnings.push(`backdrop-filter ${f.name}() has no Penpot equivalent`);
      }
    }
  }

  if (style.visibility === 'hidden' || style.visibility === 'collapse') out.hidden = true;
  if (style.clipPath && style.clipPath !== 'none') {
    warnings.push('clip-path is not supported (use a mask group in Penpot)');
  }
  if (style.maskImage && style.maskImage !== 'none') warnings.push('mask-image is not supported');
  return out;
}

/** `text-shadow` → Penpot shadows on the text shape (Penpot shades the glyphs). */
export function textShadows(value: string | undefined, warnings: string[]): Shadow[] {
  if (!value || value === 'none') return [];
  const out: Shadow[] = [];
  for (const entry of splitBoxShadowList(value)) {
    const s = parseSingleBoxShadow(entry);
    if (s) out.push(s);
    else warnings.push(`text-shadow "${entry}" could not be parsed`);
  }
  return out;
}
