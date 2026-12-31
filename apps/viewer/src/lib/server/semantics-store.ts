/**
 * Public surface for semantic-rule storage. The server-fn handlers below are
 * stripped to RPC stubs in the client bundle (their bodies don't run there),
 * so this file is safe to import from React components. The filesystem I/O is
 * `@penpot-tools/converter/semantics-store`, shared with the MCP.
 */
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
  readSemanticsFromDisk,
  writeSemanticsToDisk,
} from '@penpot-tools/converter/semantics-store';
import { SEMANTIC_TAGS, type SemanticRule } from '@penpot-tools/converter/shape-code';
import { authMiddleware } from '../middlewares/auth.middleware';

export {
  SEMANTIC_TAGS,
  type SemanticTag,
  type SemanticRule,
} from '@penpot-tools/converter/shape-code';

const RuleSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['shape-id', 'name-equals', 'name-contains']),
  value: z.string().min(1),
  tag: z.enum(SEMANTIC_TAGS),
  enabled: z.boolean(),
});

export const getSemanticRulesFn = createServerFn({ method: 'GET' })
  .inputValidator(z.object({ fileId: z.uuid() }))
  .middleware([authMiddleware])
  .handler(async ({ data }): Promise<{ rules: SemanticRule[] }> => {
    return { rules: await readSemanticsFromDisk(data.fileId) };
  });

export const setSemanticRulesFn = createServerFn({ method: 'POST' })
  .inputValidator(z.object({ fileId: z.uuid(), rules: z.array(RuleSchema) }))
  .middleware([authMiddleware])
  .handler(async ({ data }): Promise<{ rules: SemanticRule[] }> => {
    await writeSemanticsToDisk(data.fileId, data.rules);
    return { rules: data.rules };
  });
