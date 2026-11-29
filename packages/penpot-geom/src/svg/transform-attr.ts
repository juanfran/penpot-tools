import { identity, multiply, rotate, scale, skew, translate, matrix } from '../matrix.ts';
import type { Matrix } from '../types.ts';

/**
 * SVG `transform` attribute → matrix. The list is applied right to left
 * (`translate(10) rotate(30)` rotates first), i.e. the product in reading
 * order. Unknown or malformed entries are skipped with a warning.
 */
export function parseTransformAttr(value: string | undefined, warnings?: string[]): Matrix {
  if (!value || !value.trim()) return identity();
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  const ms: Matrix[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(value))) {
    const name = m[1]!;
    const args = (m[2]!.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? []).map(Number);
    const bad = () => warnings?.push(`svg: ignored malformed transform "${m![0]}"`);
    switch (name) {
      case 'matrix':
        if (args.length === 6)
          ms.push(matrix(args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, args[5]!));
        else bad();
        break;
      case 'translate':
        if (args.length >= 1) ms.push(translate(args[0]!, args[1] ?? 0));
        else bad();
        break;
      case 'scale':
        if (args.length >= 1) ms.push(scale(args[0]!, args[1] ?? args[0]!));
        else bad();
        break;
      case 'rotate':
        if (args.length === 1) ms.push(rotate(args[0]!));
        else if (args.length === 3) ms.push(rotate(args[0]!, { x: args[1]!, y: args[2]! }));
        else bad();
        break;
      case 'skewX':
        if (args.length === 1) ms.push(skew(args[0]!, 0));
        else bad();
        break;
      case 'skewY':
        if (args.length === 1) ms.push(skew(0, args[0]!));
        else bad();
        break;
      default:
        warnings?.push(`svg: unknown transform function "${name}" ignored`);
    }
  }
  return multiply(...ms);
}
