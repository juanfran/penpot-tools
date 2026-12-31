import type { Blur } from '../../penpot.types';
import { num } from '../utils/css';
import { decl } from '../decl';

export function blurToStyle(blur: Blur | undefined): string {
  if (!blur || blur.hidden || blur.value === undefined) return '';

  const value = `blur(${num(blur.value, 1)}px)`;

  return blur.type === 'background-blur' ? decl.backdropFilter(value) : decl.filter(value);
}
