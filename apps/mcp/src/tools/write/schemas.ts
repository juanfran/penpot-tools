import { z } from 'zod';
import { otherTool } from './op-specs.ts';

/**
 * The revision the agent's decision is based on. Explained once, in the
 * server instructions and `penpot://write-guide`; the default (its last read
 * of the page) is what an agent wants almost always.
 */
export const basedOn = z.number().int().min(0).optional();

/**
 * Arguments every write tool takes. `dryRun` / `screenshot` / `basedOn` are
 * explained once, in the server instructions and `penpot://write-guide`, not
 * per tool.
 */
export const writeCommon = {
  fileId: z.string().optional(),
  pageId: z.string().optional(),
  dryRun: z.boolean().optional(),
  screenshot: z.boolean().optional(),
  basedOn,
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
 * A read of the design that can also save a local file (`outputPath`,
 * `dir`): not read-only for the client's environment. Never destructive: an
 * existing file is replaced only with an explicit `overwrite: true`, and
 * the Penpot design is never changed.
 */
export const SAVES_FILES = {
  readOnlyHint: false,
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
        error: (iss) =>
          `unknown op ${JSON.stringify(iss.input)}; ${otherTool(iss.input) ?? `valid ops: ${kinds.join(' ')}`}`,
      }),
    })
    .passthrough();
