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

/** One op of a batch: validated by the engine, which lists every problem. */
export const opSchema = (kinds: readonly [string, ...string[]]) =>
  z.object({ op: z.enum(kinds) }).passthrough();
