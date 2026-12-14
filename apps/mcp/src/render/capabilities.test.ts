/**
 * The render probe against the fake Penpot: a CDN in front of Penpot
 * (Cloudflare on design.penpot.app) answers a bot challenge to
 * `/api/rpc/command/get-profile` only; the probe must not read that as a
 * rejected token.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startFakePenpot, type FakePenpot } from '../testing/fake-penpot.ts';
import { CLOUDFLARE_CHALLENGE, blockRpcRoute } from '../testing/cloudflare.ts';
import { canRenderWithPenpot, clearRenderCapabilityCache } from './capabilities.ts';

vi.mock('./browser.ts', () => ({ renderBrowser: { ensureStarted: async () => {} } }));

const RENDER_HTML =
  '<html><script>globalThis.penpotVersion = "2.19.5";</script><script src="js/render.js"></script><script>init()</script></html>';

let penpot: FakePenpot | undefined;
afterEach(async () => {
  clearRenderCapabilityCache();
  await penpot?.close();
  penpot = undefined;
});

async function start(): Promise<FakePenpot> {
  penpot = await startFakePenpot();
  penpot.on('', (rec) =>
    rec.path === '/render.html'
      ? { status: 200, body: RENDER_HTML, contentType: 'text/html' }
      : undefined,
  );
  return penpot;
}

describe('canRenderWithPenpot', () => {
  it('accepts the token when only the rpc get-profile route is behind a challenge', async () => {
    const p = await start();
    blockRpcRoute(p, 'get-profile');
    const cap = await canRenderWithPenpot(p.url, p.token);
    expect(cap).toEqual({ ok: true, baseUrl: p.url, version: '2.19.5' });
  });

  it('says a proxy blocked it, not that the token was rejected, when every route is challenged', async () => {
    const p = await start();
    p.on('get-profile', () => CLOUDFLARE_CHALLENGE);
    const cap = await canRenderWithPenpot(p.url, p.token);
    expect(cap.ok).toBe(false);
    if (cap.ok) return;
    expect(cap.code).toBe('unavailable');
    expect(cap.reason).toMatch(/not from Penpot/);
    expect(cap.reason).toMatch(/Cloudflare/);
    expect(cap.reason).not.toMatch(/token was rejected/);
  });

  it("reads Penpot's empty-body 403 as its x-client check, not a rejected token", async () => {
    const p = await start();
    p.on('get-profile', () => ({ status: 403, body: '', contentType: 'application/json' }));
    const cap = await canRenderWithPenpot(p.url, p.token);
    expect(cap.ok).toBe(false);
    if (cap.ok) return;
    expect(cap.reason).toMatch(/x-client/);
    expect(cap.reason).not.toMatch(/token was rejected/);
  });

  it('still reports a rejected token', async () => {
    const p = await start();
    const cap = await canRenderWithPenpot(p.url, 'wrong-token');
    expect(cap).toMatchObject({ ok: false, code: 'unauthorized' });
  });
});
