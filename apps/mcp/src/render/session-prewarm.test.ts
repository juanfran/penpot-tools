import { describe, expect, it, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { READ_TOOLS, WRITE_TOOLS } from '../server.ts';
import { callWantsRender, withRenderPrewarm } from './session-prewarm.ts';

describe('render prewarm triggers', () => {
  const writes = new Set<string>(WRITE_TOOLS);

  it('every write tool, get_screenshot and get_html with includeScreenshot', () => {
    for (const t of WRITE_TOOLS) expect(callWantsRender(t, {}, writes)).toBe(true);
    expect(callWantsRender('get_screenshot', {}, writes)).toBe(true);
    expect(callWantsRender('get_html', { includeScreenshot: true }, writes)).toBe(true);
  });

  it('no other read', () => {
    expect(callWantsRender('get_html', {}, writes)).toBe(false);
    expect(callWantsRender('get_html', { includeScreenshot: false }, writes)).toBe(false);
    for (const t of READ_TOOLS.filter((t) => t !== 'get_screenshot' && t !== 'get_html')) {
      expect(callWantsRender(t, {}, writes)).toBe(false);
    }
  });

  it('wraps tool callbacks: a triggering call starts the prewarm first', async () => {
    const cbs = new Map<string, (...a: unknown[]) => unknown>();
    const server = {
      registerTool: (name: string, _config: unknown, cb: (...a: unknown[]) => unknown) =>
        cbs.set(name, cb),
    } as unknown as McpServer;
    const order: string[] = [];
    withRenderPrewarm(server, WRITE_TOOLS, () => order.push('prewarm'));
    server.registerTool('edit', {}, async () => {
      order.push('edit');
      return { content: [] };
    });
    server.registerTool('find', {}, async () => {
      order.push('find');
      return { content: [] };
    });
    await cbs.get('find')!({}, {});
    await cbs.get('edit')!({ ops: [] }, {});
    expect(order).toEqual(['find', 'prewarm', 'edit']);
  });

  it('a read-only server never prewarms on its reads', async () => {
    const prewarm = vi.fn();
    const cbs = new Map<string, (...a: unknown[]) => unknown>();
    const server = {
      registerTool: (name: string, _config: unknown, cb: (...a: unknown[]) => unknown) =>
        cbs.set(name, cb),
    } as unknown as McpServer;
    withRenderPrewarm(server, WRITE_TOOLS, prewarm);
    for (const t of ['get_html', 'find', 'lint', 'get_page_overview'])
      server.registerTool(t, {}, async () => ({ content: [] }));
    for (const cb of cbs.values()) await cb({}, {});
    expect(prewarm).not.toHaveBeenCalled();
  });
});
