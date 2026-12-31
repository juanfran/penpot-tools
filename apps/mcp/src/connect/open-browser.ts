/** Opens a link in the user's browser. */
import { spawn } from 'node:child_process';

function opener(): string[] | null {
  const { env, platform } = process;
  if (env['PENPOT_MCP_BROWSER'] === 'none') return null;
  if (platform === 'darwin') return ['open'];
  // not `start`: it is part of cmd.exe, which would read the link's characters
  if (platform === 'win32') return ['rundll32', 'url.dll,FileProtocolHandler'];
  if (env['WSL_DISTRO_NAME']) return ['rundll32.exe', 'url.dll,FileProtocolHandler'];
  return env['DISPLAY'] || env['WAYLAND_DISPLAY'] ? ['xdg-open'] : null;
}

/**
 * Whether the system was asked to open `url` (it does not say if a window
 * showed up, so give the user the link too). `PENPOT_MCP_BROWSER=none`: never.
 */
export function openBrowser(url: string): Promise<boolean> {
  const command = opener();
  if (!command) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn(command[0]!, [...command.slice(1), url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.once('error', () => resolve(false));
    child.once('spawn', () => resolve(true));
    child.unref();
  });
}
