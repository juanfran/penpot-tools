/**
 * Chromium on the machine's GPU. Headless Chromium draws WebGL on the CPU
 * (SwiftShader) unless told otherwise, and Penpot's wasm renderer is WebGL.
 *
 * The flags are only a request, so the browser is asked what it got: without
 * a hardware WebGL2 it is closed and launched again without them, and the
 * process does not try again.
 *
 * `PENPOT_RENDER_GPU`: `auto` (default; Linux with a render device this user
 * can open, the only setup it was tested on), `on` (also try on macOS and
 * Windows) or `off`.
 */
import { accessSync, constants, readdirSync } from 'node:fs';
import type { Browser } from 'playwright';

const CHECK_TIMEOUT_MS = 5000;

const FLAGS: Partial<Record<NodeJS.Platform, string[]>> = {
  linux: [
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--use-angle=vulkan',
    '--enable-features=Vulkan',
  ],
  darwin: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'],
  win32: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'],
};

function hasRenderDevice(dir = '/dev/dri'): boolean {
  try {
    return readdirSync(dir).some((name) => {
      if (!name.startsWith('renderD')) return false;
      try {
        accessSync(`${dir}/${name}`, constants.R_OK | constants.W_OK);
        return true;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/** The flags to ask for the GPU with, or `null` not to try. */
export function gpuFlags(
  mode = process.env['PENPOT_RENDER_GPU'],
  platform: NodeJS.Platform = process.platform,
  device: () => boolean = hasRenderDevice,
): string[] | null {
  if (mode === 'off') return null;
  if (mode !== 'on' && !(platform === 'linux' && device())) return null;
  return FLAGS[platform] ?? null;
}

/** Source text: a transpiler's helpers do not exist in the page. */
const WEBGL_RENDERER = `(() => {
  const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
  if (!gl) return '';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
})()`;

const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render/i;

async function drawsOnGpu(browser: Browser): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(''), CHECK_TIMEOUT_MS);
  });
  const ask = async (): Promise<string> => {
    const page = await browser.newPage();
    try {
      return await page.evaluate<string>(WEBGL_RENDERER);
    } finally {
      await page.close();
    }
  };
  const asked = ask().catch(() => '');
  const renderer = await Promise.race([asked, late]);
  clearTimeout(timer);
  return renderer !== '' && !SOFTWARE.test(renderer);
}

export type Launch = (args: string[]) => Promise<Browser>;

/** A launcher that uses the GPU when there is one that works. */
export function gpuLauncher(launch: Launch, flags: () => string[] | null = gpuFlags): Launch {
  let works = true;
  return async (args) => {
    const extra = works ? flags() : null;
    if (!extra) return launch(args);
    const browser = await launch([...args, ...extra]).catch(() => null);
    if (browser && (await drawsOnGpu(browser))) return browser;
    await browser?.close().catch(() => undefined);
    const plain = await launch(args);
    works = false;
    return plain;
  };
}
