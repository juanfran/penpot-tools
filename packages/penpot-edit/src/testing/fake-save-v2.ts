/**
 * The save commands of Penpot 2.21 for tests, over `fetch`: `update-file`
 * always refuses, `update-file-v2` checks the same closed schemas and
 * answers the same shapes. Followed from Penpot's
 * `backend/src/app/rpc/commands/files_update.clj` (`::update-file`,
 * `schema:update-file-v2`, `schema:update-file-v2-result`, `::update-file-v2`,
 * `check-base-revns`) and `backend/src/app/http/errors.clj` (statuses).
 * It does not apply the changes.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { JSON_COMPAT, Keyword, parse, TransitUuid } from '@penpot-tools/penpot-model';
import type { Change } from '@penpot-tools/penpot-model';

const wireUuid = z.instanceof(TransitUuid);
const revn = z.int().min(0);
const bodySchema = z.strictObject({
  id: wireUuid,
  'session-id': wireUuid,
  revn,
  vern: z.int(),
  features: z.set(z.string()).optional(),
  commits: z
    .array(
      z.strictObject({
        'commit-id': wireUuid,
        'base-revn': revn,
        'undo-group': wireUuid.nullable(),
        tags: z.array(z.instanceof(Keyword)),
        changes: z.array(z.looseObject({ type: z.instanceof(Keyword) })).min(1),
      }),
    )
    .min(1),
});

interface Params {
  id: string;
  sessionId: string;
  revn: number;
  vern: number;
  commits: Array<{ commitId: string; baseRevn: number; changes: Change[] }>;
}

type Rejection = { type: string; code?: string; hint?: string; details?: unknown[] };

export interface FakeSaveV2Options {
  revn?: number;
  vern?: number;
  /** Why a commit does not apply or validate, if it does not. */
  reject?: (changes: Change[]) => Rejection | undefined;
  /** The repair Penpot makes of damage the save touches (its changes). */
  repair?: Change[];
}

export class FakeSaveV2 {
  readonly calls: Array<{ method: string; raw: string; params: Params }> = [];
  revn: number;
  vern: number;
  readonly opts: FakeSaveV2Options;

  constructor(opts: FakeSaveV2Options = {}) {
    this.opts = opts;
    this.revn = opts.revn ?? 0;
    this.vern = opts.vern ?? 0;
  }

  handle(method: string, raw: string): Response {
    const params = parse(raw, JSON_COMPAT) as unknown as Params;
    this.calls.push({ method, raw, params });
    if (method === 'update-file') {
      return error(400, {
        type: 'validation',
        code: 'update-file-v2-required',
        hint: 'update-file-v2 required; no edit was saved',
      });
    }
    if (method !== 'update-file-v2') return new Response('', { status: 404 });
    const checked = bodySchema.safeParse(parse(raw, { keywords: 'object', uuids: 'object' }));
    if (!checked.success) {
      return error(400, {
        type: 'validation',
        code: 'params-validation',
        explain: z.prettifyError(checked.error),
      });
    }
    if (params.vern !== this.vern)
      return error(409, { type: 'validation', code: 'vern-conflict', hint: 'A different version' });
    if (params.revn > this.revn)
      return error(400, { type: 'validation', code: 'revn-conflict', hint: 'greater revision' });
    if (params.commits.some((c) => c.baseRevn > this.revn))
      return error(400, { type: 'validation', code: 'base-revn-conflict' });

    const before = this.revn;
    let failure: Rejection | undefined;
    const failed = params.commits.findIndex((c) => (failure = this.opts.reject?.(c.changes)));
    const saved = failed !== 0;
    const id = randomUUID();
    if (saved) this.revn++;
    return json(200, {
      revn: before,
      vern: this.vern,
      written: saved ? [{ id, revn: this.revn, kind: 'edit' }] : [],
      recovery:
        params.revn === before
          ? { mode: 'none' }
          : {
              mode: 'wait',
              since: params.revn,
              until: before,
              required: Array.from({ length: before - params.revn }, (_, i) => ({
                id: randomUUID(),
                revn: params.revn + i + 1,
              })),
            },
      ...(saved && this.opts.repair
        ? {
            repair: { id, revn: this.revn, position: 'before-edit', changes: this.opts.repair },
          }
        : {}),
      ...(failure
        ? {
            rejected: {
              commitIds: params.commits.slice(failed).map((c) => c.commitId),
              error: failure,
            },
          }
        : {}),
    });
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const error = json;
