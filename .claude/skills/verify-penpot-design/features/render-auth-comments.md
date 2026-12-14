# Penpot render and comments behind a CDN

`get_screenshot` should return Penpot's own render and `comments` should
write threads even when a CDN in front of Penpot challenges one route:
design.penpot.app's Cloudflare answers a bot challenge (403, HTML "Just a
moment...", `cf-mitigated: challenge`) to `/api/rpc/command/get-profile`
only. When Penpot's render really is unavailable, the answer must name the
real cause (a proxy page, not the token or `x-client`), and the APPROXIMATE
fallback must draw images, image masks and stacked fills.

## Sub-features

- `render-behind-cdn`: probe retries `get-profile` on `/api/main/methods/`.
- `comments-behind-cdn`: create, reply, delete-thread, `get_comments`.
- `diagnosis`: both routes challenged → proxy message; bad token → token
  message; empty 403 → x-client message (comments).
- `approx-preview`: images, masked image, stacked gradient + image + colour.

## How to get to it (user POV)

- "Check the header with a screenshot", "leave a comment on this board",
  on an instance behind Cloudflare.

## Driving it with ppv

ppv cannot point its MCP at another URL, so drive `apps/mcp/bin/mcp.mjs`
with a stdio client script (`PENPOT_BASE_URL=http://localhost:<proxy>`,
`PENPOT_JOURNAL_DIR` in the evidence dir), modeled on
`apps/mcp/scripts/e2e-live.mts`.

- Stand-in: a small Node proxy in front of `localhost:9101` that answers the
  challenge above to `/api/rpc/command/get-profile` and forwards everything
  else (Host rewritten to `localhost:9101`). A second mode challenges both
  get-profile routes (forces the fallback); a third answers an empty 403
  (Penpot's x-client check). Check with curl: rpc route 403 HTML, methods
  route 200.
- Seed with `ppv mcp write_markup` (an `<img>` with a `file://` src, a div
  with a gradient over a colour, an image masked by a circle via `edit`
  `mask`).
- Through the proxy: `get_screenshot` (caption `Rendered by Penpot`),
  `comments` create / reply / delete-thread, `get_comments`; read the proxy
  log for the route each call took. Through the both-routes proxy:
  `get_screenshot` caption and image, `comments` error text.

Proof run 2026-12-14, `2ef4bd4`, run `20261214-195249-cf-render` (evidence
in `tmp/verify/designer-report/2ef4bd4/A/cf/`).

## Gotchas

- The real Cloudflare may treat headless Chromium loading `render.html`
  differently from the stand-in; only design.penpot.app proves that.
- The approximate preview scales an image layer like `object-fit: cover`;
  Penpot stretches it to the layer's box.
- The render probe still calls an empty 403 a rejected token; `comments`
  calls it the x-client check.
