/** The stored file as a flat list of layers, for the checks. */
import type { ReplicaFile } from '@penpot-tools/penpot-edit';
import type { Transcript } from './types.ts';

interface Fill {
  fillColor?: string;
  fillOpacity?: number;
  fillColorGradient?: unknown;
}

interface Run extends Fill {
  text?: string;
  fills?: Fill[];
  fontWeight?: string;
  textTransform?: string;
  textAlign?: string;
  typographyRefId?: string | null;
  children?: Run[];
}

export interface Layer {
  id: string;
  name: string;
  type: string;
  parentId: string;
  componentId?: string;
  isMain: boolean;
  fills: Fill[];
  text: string;
  /** Text runs that hold characters. */
  runs: Run[];
  /** Position on the page and size. */
  x: number;
  y: number;
  w: number;
  h: number;
  tokens: Record<string, string>;
  raw: Record<string, unknown>;
}

const runsOf = (n: Run | undefined): Run[] =>
  !n ? [] : n.children ? n.children.flatMap(runsOf) : n.text ? [n] : [];

/** Every layer of the file, in paint order inside its parent. */
export function layersOf(file: ReplicaFile): Layer[] {
  const out: Layer[] = [];
  for (const page of Object.values(file.data.pagesIndex)) {
    const objects = page.objects as unknown as Record<string, Record<string, unknown>>;
    const walk = (id: string) => {
      const s = objects[id];
      if (!s) return;
      const box = s['selrect'] as { x: number; y: number; width: number; height: number };
      const runs = runsOf(s['content'] as Run | undefined);
      out.push({
        id,
        name: s['name'] as string,
        type: s['type'] as string,
        parentId: s['parentId'] as string,
        ...(s['componentId'] ? { componentId: s['componentId'] as string } : {}),
        isMain: s['mainInstance'] === true,
        fills: (s['fills'] as Fill[] | undefined) ?? [],
        text: runs.map((r) => r.text).join(''),
        runs: s['type'] === 'text' ? runs : [],
        x: box.x,
        y: box.y,
        w: box.width,
        h: box.height,
        tokens: (s['appliedTokens'] as Record<string, string> | undefined) ?? {},
        raw: s,
      });
      for (const c of (s['shapes'] as string[] | undefined) ?? []) walk(c);
    };
    for (const id of (objects['00000000-0000-0000-0000-000000000000']?.['shapes'] as string[]) ??
      [])
      walk(id);
  }
  return out;
}

export const named = (l: Layer[], name: string) => l.filter((x) => x.name === name);

export function one(l: Layer[], name: string): Layer {
  const r = named(l, name);
  if (r.length !== 1) throw new Error(`${r.length} layers named ${name}`);
  return r[0]!;
}

export const withText = (l: Layer[], text: string) =>
  l.filter((x) => x.type === 'text' && x.text.trim() === text);

export const inside = (l: Layer[], root: Layer): Layer[] => {
  const ids = new Set([root.id]);
  return l.filter((x) => ids.has(x.parentId) && ids.add(x.id));
};

export const color = (x: { fills?: Fill[] }) => x.fills?.[0]?.fillColor?.toLowerCase();

/** Our MCP's calls that were answered with an error, as the reason a check failed. */
export function refusedCalls(t: Transcript): true | string {
  const bad = t.calls.filter((c) => c.mcp && c.error);
  return bad.length === 0 || bad.map((c) => `${c.tool}: ${c.output.slice(0, 160)}`).join(' || ');
}

/** `true` when nothing is listed, otherwise the list (what a check answers). */
export const none = (l: string[]): true | string => l.length === 0 || l.join(' · ');
