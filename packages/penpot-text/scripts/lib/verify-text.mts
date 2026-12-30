/**
 * End-to-end text check against a live Penpot: create a throwaway file in the
 * given project, write text shapes built and measured by penpot-text through
 * `update-file`, read the file back and compare what is stored with what was
 * sent. The file is deleted afterwards unless `keep` is set.
 */
import { randomUUID } from 'node:crypto';
import {
  buildTextContent,
  measureTexts,
  type MeasuredText,
  type PenpotTextContent,
  type TextModel,
} from '../../src/index.ts';
import { rawSave } from '../../../penpot-edit/src/testing/raw-save.ts';
import { BASE_URL, DEFAULT_FEATURES, readToken, rpc, withFeatures } from './penpot-rpc.mts';

export interface VerifyCase {
  name: string;
  model: TextModel;
  growType: 'auto-width' | 'auto-height' | 'fixed';
  x: number;
  y: number;
  width?: number;
  height?: number;
}

export interface VerifyCaseResult {
  name: string;
  shapeId: string;
  contentMatches: boolean;
  positionDataMatches: boolean;
  geometryMatches: boolean;
  diffs: string[];
  sent: { content: PenpotTextContent; measured: MeasuredText };
  stored: Record<string, unknown>;
  warnings: string[];
}

export interface VerifyResult {
  fileId: string;
  pageId: string;
  features: string[];
  cases: VerifyCaseResult[];
  deleted: boolean;
}

/** The cases P0.1 / P1.11 ask for. */
export const DEFAULT_CASES: VerifyCase[] = [
  {
    name: 'Inter 700 italic underline, multi-style + 2 paragraphs',
    growType: 'auto-height',
    x: 100,
    y: 100,
    width: 360,
    model: {
      style: { fontFamily: 'Inter', fontSize: 24, lineHeight: 1.3, color: '#1d1d1f' },
      paragraphs: [
        {
          leaves: [
            {
              text: 'Inter 700 italic underline',
              style: { fontWeight: 700, fontStyle: 'italic', textDecoration: 'underline' },
            },
            { text: ' then regular Inter ' },
            {
              text: 'and Roboto struck through in blue',
              style: { fontFamily: 'Roboto', textDecoration: 'line-through', color: '#0055ff' },
            },
          ],
        },
        {
          align: 'center',
          leaves: [
            {
              text: 'Second paragraph, uppercase',
              style: { textTransform: 'uppercase', fontSize: 16 },
            },
          ],
        },
      ],
    },
  },
  {
    name: 'single-font paragraph, auto-height (Roboto)',
    growType: 'auto-height',
    x: 600,
    y: 100,
    width: 240,
    model: {
      style: { fontFamily: 'Roboto', fontSize: 15, lineHeight: 1.5 },
      paragraphs: [
        {
          leaves: [
            {
              text: 'A longer Roboto paragraph that has to wrap over several lines inside its box.',
            },
          ],
        },
        { leaves: [{ text: '' }] },
        { leaves: [{ text: 'After an empty paragraph.', style: { fontWeight: 300 } }] },
      ],
    },
  },
  {
    name: 'auto-width Source Sans Pro bold',
    growType: 'auto-width',
    x: 100,
    y: 400,
    model: {
      paragraphs: [
        {
          leaves: [
            {
              text: 'Auto width label',
              style: { fontFamily: 'Source Sans Pro', fontWeight: 700, fontSize: 18 },
            },
          ],
        },
      ],
    },
  },
  {
    name: 'fixed box, vertically centred',
    growType: 'fixed',
    x: 100,
    y: 500,
    width: 200,
    height: 120,
    model: {
      verticalAlign: 'center',
      paragraphs: [
        {
          align: 'right',
          leaves: [
            {
              text: 'Centred in a fixed box',
              style: { fontFamily: 'Inter', fontWeight: 500, fontSize: 14 },
            },
          ],
        },
      ],
    },
  },
];

const ROOT = '00000000-0000-0000-0000-000000000000';

function rectGeometry(x: number, y: number, width: number, height: number) {
  return {
    x,
    y,
    width,
    height,
    rotation: 0,
    selrect: { x, y, width, height, x1: x, y1: y, x2: x + width, y2: y + height },
    points: [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ],
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    transformInverse: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
}

/** Deep compare; numbers within `eps`. Collects human-readable differences. */
export function deepDiff(
  a: unknown,
  b: unknown,
  path = '',
  out: string[] = [],
  eps = 1e-6,
): string[] {
  if (typeof a === 'number' && typeof b === 'number') {
    if (Math.abs(a - b) > eps) out.push(`${path}: sent ${a}, stored ${b}`);
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}: sent ${a.length} items, stored ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++)
      deepDiff(a[i], b[i], `${path}[${i}]`, out, eps);
    return out;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      const va = (a as Record<string, unknown>)[k];
      const vb = (b as Record<string, unknown>)[k];
      if (va === undefined && vb !== undefined)
        out.push(`${path}.${k}: not sent, stored ${JSON.stringify(vb)}`);
      else if (vb === undefined && va !== undefined)
        out.push(`${path}.${k}: sent ${JSON.stringify(va)}, not stored`);
      else deepDiff(va, vb, `${path}.${k}`, out, eps);
    }
    return out;
  }
  if (a !== b) out.push(`${path}: sent ${JSON.stringify(a)}, stored ${JSON.stringify(b)}`);
  return out;
}

interface FileJson {
  id: string;
  revn: number;
  vern: number;
  features?: string[];
  data: {
    pages: string[];
    pagesIndex: Record<string, { objects: Record<string, Record<string, unknown>> }>;
  };
}

export async function verifyTextRoundTrip(opts: {
  projectId: string;
  cases?: VerifyCase[];
  keep?: boolean;
  log?: (msg: string) => void;
}): Promise<VerifyResult> {
  const log = opts.log ?? (() => undefined);
  const token = readToken();
  const cases = opts.cases ?? DEFAULT_CASES;

  const { result: created, features } = await withFeatures(DEFAULT_FEATURES, (features) =>
    rpc<{ id: string; features?: string[] }>('create-file', {
      projectId: opts.projectId,
      name: `penpot-text verify ${new Date().toISOString()}`,
      features,
    }),
  );
  const fileId = created.id;
  const fileFeatures = created.features?.length ? created.features : features;
  log(`created file ${fileId}`);

  let deleted = false;
  try {
    const getFile = () => rpc<FileJson>('get-file', { id: fileId, features: fileFeatures });
    const file = await getFile();
    const pageId = file.data.pages[0]!;

    const built = cases.map((c) => buildTextContent(c.model));
    const measured = await measureTexts(
      cases.map((c, i) => ({
        content: built[i]!.content,
        growType: c.growType,
        width: c.width,
        height: c.height,
        x: c.x,
        y: c.y,
      })),
      { baseUrl: BASE_URL, token },
    );

    const shapes = cases.map((c, i) => {
      const m = measured[i]!;
      const id = randomUUID();
      return {
        id,
        name: c.name,
        type: 'text',
        parentId: ROOT,
        frameId: ROOT,
        ...rectGeometry(c.x, c.y, m.width, m.height),
        growType: c.growType,
        content: built[i]!.content,
        positionData: m.positionData,
        ...(Object.keys(built[i]!.appliedTokens).length
          ? { appliedTokens: built[i]!.appliedTokens }
          : {}),
      };
    });

    await rawSave((method, body) => rpc<{ rejected?: unknown }>(method, body), {
      id: fileId,
      revn: file.revn,
      vern: file.vern,
      sessionId: randomUUID(),
      features: fileFeatures,
      changes: shapes.map((obj) => ({
        type: 'add-obj',
        id: obj.id,
        pageId,
        parentId: ROOT,
        frameId: ROOT,
        obj,
      })),
    });
    log(`wrote ${shapes.length} text shape(s)`);

    const after = await getFile();
    const objects = after.data.pagesIndex[pageId]!.objects;
    const results = cases.map((c, i): VerifyCaseResult => {
      const sent = shapes[i]!;
      const stored = objects[sent.id] ?? {};
      const contentDiffs = deepDiff(sent.content, stored['content'], 'content');
      const pdDiffs = deepDiff(sent.positionData, stored['positionData'], 'positionData');
      const geoDiffs = (['x', 'y', 'width', 'height', 'growType'] as const).flatMap((k) =>
        deepDiff((sent as Record<string, unknown>)[k], stored[k], k),
      );
      return {
        name: c.name,
        shapeId: sent.id,
        contentMatches: contentDiffs.length === 0,
        positionDataMatches: pdDiffs.length === 0,
        geometryMatches: geoDiffs.length === 0,
        diffs: [...contentDiffs, ...pdDiffs, ...geoDiffs],
        sent: { content: sent.content, measured: measured[i]! },
        stored,
        warnings: [...built[i]!.warnings, ...measured[i]!.warnings],
      };
    });

    if (!opts.keep) {
      await rpc('delete-file', { id: fileId });
      deleted = true;
      log(`deleted file ${fileId}`);
    }
    return { fileId, pageId, features: fileFeatures, cases: results, deleted };
  } catch (err) {
    if (!opts.keep && !deleted) await rpc('delete-file', { id: fileId }).catch(() => undefined);
    throw err;
  }
}
