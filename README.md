# penpot-tools: Penpot MCP server for AI agents

**Let your AI agent design in [Penpot](https://penpot.app/), and turn Penpot designs into code.**

**[Website and one-paste setup](https://juanfran.github.io/penpot-tools/):** copy a prompt into your agent and it installs and configures the MCP for you.

[![MCP server](https://img.shields.io/badge/MCP-server-6e56cf)](https://modelcontextprotocol.io/)
[![Penpot](https://img.shields.io/badge/Penpot-cloud%20%26%20self--hosted-000000)](https://penpot.app/)
[![Node 24](https://img.shields.io/badge/node-24-339933)](https://nodejs.org/)

penpot-tools is an [MCP](https://modelcontextprotocol.io/) (Model Context
Protocol) server that connects [Penpot](https://penpot.app/), the open-source
design tool, to AI coding agents such as Claude Code, Claude Desktop, Cursor,
Windsurf, VS Code and Codex. Your agent can read any board as clean HTML,
JSX or Tailwind, build new screens from HTML, edit existing ones, manage
design tokens and components, and check the result with Penpot's own
renderer. Every change is a native Penpot change you can open, tweak by hand
and undo.

**Design to code** (Penpot → React, Tailwind, HTML/CSS) and **code to design**
(HTML → Penpot layers), on design.penpot.app or your self-hosted Penpot, with
no plugin and no open browser tab.

<p align="center">
  <img src="docs/images/tidewise-light.png" width="49%" alt="Light dashboard designed in Penpot by an AI agent through the penpot-tools MCP server">
  <img src="docs/images/tidewise-dark.png" width="49%" alt="Dark theme of the same dashboard, designed in Penpot by an AI agent with design tokens">
</p>
<p align="center"><sub>Two takes on the same brief, each built end to end by an agent through the MCP: tokens with Light/Dark themes, variant components, flex layouts and SVG artwork. Rendered by Penpot.</sub></p>

## What you can ask for

> _"Implement the selected Penpot board in React with Tailwind."_
>
> _"Create a pricing page in Penpot using our design tokens and Button component."_
>
> _"Change the accent colour token, switch the file to Dark and show me both screens."_
>
> _"Run the design lint on this page and link every hard-coded colour to its token."_

## Why it's different

- **Real Penpot, not flat shapes.** Designs come out the way a designer would
  build them: design tokens with sets and themes, components with variants
  and overrides, flex and grid layouts, library typographies.
- **Your agent already speaks it.** It reads a design as HTML and writes HTML
  back. It doesn't need to know Penpot's file format, and it uses few tokens.
- **It checks its own work.** Screenshots are rendered by your Penpot
  instance, not approximated. A design lint covers untokenized values,
  overflow, contrast and overlaps.
- **Safe to let loose.**
  - Every write can be simulated first with `dryRun`, and undone by its id.
  - It refuses to overwrite layers someone changed since the agent read them.
  - It warns about anything it couldn't do exactly as asked.
  - A read-only mode registers no write tools at all.
- **Works with any Penpot.** design.penpot.app or self-hosted, through the
  normal API with an access token. No plugin and no open browser tab.

## Use cases

- **Penpot to code.** Implement a board in React, Vue, Svelte or plain
  HTML/CSS. The agent gets HTML/JSX/Tailwind with your tokens as CSS
  variables or Tailwind theme utilities, components marked for reuse, icons as
  SVG and a Penpot-rendered screenshot to compare against.
- **Code to design.** Turn HTML, a prototype or a brief into editable Penpot
  boards with flex and grid layout, auto-sized text and real components.
- **Design systems.** Create and sync design tokens (DTCG / Tokens Studio),
  themes such as Light/Dark, variant components and library colours, and
  export them as CSS or a Tailwind v4 theme.
- **Design review.** Lint a page for hard-coded colours, untokenized
  typography, overflow, contrast and overlaps, then fix it in one write.
- **Automation.** Run the same engine headless from the CLI or CI: push
  tokens and icons from your repo into Penpot.

## Quick start

The easiest way is to let your agent do it: copy the prompt for your app from
<https://juanfran.github.io/penpot-tools/>. By hand, you need Node.js 24 or
newer (22.12 works too) and a Penpot account:

**1. Connect your Penpot**

```bash
npx -y penpot-tools-mcp@latest connect
```

A page on your computer asks which Penpot you use (design.penpot.app or your
own), for an access token (it links to where Penpot makes them) and whether
the agent may edit. To change any of it later, run it again or ask your agent
to connect Penpot. Other ways: [connecting to Penpot](docs/connecting-to-penpot.md).

**2. Add the MCP to your agent**

Claude Code:

```bash
claude mcp add penpot --scope user -- npx -y --fetch-retries=0 --fetch-timeout=5000 penpot-tools-mcp@latest
```

Claude Desktop, Cursor or any other MCP client:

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

On Windows, use `"command": "cmd"` and
put `"/c", "npx"` before the other `args`. It takes the newest version on each
start; the two `--fetch` options make it start with the copy it has when npm
cannot be reached, instead of retrying for over a minute. To run it from a
checkout of this repo instead, see
[development](docs/development.md#setup).

**3. Try it**

Ask your agent: _"List my Penpot files"_, then _"Show me a screenshot of the
first page of &lt;file&gt;"_.

## Point at a design with the viewer (optional)

The viewer is a small local web app that renders your Penpot files as HTML
and exports a board as code. The board or layer you select in it is what the agent works
on, so you can say _"implement this"_ without copying ids. Signing in to it
also connects the MCP. It runs from a checkout of this repo:

```bash
pnpm install      # once
pnpm viewer-dev   # http://localhost:3000: sign in with your Penpot URL and token
```

## What the MCP can do

| Read                                             | Write                                                           |
| ------------------------------------------------ | --------------------------------------------------------------- |
| A board or page as HTML/JSX/Tailwind + CSS       | Edit that markup and send it back: only the changes are written |
| Page tree, layer search with selectors           | Import plain HTML as a new board with real Penpot layout        |
| Tokens, themes, library colours and typographies | Move, resize, reorder, group and set properties in bulk         |
| Screenshots rendered by Penpot itself            | Components, variants, overrides, swaps                          |
| Comments, assets, design lint                    | Tokens, sets and themes, library assets, pages, images, undo    |

The full tool reference is in [`apps/mcp/README.md`](apps/mcp/README.md).

## More in the box

- **[CLI](apps/cli/README.md):** the same engine with no agent involved. It
  syncs design tokens (DTCG / Tokens Studio) and SVG icons from your repo
  into Penpot, for example from CI. It can also lint, apply markup, render
  and undo.
- **[Converter](packages/converter/README.md):** Penpot page or layer → HTML
  and CSS, as a library or a CLI.
- **[Viewer](apps/viewer)** and a **[desktop app](apps/electron/README.md)**
  to browse files as HTML and export them as code.

## FAQ

**What is a Penpot MCP server?** A server that speaks the Model Context
Protocol, so an AI agent can call tools that read and write your Penpot files.
penpot-tools is one; Penpot also ships an official one. See the
[comparison](docs/comparison-official-mcp.md) for when to use which.

**Do I need Penpot open in a browser?** No. penpot-tools talks to Penpot's
API with an access token. Headless Chromium is used only for screenshots and
HTML import.

**Does it work with self-hosted Penpot?** Yes. Type its address on the connect
page; self-hosted needs `enable-access-tokens` in `PENPOT_FLAGS`.

**Which AI agents and editors work with it?** Any MCP client that runs a
local (stdio) server: Claude Code, Claude Desktop, Cursor, Windsurf, VS Code,
Codex and others.

**Can the agent break my design?** Every write can be previewed with
`dryRun` and undone by its id, it refuses to overwrite layers someone else
changed since the agent read them, and it only gets editing tools if you allow
it when you connect Penpot.

**Is Penpot a Figma alternative?** Yes: Penpot is an open-source design and
prototyping tool, cloud or self-hosted, built on web standards (SVG, CSS,
HTML), which is why designs map cleanly to code.

## Learn more

- [Architecture](docs/architecture.md): how it works in plain words first,
  then how the apps and packages fit together, with the read and write flows.
- [Connecting to Penpot](docs/connecting-to-penpot.md): instance URL, tokens,
  environment variables and how each tool picks them.
- [MCP reference](apps/mcp/README.md): tools, permissions, configuration.
- [How writes work](docs/write-engine.md) and
  [where we deliberately differ from Penpot](docs/penpot-deviations.md).
- [Comparison with Penpot's official MCP server](docs/comparison-official-mcp.md):
  how the two differ and when to use which.
- [Development](docs/development.md): commands, tests and the live suites
  that check every write against a real Penpot and its editor.

## License

[Mozilla Public License 2.0](LICENSE), the license Penpot uses.
