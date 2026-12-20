# Install and deploy (`_cmd/build.go`)

koba has no CI build. Releases are made on this machine with `_cmd/build.go`, which
replaced `_cmd/version.go`, `_cmd/buildinfo.go` and the personal `Taskfile.local.yml`
(`local:deploy` / `local:install` / `local:build-info`). The script follows the wails3
skill's standard; the repository-specific part is the ★ block at its top.

## Commands

| Command | Bumps | Commits | Builds | Copies | Tags |
|---|---|---|---|---|---|
| `versionup [minor\|major\|X.Y.Z]` | yes | build info only | — | — | no |
| `sync` | — | — | — | — | — |
| `install [-dest dir]` | — | — | `LOCAL=true` (`next+Local`) | yes | — |
| `deploy [minor\|major\|X.Y.Z] [-dest dir]` | yes | build info only | plain (`version`) | yes | `v<version>`, last |
| `dist` | — | — | plain | zip in `dist/` | — |

All are `go run ./_cmd/build.go <command>`.

- **`install`** tries a change in the installed place. Nothing in git changes (the
  build's npm install may still rewrite `package-lock.json`).
- **`deploy`** is the release. Without an argument it raises the patch only when
  `v<version>` is already tagged, so a minor raised earlier with `versionup minor` is
  deployed as is.

## `_cmd/local.env`

Untracked (`.gitignore`). One `KEY=VALUE` per line; paths need no quotes and may use `/`.

```
DEPLOY_DEST=D:/Program Files/koba
```

`-dest` beats `DEPLOY_DEST_KOBA`, which beats `DEPLOY_DEST`. Without any of them,
`install` and `deploy` stop before building and say where to write it. A worktree reads
the main checkout's file when it has none.

## Why it is shaped this way

- **The tag comes last.** The next version is computed from the tags ("tagged means
  released, so take the next patch"). Tagging right after the bump would make every
  later `install` embed one version too far (`0.2.2+Local` for an untagged `0.2.1`),
  and a failed build would leave a tag on a version that was never installed.
  `deploy` tags only after the build and the copy, so after a failure a plain
  `deploy` retries the same version.
- **`deploy` builds without the `+Local` label.** It is the release, and its exe should
  say exactly what the tag says. `install` is the one that shows `next+Local`.
- **`deploy` refuses uncommitted changes**, so the tagged commit is what was built.
- **Only the build-info files are committed** (`git commit -- <paths>`, the list in
  `buildInfoFiles` plus `_cmd/version`), so other work in progress is never swept in.
  Files under `build/` that `update build-assets` rewrites but are not build info
  (`build/Taskfile.yml`, which is edited by hand) are restored.
- **Not in a worktree** (`worktreeBuild = false`): `wails3 build` runs `npm install`,
  which replaces a `frontend/node_modules` junction with a real directory.
- **A running koba is stopped** (`taskkill /F /IM koba.exe`) only after the build
  succeeded, because a running exe cannot be overwritten. Not running is not an error.
- **The tag is never pushed.** Push tags yourself (`git push --tags`) if the repository
  is published; nothing runs on them.

## Moving from `Taskfile.local.yml`

Put its `DEPLOY_DEST` into `_cmd/local.env` (in the main checkout), then delete
`Taskfile.local.yml`; `Taskfile.yml` no longer includes it.
