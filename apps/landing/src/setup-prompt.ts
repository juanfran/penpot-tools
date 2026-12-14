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

const REPO = 'https://github.com/juanfran/penpot-tools.git';

const jsonEntry = (rootKey: 'mcpServers' | 'servers', extra = '') => `{
     "${rootKey}": {
       "penpot": {${extra}
         "command": "<absolute path to node>",
         "args": ["<absolute path to penpot-tools>/apps/mcp/bin/mcp.mjs"],
         "env": {
           "PENPOT_TOKEN": "<my token>",
           "PENPOT_BASE_URL": "<my Penpot address>"
         }
       }
     }
   }`;

export const clients: Client[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    register: `Run, with my values filled in:
   claude mcp add penpot --scope user --env PENPOT_TOKEN=<my token> --env PENPOT_BASE_URL=<my Penpot address> -- node <absolute path to penpot-tools>/apps/mcp/bin/mcp.mjs`,
    reload: 'restart Claude Code (or run /mcp) so it loads the new server',
  },
  {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    register: `Add a "penpot" entry to Claude Desktop's config file, keeping any servers already in it. The file is ~/Library/Application Support/Claude/claude_desktop_config.json on macOS and %APPDATA%\\Claude\\claude_desktop_config.json on Windows (create it if it doesn't exist):
   ${jsonEntry('mcpServers')}`,
    reload: 'quit Claude Desktop completely and open it again',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    register: `Add a "penpot" entry to ~/.cursor/mcp.json, keeping any servers already in it (create the file if it doesn't exist):
   ${jsonEntry('mcpServers')}`,
    reload: 'open Cursor Settings → MCP and check that "penpot" is enabled',
  },
  {
    id: 'vscode',
    name: 'VS Code',
    register: `Add a "penpot" entry to my VS Code user MCP configuration (the file the "MCP: Open User Configuration" command opens), keeping any servers already in it:
   ${jsonEntry('servers', '\n         "type": "stdio",')}`,
    reload: 'reload VS Code and start the "penpot" server from the MCP view if it is not running',
  },
  {
    id: 'codex',
    name: 'Codex',
    register: `Run, with my values filled in:
   codex mcp add penpot --env PENPOT_TOKEN=<my token> --env PENPOT_BASE_URL=<my Penpot address> -- node <absolute path to penpot-tools>/apps/mcp/bin/mcp.mjs
   If that command is not available, add a [mcp_servers.penpot] table to ~/.codex/config.toml with the same command, args and env.`,
    reload: 'start a new Codex session so it loads the new server',
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    register: `Add a "penpot" entry to ~/.codeium/windsurf/mcp_config.json, keeping any servers already in it (create the file if it doesn't exist):
   ${jsonEntry('mcpServers')}`,
    reload: 'refresh the MCP servers in Windsurf (Cascade → MCP servers)',
  },
  {
    id: 'other',
    name: 'Other',
    register: `Add it to the MCP settings of the app I'm using as a local (stdio) server named "penpot": command = the absolute path to node, args = ["<absolute path to penpot-tools>/apps/mcp/bin/mcp.mjs"], and the environment variables PENPOT_TOKEN = my token and PENPOT_BASE_URL = my Penpot address. If you don't know where this app keeps its MCP settings, ask me which app it is and look it up.`,
    reload: 'restart the app so it loads the new server',
  },
];

export function setupPrompt(client: Client): string {
  return `Please set up the penpot-tools MCP server for me in ${client.id === 'other' ? 'this app' : client.name}, so you can read and edit my Penpot designs. I'm not very technical: do every step you can yourself, and when I have to do something, explain it in plain words, one step at a time, and wait for me. If you can't run commands on my computer, give me each command to paste into a terminal and tell me how to open one.

1. Check that git and Node.js 24 or newer are installed, and pnpm 10 (if pnpm is missing, install it with: npm install -g pnpm). If git or Node.js is missing or too old, install it or tell me exactly how for my operating system.

2. Download and install penpot-tools in my home folder:
   git clone ${REPO} ~/penpot-tools
   cd ~/penpot-tools
   pnpm install
   pnpm --filter @penpot-tools/mcp exec playwright install chromium
   If ~/penpot-tools already exists, run git pull and pnpm install in it instead.

3. Ask me which Penpot I use: design.penpot.app (the usual one) or my company's own. If it's my company's, ask me for the address I open it at and keep only the start of it (for example https://penpot.mycompany.com).

4. Help me create a Penpot access token. Tell me to:
   - open Penpot in my browser and sign in,
   - click my profile picture at the bottom left, then "Your account", then "Access tokens",
   - click "Generate new token", name it "AI agent", leave the expiration as it is or pick one, and create it,
   - copy the token and paste it here (Penpot shows it only once).
   It must be a regular access token, not an "MCP key". If my company's Penpot has no "Access tokens" section, tell me an administrator has to add enable-access-tokens to PENPOT_FLAGS.

5. Register the server, named "penpot":
   ${client.register}
   Use full absolute paths, not ~ (get node's path with "which node", or "where node" on Windows). PENPOT_BASE_URL is the address from step 3 (https://design.penpot.app by default).

6. Tell me to ${client.reload}. Then check it works by listing my Penpot files with the penpot tools, and suggest something I could ask you to do with one of them.

Don't repeat my token back in your answers. If something fails, explain what went wrong in plain words and how we fix it.`;
}
