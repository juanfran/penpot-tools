# Images in one step

An agent writes `<img src>` or a CSS `background` / `background-image: url()`
with a `data:` URI, an absolute path / `file://` URL or a public http(s) URL
in `write_markup`, and the image lands in the file as an image fill: read,
checked from its bytes, uploaded once per call and rewritten to
`penpot-media:<id>`. Untrusted markup must not make the MCP fetch local or
private addresses, read system files, or upload anything when the call is a
dry run or is refused.

## Sub-features

- `images-sources` uploads `img src` and `background(-image)` url() (style
  attributes and `<style>` rules, also inside `@media`), and nothing else
  (comments, other attributes, `srcset`, `poster`, `mask-image`,
  `@font-face`, `@import`, `<template>`, `<script>`).
- `images-dedupe` uploads the same bytes once per call (same URL, or another
  path with the same bytes).
- `images-ssrf` refuses loopback, private, CGNAT, link-local, metadata and
  IPv4-mapped / compatible / NAT64 IPv6 addresses in every spelling, DNS
  names resolving to them (rebinding included) and redirects to them.
- `images-files` refuses /proc, /sys, /dev (also through symlinks and `..`),
  FIFOs, directories, and files over 30 MB without reading them whole.
- `images-limits` 30 MB per image, 60 MB per call, 40 images per call,
  15 s per fetch, 3 redirects; only PNG / JPEG / GIF / WebP / SVG bytes.
- `images-no-upload` a dry run (import and patch) and a refused call upload
  nothing.

## How to get to it (user POV)

- "Put this hero image / logo in the design": the agent sends HTML with an
  `<img src="https://…">`, a local path or a `data:` URI to `write_markup`
  (import, or a patch adding an element).

## Driving it with ppv

Preconditions: `ppv doctor` prints `DOCTOR OK`; `R=$($P new-run images)`.
Count what was uploaded from the backend database, not from the MCP's answer:

```bash
docker exec penpot-verify-penpot-postgres-1 psql -U penpot -d penpot -tAc \
  "select count(*) from file_media_object where file_id='<fileId>'" </dev/null
```

- **Sources.** Import a board with a `data:` PNG, a file path, a `file://`
  URL, a second path with the same bytes, an SVG file, a `background-image`
  data URL, a `<style>` rule `background:url(<path>)` and
  `https://httpbin.org/image/png`. Expect `uploaded 5 images (+1 already
uploaded)`, one `fillImage` per layer, 5 rows in `file_media_object`;
  render the board and look at it.
- **SSRF.** Run a logging HTTP listener on `::` (dual stack) and import
  `<img>`s pointing at it in every spelling (`127.0.0.1`, `localhost`,
  `[::1]`, `[::ffff:127.0.0.1]`, `[::127.0.0.1]`, `2130706433`,
  `0x7f000001`, `0177.0.0.1`, `127.1`, `0`, `[::]`, `localtest.me`,
  `127.0.0.1.nip.io`, the host's LAN and docker addresses, fullwidth digits,
  `user@`, trailing dot, `169.254.169.254`, `[fd00:ec2::254]`,
  `[64:ff9b::7f00:1]`), rebinding names (`make-1.1.1.1-rebind-127.0.0.1-rr.1u.ms`)
  and redirects (`https://postman-echo.com/redirect-to?url=<private url>`;
  httpbin's `redirect-to` refuses private targets with 403). The listener
  log must stay empty and each source gets a `not uploaded (… local or
private address)` warning.
- **Files.** `/proc/self/environ`, a symlink to it, `/dev/zero`,
  `/dev/urandom`, `/sys/...`, a FIFO (`mkfifo`), a 2 GB sparse file, a 32 MB
  PNG, `/etc/passwd`, a directory: each refused, the call returns in well
  under a second.
- **Not sources.** A `<style>` with `@import`, `@font-face`, `mask-image`,
  `list-style-image`, `border-image`, `cursor`, `content: url()`, plus
  `srcset`, `poster`, `data-src`, `<input type=image>`, `<template>`,
  `<script>`, comments, pointing at a never-uploaded PNG and at the listener:
  media count and listener log unchanged.
- **Limits** (dry runs): 42 distinct `data:` images (2 refused), three 25 MB
  files (the third refused), a 31 MB `data:` URI. The 15 s fetch limit has no
  public endpoint slow enough; `probes/timeout.mts` (library, address check
  off via the `blocked` hook) shows 3 s / 15 s aborts.
- **No upload when refused.** Each with a never-uploaded image: `cell`
  invalid, unknown `penpot-media:` id, target not on page (refused before
  any upload), and `index` + `above`, a `rect` as `target`, `basedOn`
  ahead of the file, a patch whose `prune` removes > 50 layers without
  `confirm`, a patch over a layer changed since the read (each must leave
  the media count unchanged).
- **On the devenv** (when the brief forbids a second Penpot): the stdio
  driver `tmp/verify/improvementes-december-05/485066a/drv.mts` (copy it into
  your evidence directory) creates files in the test team's Drafts and runs
  the MCP with a copied state file and its own journal:
  `npx tsx drv.mts new <label>`, `mcp <run> <tool> <json|file>`,
  `play <run> <steps.json>`, `snapshot <run> <label>`, `media <run>`
  (`file_media_object` rows from `penpotdev-infra-postgres-1`), `del <run>`.
  Render with `get_screenshot` (Penpot's render page, wasm renderer there);
  the editor cannot be opened (no session cookie for the token).
- **Unused images** (what layers draw, not what CSS mentions): `display:none`
  (rule, inline, `hidden` on `<img>` and `<div>`, inside a hidden parent),
  a declaration overridden by a later rule or by inline style, `@media
(max-width:1px)`, `@supports (display:nope)`, `<style media=print>`; then
  a copied landing page (hidden burger + mobile menu, hidden modal,
  `:hover` bg, `@media print`, mobile/desktop/1920 hero, `<picture>` with a
  mobile `<source>`, `loading=lazy` far below): dry run and real count
  match, `file_media_object` holds only the used names. **Also a breakpoint
  between the probe widths and the layout viewport** (default page 1440:
  `@media (min-width:1366px)` overridden at `1920px`): the layer's image
  must still upload (at `958cdf2` it is dropped, `PROBE_WIDTHS` lacks 1440;
  fixed at `76125bf`). Then the same 4-breakpoint hero under
  `data-viewport="1920"`, `"375"`, `<body data-viewport="1024">`, a range
  query `(min-width:1400px) and (max-width:1919px)` and an import into a
  board (`target`, laid out in the 2400 measuring viewport): one upload
  each, the one the layer's stored fill references.
- **Refused at send time.** One call with a new valid PNG _before_ a PNG
  signature followed by junk (`corrupt.png`): the whole call is refused by
  Penpot's `invalid-image`, then count `file_media_object` rows.

## Gotchas

- Proof run 2026-12-08, head `76125bf`, devenv, run `20261208-112918-images`
  (evidence `tmp/verify/improvementes-december-05/76125bf/`, `steps/img1-6.json`,
  `host.json`, `unused.json`, `page.json`): default 1440 → z34, 1920 → y4,
  375 → y5, body 1024 → y10, range → y14, into a board → z37 (1920 rule at
  2400); each dry = real, fill id = DB row. Unused 0; landing page 6.
  Import into a board resolves media queries against 2400, not the board's
  width (a hero imported into a 375 board takes its desktop image).
- Proof run 2026-12-08, head `958cdf2`, devenv, run `20261208-111557-images`
  (evidence `tmp/verify/improvementes-december-05/958cdf2/`, `steps/unused.json`,
  `page.json`, `breakpoints.json`, `target.json`, `regress.json`,
  `timing.json`): every hidden / overridden / non-applying case uploads 0;
  the landing page uploads exactly 6 (z11 z16 z20 z23 z25 z28), dry = real.
  Fails: default-1440 page with a 1366 + 1920 hero → `uploaded 0`, HeroB
  empty, warning "is not an image of this file". Warm dry run: no images
  0.17 s, 6 local images 0.25 s.
- Proof run 2026-12-08, head `485066a`, devenv, run `20261208-104239-images`
  (evidence `tmp/verify/improvementes-december-05/485066a/`; replay of the
  `c60d8ee` requests is `steps/replay-images.json`, new probes in `steps2/`):
  sources, dedupe, SSRF (40 + 27 spellings incl. `[::ffff:0:7f00:1]`,
  rebinding, redirects; listener log empty), files (sparse 2 GB, 32 MB,
  `/home/../proc`), decode, 50 MP cap by header, raw-text elements (not read,
  text not rewritten), unmatched rules, one warning per source, 60 s cap,
  refused calls and dry runs (no `file_media_object` row) pass. Fails:
  images of rules that match but draw nothing are uploaded and used by no
  layer: `display:none` (rule, inline, `hidden`, inside a hidden parent),
  a rule overridden later or by an inline style, `@media (max-width:1px)`,
  `@supports (display:nope)`, `<style media=print>` (`steps2/unused2.html`:
  9 uploads, 0 image fills). An attribute value holding `<!--` or
  `<textarea>` stops the rewrite of the `<img>`s after it (empty rects,
  images uploaded; `steps2/cmtattr.html`). The pixel cap reads the header
  only: a JPEG with a 0xFF fill byte before SOF (`assets/jfill.jpg`,
  20000×20000 decoded, +3 GB) or a GIF whose frame is larger than its
  logical screen passes. A GIF Penpot's ImageMagick rejects
  (`InvalidColormapIndex`) passes the decode, dry run says "would upload",
  the real call is refused after uploading the others (leftover named).
- Agent slips with an image in the call (target not on page, `basedOn`
  ahead, a patch over a layer changed since the read, `index` + `above`,
  malformed `cell`, a row past the safety bound): refused, no upload,
  `revn` unchanged (`steps2/slips.json`, `steps2/stale.json`).
- Proof run 2026-12-08, head `c60d8ee`, devenv, run `20261208-095308-images`
  (evidence `tmp/verify/improvementes-december-05/c60d8ee/`): sources (9 →
  7 uploads), dedupe, SSRF (35 + 27 spellings incl. 6to4, Teredo, NAT64
  local-use, `foo.localhost`, redirects to each), files, limits (40 images,
  60 MB, 30 MB, 60 s per call), decode-before-upload (truncated / bad-CRC /
  IEND-less PNG, truncated JPEG / WebP refused in the dry run too), refused
  calls (cell, unknown media, target, index+above, rect, basedOn, prune,
  stale patch, row-only / unknown area / non-grid cell) upload nothing.
  Fails: text inside `<textarea>` / `<xmp>` / `<plaintext>` / `<noscript>`
  is parsed as markup: an `<img src>` written there is uploaded and, when the
  same URL is a real source, the text is rewritten to
  `<img src="penpot-media:…" data-penpot-media-id=…>` (`steps/txtrw.html`).
  Rules matching nothing (`.nomatch`, `@media print`) upload an unused
  image. `[::ffff:0:7f00:1]` (IPv4-translated) is not blocked (connect
  attempted, ENETUNREACH).
- **Leftover media.** `delwatch.mts <fileId>` (evidence dir) polls
  `file_media_object` and deletes the file as soon as the first of two
  25 MB images is uploaded: the call answers `Penpot refused the image of
<img data-name="LoB"> (… 404 …). Nothing was written; 1 image this call
uploaded (…, media <id>) is unused`. Use a dedicated run (the file is gone).
- **Pixel bombs.** A 1.1 MB 20000×20000 PNG decodes (≈2 GB in the MCP's
  Chromium, run it under `systemd-run --user --scope -p MemoryMax=4G`);
  32768×32768 is refused by Chromium. Only dry-run bombs on the devenv.
- Proof run 2026-12-08, head `9369d72`, devenv (develop, wasm renderer), run
  `20261208-090859-images` (evidence
  `tmp/verify/improvementes-december-05/9369d72/`): sources, dedupe, SSRF
  (35 spellings, redirects, rbndr.us rebinding), files, not-sources, limits
  (40 images, 60 MB, 30 MB, 60 s per call with 8 × `httpbin.org/delay/10`)
  and the earlier refusals (cell, unknown media, target, index+above, rect,
  basedOn, prune guard, stale patch) pass: nothing uploaded. Fails: a valid
  image before a corrupt PNG is uploaded although the call is refused
  (orphan `file_media_object` row); the dry run says "would upload" for the
  corrupt PNG. A source whose text is truncated in the message (long path,
  `data:`, long URL) still gets a second "not an image of this file" line.
  6to4 `[2002:7f00:1::]` is not blocked (connect attempted, ENETUNREACH).
- Proof run 2026-12-07, head `175180d`, run `20261207-180622-images`
  (evidence `tmp/verify/improvementes-december-05/175180d/`): sources,
  dedupe, SSRF (31 spellings, 7 redirects, rebinding), files, limits and dry
  runs pass; **refused calls upload**: `index`+`above`, rect target,
  `basedOn` ahead, prune guard and a failed precondition each added one
  `file_media_object` row (fixed at `9369d72`).
- Each `ppv mcp` call is a new MCP process: the per-process "already
  uploaded" cache starts empty, so a later call re-uploads the same bytes.
- In zsh a bare `> file` runs `cat` and blocks on stdin; truncate with
  `: > file`.
- A blocked source whose src is short yields one warning; Chromium-normalised
  spellings (`[::ffff:127.0.0.1]`, `2130706433`) still add a sandbox
  "blocked request" line.
