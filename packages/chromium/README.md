# @penpot-tools/chromium

One headless Chromium per set of launch flags, shared by every user in the
process: html-to-penpot (import measurement), penpot-text (text measurement)
and the MCP (Penpot renders, converter preview).

```ts
import { sharedChromium, closeAllChromium } from '@penpot-tools/chromium';

const chromium = sharedChromium();

const out = await chromium.use(async (browser) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    // … routes, pages: everything in your own context
  } finally {
    await context.close();
  }
});

chromium.onClose(() => {
  /* drop contexts/pages you keep between calls */
});
await chromium.close(); // done (tests, CLIs): closes it unless another user holds it
await closeAllChromium(); // shutdown
```

- **Lazy.** Nothing launches until a user asks for the browser.
- **Downloaded when missing.** After `autoInstallChromium()` (the MCP) it is
  downloaded in the background, and a launch that needs it waits
  (`src/install.ts`). Without it, a missing browser is Playwright's error.
- **Contexts are never shared.** Each user opens its own BrowserContext
  (routing, JS on/off, viewport, cookies, storage and HTTP cache are per
  context), so sharing the browser keeps each user's isolation.
- **Flags are per browser.** `args` are Chromium command-line flags, which
  apply to the whole browser; users with different flags get different
  browsers. `--font-render-hinting=none` (Penpot's exporter flag, used by the
  MCP renders) changes glyph advances, so measurement (default flags) never
  shares a browser with renders.
- **GPU.** `gpu: true` asks for the machine's GPU and keeps it only if WebGL2
  runs on it (`src/gpu.ts`, `PENPOT_RENDER_GPU`); after a crash the next
  browser draws on the CPU. Only the MCP's render browser asks.
- **Captures retried once.** `captureWithRetry(() => page.screenshot(…))`
  (`src/capture.ts`): Chromium under load now and then answers "Unable to
  capture screenshot" and works right after. Every capture goes through it.
- **Idle close.** A browser closes once no user has held it (`use`, or
  `retain`/`release`) for 5 minutes (`DEFAULT_IDLE_CLOSE_MS`); the next use
  launches it again. Users that keep contexts or pages between calls drop
  them in `onClose` (also called on a crash).
- **Exit.** The browsers close on `beforeExit`; `closeAllChromium()` closes
  them on shutdown.

`ChromiumPool` (an injectable launcher and idle period) is what the unit tests
drive; `sharedChromium` uses the process-wide pool.
