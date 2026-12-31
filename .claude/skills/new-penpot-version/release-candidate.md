# A Penpot tag without a Docker image

Build the images here, over those of the last release: about 10 minutes, and
then the candidate is checked like any version, its editor and renderer too.
Done for 2.21.0-RC1.

Look first: `docker manifest inspect penpotapp/backend:<tag>`. With an image,
`PPV_PENPOT_VERSION=<tag> pnpm penpot:docker up` is all you need.

1. The sources, in the owner's checkout or your clone:
   `mkdir -p tmp/penpot-rc/src && git -C <penpot clone> archive <tag> | tar x -C tmp/penpot-rc/src`.
2. Build backend, then frontend, in Penpot's devenv image (4 GB and 9 GB of
   memory: one at a time). `BUILD_WASM=` and `BUILD_STORYBOOK=` empty skip the
   Rust build (the render-wasm files are in the repository) and Storybook:

   ```bash
   docker volume create penpot-rc-home
   for part in backend frontend; do
     docker run --rm --memory 9g --mount source=penpot-rc-home,target=/home/penpot \
       --mount type=bind,source=$PWD/tmp/penpot-rc/src,target=/home/penpot/penpot \
       -e EXTERNAL_UID=$(id -u) -e CI=true -e BUILD_WASM= -e BUILD_STORYBOOK= \
       -w /home/penpot/penpot/$part penpotapp/devenv:latest \
       sudo -EH -u penpot ./scripts/build <tag>
   done
   ```

3. A Dockerfile with two stages, `FROM penpotapp/backend:<old>` and
   `FROM penpotapp/frontend:<old>`, that replaces `/opt/penpot/backend` with
   `backend/target/dist/`, `/var/www/app` with `frontend/target/dist/`, and the
   frontend's nginx files and `config.js` with those of `docker/images/files/`:
   read the tag's `docker/images/Dockerfile.{backend,frontend}` for the paths
   (their own bases, `dhi.io`, need a login). Tag them
   `penpotapp/{backend,frontend}:<tag>`, and the old exporter as
   `penpotapp/exporter:<tag>`.
4. `PPV_PENPOT_VERSION=<tag> pnpm penpot:docker up --dev-frontend`, and on with
   the skill.

Afterwards remove the images, the `penpot-rc-home` volume and `tmp/penpot-rc`.
A candidate is not the release: run the skill again when that is out.
