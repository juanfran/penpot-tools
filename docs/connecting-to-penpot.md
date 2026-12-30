# Connecting to Penpot

Every tool here needs two things: **which Penpot instance** to talk to and an
**access token** for an account on that instance.

| Setting      | What it is                                                      | Example                                   |
| ------------ | --------------------------------------------------------------- | ----------------------------------------- |
| Instance URL | The address you open Penpot at in the browser, nothing after it | `https://design.penpot.app` (the default) |
| Access token | A personal token created in that instance's account settings    | `eyJhbGciOiJBMjU2S1ciLCJlbmMiOi…`         |

### The MCP: its connect page

```bash
npx -y penpot-tools-mcp@latest connect      # from a checkout: node apps/mcp/bin/mcp.mjs connect
```

or ask your agent to connect Penpot (the `connect` tool). A page served from
your own computer asks for the instance, the token and whether the agent may
edit, checks the pair with Penpot, and saves it in
`~/.config/penpot-tools/state.json`, readable only by you. A running MCP uses
it from the next call: no restart. The rest of this page is for the other
tools, and for setting the MCP up without the page.

### 1. Create an access token

1. Open Penpot at the instance you want to use and sign in.
2. Open your profile menu (bottom left) → **Your account** → **Integrations**
   (**Access tokens** before Penpot 2.15).
3. **Create new access token**, give it a name and copy it. Penpot shows it only
   once. Not the MCP key on the same page: that one is for Penpot's own MCP.

A token only works on the instance that created it: a design.penpot.app token
is rejected by `https://penpot.example.com`, and the other way round.

Self-hosted instances must have access tokens turned on: add
`enable-access-tokens` to `PENPOT_FLAGS` on the frontend and backend. Without
it there is nowhere to create one.

### 2. Sign in to the viewer

```bash
pnpm viewer-dev   # http://localhost:3000 → redirects to /login
```

The login screen asks for both settings:

- **Penpot URL**: leave `https://design.penpot.app`, or type your instance.
  `penpot.example.com` becomes `https://penpot.example.com`, `localhost:9001`
  becomes `http://localhost:9001`, and a pasted workspace link or `/api/...`
  URL is cut back to the instance root.
- **Access token**: the token from step 1.

The viewer checks the pair against Penpot before saving it, so a typo shows up
right there (_"Could not reach a Penpot instance at …"_, _"… rejected the
access token"_, _"… does not look like a Penpot instance"_).

**You never write the stored values by hand.** After a successful login the
viewer keeps them in two places:

| Where                               | Names                             | Used by    |
| ----------------------------------- | --------------------------------- | ---------- |
| Browser cookies (httpOnly, 30 days) | `penpot_token`, `penpot_base_url` | The viewer |
| `~/.config/penpot-tools/state.json` | `token`, `baseUrl`                | The MCP    |

To switch instance or token, open `http://localhost:3000/login` again and sign
in with the new pair; both places are overwritten. Switching instance also
clears the MCP's current selection, since those file ids belong to the old
instance.

### 3. Environment variables

Use these for the CLI, for an MCP nobody can open a page for (CI, a server), or to
change what the login screen offers by default. All three tools take the same values.

| Variable          | Value                                                            | Read by                                                                                           |
| ----------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `PENPOT_BASE_URL` | Instance root, e.g. `https://penpot.example.com` (no `/api/...`) | **Viewer**: default for the login screen only. **MCP** and **CLI**: the instance to call.         |
| `PENPOT_TOKEN`    | Access token for that instance                                   | **MCP**: used instead of `state.json`. **CLI**: required (or `PENPOT_EMAIL` + `PENPOT_PASSWORD`). |

The viewer does not read `PENPOT_TOKEN`; it always asks for the token at login.

How each tool picks the instance, first match wins:

| Tool   | Instance URL                                                      | Token                                      |
| ------ | ----------------------------------------------------------------- | ------------------------------------------ |
| Viewer | login cookie → `PENPOT_BASE_URL` → `https://design.penpot.app`    | login cookie                               |
| MCP    | `PENPOT_BASE_URL` → `baseUrl` in `state.json` → design.penpot.app | `PENPOT_TOKEN` → `token` in `state.json`   |
| CLI    | `--base-url` → `PENPOT_BASE_URL` → design.penpot.app              | `PENPOT_TOKEN` → `PENPOT_EMAIL`/`PASSWORD` |

Set both variables together. If you give the MCP `PENPOT_TOKEN` alone, it still
takes the instance from `state.json`, and a token from one instance sent to
another one fails.

Examples:

```bash
# Viewer: pre-fill the login screen with a self-hosted instance
PENPOT_BASE_URL=https://penpot.example.com pnpm viewer-dev

# CLI against a self-hosted instance
PENPOT_BASE_URL=https://penpot.example.com PENPOT_TOKEN=<token> \
  pnpm penpot-to-html --file-id <uuid> --output page.html

# MCP set up in the client's own settings: these win over the connect page (Claude Code)
claude mcp add penpot \
  --env PENPOT_BASE_URL=https://penpot.example.com \
  --env PENPOT_TOKEN=<token> \
  -- npx -y --fetch-retries=0 --fetch-timeout=5000 penpot-tools-mcp@latest
```
