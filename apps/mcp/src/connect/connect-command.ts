/**
 * `penpot-tools-mcp connect`: the connect page from a terminal, for whoever
 * is installing (a person or their agent). Ends when Penpot is connected and
 * the browser for screenshots is there, so the first use waits for nothing.
 */
import { installChromium } from '@penpot-tools/chromium';
import { openBrowser } from './open-browser.ts';
import { startConnectServer, type Connected } from './connect-server.ts';

/** The exit code. */
export async function connectCommand(): Promise<number> {
  const browser = installChromium().then(
    () => null,
    (err: unknown) => (err instanceof Error ? err.message : String(err)),
  );
  const say = (line: string) => process.stdout.write(`${line}\n`);
  // the page does not keep the process alive: this does
  const alive = setInterval(() => {}, 60_000);
  try {
    let close = async () => {};
    const connected = await new Promise<Connected | null>((resolve, reject) => {
      startConnectServer({ onConnected: resolve, onClose: () => resolve(null) }).then(
        async (page) => {
          close = page.close;
          const opened = await openBrowser(page.url);
          say(
            opened
              ? 'A page to connect Penpot has opened in your browser. If you do not see it, open this link on this computer:'
              : 'Open this link in the browser of this computer to connect Penpot:',
          );
          say(page.url);
          say('Waiting for you to finish there…');
        },
        reject,
      );
    });
    if (!connected) {
      say('Nobody used the page, so it closed. Run this again when you are ready.');
      return 1;
    }
    await close();
    say(
      `Connected to ${connected.baseUrl}${connected.name ? ` as ${connected.name}` : ''}. Editing is ${connected.editing ? 'on' : 'off'}.`,
    );
    const slow = setTimeout(() => say('Downloading the browser used for screenshots…'), 1000);
    const problem = await browser;
    clearTimeout(slow);
    if (problem) say(`It works, but screenshots will not until this is solved: ${problem}`);
    return 0;
  } finally {
    clearInterval(alive);
  }
}
