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

Proof run 2026-12-15, `c1c8e65`, run `20261215-153806-cf-render` (evidence
in `tmp/verify/designer-report/c1c8e65/A/cf/`; proxy `probes/cfproxy.mjs`
with modes `rpc`, `both`, `empty`, `html-nocf`; client `probes/client.mts`,
one MCP process per call list): rpc-route challenge → `Rendered by Penpot`
and comments create / reply / resolve / edit / delete / delete-thread work;
both routes → APPROXIMATE with the proxy diagnosis, images, image mask and
stacked fills match `$P render`; empty 403 → x-client text in both; bad
token → token text. Comments still have no `undo` (a "to take back" call
instead).

Proof run 2026-12-15, `8ca3e6f`, run `20261215-164255-cf-render` (evidence
in `tmp/verify/designer-report/8ca3e6f/A/cf/`; `probes/client2.mts` is
`client.mts` with `JOURNAL=<dir>` to share a journal between processes):
rpc-route challenge → `Rendered by Penpot`, 0 % vs `$P render`; comments
create / reply / resolve / edit / delete-thread, and `undo({writeId})` of
each in the same process and in a fresh one (delete-thread comes back as a
new thread at its old pin, with a warning); a reply someone adds in Penpot
meanwhile → the undo is refused with old → new, nothing sent; a second undo
of the same writeId is refused; comments `dryRun` leaves the journal alone;
the CLI answers a comments writeId with "undo it with the MCP's undo tool".
`html-nocf` (HTML 403 without `cf-mitigated`) also falls back and renders.
Both routes → APPROXIMATE with the proxy diagnosis; images, a circle mask
over an image and stacked gradient + image + colour match the Penpot render
within the compare limit.

- A translucent **image used as the mask layer** is drawn as its box in the
  preview (15 % off the render); the caption says so ("drawn as the mask's
  outline (Penpot uses its alpha)"). Fixture: `seed2.html` in the run.

Proof run 2026-12-15, `9044ad3`, run `20261215-201224-cf` (evidence in
`tmp/verify/designer-report/9044ad3/A/cf/`; proxy `probes/cfproxy.mjs`,
client `probes/client2.mts`, Penpot-side comment dump `probes/cdump.mts`
reading `get-comment-threads` / `get-comments` directly): rpc challenge →
`Rendered by Penpot` (proxy log: rpc 403 then `/api/main/methods/` 200);
comments create + reply, resolve + edit, delete-thread; `undo` of each in
fresh processes (shared `JOURNAL`), delete-thread back as a new thread at
its old pin; a reply from a second MCP session → undo refused, nothing
sent; double undo refused; comments `dryRun` leaves the journal bytes
alone; CLI undo of a comments writeId points to the MCP. `both` → proxy
diagnosis in caption and comments error; `empty` → x-client text; bad
token → token text; `html-nocf` → renders. Approximate preview draws the
image, stacked gradient + image + colour and the circle-masked image; a
translucent image as mask layer is drawn as its box (caption says so).

- The preview and `get_html` draw an image fill with
  `keepAspectRatio: false` as `background-size: cover` (cropped); Penpot
  stretches it to the box (`compare-approx3-diff.png`). An `<img>` imported
  with a box of another ratio shows this.

Proof run 2026-12-15, `284a4b8`, run `20261215-212146-cf` (evidence in
`tmp/verify/designer-report/284a4b8/A/cf/`; proxy `probes/cfproxy.mjs` on
ports 9211-9214 (`rpc`, `both`, `empty`, `html-nocf`), client
`probes/client2.mts`, comment dump `probes/cdump.mts`): rpc challenge →
`Rendered by Penpot`, 0 % vs `$P render` on images, opaque-image mask and
stacked fills (`seed.html`, `seed2.html`); comments create, reply,
resolve + edit, delete-thread, dry run (journal unchanged); fresh-process
undo of each; a colleague's reply (second MCP session) refuses the undo of
the thread's creation; a second undo is refused; CLI points to the MCP.
`both` → APPROXIMATE with the proxy diagnosis, images, opaque-image mask
and stacked fills 0 % vs Penpot; translucent image mask differs (4.7 %,
caption says so); `seed3.html` (blur, inner + drop shadow, dashed stroke,
stroked image, underline) close but offset by a 2 px margin (904×204 for
900×200). `empty` → x-client text; `html-nocf` → renders; bad token →
token text.

- Reverse-order undo of comment writes: undoing a `delete-thread` posts
  thread #N again as #M; a later undo of the write that created #N is
  then refused ("thread #N was deleted since"), leaving #M. Undoing the
  undo (redo of the delete) removes #M.

Proof run 2026-12-15, `ff30c4f`, run `20261215-215837-cf` (evidence in
`tmp/verify/designer-report/ff30c4f/A/cf/` and `cm/`; proxy
`probes/cfproxy.mjs` on 9231-9234 (`rpc`, `both`, `empty`, `html-nocf`);
`probes/client3.mts` is `client2.mts` with `WIDS=<file>` keeping labelled
writeIds across processes, `probes/one.sh <scenario> <label> <tool> <json>
[undo-of-label]` runs one call per fresh MCP process): rpc challenge and
`html-nocf` → `Rendered by Penpot`, 0 % vs `$P render`; `both` → APPROXIMATE
with the proxy diagnosis, images, opaque-image mask, stacked fills
(`seed.html`, `seed2.html`) and stretched / faded / rotated / clipped
images and gradient + image + gradient (`seed4.html`) 0-0.03 % vs Penpot;
translucent image mask 4.7 % (caption says so); `seed3.html` 2 px margin.
Comment undo orders, one fresh process per call: oldest first (refused,
nothing sent, then works once the later writes are undone), mixed, reverse,
multi-op call, delete + delete-thread undone in either order, redo chain
(undo of each undo), an original writeId undone again after its redo (acts
on the re-posted thread, warns). `empty` → x-client text; bad token →
token text (comments and get_screenshot); CLI undo of a comments writeId
points to the MCP.

- A refused comment undo ("#1.2 added by …", "thread #5 was deleted since")
  does not name the later writeId to undo first; an agent retrying in the
  right order succeeds.

Proof run 2026-12-16, `df29ad4`, run `20261215-230530-cf` (evidence in
`tmp/verify/designer-report/df29ad4/A/cf/` and `cm/`; proxy
`probes/cfproxy.mjs` on 9251-9254 (`rpc`, `both`, `empty`, `html-nocf`),
`probes/one.sh` with `BASE=http://localhost:9251`): rpc challenge and
`html-nocf` → `Rendered by Penpot`, 0-0.16 % vs `$P render` (`seed`,
`seed2`, `seed4`); `both` → APPROXIMATE with the proxy diagnosis (caption
and comments error), images, opaque-image mask, stacked fills 0-0.03 %,
translucent image mask 4.7 % (caption says so); `empty` → x-client text in
both; bad token → token text in both. Comments: create / reply / resolve /
edit undone oldest-first (refused, nothing sent) then in reverse; a
multi-op create + reply, delete-thread, undo of the create before the
delete (refused), undo of the delete (re-posted as a new thread), the
create's undo follows it, redo chain; a second MCP session's reply refuses
the undo of the thread's creation; comments `dryRun` leaves the journal
bytes alone; CLI undo of a comments writeId points to the MCP. Every
process tries `/api/rpc/command/get-profile` first (one challenge per
process) and then `/api/main/methods/`.

## Gotchas

- The real Cloudflare may treat headless Chromium loading `render.html`
  differently from the stand-in; only design.penpot.app proves that.
- The approximate preview scales an image layer like `object-fit: cover`;
  Penpot stretches it to the layer's box.
- An empty 403 is now the x-client check in both the render probe and
  `comments` (was a rejected token in the probe before `df2d781`).
- A mask whose mask layer is an opaque image looks right in the preview
  (outline of the image's box); use a translucent image to see the caveat.
