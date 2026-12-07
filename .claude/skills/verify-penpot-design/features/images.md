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

## Gotchas

- Proof run 2026-12-07, head `175180d`, run `20261207-180622-images`
  (evidence `tmp/verify/improvementes-december-05/175180d/`): sources,
  dedupe, SSRF (31 spellings, 7 redirects, rebinding), files, limits and dry
  runs pass; **refused calls upload**: `index`+`above`, rect target,
  `basedOn` ahead, prune guard and a failed precondition each added one
  `file_media_object` row, and the refused answer still says `uploaded 1
  image`.
- Each `ppv mcp` call is a new MCP process: the per-process "already
  uploaded" cache starts empty, so a later call re-uploads the same bytes.
- In zsh a bare `> file` runs `cat` and blocks on stdin; truncate with
  `: > file`.
- A blocked source yields three warnings (the failure, the sandbox's blocked
  request, "not an image of this file").
