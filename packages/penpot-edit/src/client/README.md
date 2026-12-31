# Penpot client (`penpot-edit/src/client`)

`PenpotClient` implements `PenpotWriteClient` (`../types.ts`) over Penpot's
RPC API, plus what the MCP needs. Unit tests use a fake fetch
(`client.test.ts`); `conformance.test.ts` runs against a real Penpot:

```sh
PENPOT_CONFORMANCE=1 npx vitest run src/client/conformance.test.ts
# PENPOT_BASE_URL (default http://localhost:3450), PENPOT_TOKEN or state.json,
# PENPOT_TEST_PROJECT_ID (default: devenv test team Drafts)
# Shared by every live suite: ../testing/conformance-env.ts; all of them:
# `pnpm test:conformance` at the repo root.
```

```ts
const c = new PenpotClient({ baseUrl, token, onWarning?, timeoutMs?, fetch? });
c.rpc(method, body, { transit?, accept?, decode?, headers? })
c.getFile(fileId, { dtcg? })        // ReplicaFile (one Transit request)
c.getFileIfChanged(fileId)          // ReplicaFile | null (304 via ETag)
c.getRevision(fileId)               // { revn, vern }
c.updateFile({ fileId, revn, vern, features, changes | commits, sessionId?, validate?, wire?, shapeType? })
c.getPage(fileId, pageId, { objectId? })
c.getProjectFiles(projectId) / c.createFile(projectId, name) / c.renameFile / c.deleteFile
c.getFileLibraries(fileId) / c.getFontVariants(teamId) / c.getFileTokensDtcg(fileId, file?)
c.supportsPartialSaves()            // probed once, no write (see below)
c.uploadMedia(fileId, bytes, name, mime?)
c.uploadFontVariant({ teamId, fontId, fontFamily, fontWeight, fontStyle, files: { 'font/ttf': bytes } })  // chunked upload sessions + create-font-variant (Penpot 2.18+)
c.featuresFor(fileId) / c.fileFeatures(fileId) / c.lastEtag(fileId)
```

## What the backend actually does (read in `backend/src/app`, confirmed live)

- **x-client.** `http/security.clj` 403s requests without an `x-client`
  header when `client-header-check-middleware` is on; `loggers/audit.clj`
  takes the part before `/` as the product (unknown → `app`). We send
  `penpot-tools/<version>`. That 403 has an empty body.
- **Two routes per command** (`rpc.clj`): `/api/rpc/command/<m>` and, since
  2.12, `/api/main/methods/<m>`, same handler and middleware. A CDN can treat
  them apart: design.penpot.app's Cloudflare answers a bot challenge (403,
  HTML "Just a moment...", `cf-mitigated: challenge`) to
  `/api/rpc/command/get-profile` only. `routes.ts` `fetchCommand` sends to
  the rpc route and, on a 403 that is not Penpot's (HTML or `cf-mitigated`),
  once to the methods route, then keeps that route for the method on that
  instance (a proxy 403 never reached Penpot, so a write is not applied
  twice). `proxyPage` / `proxyRefusal` tell such an answer apart for error
  messages. The MCP's own RPC calls (comments, render probe) go through it too.
- **Features** (`common/features.cljc`). The check is
  `team-enabled − declared − frontend-only − backend-only`; anything left →
  `feature-not-supported` (400) with `feature` and a hint listing all of
  them. No `features` key = no check. Declaring `fdata/pointer-map` makes
  `get-file` send unresolved `penpot/pointer` fragments, so we never declare
  it. `fdata/objects-map` is no longer negotiated since Penpot 2.20
  (backend commit a474de4abf): a file stored with it always comes as
  `penpot/objects-map/v2`, which penpot-model decodes to plain objects.
  `getFile` refuses (`PenpotUndecodedDataError`) a file whose pages, page
  objects or shapes are still encoded, rather than read them as empty. `create-file` _persists_ declared no-migration
  features on the file and the team, so we declare none there. In
  `update-file` they are only checked. We start from Penpot's defaults,
  learn from errors, cache per file and reuse for writes.
- **revn.** `update-file` accepts a `revn` older than stored (no "stale"
  409). It refuses a newer one (`revn-conflict`, **400**) and a different
  `vern` (`vern-conflict`, **409**). The response `revn` is the revision
  _before_ the save; `lagged` is every change row with `revn >` the one we
  sent, **ours included**. The client returns `revn` = new revision,
  `previousRevn`, `lagged` without our session's rows, `allLagged` raw.
  Penpot may auto-repair pre-existing damage: then an extra row with session
  `a11c0de5-0000-4000-8000-000000000001` appears and revn jumps by 2
  (`repaired: true`).
- **Partial saves.** Sent as `changesWithMetadata: [{changes, commitId}]`
  (every group with a `commitId`), Penpot bisects for the longest prefix
  that applies and validates, saves it, and answers `rejected:
{commitIds, failedCommitId, preexistingDamage?, error: {type, code, hint,
details}}` instead of failing. Plain `changes` fail as a whole. If the
  first commit fails nothing is written (`saved: false`). Confirmed with
  Penpot's `debug-save-faults` marker.
- **2.21 saves with another command** (`save-command.ts`). There
  `update-file` always answers `update-file-v2-required` (400) before saving
  anything. Which one is used costs no request: a file read with migration
  `0045-convert-component-overrides` in its `migrations` comes from 2.21 and
  goes to `update-file-v2`, any other to `update-file`; a refusal of the
  command (that code, or a 404 with no code for a missing command) resends
  the same save with the other one and is remembered by the client.
  `update-file-v2` takes only `commits`: plain `changes` go as one commit, so
  they stay all or nothing, and its `rejected` (HTTP 200) is thrown as the
  `PenpotApiError` older versions answer. Its answer has no `lagged`: a
  `repair` is reported as the repair row above (same revision as ours), and
  the revisions others saved since the `revn` sent come as `unlisted: [first,
last]`. `get-file-changes` is meant to give them, but no 2.21 writes the
  `catch-up-vern` its rows need, so it only ever answers `reload`: we do not
  call it, the engine reads the file again. A file read before the instance
  was upgraded is not saved (`PenpotUpgradedError`: its component overrides
  are in the old format), and a Penpot that takes neither command is
  `PenpotTooNewError`. Followed from the source; not yet run against a live
  2.21.
- **Referential validation is a flag.** Without `file-validation` (Docker
  images, 2.19.5 default) a dangling parent/frame/page, `mov-objects` to a
  missing parent, `del-page` of a missing page… are all stored without
  error. The devenv now runs with `enable-file-validation`, so they fail
  there (`referential-integrity`).
- **Cheap revision.** No per-file metadata command exists: `get-file-info`
  returns only id/deleted-at; `get-file-stats` and `get-file-summary` load
  the whole file server side; `get-file-stats` has no `vern`.
  `get-project-files` returns `revn`+`vern` for a project's files from one
  SQL query (~3 ms), so `getRevision` uses it once the project is known.
  `get-file` supports `If-None-Match` with its weak ETag (covers revn, vern,
  modified-at, permissions): a 304 in ~4 ms. That is the fallback.
- **get-file cost** (12 MB file, local devenv): JSON 1.0–1.3 s server,
  14 MB Transit 0.4–0.6 s server + ~100 ms decode; gzip on the wire is
  1.7 vs 1.8 MB. Transit once beats JSON, and JSON + a second request for
  token ids would be worse. `data.tokensLib` is dropped (the transit form is
  not the DTCG one consumers know); use `file.tokens` and
  `data.tokensStatus`, or `getFile(id, { dtcg: true })` to add the DTCG export
  from `get-file-tokens`.
- **Writes are Transit** (`encodeUpdateFileBody`, penpot-model `wire.ts`).
  Over JSON, `mov-objects`/`reorder-children` silently do nothing, typed
  `set` values are "invalid shape", `add-page` with a page and
  `set-token-set` with tokens are rejected. `wire: 'json'` (client option
  or per call) keeps the old body, with `mod-obj` attrs kebab-cased.
  `content` is typed with the shape types of the last `getFile` (+ adds
  since). `wire.conformance.test.ts` round-trips every change type.
- **set vs assign.** `assign` decodes `value` with the shape schema, then
  runs a `set` per key that differs, with the same `ignore-touched` /
  `ignore-geometry`: touched groups are identical (verified on copies:
  both mark `fill-group`, neither with `ignoreTouched`, neither for an
  equal value). Geometry marks `geometry-group` unless `ignoreGeometry` or
  the change is < 1px. Only difference: the editor's
  `components-changed` looks at `:set` only, so an `assign` on a main
  instance does not refresh its thumbnail in an open editor (copies are
  never auto-synced from remote writes either way).
- **mov-objects `index`** counts the parent's list _before_ the move
  (moved shapes included): within the same parent, `index = length` puts
  a shape on top, `length - 1` just below it.
- **Media.** `upload-file-media-object` is multipart (`file-id`, `name`,
  `is-local`, `content`); Penpot sniffs the bytes and rejects a declared type
  that does not match. We sniff first (PNG, JPEG, GIF, WebP, SVG).
- **Errors** are `PenpotApiError {method, status, type, code, hint, body}`
  with a readable message; transport failures are `PenpotNetworkError`.

## Penpot versions

The client works against Penpot 2.19 (latest stable, Docker images,
probably design.penpot.app), main / 2.20 (the devenv) and 2.21 (saves, see
"2.21 saves with another command" above). It detects
capabilities by probing, never by version number (the backend's
`/api/main/doc/openapi.json` says `2.17` on the devenv). Differences found by
running every live suite against both (`pnpm test:conformance`):

| What                        | 2.19.5                                                                         | main / 2.20                                    | Client                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Partial saves (`commit-id`) | `changes-with-metadata` is applied as one unit; a bad commit fails the request | longest valid prefix saved, rest in `rejected` | On a failing multi-commit save, `supportsPartialSaves()` probes once (an `update-file` on a random file id with a malformed `commit-id`: `params-validation` = supported, `object-not-found` = not) and, when unsupported, re-sends the commits one request each until one fails; same `acceptedCommitIds` / `rejected` answer plus `emulatedCommits: true`. Not atomic against other sessions. |
| `get-file-tokens` (DTCG)    | missing (404, no `code`)                                                       | present                                        | Learned on the first 404; `getFile({ dtcg })` / `getFileTokensDtcg` build the same document from the decoded library and `tokensStatus` (`tokensLibToDtcg`).                                                                                                                                                                                                                                    |
| Failing commit error type   | `server-error` (500) for an invalid typed attr                                 | `assertion`                                    | Both count as a commit failure (400 or a Penpot 500 body).                                                                                                                                                                                                                                                                                                                                      |
| `update-file` response      | `{revn, lagged}`                                                               | same, plus `rejected`                          | —                                                                                                                                                                                                                                                                                                                                                                                               |
| Team features               | no `text-editor-wasm/v1-html-paste`                                            | has it (frontend-only, never checked)          | —                                                                                                                                                                                                                                                                                                                                                                                               |

Not in the client (engine or suites), see the conformance report: on 2.19 a
metadata-only `mod-component` / `del-component` leaves a deleted
component's stored `objects` different from main, and `add-page` with a
whole page is not validated (main validates every shape of it). The
devenv also runs with `enable-file-validation`, which Docker images do not.
