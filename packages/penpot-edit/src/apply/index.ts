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
  applySetDefaultGrid,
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

type AnyChange = { type: string } & Record<string, unknown>;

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
    applyOne(file, change as unknown as AnyChange, ctx);
  });
  return ctx.report;
}

function applyOne(file: ReplicaFile, c: AnyChange, ctx: ApplyContext): void {
  const ch = c as never;
  switch (c.type) {
    case 'add-obj':
      return applyAddObj(file, ch, ctx);
    case 'mod-obj':
      return applyModObj(file, ch, ctx);
    case 'del-obj':
      return applyDelObj(file, ch, ctx);
    case 'mov-objects':
      return applyMovObjects(file, ch, ctx);
    case 'reorder-children':
      return applyReorderChildren(file, ch, ctx);
    case 'reg-objects':
      return applyRegObjects(file, ch, ctx);
    case 'fix-obj':
      return applyFixObj(file, ch, ctx);
    case 'add-page':
      return applyAddPage(file, ch, ctx);
    case 'mod-page':
      return applyModPage(file, ch, ctx);
    case 'del-page':
      return applyDelPage(file, ch);
    case 'mov-page':
      return applyMovPage(file, ch);
    case 'add-color':
      return applyAddColor(file, ch);
    case 'mod-color':
      return applyModColor(file, ch);
    case 'del-color':
      return applyDelEntry(file, 'colors', c['id'] as never);
    case 'add-typography':
      return applyAddTypography(file, ch);
    case 'mod-typography':
      return applyModTypography(file, ch);
    case 'del-typography':
      return applyDelEntry(file, 'typographies', c['id'] as never);
    case 'add-media':
      return applyAddMedia(file, ch);
    case 'mod-media':
      return applyModMedia(file, ch);
    case 'del-media':
      return applyDelEntry(file, 'media', c['id'] as never);
    case 'add-component':
      return applyAddComponent(file, ch);
    case 'mod-component':
      return applyModComponent(file, ch);
    case 'del-component':
      return applyDelComponent(file, ch);
    case 'restore-component':
      return applyRestoreComponent(file, ch);
    case 'purge-component':
      return applyPurgeComponent(file, ch);
    case 'set-token':
      return applySetToken(file, ch, ctx);
    case 'set-token-set':
      return applySetTokenSet(file, ch, ctx);
    case 'set-token-theme':
      return applySetTokenTheme(file, ch, ctx);
    case 'set-tokens-status':
      return applySetTokensStatus(file, ch, ctx);
    case 'set-tokens-source':
      return applySetTokensSource(file, ch);
    case 'set-own-tokens-status':
      return applySetOwnTokensStatus(file, ch);
    case 'move-token-set':
      return applyMoveTokenSet(file, ch, ctx);
    case 'move-token-set-group':
      return applyMoveTokenSetGroup(file, ch, ctx);
    case 'rename-token-set-group':
      return applyRenameTokenSetGroup(file, ch, ctx);
    case 'set-plugin-data':
      return applySetPluginData(file, c, ctx);
    case 'set-guide':
      return applyPageMapEntry(file, c, 'guides');
    case 'set-flow':
      return applyPageMapEntry(file, c, 'flows');
    case 'set-default-grid':
      return applySetDefaultGrid(file, c);
    case 'set-comment-thread-position':
      return applySetCommentThreadPosition(file, c);
    default:
      return ctx.unsupported(`change type '${c.type}'`);
  }
}
