# penpot-tools-mcp

MCP server that connects [Penpot](https://penpot.app), the open-source design
tool, to Claude, Cursor, VS Code, Codex and other AI agents. Your agent reads
designs as HTML, React or Tailwind, builds and edits screens as real Penpot
layers (tokens, components, flex and grid layout), and checks its work with
Penpot's own renderer. No plugin and no open browser tab.

**Easiest way to set it up:** copy the prompt for your app from
<https://juanfran.github.io/penpot-tools/> and paste it into your agent.

## By hand

You need [Node.js](https://nodejs.org) 24 or newer (22.12 works too) and a Penpot account.

1. Add the server to your app. Claude Code:

   ```bash
   claude mcp add penpot --scope user -- npx -y --fetch-retries=0 --fetch-timeout=5000 penpot-tools-mcp@latest
   ```

   Claude Desktop, Cursor, Windsurf and others:

   ```json
   {
     "mcpServers": {
       "penpot": {
         "command": "npx",
         "args": ["-y", "--fetch-retries=0", "--fetch-timeout=5000", "penpot-tools-mcp@latest"]
       }
     }
   }
   ```

   On Windows, use `"command": "cmd"` and put `"/c", "npx"` before the other
   `args`.

2. Connect Penpot: ask your agent to "connect Penpot", or run

   ```bash
   npx -y penpot-tools-mcp@latest connect
   ```

   A page on your computer asks which Penpot you use (design.penpot.app or
   your own), for an access token, and whether the agent may edit. The token is
   saved on your computer and only sent to your Penpot.

It updates itself: `@latest` takes the newest version on each start
(without a connection, the `--fetch` options make it start at once with the
copy it has). The browser it draws screenshots with (~100 MB) downloads the
first time.

Tools, settings and how it works:
[documentation](https://github.com/juanfran/penpot-tools/blob/main/apps/mcp/README.md).

penpot-tools is an independent project, not affiliated with Penpot or Kaleidos.
License: MPL-2.0. The source is at
[github.com/juanfran/penpot-tools](https://github.com/juanfran/penpot-tools);
the licenses of the packages bundled in it are in `THIRD_PARTY_LICENSES.txt`.
