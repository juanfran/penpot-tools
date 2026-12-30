import { createServer, type AddressInfo, type Server } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, it } from 'vitest';
import { dropOldConnections, keepConnections } from './keep-alive.ts';

const KEYS = [1, 2].map((v) => Symbol.for(`undici.globalDispatcher.${v}`));
const globals = globalThis as Record<symbol, unknown>;
void new Headers(); // Node makes its agent on first use
const own = KEYS.map((k) => globals[k]);
let server: Server | undefined;

afterEach(() => {
  KEYS.forEach((k, i) => (globals[k] = own[i]));
  server?.close();
});

/** Connections `fetch` opens for two requests `gapMs` apart to a server that, as nginx, does not say how long it keeps one. */
async function connections(gapMs: number): Promise<number> {
  let opened = 0;
  server = createServer((socket) => {
    opened++;
    socket.on('error', () => undefined);
    socket.on('data', () =>
      socket.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok'),
    );
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  await (await fetch(url)).text();
  await sleep(gapMs);
  await (await fetch(url)).text();
  return opened;
}

it("sets how long Node's own fetch keeps an idle connection", async () => {
  expect(keepConnections(200)).toBe(true);
  expect(await connections(1_500)).toBe(2);
  expect(keepConnections()).toBe(true);
  expect(await connections(1_500)).toBe(1);
});

it('opens new connections when the clock says they are old, though timers stood still (sleep)', async () => {
  keepConnections();
  const kept = globals[KEYS[0]!];
  dropOldConnections(Date.now() + 40_000);
  expect(globals[KEYS[0]!]).toBe(kept);
  dropOldConnections(Date.now() + 200_000);
  expect(globals[KEYS[0]!]).not.toBe(kept);
});

it('leaves a dispatcher it does not know alone', () => {
  const odd = { dispatch: () => true };
  for (const k of KEYS) globals[k] = odd;
  expect(keepConnections()).toBe(false);
  expect(globals[KEYS[0]!]).toBe(odd);
});
