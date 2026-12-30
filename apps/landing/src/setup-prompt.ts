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
const TOKEN_PLACEHOLDER = 'REPLACE_WITH_PENPOT_TOKEN';

const jsonEntry = (rootKey: 'mcpServers' | 'servers', extra = '') => `{
     "${rootKey}": {
       "penpot": {${extra}
         "command": "<absolute path to node>",
         "args": ["<absolute path to penpot-tools>/apps/mcp/bin/mcp.mjs"],
         "env": {
           "PENPOT_TOKEN": "${TOKEN_PLACEHOLDER}",
           "PENPOT_BASE_URL": "<my Penpot address>",
           "PENPOT_MCP_MODE": "read-only"
         }
       }
     }
   }`;

export const clients: Client[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    register: `Run this with the instance URL and absolute paths filled in, but keep the token placeholder:
   claude mcp add penpot --scope user --env PENPOT_TOKEN=${TOKEN_PLACEHOLDER} --env PENPOT_BASE_URL="<my Penpot address>" --env PENPOT_MCP_MODE=read-only -- "<absolute path to node>" "<absolute path to penpot-tools>/apps/mcp/bin/mcp.mjs"
   The user-scoped MCP entry is in ~/.claude.json; direct me to the penpot entry there to replace the placeholder myself.`,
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
    register: `Merge this into the user config (~/.codex/config.toml by default), keeping the token placeholder:
   [mcp_servers.penpot]
   command = "<absolute path to node>"
   args = ["<absolute path to penpot-tools>/apps/mcp/bin/mcp.mjs"]

   [mcp_servers.penpot.env]
   PENPOT_TOKEN = "${TOKEN_PLACEHOLDER}"
   PENPOT_BASE_URL = "<my Penpot address>"
   PENPOT_MCP_MODE = "read-only"
   Use valid TOML string escaping for the paths. If I already use a local secret manager that makes PENPOT_TOKEN available to Codex, omit the placeholder entry and set env_vars = ["PENPOT_TOKEN"] in [mcp_servers.penpot] instead.`,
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
    register: `Add it to the MCP settings of the app I'm using as a local (stdio) server named "penpot": command = the absolute path to node, args = ["<absolute path to penpot-tools>/apps/mcp/bin/mcp.mjs"], and the environment variables PENPOT_TOKEN = ${TOKEN_PLACEHOLDER}, PENPOT_BASE_URL = my Penpot address, and PENPOT_MCP_MODE = read-only. If you don't know where this app keeps its MCP settings, ask me which app it is and look it up.`,
    reload: 'restart the app so it loads the new server',
  },
];

export function setupPrompt(client: Client): string {
  return `Please set up the penpot-tools MCP server for me in ${client.id === 'other' ? 'this app' : client.name}, starting in read-only mode. I'm not very technical: do every step you can yourself, and when I have to do something, explain it in plain words, one step at a time, and wait for me. If you can't run commands on my computer, give me each command to paste into a terminal and tell me how to open one.

1. Check that git and Node.js 24 or newer are installed, and pnpm 10 (if pnpm is missing, install it with: npm install -g pnpm). If git or Node.js is missing or too old, install it or tell me exactly how for my operating system.

2. Download and install penpot-tools in my home folder:
   git clone ${REPO} ~/penpot-tools
   cd ~/penpot-tools
   pnpm mcp:install
   The last command installs only what the server needs, plus a headless browser for screenshots. If ~/penpot-tools already exists, run git pull and pnpm mcp:install in it instead.

3. Ask me which Penpot I use: design.penpot.app (the usual one) or my company's own. If it's my company's, ask me for the address I open it at and keep only the start of it (for example https://penpot.mycompany.com).

4. Prepare the user-level MCP configuration, named "penpot", without my real token:
   ${client.register}
   Use full absolute paths, not ~ (get node's path with "which node", or "where node" on Windows). PENPOT_BASE_URL is the address from step 3 (https://design.penpot.app by default).
   Keep the placeholder or a reference to a secret supplied locally. Don't put secrets in project files or commands. If an existing configuration contains credentials, don't read it into the chat or replace it; guide me through the local edits instead.

5. Help me create a Penpot access token and enter it myself. Tell me to:
   - open Penpot in my browser and sign in,
   - click my profile picture at the bottom left, then "Your account", then "Access tokens",
   - click "Generate new token", name it "AI agent", leave the expiration as it is or pick one, and create it,
   - use the token to replace "${TOKEN_PLACEHOLDER}" directly in the local MCP settings, or enter it in my local secret manager if we used a reference. Penpot shows it only once.
   It must be a regular access token, not an "MCP key". If my company's Penpot has no "Access tokens" section, tell me an administrator has to add enable-access-tokens to PENPOT_FLAGS.

   Never ask me to paste the real token into this chat. Don't read it from my clipboard or settings, print it, or reopen the credential settings after I enter it. Wait for me to confirm that I've entered it.

6. Tell me to ${client.reload}. Run the read-only list_files tool and tell me whether the connection works. Leave editing disabled unless I explicitly ask to enable it. If the check fails, explain how I can verify the instance URL and token locally without sharing the token.`;
}
