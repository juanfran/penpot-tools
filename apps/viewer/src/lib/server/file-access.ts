import { createServerFn } from '@tanstack/react-start';
import z from 'zod';
import { authMiddleware } from '../middlewares/auth.middleware';
import { getFileAccesses, markFileAccessed } from './viewer-db';

export const recordFileAccessFn = createServerFn({ method: 'POST' })
  .inputValidator(
    z.object({
      fileId: z.uuid(),
    }),
  )
  .middleware([authMiddleware])
  .handler(async ({ data }) => {
    markFileAccessed(data.fileId);
  });

export const getFileAccessesFn = createServerFn({ method: 'GET' })
  .inputValidator(
    z.object({
      fileIds: z.array(z.uuid()),
    }),
  )
  .middleware([authMiddleware])
  .handler(async ({ data }) => {
    return getFileAccesses(data.fileIds);
  });
