import type { BlendMode } from '../../penpot.types';
import { decl } from '../decl';

export function blendModeToStyle(mode: BlendMode | undefined): string {
  if (!mode || mode === 'normal') return '';
  return decl.mixBlendMode(mode);
}

export function opacityToStyle(opacity: number | undefined): string {
  if (opacity === undefined || opacity === 1) return '';
  return decl.opacity(opacity);
}

export function hiddenToStyle(hidden: boolean | undefined): string {
  return hidden === true ? decl.display('none') : '';
}
