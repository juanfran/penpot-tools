// The prompt a visitor copies into their AI agent so it installs and
// configures the penpot-tools MCP server for them. One variant per client:
// only the "register the server" step differs.

export interface Client {
  id: string;
  name: string;
  /** How to register the MCP server in this client, as instructions to the agent. */
  register: string;
  /** What the user does after the config is written so the client loads it. */
  reload: string;
}

/** The package published by CI from this repo (`apps/mcp/npm`). */
const RUN = 'npx -y penpot-tools-mcp@latest';

/**
 * The same as the server an app starts: without the options npx retries for
 * over a minute when npm cannot be reached, and only then runs its own copy.
 */
const ARGS = ['-y', '--fetch-retries=0', '--fetch-timeout=5000', 'penpot-tools-mcp@latest'];
export const START = `npx ${ARGS.join(' ')}`;
export const ARGS_TEXT = ARGS.map((a) => JSON.stringify(a)).join(', ');

const jsonEntry = (rootKey: 'mcpServers' | 'servers', extra = '') => `{
     "${rootKey}": {
       "penpot": {${extra}
         "command": "npx",
         "args": [${ARGS_TEXT}]
       }
     }
   }`;

/** Apps opened from an icon do not get the PATH a terminal has. */
const ON_WINDOWS = `On Windows use "command": "cmd" and "args": ["/c", "npx", ${ARGS_TEXT}].`;
const DESKTOP_PATH = `${ON_WINDOWS}
   If Node.js comes from Homebrew or a version manager (nvm, fnm, volta, asdf…), the app may not find it: use the absolute path of npx as "command" and add "env": { "PATH": "<the folder npx is in>:/usr/bin:/bin" }.`;

export const clients: Client[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    register: `Run: claude mcp add penpot --scope user -- ${START}
   On Windows: claude mcp add penpot --scope user -- cmd /c ${START}`,
    reload: 'restart Claude Code (or run /mcp) so it loads the new server',
  },
  {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    register: `Add a "penpot" entry to Claude Desktop's config file, keeping any servers already in it. The file is ~/Library/Application Support/Claude/claude_desktop_config.json on macOS and %APPDATA%\\Claude\\claude_desktop_config.json on Windows (create it if it doesn't exist):
   ${jsonEntry('mcpServers')}
   ${DESKTOP_PATH}`,
    reload: 'quit Claude Desktop completely and open it again',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    register: `Add a "penpot" entry to ~/.cursor/mcp.json, keeping any servers already in it (create the file if it doesn't exist):
   ${jsonEntry('mcpServers')}
   ${DESKTOP_PATH}`,
    reload: 'open Cursor Settings → MCP and check that "penpot" is enabled',
  },
  {
    id: 'vscode',
    name: 'VS Code',
    register: `Add a "penpot" entry to my VS Code user MCP configuration (the file the "MCP: Open User Configuration" command opens), keeping any servers already in it:
   ${jsonEntry('servers', '\n         "type": "stdio",')}
   ${DESKTOP_PATH}`,
    reload: 'reload VS Code and start the "penpot" server from the MCP view if it is not running',
  },
  {
    id: 'codex',
    name: 'Codex',
    register: `Run: codex mcp add penpot -- ${START}
   On Windows: codex mcp add penpot -- cmd /c ${START}
   If that command isn't available, merge this into the user config (~/.codex/config.toml by default) instead:
   [mcp_servers.penpot]
   command = "npx"
   args = [${ARGS_TEXT}]
   startup_timeout_sec = 60`,
    reload: 'start a new Codex session so it loads the new server',
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    register: `Add a "penpot" entry to ~/.codeium/windsurf/mcp_config.json, keeping any servers already in it (create the file if it doesn't exist):
   ${jsonEntry('mcpServers')}
   ${DESKTOP_PATH}`,
    reload: 'refresh the MCP servers in Windsurf (Cascade → MCP servers)',
  },
  {
    id: 'other',
    name: 'Other',
    register: `Add it to the MCP settings of the app I'm using as a local (stdio) server named "penpot": command = npx, args = [${ARGS_TEXT}]. If you don't know where this app keeps its MCP settings, ask me which app it is and look it up.
   ${DESKTOP_PATH}`,
    reload: 'restart the app so it loads the new server',
  },
];

export function setupPrompt(client: Client): string {
  return `Please set up the penpot-tools MCP server for me in ${client.id === 'other' ? 'this app' : client.name}. I'm not very technical: do every step you can yourself, and when I have to do something, explain it in plain words, one step at a time, and wait for me. If you can't run commands on my computer, give me each command to paste into a terminal and tell me how to open one.

1. Check that Node.js 22.12 or newer is installed (node --version). If it is missing or too old, install the current LTS version, or send me to https://nodejs.org to download the installer and tell me what to click. Nothing else is needed.

2. Connect my Penpot. Run this on my own computer (not in a sandbox or a remote machine):
   ${RUN} connect
   It opens a page in my browser where I choose my Penpot, paste an access token (the page explains how to get one) and decide whether you may edit my designs. It waits until I finish, so run it in the background if your commands have a time limit, and give me the link it prints in case no page opens. It ends with "Connected to …".
   Never ask me for the token in this chat, and don't look for it in my files or clipboard. If this step isn't possible from here, skip it: after step 4, call the server's "connect" tool, which opens the same page.

3. Add the server, named "penpot", to my user-level MCP settings:
   ${client.register}
   If there is already a "penpot" server from an earlier install (it runs a file in a penpot-tools folder), replace it, without showing me or repeating the token it may contain.

4. Tell me to ${client.reload}. Then run its list_files tool and tell me whether the connection works. If it says Penpot is not connected, call its "connect" tool.`;
}
