import { afterEach, describe, expect, it } from 'vitest';
import { PenpotClient } from './client.ts';
import { _resetCommandRoutes, fetchCommand, isProxyRefusal, proxyPage } from './routes.ts';

const CHALLENGE = () =>
  new Response('<!DOCTYPE html><html><head><title>Just a moment...</title></head></html>', {
    status: 403,
    headers: { 'content-type': 'text/html; charset=UTF-8', 'cf-mitigated': 'challenge' },
  });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fetch answering by path; records the paths asked. */
function fakeFetch(route: (path: string) => Response) {
  const calls: string[] = [];
  const f = (async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    return route(path);
  }) as typeof fetch;
  return { f, calls };
}

afterEach(() => _resetCommandRoutes());

describe('fetchCommand', () => {
  it('moves a method to /api/main/methods/ once a CDN challenges it on the rpc route', async () => {
    const { f, calls } = fakeFetch((p) =>
      p === '/api/rpc/command/get-profile' ? CHALLENGE() : json({ id: 'p1' }),
    );
    const init = { method: 'POST', body: '{}' };
    const res = await fetchCommand(f, 'https://penpot.test', 'get-profile', init);
    expect(await res.json()).toEqual({ id: 'p1' });
    await fetchCommand(f, 'https://penpot.test', 'get-profile', init);
    await fetchCommand(f, 'https://penpot.test', 'get-file', init);
    expect(calls).toEqual([
      '/api/rpc/command/get-profile',
      '/api/main/methods/get-profile',
      '/api/main/methods/get-profile',
      '/api/rpc/command/get-file',
    ]);
  });

  it('sends a read once more when its connection broke, never a write nor a call out of time', async () => {
    let broken = 1;
    let calls = 0;
    const f = (async () => {
      calls++;
      if (broken-- > 0) throw new TypeError('fetch failed');
      return json({ ok: true });
    }) as typeof fetch;
    const res = await fetchCommand(f, 'https://penpot.test', 'get-file', {});
    expect(await res.json()).toEqual({ ok: true });
    expect(calls).toBe(2);

    broken = 2;
    await expect(fetchCommand(f, 'https://penpot.test', 'get-file', {})).rejects.toThrow();
    expect(calls).toBe(4);
    broken = 1;
    await expect(fetchCommand(f, 'https://penpot.test', 'update-file', {})).rejects.toThrow();
    expect(calls).toBe(5);
    broken = 1;
    const signal = AbortSignal.abort();
    await expect(fetchCommand(f, 'https://penpot.test', 'get-file', { signal })).rejects.toThrow();
    expect(calls).toBe(6);
  });

  it("does not retry Penpot's own 403s (x-client check: empty body; typed errors)", async () => {
    const { f, calls } = fakeFetch(() => new Response('', { status: 403 }));
    const res = await fetchCommand(f, 'https://penpot.test', 'get-file', {});
    expect(res.status).toBe(403);
    expect(calls).toEqual(['/api/rpc/command/get-file']);
  });

  it('keeps the proxy answer on a Penpot without the methods route (before 2.12)', async () => {
    const { f, calls } = fakeFetch((p) =>
      p.startsWith('/api/rpc/') ? CHALLENGE() : new Response('', { status: 404 }),
    );
    const res = await fetchCommand(f, 'https://penpot.test', 'get-profile', {});
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('Just a moment');
    await fetchCommand(f, 'https://penpot.test', 'get-profile', {});
    expect(calls.filter((c) => c.startsWith('/api/rpc/'))).toHaveLength(2);
  });

  it('PenpotClient reads the profile through it', async () => {
    const { f } = fakeFetch((p) =>
      p === '/api/rpc/command/get-profile' ? CHALLENGE() : json({ id: 'p1' }),
    );
    const c = new PenpotClient({ baseUrl: 'https://penpot.test/', token: 't', fetch: f });
    expect(await c.rpc('get-profile')).toEqual({ id: 'p1' });
  });
});

describe('isProxyRefusal / proxyPage', () => {
  it('tells a CDN page from Penpot answers', () => {
    expect(isProxyRefusal(CHALLENGE())).toBe(true);
    expect(
      isProxyRefusal(
        new Response('<html></html>', { status: 403, headers: { 'content-type': 'text/html' } }),
      ),
    ).toBe(true);
    expect(isProxyRefusal(json({ type: 'authorization' }, 403))).toBe(false);
    expect(isProxyRefusal(new Response('', { status: 403 }))).toBe(false);
    expect(proxyPage('<!DOCTYPE html><title>Just a moment...</title>')).toEqual({
      title: 'Just a moment...',
    });
    expect(proxyPage('<html><body>blocked</body></html>')).toEqual({});
    expect(proxyPage('')).toBeUndefined();
    expect(proxyPage('{"type":"authorization"}')).toBeUndefined();
    expect(proxyPage({ type: 'authorization' })).toBeUndefined();
  });
});
