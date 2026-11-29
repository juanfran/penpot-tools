/**
 * Drives the real headless Chromium to prove the measurement sandbox holds:
 * LLM-authored markup never runs scripts and never reaches the network,
 * while fonts from the allowlist still load.
 */
import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MeasuredNode } from '../types';
import { measureHtml } from './headless';

interface RecordingServer {
  origin: string;
  hits: string[];
  close: () => Promise<void>;
}

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** A monospace TTF from the system, so the font test runs offline. */
const FONT_CANDIDATES = [
  '/usr/share/fonts/liberation/LiberationMono-Regular.ttf',
  '/usr/share/fonts/TTF/DejaVuSansMono.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf',
  '/usr/share/fonts/dejavu/DejaVuSansMono.ttf',
  '/System/Library/Fonts/Menlo.ttc',
];
const FONT_PATH = FONT_CANDIDATES.find((p) => existsSync(p));

async function startServer(): Promise<RecordingServer> {
  const hits: string[] = [];
  const server: Server = createServer((req, res) => {
    hits.push(req.url ?? '');
    if (req.url?.startsWith('/fonts/') && FONT_PATH) {
      res.writeHead(200, { 'content-type': 'font/ttf', 'access-control-allow-origin': '*' });
      res.end(readFileSync(FONT_PATH));
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png', 'access-control-allow-origin': '*' });
    res.end(PNG_1PX);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    hits,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function byName(nodes: MeasuredNode[], name: string): MeasuredNode {
  const node = nodes.find((n) => n.dataAttrs['data-name'] === name);
  if (!node) throw new Error(`no node named ${name}`);
  return node;
}

let target: RecordingServer;
let penpot: RecordingServer;

beforeAll(async () => {
  target = await startServer();
  penpot = await startServer();
});

afterAll(async () => {
  await target.close();
  await penpot.close();
});

describe('measurement sandbox', () => {
  it('never runs <script> content', async () => {
    const { nodes, warnings } = await measureHtml({
      autoLoadFonts: false,
      html: `<div data-name="Root" style="width:300px;">
        <div id="box" data-name="Box" style="width:100px; height:20px; background:#000;"></div>
        <script>
          document.getElementById('box').style.width = '999px';
          new Image().src = '${target.origin}/beacon-script';
        </script>
      </div>`,
    });
    expect(byName(nodes, 'Box').rect.width).toBe(100);
    expect(target.hits).not.toContain('/beacon-script');
    expect(warnings.join('\n')).toMatch(/Removed 1 <script>/);
  });

  it('never runs a <script> nested in inline SVG', async () => {
    // SVG scripts are parsed in a foreign-content context; same outcome.
    const { nodes } = await measureHtml({
      autoLoadFonts: false,
      html: `<div data-name="Root" style="width:300px;">
        <div id="box2" data-name="Box" style="width:100px; height:20px; background:#000;"></div>
        <svg><script>document.getElementById('box2').style.width = '999px';</script></svg>
      </div>`,
    });
    expect(byName(nodes, 'Box').rect.width).toBe(100);
  });

  it('never runs onerror= / onload= handlers', async () => {
    const { nodes, warnings } = await measureHtml({
      autoLoadFonts: false,
      html: `<div data-name="Root" style="width:300px;">
        <img data-name="Img" src="${target.origin}/broken.png" style="width:10px; height:10px;"
             onerror="this.style.width='500px'; new Image().src='${target.origin}/beacon-onerror'">
        <img data-name="Ok" src="data:image/png;base64,${PNG_1PX.toString('base64')}"
             style="width:10px; height:10px;" onload="this.style.width='600px'">
      </div>`,
    });
    expect(byName(nodes, 'Img').rect.width).toBe(10);
    expect(byName(nodes, 'Ok').rect.width).toBe(10);
    expect(target.hits).toEqual([]);
    expect(warnings.join('\n')).toMatch(/inline event handler\(s\) \(onerror, onload\)/);
  });

  it('never lets a request reach a local server', async () => {
    const { warnings, blockedRequests } = await measureHtml({
      autoLoadFonts: false,
      network: { penpotBaseUrl: penpot.origin },
      html: `<div data-name="Root" style="width:300px;">
        <img data-name="Img" src="${target.origin}/img.png" style="width:10px; height:10px;">
        <div data-name="Bg" style="width:10px; height:10px; background-image:url(${target.origin}/bg.png)"></div>
        <link rel="stylesheet" href="${target.origin}/style.css">
        <style>@import url(${target.origin}/import.css); @font-face { font-family: X; src: url(${target.origin}/font.woff2); }</style>
        <div data-name="Fx" style="font-family:X">x</div>
        <iframe src="${target.origin}/frame"></iframe>
        <a data-name="Link" href="${target.origin}/link" style="display:block">l</a>
        <img data-name="PenpotApi" src="${penpot.origin}/api/rpc/command/update-file" style="width:10px; height:10px;">
      </div>`,
    });
    expect(target.hits).toEqual([]);
    expect(penpot.hits).toEqual([]);
    expect(blockedRequests).toContain(`${target.origin}/img.png`);
    expect(blockedRequests).toContain(`${target.origin}/bg.png`);
    expect(blockedRequests).toContain(`${penpot.origin}/api/rpc/command/update-file`);
    expect(warnings).toContain(
      warnings.find((w) => w.startsWith(`blocked request to ${target.origin}/img.png`)),
    );
  });

  it.skipIf(!FONT_PATH)('still loads fonts from the Penpot instance allowlist', async () => {
    const html = `<div data-name="Root" style="width:600px;">
      <span data-name="Text" style="display:inline-block; font-family:'SandboxMono'; font-size:20px;">iiiiiiiiii</span>
    </div>`;
    const fontsCss = `@font-face { font-family: 'SandboxMono'; src: url(${penpot.origin}/fonts/mono.ttf); }`;

    const allowed = await measureHtml({
      html,
      fontsCss,
      network: { penpotBaseUrl: penpot.origin },
    });
    expect(penpot.hits).toContain('/fonts/mono.ttf');
    expect(allowed.blockedRequests).toEqual([]);

    penpot.hits.length = 0;
    const blocked = await measureHtml({
      html,
      fontsCss,
      network: { penpotBaseUrl: target.origin },
    });
    expect(penpot.hits).toEqual([]);
    expect(blocked.blockedRequests).toEqual([`${penpot.origin}/fonts/mono.ttf`]);

    // Monospace "i" is much wider than the fallback's: the font really applied.
    const wide = byName(allowed.nodes, 'Text').rect.width;
    const narrow = byName(blocked.nodes, 'Text').rect.width;
    expect(wide).toBeGreaterThan(narrow * 1.5);
  });
});
