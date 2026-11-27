/** Build a {@link ReplicaFile} around a bare page (tests, converter fixtures). */
import type { ReplicaFile, Uuid } from '@penpot-tools/penpot-edit';

export function fileFromPage(
  page: { id?: string; name?: string; objects: Record<string, unknown> },
  opts: { fileId?: string } = {},
): ReplicaFile & { pageId: Uuid } {
  const pageId = (page.id ?? 'page') as Uuid;
  return {
    id: (opts.fileId ?? 'file') as Uuid,
    name: 'fixture',
    revn: 0,
    vern: 0,
    features: [],
    data: {
      pages: [pageId],
      pagesIndex: {
        [pageId]: { id: pageId, name: page.name ?? 'Page', objects: structuredClone(page.objects) },
      },
    } as unknown as ReplicaFile['data'],
    tokens: null,
    pageId,
  };
}
