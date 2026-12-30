/** The connect page of this process: one at a time, reused while it is open. */
import { openBrowser } from './open-browser.ts';
import { startConnectServer, type Connected, type ConnectServer } from './connect-server.ts';

let current: Promise<ConnectServer> | null = null;

/** Open the page in the user's browser. `opened`: the system was asked to. */
export async function openConnectPage(
  onConnected: (c: Connected) => void = () => {},
): Promise<{ url: string; opened: boolean }> {
  current ??= startConnectServer({
    onConnected,
    onClose: () => {
      current = null;
    },
  }).catch((err: unknown) => {
    current = null;
    throw err;
  });
  const { url } = await current;
  return { url, opened: await openBrowser(url) };
}

export async function closeConnectPage(): Promise<void> {
  await (await current?.catch(() => null))?.close();
}
