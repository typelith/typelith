#!/usr/bin/env bash
# Builds h2spec (tests/ext/h2spec/source.json) with a pinned Go, once. Downloading needs the network;
# nothing upstream is executed: `go mod download` only fetches (checked against go.sum) and CGO_ENABLED=0 `go build` only compiles.
set -euo pipefail
base="${1:-$HOME/.cache/lith/test-sources/h2spec}"
rev=af83a65f0b6273ef38bf778d400d98892e7653d8
mkdir -p "$base/dl" "$base/home" "$base/bin"
get() { [ -f "$base/dl/$1" ] || curl -fsSL --proto =https --retry 3 -o "$base/dl/$1" "$2"; echo "$3  $base/dl/$1" | sha256sum -c --quiet; }
get go.tar.gz https://go.dev/dl/go1.27.5.linux-arm64.tar.gz 6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
get h2spec.tar.gz "https://codeload.github.com/summerwind/h2spec/tar.gz/$rev" eaf456f4021325349615020cb8ceaaf0c51c7c5f0e1c74db089dced212b2060c
[ -d "$base/go" ] || tar -xzf "$base/dl/go.tar.gz" -C "$base"
[ -d "$base/src" ] || { mkdir "$base/src"; tar -xzf "$base/dl/h2spec.tar.gz" --strip-components=1 --no-same-owner -C "$base/src"; }
go_env=(env -i "PATH=$base/go/bin:/usr/bin:/bin" "HOME=$base/home" "GOPATH=$base/gopath" "GOCACHE=$base/gocache" GOTOOLCHAIN=local CGO_ENABLED=0 GOFLAGS=-modcacherw)
cd "$base/src"
"${go_env[@]}" go mod download
"${go_env[@]}" GOPROXY=off go build -trimpath -o "$base/bin/h2spec" ./cmd/h2spec
sha256sum "$base/bin/h2spec"
