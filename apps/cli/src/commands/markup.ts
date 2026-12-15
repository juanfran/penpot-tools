/**
 * `markup get --file <id> --shape <id>` prints the editable markup of a
 * layer (what `get_html({ editable: true })` returns); `markup apply
 * <file.html> --file <id> --page <id|name>` writes it back:
 *
 *   - `--mode patch` (default): the markup is an edited `markup get`; only
 *     what changed is written, ids kept. Layers missing from the markup are
 *     kept (warned) unless `--prune`.
 *   - `--mode import`: plain HTML/CSS becomes new layers (inside
 *     `--target`, or on the page).
 */
import { readFileSync } from 'node:fs';
import { executeWrite, writeRenderer, type Uuid, type WritePlan } from '@penpot-tools/penpot-edit';
import {
  MarkupError,
  planMarkupImport,
  planMarkupPatch,
  toEditableMarkup,
} from '@penpot-tools/markup';
import { reportWrite, summarize } from '../report.ts';
import {
  CliError,
  pageOfShape,
  requireOpt,
  resolvePage,
  UsageError,
  type Context,
} from '../runtime.ts';

export const MARKUP_OPTIONS = {
  file: { type: 'string' },
  page: { type: 'string' },
  target: { type: 'string' },
  shape: { type: 'string' },
  mode: { type: 'string' },
  name: { type: 'string' },
  prune: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
} as const;

export interface MarkupValues {
  file?: string;
  page?: string;
  target?: string;
  shape?: string;
  mode?: string;
  name?: string;
  prune?: boolean;
  'dry-run'?: boolean;
}

export async function markupGet(ctx: Context, _pos: string[], v: MarkupValues): Promise<number> {
  const fileId = requireOpt(v.file, '--file <fileId>');
  const shapeId = requireOpt(v.shape, '--shape <shapeId>');
  const file = await ctx.file(fileId);
  const pageId = v.page ? resolvePage(file, v.page) : pageOfShape(file, shapeId);
  // gradients read as the user's editor draws them (markup apply stores them so)
  const markup = await toEditableMarkup(file, [shapeId], {
    pageId,
    renderer: await writeRenderer(ctx.client, file.teamId),
  });
  if (ctx.json) ctx.emitJson({ fileId, pageId, shapeId, markup });
  else ctx.out(markup.endsWith('\n') ? markup : `${markup}\n`);
  return 0;
}

export async function markupApply(ctx: Context, pos: string[], v: MarkupValues): Promise<number> {
  const src = pos[0];
  if (!src) throw new UsageError('markup apply: missing <file.html> (use - for stdin)');
  const fileId = requireOpt(v.file, '--file <fileId>');
  const mode = v.mode ?? 'patch';
  if (mode !== 'patch' && mode !== 'import') throw new UsageError('--mode must be patch or import');
  if (mode === 'import' && v.prune) throw new UsageError('--prune only applies to --mode patch');
  let markup: string;
  try {
    markup = readFileSync(src === '-' ? 0 : ctx.path(src), 'utf8');
  } catch (err) {
    throw new CliError(`cannot read ${src}: ${(err as NodeJS.ErrnoException).code ?? err}`);
  }
  const before = await ctx.file(fileId);
  const pageId = v.page
    ? resolvePage(before, v.page)
    : v.target
      ? pageOfShape(before, v.target)
      : (() => {
          throw new UsageError('missing --page <pageId> (or --target <shapeId>)');
        })();
  // texts measured for the renderer the user's editor runs, as the layout pass does
  const penpot = {
    baseUrl: ctx.baseUrl,
    token: ctx.getToken(),
    renderer: await writeRenderer(ctx.client, before.teamId),
  };
  let plan: WritePlan;
  try {
    plan =
      mode === 'patch'
        ? await planMarkupPatch({
            file: before,
            pageId,
            target: (v.target ?? 'page') as Uuid | 'page',
            markup,
            prune: !!v.prune,
            penpot,
            ...(ctx.rt.markup?.measureText ? { measureText: ctx.rt.markup.measureText } : {}),
            ...(ctx.rt.markup?.measure ? { measure: ctx.rt.markup.measure } : {}),
          })
        : await planMarkupImport({
            file: before,
            pageId,
            markup,
            ...(v.target ? { parentId: v.target as Uuid } : {}),
            ...(v.name ? { name: v.name } : {}),
            penpot,
          });
  } catch (err) {
    if (err instanceof MarkupError) {
      if (ctx.json)
        ctx.emitJson({ command: `markup apply`, status: 'refused', issues: err.issues });
      else
        ctx.say(
          `markup apply: REFUSED (nothing written)\n${err.issues.map((i) => `  - ${i}`).join('\n')}`,
        );
      return 1;
    }
    throw err;
  }
  const res = await executeWrite({
    client: ctx.client,
    store: ctx.store,
    fileId: before.id,
    plan,
    dryRun: !!v['dry-run'],
    journal: ctx.journal,
    ...(ctx.rt.lock ? { lock: ctx.rt.lock } : {}),
    layout: ctx.layout,
    label: `cli markup apply ${mode} ${src}`,
  });
  const summary = summarize(`markup apply (${mode})`, before, res);
  summary['pageId'] = pageId;
  summary['rootIds'] = plan.rootIds;
  return reportWrite(
    ctx,
    summary,
    plan.rootIds.length ? [`roots: ${plan.rootIds.join(', ')}`] : [],
  );
}
