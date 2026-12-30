import { describe, expect, it } from 'vitest';
import { gpuFlags, gpuLauncher } from './gpu.ts';
import type { Browser } from './index.ts';

describe('gpuFlags', () => {
  const yes = () => true;
  const no = () => false;

  it('asks by default only on Linux with a render device', () => {
    expect(gpuFlags(undefined, 'linux', yes)).toContain('--use-angle=vulkan');
    expect(gpuFlags('auto', 'linux', yes)).toContain('--use-angle=vulkan');
    expect(gpuFlags(undefined, 'linux', no)).toBeNull();
    expect(gpuFlags(undefined, 'darwin', yes)).toBeNull();
    expect(gpuFlags(undefined, 'win32', yes)).toBeNull();
  });

  it('`on` asks everywhere it knows how, `off` never', () => {
    expect(gpuFlags('on', 'linux', no)).toContain('--use-angle=vulkan');
    expect(gpuFlags('on', 'darwin', no)).toContain('--use-angle=metal');
    expect(gpuFlags('on', 'win32', no)).toContain('--use-angle=d3d11');
    expect(gpuFlags('on', 'freebsd', yes)).toBeNull();
    expect(gpuFlags('off', 'linux', yes)).toBeNull();
  });
});

describe('gpuLauncher', () => {
  /** `renderer`: what WebGL says it draws on ('' = no WebGL2, Error = the page fails). */
  function setup(renderer: string | Error, launchFails = false) {
    const launches: string[][] = [];
    const closed: string[][] = [];
    const launch = gpuLauncher(
      async (args) => {
        launches.push(args);
        if (launchFails && args.includes('--gpu')) throw new Error('no launch');
        return {
          args,
          close: async () => void closed.push(args),
          newPage: async () => ({
            evaluate: async () => {
              if (renderer instanceof Error) throw renderer;
              return renderer;
            },
            close: async () => undefined,
          }),
        } as unknown as Browser;
      },
      () => ['--gpu'],
    );
    return { launch, launches, closed };
  }

  it('keeps the browser that draws on the GPU', async () => {
    const { launch, launches, closed } = setup('ANGLE (NVIDIA, Vulkan 1.4.312 (NVIDIA GeForce))');
    await launch(['--a']);
    await launch(['--a']);
    expect(launches).toEqual([
      ['--a', '--gpu'],
      ['--a', '--gpu'],
    ]);
    expect(closed).toEqual([]);
  });

  it.each([
    ['SwiftShader', 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)))'],
    ['llvmpipe', 'ANGLE (Mesa, Vulkan 1.3 (llvmpipe (LLVM 19.1.0, 256 bits)))'],
    ['no WebGL2', ''],
    ['a page that fails', new Error('Target crashed')],
  ])('launches without the GPU on %s, and does not ask again', async (_, renderer) => {
    const { launch, launches, closed } = setup(renderer);
    await launch(['--a']);
    await launch(['--a']);
    expect(launches).toEqual([['--a', '--gpu'], ['--a'], ['--a']]);
    expect(closed).toEqual([['--a', '--gpu']]);
  });

  it('launches without the GPU when it cannot start with it', async () => {
    const { launch, launches } = setup('', true);
    await launch(['--a']);
    expect(launches).toEqual([['--a', '--gpu'], ['--a']]);
  });
});
