/**
 * What Cloudflare's bot challenge looks like to an API client: 403, an HTML
 * "Just a moment..." page and `cf-mitigated: challenge`. design.penpot.app
 * answers it to `/api/rpc/command/get-profile` (not to the `/api/main/methods/`
 * route, nor to the other commands).
 */
import type { FakePenpot, FakeReply } from './fake-penpot.ts';

export const CLOUDFLARE_CHALLENGE: FakeReply = {
  status: 403,
  contentType: 'text/html; charset=UTF-8',
  headers: { 'cf-mitigated': 'challenge' },
  body:
    '<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title>' +
    '<meta http-equiv="refresh" content="390"></head><body><noscript>Enable JavaScript and ' +
    'cookies to continue</noscript></body></html>',
};

/** Challenge `command` on `/api/rpc/command/` only, like design.penpot.app does for get-profile. */
export function blockRpcRoute(penpot: FakePenpot, command: string): void {
  penpot.on(command, (rec) =>
    rec.path.startsWith('/api/rpc/command/') ? CLOUDFLARE_CHALLENGE : undefined,
  );
}
