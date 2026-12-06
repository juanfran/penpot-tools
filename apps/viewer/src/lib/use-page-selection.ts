import { useCallback, useEffect, useState } from 'react';

/**
 * The layer chosen on this file and page. A link to another page does not
 * remount the route, so the choice is kept with the page it was made on and
 * reads as none on any other (reset during render: the old layer never
 * reaches an effect of the new page).
 */
export function usePageSelection(
  fileId: string,
  pageId: string,
): [string | undefined, (shapeId: string | undefined) => void] {
  const place = `${fileId}|${pageId}`;
  const [chosen, setChosen] = useState<{ place: string; shapeId?: string }>({ place });
  if (chosen.place !== place) setChosen({ place });
  const select = useCallback(
    (shapeId: string | undefined) => setChosen(shapeId ? { place, shapeId } : { place }),
    [place],
  );
  return [chosen.place === place ? chosen.shapeId : undefined, select];
}

export interface ViewerSelection {
  fileId: string;
  pageId: string;
  shapeId?: string;
  teamId?: string;
}

/**
 * Records what the viewer shows for the MCP (`state.json`) whenever it
 * changes: exactly what the UI shows, so a page load with nothing selected
 * clears a stored layer. Idempotent: StrictMode's second run sends the same
 * selection, which the server finds unchanged.
 */
export function useRecordSelection(
  selection: ViewerSelection,
  send: (selection: ViewerSelection) => unknown,
): void {
  const { fileId, pageId, shapeId, teamId } = selection;
  useEffect(() => {
    void send({
      fileId,
      pageId,
      ...(shapeId ? { shapeId } : {}),
      ...(teamId ? { teamId } : {}),
    });
  }, [fileId, pageId, shapeId, teamId, send]);
}
