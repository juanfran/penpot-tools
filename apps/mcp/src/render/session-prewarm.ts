/**
 * Start Penpot's render browser in the background on the first tool call of
 * a session that is likely to be followed by a screenshot, so that
 * screenshot does not pay Chromium's start and the render page load
 * (~1.5 s).
 *
 * Triggers: any write tool (the write guide has the agent check its writes
 * with a screenshot), `get_screenshot`, and `get_html` with
 * `includeScreenshot`. Not the server start and not the other reads: a
 * read-only session that never asks for a picture launches nothing.
 * "First" means: while the render browser is not running, so a session that
 * comes back after the browser's idle close (5 min) is warmed again.
 *
 * The triggering call never waits for it: the capability probe, the launch
 * and the page load run beside it, and failures are dropped (the screenshot
 * itself reports them).
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { engine, renderPrewarmEnabled } from '../runtime.ts';
import { renderBrowser } from './browser.ts';
import { canRenderWithPenpot } from './capabilities.ts';
import { prewarmPenpotRenderer } from './penpot-render.ts';

/** Whether a call of `tool` with `args` is likely to be followed by a screenshot. */
export function callWantsRender(
  tool: string,
  args: unknown,
  writeTools: ReadonlySet<string>,
): boolean {
  if (writeTools.has(tool) || tool === 'get_screenshot') return true;
  return (
    tool === 'get_html' &&
    !!args &&
    typeof args === 'object' &&
    (args as { includeScreenshot?: unknown }).includeScreenshot === true
  );
}

let pending = false;

/** Warm the render browser for the current instance and token, unless it runs. */
export function prewarmForSession(): void {
  if (pending || renderBrowser.running || !renderPrewarmEnabled()) return;
  pending = true;
  void engine()
    .then(async (ctx) => {
      const cap = await canRenderWithPenpot(ctx.baseUrl, ctx.token);
      if (cap.ok) await prewarmPenpotRenderer(ctx.baseUrl, ctx.token);
    })
    .catch(() => undefined)
    .finally(() => {
      pending = false;
    });
}

/** Every tool registered on `server` from now on prewarms per {@link callWantsRender}. */
export function withRenderPrewarm(
  server: McpServer,
  writeTools: readonly string[],
  prewarm: () => void = prewarmForSession,
): void {
  const writes = new Set(writeTools);
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  (server as { registerTool: unknown }).registerTool = (
    name: string,
    config: unknown,
    cb: (...a: unknown[]) => unknown,
  ) =>
    register(name, config, (...a: unknown[]) => {
      if (callWantsRender(name, a[0], writes)) prewarm();
      return cb(...a);
    });
}
