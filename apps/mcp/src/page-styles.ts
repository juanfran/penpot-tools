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
  /** Value → the names of the layers that use it. */
  private readonly of = new Map<string, string[]>();

  add(keys: Iterable<string>, layer: string): void {
    for (const k of keys) {
      const layers = this.of.get(k);
      if (layers) layers.push(layer);
      else this.of.set(k, [layer]);
    }
  }

  list(): string {
    const all = [...this.of].sort(([a, n], [b, m]) => m.length - n.length || a.localeCompare(b));
    const shown = all
      .slice(0, MAX_LISTED)
      .map(([k, layers]) => `${k} ×${layers.length} (${examples(layers)})`);
    if (all.length > MAX_LISTED) shown.push(`+${all.length - MAX_LISTED} more`);
    return shown.join(', ');
  }
}

/** What a value is for, by its layers' two most repeated names. */
function examples(layers: string[]): string {
  const names = new Map<string, number>();
  for (const l of layers) names.set(l, (names.get(l) ?? 0) + 1);
  const top = [...names].sort(([, n], [, m]) => m - n).slice(0, 2);
  return top.map(([n]) => (n.length > 24 ? `${n.slice(0, 23)}…` : n)).join(', ');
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
  const fills = new Counts();
  const strokes = new Counts();
  for (const shape of Object.values(page.objects)) {
    const s = shape as unknown as {
      type: string;
      name: string;
      content?: TextNode;
      fills?: Paint[];
      strokes?: Paint[];
    };
    strokes.add(paintsOf(s.strokes), s.name);
    if (s.type !== 'text') {
      fills.add(paintsOf(s.fills), s.name);
      continue;
    }
    const styles = new Set<string>();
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
      const colors = [...paintsOf(run.fills)].map((c) => ` ${c}`).join('');
      if (run.fontFamily) styles.add(`${normaliseFontFamily(run.fontFamily)}${size}${colors}`);
    };
    if (s.content && typeof s.content === 'object') walk(s.content, {});
    texts.add(styles, s.name);
  }
  return [
    ['Text styles (font size/weight colour ×texts, some layers)', texts.list()],
    ['Fills', fills.list()],
    ['Strokes', strokes.list()],
  ].flatMap(([label, list]) => (list ? `${label}: ${list}` : []));
}
