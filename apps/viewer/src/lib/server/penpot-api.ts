import { createServerFn } from '@tanstack/react-start';
import { authMiddleware } from '../middlewares/auth.middleware';
import { getPenpotBaseUrl } from '../auth';
import { buildViewerFontsCss } from './fonts.server';
import { updateMcpSelection } from './mcp-state';
import z from 'zod';
import { convertPageShapes } from '@penpot-tools/converter';
import {
  extractTokens,
  tokensToCss,
  extractAllTokens,
  type TokenInfo,
} from '@penpot-tools/converter/tokens';
import type { Page, Shape, Uuid } from '@penpot-tools/penpot-types';
import type { ConverterContext } from '@penpot-tools/converter';
import { GET_FILE_FEATURES, getFileSummary, rpc } from './penpot-api-utils.server';
import {
  fetchPageThreadList,
  fetchThreadComments,
  resolvePageComments,
} from './page-comments.server';

export type { FileSummary } from './penpot-api-utils.server';
export type { FileTokenSet } from './token-sets';

export interface Team {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface PenpotFile {
  id: string;
  name: string;
  projectId: string;
  createdAt: string;
  modifiedAt: string;
  isShared: boolean;
  thumbnailId?: string;
  /** Absolute thumbnail URL on the active Penpot instance, set by the server. */
  thumbnailUrl?: string;
}

export const getTeamsFn = createServerFn({ method: 'GET' })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    return rpc<Team[]>(context.token, 'get-teams');
  });

export const getRecentFilesFn = createServerFn({ method: 'GET' })
  .inputValidator(
    z.object({
      teamId: z.uuid(),
    }),
  )
  .middleware([authMiddleware])
  .handler(async ({ data, context }) => {
    const files = await rpc<PenpotFile[]>(context.token, 'get-team-recent-files', {
      params: { 'team-id': data.teamId },
    });
    const baseUrl = getPenpotBaseUrl();
    return files.map((file) =>
      file.thumbnailId
        ? { ...file, thumbnailUrl: `${baseUrl}/assets/by-id/${file.thumbnailId}` }
        : file,
    );
  });

export const getFileSummaryFn = createServerFn({ method: 'GET' })
  .inputValidator(
    z.object({
      fileId: z.uuid(),
    }),
  )
  .middleware([authMiddleware])
  .handler(async ({ data, context }) => {
    return getFileSummary(context.token, data.fileId);
  });

export interface ShapeTreeNode {
  id: string;
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  children: ShapeTreeNode[];
  layout?: string;
  layoutType?: string;
  layoutFlexDir?: string;
  layoutItemZIndex?: number;
  componentId?: string;
  componentFile?: string;
}

type ShapeTreeLayoutFields = Pick<
  ShapeTreeNode,
  'layout' | 'layoutType' | 'layoutFlexDir' | 'layoutItemZIndex'
>;

function childIdsOf(shape: Shape | undefined): string[] {
  return (shape && 'shapes' in shape && shape.shapes) || [];
}

function buildShapeTree(objects: Page['objects'], id: string): ShapeTreeNode | null {
  const shape = objects[id];
  if (!shape) return null;
  const layoutShape = shape as ShapeTreeLayoutFields;
  const node: ShapeTreeNode = {
    id: shape.id,
    name: shape.name,
    type: shape.type,
    x: shape.selrect.x,
    y: shape.selrect.y,
    width: shape.selrect.width,
    height: shape.selrect.height,
    children: childIdsOf(shape).flatMap((cid) => buildShapeTree(objects, cid) ?? []),
  };
  if (layoutShape.layout) node.layout = layoutShape.layout;
  if (layoutShape.layoutType) node.layoutType = layoutShape.layoutType;
  if (layoutShape.layoutFlexDir) node.layoutFlexDir = layoutShape.layoutFlexDir;
  if (layoutShape.layoutItemZIndex !== undefined)
    node.layoutItemZIndex = layoutShape.layoutItemZIndex;
  if (shape.componentId) node.componentId = shape.componentId;
  if (shape.componentFile) node.componentFile = shape.componentFile;
  return node;
}

export const getPageShapesFn = createServerFn({ method: 'GET' })
  .inputValidator(z.object({ fileId: z.uuid(), pageId: z.uuid() }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }) => {
    // The thread list only needs the file id, so it loads while the (much
    // heavier) page downloads. Swallow the rejection here; resolvePageComments
    // reports it.
    const commentThreads = fetchPageThreadList(context.token, data.fileId, data.pageId);
    commentThreads.catch(() => {});
    const page = await rpc<Page>(context.token, 'get-page', {
      params: { 'file-id': data.fileId, 'page-id': data.pageId },
    });
    const tokens = extractTokens(page.objects);
    const ctx: ConverterContext = {
      resolveImageUrl: (id: Uuid) => `${getPenpotBaseUrl()}/assets/by-file-media-id/${id}`,
      tokens,
      format: false,
    };
    const { shapes, fonts } = await convertPageShapes(page, ctx);

    const root = Object.values(page.objects).find((s) => s.parentId === s.id);
    const tree = childIdsOf(root).flatMap((id) => buildShapeTree(page.objects, id) ?? []);

    return {
      name: page.name,
      shapes,
      tree,
      fontsCss: await buildViewerFontsCss(fonts),
      tokensCss: tokensToCss(tokens),
      comments: await resolvePageComments(page, commentThreads),
    };
  });

export interface PageTokens {
  pageName: string;
  tokens: TokenInfo[];
}

export const getPageTokensFn = createServerFn({ method: 'GET' })
  .inputValidator(z.object({ fileId: z.uuid(), pageId: z.uuid() }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<PageTokens> => {
    const page = await rpc<Page>(context.token, 'get-page', {
      params: { 'file-id': data.fileId, 'page-id': data.pageId },
    });
    const tokens = extractAllTokens(page.objects);
    return { pageName: page.name, tokens };
  });

export interface VariantProperty {
  name: string;
  value: string;
}

export interface LibraryComponent {
  name: string;
  path: string;
  variantProperties: VariantProperty[];
}

export interface LibraryComponents {
  components: Record<string, LibraryComponent>;
}

interface RawComponent {
  name?: string;
  path?: string;
  variantProperties?: VariantProperty[];
}

interface RawFileWithComponents {
  data?: { components?: Record<string, RawComponent> };
}

/** Full conversation of one comment thread, loaded when its card opens. */
export const getCommentThreadFn = createServerFn({ method: 'GET' })
  .inputValidator(z.object({ threadId: z.uuid() }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }) => fetchThreadComments(context.token, data.threadId));

export const setSelectionFn = createServerFn({ method: 'POST' })
  .inputValidator(
    z.object({
      fileId: z.uuid(),
      pageId: z.uuid(),
      shapeId: z.string().optional(),
      teamId: z.string().optional(),
    }),
  )
  .middleware([authMiddleware])
  .handler(async ({ data, context }) => {
    // Record the session's instance and token with the selection: the ids
    // only exist there, and state.json may still hold another login's pair.
    await updateMcpSelection(data, { token: context.token, baseUrl: getPenpotBaseUrl() });
  });

export const getLibraryComponentsFn = createServerFn({ method: 'GET' })
  .inputValidator(z.object({ fileId: z.uuid() }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<LibraryComponents> => {
    let file: RawFileWithComponents;
    try {
      file = await rpc<RawFileWithComponents>(context.token, 'get-file', {
        params: {
          id: data.fileId,
          features: GET_FILE_FEATURES,
        },
      });
    } catch (err) {
      console.log('Error fetching library components for file', data.fileId, err);

      if (err instanceof Error && err.message === 'HTTP error 404') {
        return { components: {} };
      }
      throw err;
    }

    const raw = file.data?.components ?? {};
    const components: Record<string, LibraryComponent> = {};
    for (const [id, comp] of Object.entries(raw)) {
      components[id] = {
        name: comp.name ?? 'Unknown',
        path: comp.path ?? '',
        variantProperties: comp.variantProperties ?? [],
      };
    }

    return { components };
  });
