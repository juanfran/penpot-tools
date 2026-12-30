import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { checkLogin } from './login.ts';

let server: Server | undefined;
afterEach(() => server?.close());

async function penpotAnswering(status: number, body: string): Promise<string> {
  server = createServer((_req, res) => res.writeHead(status).end(body));
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

it('answers the profile the token acts as', async () => {
  const url = await penpotAnswering(200, '{"id":"p1","fullname":"Ana","email":"a@b.c"}');
  expect(await checkLogin(url, 't')).toEqual({ id: 'p1', fullname: 'Ana' });
});

it.each([
  ['token-rejected', 401, '{}'],
  ['token-rejected', 200, '{"id":"00000000-0000-0000-0000-000000000000"}'],
  ['mcp-key', 403, '{"code":"token-auth-required"}'],
  ['not-penpot', 404, 'nope'],
  ['not-penpot', 200, '<html></html>'],
  ['not-penpot', 200, 'null'],
])('%s: HTTP %i %s', async (problem, status, body) => {
  const url = await penpotAnswering(status, body);
  await expect(checkLogin(url, 't')).rejects.toMatchObject({ name: 'LoginError', problem });
});

it('unreachable: nothing listens there', async () => {
  const url = await penpotAnswering(200, '{}');
  server!.close();
  server!.closeAllConnections();
  await expect(checkLogin(url, 't')).rejects.toMatchObject({ problem: 'unreachable' });
});
