# Local deploy

`Taskfile.local.yml` is personal and not in git (it holds a machine-specific destination), so this page keeps the template. Copy it to the repo root as `Taskfile.local.yml` and adjust `DEPLOY_DEST`; `Taskfile.yml` already includes it with `optional: true`.

Notes:

- Stopping koba uses `ignore_error: true`: when koba is not running, `Get-Process` makes `powershell` exit 1, and without it the whole deploy would fail.
- The commit is path-limited (`git commit -- <files>`), so staged or unstaged work elsewhere is never swept in. It runs after the build, so a failed build commits nothing.
- Build info is committed after it is regenerated; otherwise the next git operation would throw the regenerated assets away and the repo would be older than the deployed exe.
- The tag is lightweight, skipped if it already exists, and never pushed. Uncommitted changes end up in the exe but not in the tagged commit, so commit before a deploy you want to keep.
- `build/` is not committed wholesale: files like `build/Taskfile.yml` are edited by hand.
- From inside the included file, `:common:...` (leading colon) refers to the root Taskfile's namespace.

```yaml
version: '3'

# Personal deploy task (not in git). See AGENTS.md "Local deploy".
# koba has no CI build, so this is what propagates the build info, builds,
# commits the regenerated assets, tags the version and copies bin/ into place.

vars:
  DEPLOY_DEST: '{{.DEPLOY_DEST | default "D:/Program Files/koba"}}'
  # The single source of the version is info.version in build/config.yml.
  VERSION:
    sh: powershell -NoProfile -Command "(Select-String -Path build/config.yml -Pattern '^\s+version:\s*\W([\d.]+)' -List).Matches[0].Groups[1].Value"
  # Tracked files that update build-assets rewrites. Listed explicitly so the
  # commit never picks up hand-edited files under build/ or unrelated work.
  BUILD_INFO_FILES: >-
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
    desc: Build koba and deploy it to DEPLOY_DEST (commits build info, tags v+version).
    cmds:
      # A running exe cannot be overwritten. Not running is normal, and
      # Get-Process then makes powershell exit 1, hence ignore_error.
      - cmd: powershell -NoProfile -Command "Get-Process {{.APP_NAME}} -ErrorAction SilentlyContinue | Stop-Process -Force"
        ignore_error: true
      - task: build-info
      - wails3 build
      - task: commit-build-info
      - task: tag-version
      - powershell -NoProfile -Command "New-Item -ItemType Directory -Force -Path '{{.DEPLOY_DEST}}' | Out-Null"
      - powershell -NoProfile -Command "Copy-Item -Path bin/* -Destination '{{.DEPLOY_DEST}}' -Recurse -Force"

  build-info:
    desc: Propagate build/config.yml (version, names) into the build assets.
    cmds:
      # Leading colon: resolved from the root Taskfile, not the local namespace.
      - task: :common:update:build-assets

  commit-build-info:
    internal: true
    cmds:
      - |
        if git diff --quiet HEAD -- {{.BUILD_INFO_FILES}}; then
          echo "build info: no changes"
        else
          git commit -m "chore: record the build info for Koba {{.VERSION}}" -m "Glory to mankind." -- {{.BUILD_INFO_FILES}}
        fi

  # Never moves an existing tag, never pushes.
  tag-version:
    internal: true
    cmds:
      - |
        tag="v{{.VERSION}}"
        if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
          echo "tag $tag already exists at $(git rev-parse --short "$tag^{commit}")"
        else
          git tag "$tag" && echo "tagged $tag at $(git rev-parse --short HEAD)"
        fi
```
