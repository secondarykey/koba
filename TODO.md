# TODO

状態: ⬜ 未着手 / 🔧 作業中(済んだら行を消す)

| | 課題 | 資料 |
|---|---|---|
| ⬜ | `go build ./...` が通らない:`build/ios`(.gitignore の生成物。手元にだけある)が `package main` なのに `main` が無く、`function main is undeclared` で落ちる。`go build .` は通る。生成物を消すか、`go vet`/`go build` の対象をリポジトリの決まりとして書く | |
