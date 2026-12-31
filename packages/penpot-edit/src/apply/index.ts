/**
 * Local re-implementation of Penpot's `process-changes`: apply a list of
 * `update-file` changes to a {@link ReplicaFile}, in place, with the same
 * semantics the backend uses (index rules, no-op cases, touched groups…).
 *
 * Used for dryRun previews, for keeping the replica current after our own
 * writes and lagged changes, and to compute inverses.
 */
import type { Change } from '@penpot-tools/penpot-model';
import type { ReplicaFile } from '../types.ts';
import { ApplyContext, type ApplyReport } from './context.ts';
import {
  applyAddColor,
  applyAddComponent,
  applyAddMedia,
  applyAddPage,
  applyAddTypography,
  applyDelComponent,
  applyDelEntry,
  applyDelPage,
  applyModColor,
  applyModComponent,
  applyModMedia,
  applyModPage,
  applyModTypography,
  applyMovPage,
  applyPageMapEntry,
  applyPurgeComponent,
  applyRestoreComponent,
  applySetCommentThreadPosition,
  applySetPluginData,
} from './library.ts';
import {
  applyAddObj,
  applyDelObj,
  applyFixObj,
  applyModObj,
  applyMovObjects,
  applyRegObjects,
  applyReorderChildren,
} from './shapes.ts';
import {
  applyMoveTokenSet,
  applyMoveTokenSetGroup,
  applyRenameTokenSetGroup,
  applySetToken,
  applySetTokenSet,
  applySetTokensStatus,
  applySetTokensSource,
  applySetOwnTokensStatus,
  applySetTokenTheme,
} from './tokens.ts';

export { UnsupportedChangeError, type ApplyReport } from './context.ts';

/** Change types beyond our `Change` union that the applier also understands (lagged editor changes). */
export const EXTRA_CHANGE_TYPES = [
  'fix-obj',
  'purge-component',
  'add-media',
  'mod-media',
  'del-media',
  'set-plugin-data',
  'set-guide',
  'set-flow',
  'set-default-grid',
  'set-comment-thread-position',
  'move-token-set',
  'move-token-set-group',
  'rename-token-set-group',
] as const;

/**
 * Apply `changes` to `file` in order, mutating it. Throws
 * `UnsupportedChangeError` for a change type we cannot reproduce (the
 * caller should then refetch instead of trusting the replica). Does not
 * touch `file.revn`.
 */
export function applyChanges(file: ReplicaFile, changes: readonly Change[]): ApplyReport {
  const ctx = new ApplyContext();
  changes.forEach((change, i) => {
    ctx.index = i;
    applyOne(file, change, ctx);
  });
  return ctx.report;
}

function applyOne(file: ReplicaFile, c: Change, ctx: ApplyContext): void {
  switch (c.type) {
    case 'add-obj':
      return applyAddObj(file, c, ctx);
    case 'mod-obj':
      return applyModObj(file, c, ctx);
    case 'del-obj':
      return applyDelObj(file, c, ctx);
    case 'mov-objects':
      return applyMovObjects(file, c, ctx);
    case 'reorder-children':
      return applyReorderChildren(file, c, ctx);
    case 'reg-objects':
      return applyRegObjects(file, c, ctx);
    case 'fix-obj':
      return applyFixObj(file, c, ctx);
    case 'add-page':
      return applyAddPage(file, c, ctx);
    case 'mod-page':
      return applyModPage(file, c);
    case 'del-page':
      return applyDelPage(file, c);
    case 'mov-page':
      return applyMovPage(file, c);
    case 'add-color':
      return applyAddColor(file, c);
    case 'mod-color':
      return applyModColor(file, c);
    case 'del-color':
      return applyDelEntry(file, 'colors', c.id);
    case 'add-typography':
      return applyAddTypography(file, c);
    case 'mod-typography':
      return applyModTypography(file, c);
    case 'del-typography':
      return applyDelEntry(file, 'typographies', c.id);
    case 'add-media':
      return applyAddMedia(file, c);
    case 'mod-media':
      return applyModMedia(file, c);
    case 'del-media':
      return applyDelEntry(file, 'media', c.id);
    case 'add-component':
      return applyAddComponent(file, c);
    case 'mod-component':
      return applyModComponent(file, c);
    case 'del-component':
      return applyDelComponent(file, c);
    case 'restore-component':
      return applyRestoreComponent(file, c);
    case 'purge-component':
      return applyPurgeComponent(file, c);
    case 'set-token':
      return applySetToken(file, c, ctx);
    case 'set-token-set':
      return applySetTokenSet(file, c, ctx);
    case 'set-token-theme':
      return applySetTokenTheme(file, c, ctx);
    case 'set-tokens-status':
      return applySetTokensStatus(file, c);
    case 'set-tokens-source':
      return applySetTokensSource(file, c);
    case 'set-own-tokens-status':
      return applySetOwnTokensStatus(file, c);
    case 'move-token-set':
      return applyMoveTokenSet(file, c, ctx);
    case 'move-token-set-group':
      return applyMoveTokenSetGroup(file, c, ctx);
    case 'rename-token-set-group':
      return applyRenameTokenSetGroup(file, c, ctx);
    case 'set-plugin-data':
      return applySetPluginData(file, c, ctx);
    case 'set-guide':
      return applyPageMapEntry(file, c, 'guides');
    case 'set-flow':
      return applyPageMapEntry(file, c, 'flows');
    case 'set-default-grid':
      return applyPageMapEntry(file, c, 'defaultGrids');
    default: {
      const type: string = c.type;
      if (type === 'set-comment-thread-position') return applySetCommentThreadPosition(file, c);
      return ctx.unsupported(`change type '${type}'`);
    }
  }
}
