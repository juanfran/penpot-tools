import type { GridTrack, GridCell, FrameShape, Uuid } from '../../penpot.types';
import { decl } from '../decl';

function trackValue(track: GridTrack): string {
  switch (track.type) {
    case 'fixed':
      return `${track.value ?? 0}px`;
    case 'percent':
      return `${track.value ?? 0}%`;
    case 'flex':
      return `${track.value ?? 1}fr`;
    case 'auto':
      return 'auto';
  }
}

export function gridTracksToStyle(tracks: GridTrack[], axis: 'columns' | 'rows'): string {
  if (tracks.length === 0) return '';
  const value = tracks.map(trackValue).join(' ');
  return axis === 'columns' ? decl.gridTemplateColumns(value) : decl.gridTemplateRows(value);
}

export function gridCellStyle(cell: GridCell): string {
  const parts: string[] = [];

  parts.push(decl.gridRowStart(cell.row));
  if (cell.rowSpan > 1) parts.push(decl.gridRowEnd(`span ${cell.rowSpan}`));
  parts.push(decl.gridColumnStart(cell.column));
  if (cell.columnSpan > 1) parts.push(decl.gridColumnEnd(`span ${cell.columnSpan}`));

  // grid-spec keywords (`start` / `end`), not the flex aliases
  if (cell.alignSelf && cell.alignSelf !== 'auto') parts.push(decl.alignSelf(cell.alignSelf));
  if (cell.justifySelf && cell.justifySelf !== 'auto')
    parts.push(decl.justifySelf(cell.justifySelf));

  return parts.join(' ');
}

export function findCellForShape(frame: FrameShape, shapeId: Uuid): GridCell | undefined {
  if (!frame.layoutGridCells) return undefined;
  return Object.values(frame.layoutGridCells).find((cell) => cell.shapes.includes(shapeId));
}
