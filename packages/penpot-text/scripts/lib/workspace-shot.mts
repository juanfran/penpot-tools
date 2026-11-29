/**
 * Open a file in the real Penpot workspace (headless Chromium, JS on) and
 * take a screenshot of what Penpot itself renders. Authentication: the
 * personal access token is added as an `Authorization` header to every request
 * to the instance (the RPC layer accepts it; no session cookie needed).
 */
import { chromium } from 'playwright';
import { BASE_URL, readToken } from './penpot-rpc.mts';

export async function screenshotWorkspace(opts: {
  teamId: string;
  fileId: string;
  pageId: string;
  out: string;
  /** Time for the WASM renderer to load fonts and draw. Default 12s. */
  settleMs?: number;
}): Promise<void> {
  const token = readToken();
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    await context.route(`${BASE_URL}/**`, (route) =>
      route.continue({
        headers: { ...route.request().headers(), authorization: `Token ${token}` },
      }),
    );
    const page = await context.newPage();
    await page.goto(
      `${BASE_URL}/#/workspace?team-id=${opts.teamId}&file-id=${opts.fileId}&page-id=${opts.pageId}`,
    );
    await page.waitForTimeout(opts.settleMs ?? 12000);
    await page.screenshot({ path: opts.out });
  } finally {
    await browser.close();
  }
}
