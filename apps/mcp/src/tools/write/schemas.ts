import { z } from 'zod';

/**
 * Arguments every write tool takes. `dryRun` / `screenshot` are explained
 * once, in the server instructions and `penpot://write-guide`, not per tool.
 */
export const writeCommon = {
  fileId: z.string().optional(),
  pageId: z.string().optional(),
  dryRun: z.boolean().optional(),
  screenshot: z.boolean().optional(),
};

export const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

export const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/**
 * One op of a batch. Only `op` is typed here (token-cheap); its fields are
 * checked against `op-specs.ts` before planning, every problem listed.
 */
export const opSchema = (kinds: readonly [string, ...string[]]) =>
  z
    .object({
      op: z.enum(kinds, {
        error: (iss) => `unknown op ${JSON.stringify(iss.input)}; valid ops: ${kinds.join(' ')}`,
      }),
    })
    .passthrough();
