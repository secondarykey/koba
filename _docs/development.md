# koba の開発

## ビルド / 実行

[Task](https://taskfile.dev) 経由の Wails CLI で操作します。

- 開発（ホットリロード）: `wails3 dev`
- ビルド: `wails3 build`（出力は `bin/`）
- ビルド済みアプリの実行: `wails3 task run`
- インストーラ作成: `wails3 task package`

## バージョン

バージョンは `_cmd/version`（1 行）だけが正です。版上げ・反映・インストール・配布物づくりは
`_cmd/build.go` 1 本で行います。

- `go run ./_cmd/build.go version -all` — 今の版と、タグの有無、上がる先を表示する
- `go run ./_cmd/build.go versionup` — 版を上げ（`minor` / `major` / `1.2.3` も指定可）、
  `build/config.yml` などへ反映して、そのファイルだけをコミットする
- `go run ./_cmd/build.go dist` — 配布用の zip を `dist/` に作る（`LICENSE` と `THIRD_PARTY_NOTICES.md` を同梱）

## ローカルデプロイ

CI でのビルドはありません。コピー先を `_cmd/local.env`（git 管理外）に
`DEPLOY_DEST=D:/Program Files/koba` のように書いておくと、次の 1 コマンドで行えます。

- `go run ./_cmd/build.go deploy` — 版上げ → ビルド情報のコミット → ビルド → コピー → `v<バージョン>` タグ
- `go run ./_cmd/build.go install` — ビルドしてコピーするだけ（版・コミット・タグは変えない）

詳しくは [`_docs/local-deploy.md`](local-deploy.md) にあります。
