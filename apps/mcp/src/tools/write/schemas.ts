import { z } from 'zod';

/** Arguments every write tool takes. */
export const writeCommon = {
  fileId: z.string().optional(),
  pageId: z.string().optional(),
  dryRun: z
    .boolean()
    .optional()
    .describe('Plan and simulate only: diff + warnings, nothing written.'),
  screenshot: z
    .boolean()
    .optional()
    .describe("Return a PNG of the result (Penpot's render; dry runs: approximate preview)."),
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
