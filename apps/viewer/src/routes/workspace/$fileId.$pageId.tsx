import { getPageShapesOptions, Render, type RenderHandle } from '#/components/render';
import { PagesSidebar } from '#/components/pages-sidebar';
import { InspectorSidebar } from '#/components/inspector-sidebar';
import { useInspectorPrefs } from '#/components/inspector-sidebar/prefs-store';
import {
  PageHeader,
  PageHeaderFallback,
  getFileSummaryQueryOptions,
} from '#/components/page-header';
import { recordFileAccessFn } from '#/lib/server/file-access';
import { setSelectionFn } from '#/lib/server/penpot-api';
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import type { DesignCommentThread } from '@penpot-tools/converter/comments';
import { Suspense, useEffect, useRef, useState, type Ref } from 'react';
import { Loader2 } from 'lucide-react';
import { z } from 'zod';

export const Route = createFileRoute('/workspace/$fileId/$pageId')({
  validateSearch: z.object({
    teamId: z.string().optional(),
    shapeId: z.string().optional(),
  }).parse,
  component: RouteComponent,
  pendingComponent: PageSkeleton,
  pendingMs: 0,
  beforeLoad: async ({ params, search, context }) => {
    if (params.pageId !== '0000-0000-0000-0000') {
      return;
    }

    const file = await context.queryClient.ensureQueryData(
      getFileSummaryQueryOptions(params.fileId),
    );

    const firstPageId = file.data.pages[0];
    if (!firstPageId) {
      throw new Error('File has no pages');
    }
    throw redirect({
      to: '/workspace/$fileId/$pageId',
      params: { fileId: params.fileId, pageId: firstPageId },
      search: { teamId: search.teamId, shapeId: search.shapeId },
      replace: true,
    });
  },
  loader: ({ params, context }) => {
    context.queryClient.prefetchQuery(getFileSummaryQueryOptions(params.fileId));
    context.queryClient.prefetchQuery(getPageShapesOptions(params.fileId, params.pageId));
  },
});

function PageSkeleton() {
  return (
    <div className="flex h-screen flex-col">
      <PageHeaderFallback />
      <div className="flex flex-1 overflow-hidden">
        <PagesSidebarFallback />
        <main className="relative flex-1 overflow-auto">
          <RenderFallback />
        </main>
      </div>
    </div>
  );
}

function PagesSidebarFallback() {
  return (
    <aside className="w-84 shrink-0 border-r border-gray-200 p-3">
      <div className="mb-4 h-4 w-20 animate-pulse rounded bg-gray-200" />
      <div className="space-y-2">
        {Array.from({ length: 10 }).map((_, i) => (
          <div
            key={i}
            className="flex items-center gap-2"
            style={{ paddingLeft: `${(i % 4) * 12}px` }}
          >
            <div className="h-3 w-3 shrink-0 animate-pulse rounded-sm bg-gray-200" />
            <div
              className="h-3 animate-pulse rounded bg-gray-100"
              style={{ width: `${60 + ((i * 17) % 35)}%` }}
            />
          </div>
        ))}
      </div>
    </aside>
  );
}

function RenderFallback() {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gray-50">
      <Loader2 className="h-6 w-6 animate-spin text-gray-400" />
      <p className="text-xs text-gray-500">Loading page…</p>
    </div>
  );
}

function InspectorSidebarFallback({ width }: { width: number }) {
  return (
    <aside style={{ width: `${width}px` }} className="shrink-0 border-l border-gray-200 p-3">
      <div className="mb-4 h-4 w-24 animate-pulse rounded bg-gray-200" />
      <div className="space-y-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="space-y-2">
            <div className="h-3 w-16 animate-pulse rounded bg-gray-200" />
            <div className="h-6 w-full animate-pulse rounded bg-gray-100" />
          </div>
        ))}
      </div>
    </aside>
  );
}

function SidebarWrapper({
  fileId,
  pageId,
  selectedShapeId,
  onShapeSelect,
  onGoToShape,
}: {
  fileId: string;
  pageId: string;
  selectedShapeId: string | undefined;
  onShapeSelect: (id: string) => void;
  onGoToShape: (id: string) => void;
}) {
  const { data: file } = useSuspenseQuery(getFileSummaryQueryOptions(fileId));
  const { teamId } = Route.useSearch();

  return (
    <PagesSidebar
      fileId={fileId}
      pageId={pageId}
      fileSummary={file}
      teamId={teamId}
      selectedShapeId={selectedShapeId}
      onShapeSelect={onShapeSelect}
      onGoToShape={onGoToShape}
    />
  );
}

function RenderWrapper({
  fileId,
  pageId,
  selectedShapeId,
  onShapeSelect,
  initialShapeId,
  activeThreadId,
  onActiveThreadChange,
  renderRef,
}: {
  fileId: string;
  pageId: string;
  selectedShapeId: string | undefined;
  onShapeSelect: (id: string | undefined) => void;
  initialShapeId: string | undefined;
  activeThreadId: string | undefined;
  onActiveThreadChange: (id: string | undefined) => void;
  renderRef: Ref<RenderHandle>;
}) {
  const { data: file } = useSuspenseQuery(getFileSummaryQueryOptions(fileId));

  return (
    <Render
      ref={renderRef}
      fileId={fileId}
      pageId={pageId}
      tokenSets={file.tokenSets}
      selectedShapeId={selectedShapeId}
      onShapeSelect={onShapeSelect}
      initialShapeId={initialShapeId}
      activeThreadId={activeThreadId}
      onActiveThreadChange={onActiveThreadChange}
    />
  );
}

function RouteComponent() {
  const { fileId, pageId } = Route.useParams();
  const { teamId, shapeId } = Route.useSearch();
  const navigate = Route.useNavigate();
  const initialShapeIdRef = useRef(shapeId);
  const [selectedShapeId, setSelectedShapeId] = useState<string | undefined>(undefined);
  const [activeThreadId, setActiveThreadId] = useState<string | undefined>();
  // Switching pages closes the open thread card (and it stays closed when
  // coming back). Reset during render rather than in an effect, so the stale
  // card never paints on the new page.
  const [threadPageId, setThreadPageId] = useState(pageId);
  if (threadPageId !== pageId) {
    setThreadPageId(pageId);
    setActiveThreadId(undefined);
  }
  const handleActiveThreadChange = setActiveThreadId;
  const renderRef = useRef<RenderHandle>(null);
  const inspectorWidth = useInspectorPrefs((s) => s.width);

  useEffect(() => {
    if (!shapeId) return;
    navigate({
      to: '/workspace/$fileId/$pageId',
      params: { fileId, pageId },
      search: { teamId },
      replace: true,
    });
  }, [shapeId, navigate, fileId, pageId, teamId]);

  useEffect(() => {
    void recordFileAccessFn({ data: { fileId, teamId } });
  }, [fileId, teamId]);

  // The page (re)loads with no layer chosen yet: keep the stored one, so a
  // reload rewrites nothing; a layer chosen (or cleared) later is recorded.
  const recordedPlaceRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const place = `${fileId}|${pageId}`;
    const keep = selectedShapeId === undefined && recordedPlaceRef.current !== place;
    recordedPlaceRef.current = place;
    void setSelectionFn({
      data: { fileId, pageId, shapeId: selectedShapeId, teamId, keep },
    });
  }, [fileId, pageId, selectedShapeId, teamId]);

  const handleGoToShape = (id: string) => {
    renderRef.current?.goToShape(id);
    setSelectedShapeId(id);
  };

  const handleOpenThread = (thread: DesignCommentThread) => {
    handleActiveThreadChange(thread.id);
    renderRef.current?.goToPoint(thread.position.x, thread.position.y);
  };

  return (
    <>
      <div className="flex h-screen flex-col">
        <Suspense fallback={<PageHeaderFallback />}>
          <PageHeader fileId={fileId} pageId={pageId} teamId={teamId} view="workspace" />
        </Suspense>
        <div className="flex flex-1 overflow-hidden">
          <Suspense fallback={<PagesSidebarFallback />}>
            <SidebarWrapper
              fileId={fileId}
              pageId={pageId}
              selectedShapeId={selectedShapeId}
              onShapeSelect={setSelectedShapeId}
              onGoToShape={handleGoToShape}
            />
          </Suspense>
          <main className="relative flex-1 overflow-auto">
            <Suspense fallback={<RenderFallback />}>
              <RenderWrapper
                renderRef={renderRef}
                fileId={fileId}
                pageId={pageId}
                selectedShapeId={selectedShapeId}
                onShapeSelect={setSelectedShapeId}
                initialShapeId={initialShapeIdRef.current}
                activeThreadId={activeThreadId}
                onActiveThreadChange={handleActiveThreadChange}
              />
            </Suspense>
          </main>
          {selectedShapeId && (
            <Suspense fallback={<InspectorSidebarFallback width={inspectorWidth} />}>
              <InspectorSidebar
                key={selectedShapeId}
                fileId={fileId}
                pageId={pageId}
                selectedShapeId={selectedShapeId}
                activeThreadId={activeThreadId}
                onOpenThread={handleOpenThread}
              />
            </Suspense>
          )}
        </div>
      </div>
    </>
  );
}
