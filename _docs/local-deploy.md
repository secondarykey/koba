# Local deploy

`Taskfile.local.yml` is personal and not in git (it holds a machine-specific destination), so this page keeps the template. Copy it to the repo root as `Taskfile.local.yml` and adjust `DEPLOY_DEST`; `Taskfile.yml` already includes it with `optional: true`.

Notes:

- **`local:install`** only builds (`wails3 build LOCAL=true`) and copies — no version bump, no build-info sync, no commit, no tag. Use it to try a change in the installed place, or to re-copy after a deploy whose copy failed (re-running `deploy` on the same commit would raise the patch again). Both end in `copy-bin`, which stops koba only once the build has succeeded.
- Stopping koba uses `ignore_error: true`: when koba is not running, `Get-Process` makes `powershell` exit 1, and without it the whole deploy would fail.
- The commit is path-limited (`git commit -- <files>`), so staged or unstaged work elsewhere is never swept in. It runs after the build, so a failed build commits nothing.
- Build info is committed after it is regenerated; otherwise the next git operation would throw the regenerated assets away and the repo would be older than the deployed exe.
- The tag is lightweight, skipped if it already exists, and never pushed. Uncommitted changes end up in the exe but not in the tagged commit, so commit before a deploy you want to keep.
- `build/` is not committed wholesale: files like `build/Taskfile.yml` are edited by hand.
- The version comes from `_cmd/version` (see AGENTS.md "Version"), read in the shell as `$(< _cmd/version)`.
- **The patch is raised automatically** (`bump-version`, `go run _cmd/version.go -auto`): if `v<version>` is already tagged — deployed, and not raised since — the patch goes up by one; otherwise the version stays. Raise a minor or major by hand (`-bump`) before deploying; its tag does not exist yet, so it is not raised again. If the next patch is tagged too, `version` and the tags disagree and the deploy stops for `_cmd/version` to be fixed by hand.
- Re-deploying the same commit raises the patch again, because the previous deploy tagged it. A failed build leaves the raised version in place, but its tag does not exist yet, so the retry does not raise it twice.
- From inside the included file, `:common:...` (leading colon) refers to the root Taskfile's namespace.

```yaml
version: '3'

# Personal deploy task (not in git). See AGENTS.md "Local deploy".
# koba has no CI build, so this is what propagates the build info, builds,
# commits the regenerated assets, tags the version and copies bin/ into place.

vars:
  DEPLOY_DEST: '{{.DEPLOY_DEST | default "D:/Program Files/koba"}}'
  # Tracked files that the version sync, update build-assets and the build's
  # npm install rewrite. Listed explicitly so the commit never picks up
  # hand-edited files under build/ or unrelated work.
  BUILD_INFO_FILES: >-
    _cmd/version
    frontend/package.json
    frontend/package-lock.json
    build/config.yml
    build/darwin/Info.plist
    build/darwin/Info.dev.plist
    build/darwin/icons.icns
    build/linux/desktop
    build/linux/nfpm/nfpm.yaml
    build/windows/info.json
    build/windows/icon.ico
    build/windows/nsis/wails_tools.nsh
    build/windows/wails.exe.manifest

tasks:
  deploy:
    desc: Build koba and deploy it to DEPLOY_DEST (bumps a deployed version, commits build info, tags v+version).
    cmds:
      # First, so a version that cannot be raised stops the deploy before
      # anything else happens (assets regenerated, files committed).
      - task: bump-version
      - task: build-info
      # LOCAL=true shows the version as <next>+Local (build/windows/Taskfile.yml).
      - wails3 build LOCAL=true
      - task: commit-build-info
      - task: tag-version
      - task: copy-bin

  install:
    desc: Build koba and copy it to DEPLOY_DEST (no version bump, no commit, no tag).
    cmds:
      # Builds whatever version build/config.yml holds now. If the build's npm
      # install changes package-lock.json, that change is left in the tree.
      - wails3 build LOCAL=true
      - task: copy-bin

  # The last step of deploy and install: stop a running koba and copy bin/*
  # into DEPLOY_DEST. Stopping waits until the build has succeeded, so a
  # failed build leaves the running koba alone.
  copy-bin:
    internal: true
    preconditions:
      - sh: test -n "$(ls bin 2>/dev/null)"
        msg: "bin/ is empty: wails3 build produced nothing"
    cmds:
      # A running exe cannot be overwritten. Not running is normal, and
      # Get-Process then makes powershell exit 1, hence ignore_error.
      - cmd: powershell -NoProfile -Command "Get-Process {{.APP_NAME}} -ErrorAction SilentlyContinue | Stop-Process -Force"
        ignore_error: true
      - powershell -NoProfile -Command "New-Item -ItemType Directory -Force -Path '{{.DEPLOY_DEST}}' | Out-Null"
      - powershell -NoProfile -Command "Copy-Item -Path bin/* -Destination '{{.DEPLOY_DEST}}' -Recurse -Force"

  build-info:
    desc: Propagate _cmd/version and build/config.yml into the build assets.
    cmds:
      # _cmd/version is the single source; this copies it into config.yml and
      # package.json before the assets are generated from config.yml.
      - go run _cmd/version.go
      # Leading colon: resolved from the root Taskfile, not the local namespace.
      - task: :common:update:build-assets

  # The current version already tagged means it was deployed and not raised
  # since: raise the patch. Untagged, nothing changes. Only deploy calls this,
  # so local:build-info on its own never moves the version.
  bump-version:
    internal: true
    cmds:
      - go run _cmd/version.go -auto

  commit-build-info:
    internal: true
    cmds:
      - |
        if git diff --quiet HEAD -- {{.BUILD_INFO_FILES}}; then
          echo "build info: no changes"
        else
          git commit -m "chore: record the build info for Koba $(< _cmd/version)" -m "Glory to mankind." -- {{.BUILD_INFO_FILES}}
        fi

  # Never moves an existing tag, never pushes.
  tag-version:
    internal: true
    cmds:
      - |
        tag="v$(< _cmd/version)"
        if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
          echo "tag $tag already exists at $(git rev-parse --short "$tag^{commit}")"
        else
          git tag "$tag" && echo "tagged $tag at $(git rev-parse --short HEAD)"
        fi
```
