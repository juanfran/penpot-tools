# A Penpot tag without a Docker image

Its backend runs from source in Penpot's development image, in about 20 s. Done
for 2.21.0-RC1, where it showed differences that our simulated server did not
have.

Look first: `docker manifest inspect penpotapp/backend:<tag>`. With an image,
`PPV_PENPOT_VERSION=<tag> pnpm penpot:docker up` is all you need.

1. In a work folder, `git -C <penpot clone> archive <tag> backend common docker/devenv | tar x`.
   Copy `/home/penpot/.m2` and `/home/penpot/.gitlibs` out of a running devenv
   container into `home/`, to avoid the downloads.
2. A Compose file with Postgres (on tmpfs), Valkey and `penpotapp/devenv:latest`:
   user 1000, entrypoint `bash -c`, workdir `/work/backend`, volumes
   `./home:/home/penpot` and `./:/work`, port 6060, file-system storage, command
   `mkdir -p /tmp/assets && clojure -A:dev -M -m app.main`. `PENPOT_FLAGS`:
   `enable-access-tokens enable-registration disable-email-verification enable-file-validation enable-file-schema-validation disable-admin-console disable-nexus`.
3. `seedBot` and `ensureProject` of `scripts/lib/penpot-instance.mjs` give the
   token and the project. Pass them as `PENPOT_BASE_URL`, `PENPOT_TOKEN`,
   `PENPOT_TEST_PROJECT_ID` and `PENPOT_TEST_TEAM_ID` to
   `pnpm test:conformance --only <suites>`.

There is no frontend. `render`, `html-to-penpot`, `cli` and the font test of
`api` need one: a proxy that sends `/api` and `/assets` here and the rest to
the devenv serves them. Leave out `ops`, `components`, `components-sync` and
`layout`: through that proxy they would drive the devenv's older editor, and
hang.

So a release candidate checked this way is only half checked. Write in the
ledger that the editor and the renderer are missing, and run the skill again
when the image is out.
