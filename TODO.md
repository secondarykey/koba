# TODO

状態: ⬜ 未着手 / 🔧 作業中(済んだら行を消す)

| | 課題 | 詳細 | 資料 |
|---|---|---|---|
| ⬜ | `go build ./...` が通るようにする | `go build ./...` が通らない:`build/ios`(.gitignore の生成物。手元にだけある)が `package main` なのに `main` が無く、`function main is undeclared` で落ちる。`go build .` は通る。生成物を消すか、`go vet`/`go build` の対象をリポジトリの決まりとして書く | |
| ⬜ | 版上げ・デプロイを wails3 の標準に移す | 版上げ・ローカルデプロイを wails3 スキルの標準に移す(2026-12-20):`_cmd/version.go`・`buildinfo.go` とルートの `Taskfile.local.yml` を、`_cmd/build.go`(`ciTags = false`)と Git 管理外の `_cmd/local.env`(`DEPLOY_DEST`)に置き換える。`build/<OS>/Taskfile.yml` の `BUILD_INFO` は `go run ./_cmd/build.go ldflags` にする。アプリがルートにあり版の正が `_cmd/version` なので、build.go の `versionFile`・apps の `Dir` をそれに合わせる | wails3 スキルの `references/build-go.md`(ひな形は `templates/`。実例は brender) |
| ✅ | README の冒頭を「何ができるか」の文章にする | 今は「ランチャーです」という説明と作業ディレクトリの話で始まる。最初の段落を、使う人に向けて「こういうことができます」と伝える文章にする。長くなる話は別の文書に移してリンクする(見本は mockrock の README)。 | `README.md` |
