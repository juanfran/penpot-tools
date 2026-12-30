/**
 * The text styles and colours a page draws, most used first: what "which
 * fonts and colours does this design use?" and a new screen in its style
 * need, without reading the page's code.
 */
import type { Page } from '@penpot-tools/converter/types';
import { normaliseFontFamily } from './convert.ts';

const MAX_LISTED = 24;

interface Paint {
  fillColor?: string;
  strokeColor?: string;
  fillColorGradient?: unknown;
  strokeColorGradient?: unknown;
  fillImage?: unknown;
}

interface TextNode {
  text?: string;
  children?: TextNode[];
  fontFamily?: string;
  fontSize?: string | number;
  fontWeight?: string | number;
  fills?: Paint[];
}

class Counts {
  private readonly of = new Map<string, number>();

  add(keys: Iterable<string>): void {
    for (const k of keys) this.of.set(k, (this.of.get(k) ?? 0) + 1);
  }

  list(): string {
    const all = [...this.of].sort(([a, n], [b, m]) => m - n || a.localeCompare(b));
    const shown = all.slice(0, MAX_LISTED).map(([k, n]) => `${k} ×${n}`);
    if (all.length > MAX_LISTED) shown.push(`+${all.length - MAX_LISTED} more`);
    return shown.join(', ');
  }
}

const paintsOf = (list: Paint[] | undefined): Set<string> =>
  new Set(
    (list ?? []).flatMap((p) => {
      const color = p.fillColor ?? p.strokeColor;
      if (color) return color.toLowerCase();
      if (p.fillColorGradient || p.strokeColorGradient) return 'gradient';
      return p.fillImage ? 'image' : [];
    }),
  );

/** `Label: value ×layers, …` lines; none for what the page does not have. */
export function pageStyleLines(page: Page): string[] {
  const texts = new Counts();
  const inks = new Counts();
  const fills = new Counts();
  const strokes = new Counts();
  for (const shape of Object.values(page.objects)) {
    const s = shape as unknown as {
      type: string;
      content?: TextNode;
      fills?: Paint[];
      strokes?: Paint[];
    };
    strokes.add(paintsOf(s.strokes));
    if (s.type !== 'text') {
      fills.add(paintsOf(s.fills));
      continue;
    }
    const styles = new Set<string>();
    const colors = new Set<string>();
    // a run has its own style; what it leaves out is its paragraph's
    const walk = (node: TextNode, from: TextNode): void => {
      const run: TextNode = {
        fontFamily: node.fontFamily ?? from.fontFamily,
        fontSize: node.fontSize ?? from.fontSize,
        fontWeight: node.fontWeight ?? from.fontWeight,
        fills: node.fills ?? from.fills,
      };
      for (const child of node.children ?? []) walk(child, run);
      if (!node.text?.trim()) return;
      const size = run.fontSize ? ` ${run.fontSize}/${run.fontWeight ?? 400}` : '';
      if (run.fontFamily) styles.add(`${normaliseFontFamily(run.fontFamily)}${size}`);
      for (const c of paintsOf(run.fills)) colors.add(c);
    };
    if (s.content && typeof s.content === 'object') walk(s.content, {});
    texts.add(styles);
    inks.add(colors);
  }
  return [
    ['Text styles (font size/weight ×texts)', texts.list()],
    ['Text colours', inks.list()],
    ['Fills', fills.list()],
    ['Strokes', strokes.list()],
  ].flatMap(([label, list]) => (list ? `${label}: ${list}` : []));
}
