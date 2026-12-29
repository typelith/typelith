#!/bin/sh
# Installs lith for this user, into ~/.lith. It needs curl, tar and sha256sum or shasum.
#
#   sh install.sh [<version>[@sha256:<digest>]]
#
# Without a version it takes the one that tools/build/bootstrap.json of the main branch names. It fetches the compiler of this platform,
# checks it, and lets it install the whole toolchain: lith toolchain use <version>. No file outside of ~/.lith is changed.
#
#   LITH_DATA_DIR   another directory than ~/.lith
#   LITH_REGISTRY   another registry than https://ghcr.io/v2/typelith/toolchain
set -eu

main() {
  registry=${LITH_REGISTRY:-https://ghcr.io/v2/typelith/toolchain}
  data=${LITH_DATA_DIR:-${HOME:?is not set}/.lith}
  [ $# -le 1 ] || fail "usage: sh install.sh [<version>[@sha256:<digest>]]"
  for tool in curl tar; do command -v "$tool" > /dev/null || fail "$tool is needed"; done
  command -v sha256sum > /dev/null || command -v shasum > /dev/null || fail "sha256sum or shasum is needed"
  platform

  mkdir -p "$data"
  temp=$(mktemp -d "$data/install.XXXXXX")
  trap 'rm -rf "${temp:?}"' EXIT
  trap 'exit 1' HUP INT TERM

  version=${1:-}
  if [ -z "$version" ]; then
    say "Looking up the version"
    curl -fsSL --proto '=https' -o "$temp/named" https://raw.githubusercontent.com/typelith/typelith/main/tools/build/bootstrap.json || fail "cannot find out the current version: give one"
    version=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$temp/named")
    digest=$(sed -n 's/.*"digest": *"\(sha256:[0-9a-f]*\)".*/\1/p' "$temp/named")
    [ -z "$digest" ] || version=$version@$digest
  fi
  tag=${version%%@*} pin=
  [ "$tag" = "$version" ] || pin=${version#*@}
  case $tag in '' | *[!A-Za-z0-9._-]*) fail "$tag is no version" ;; esac

  say "Fetching lith $tag for $os/$arch from $registry"
  token
  fetch "manifests/$tag" "$temp/index" "$pin"
  manifest=$(digest_of "\"os\":\"$os\",\"architecture\":\"$arch\"" "$temp/index")
  [ -n "$manifest" ] || fail "lith $tag is not made for $os/$arch"
  fetch "manifests/$manifest" "$temp/manifest" "$manifest"
  layer=$(digest_of '"dev.typelith.component":"lith"' "$temp/manifest")
  [ -n "$layer" ] || fail "$registry has no lith in $tag"
  fetch "blobs/$layer" "$temp/lith.tar.gz" "$layer"
  mkdir "$temp/lith"
  tar -xzf "$temp/lith.tar.gz" -C "$temp/lith"

  say "Installing the toolchain into $data/toolchains/$tag"
  # With LITH_HOME no project around this directory chooses another version
  LITH_DATA_DIR=$data LITH_HOME=$temp/lith "$temp/lith/bin/lith" toolchain use "$version" > "$temp/said" || { cat "$temp/said" >&2; fail "the installation failed"; }

  say "Installed lith $tag."
  case :$PATH: in
    *":$data/bin:"*) ;;
    *) say "Put it on your PATH, for example in the file that your shell reads at its start:"
       say ""
       say "  export PATH=\"$data/bin:\$PATH\""
       say "" ;;
  esac
  say "lith doctor says whether something is missing on this system."
}

say() { printf '%s\n' "$1"; }
fail() { printf 'install.sh: %s\n' "$1" >&2; exit 1; }

# The names that the registry has for this machine
platform() {
  os=$(uname -s) arch=$(uname -m)
  case $os in
    Linux)
      os=linux
      libc=$(getconf GNU_LIBC_VERSION 2> /dev/null) || fail "this Linux has no glibc, which lith needs"
      minor=${libc#glibc 2.}
      [ "${minor%%.*}" -ge 31 ] || fail "lith needs glibc 2.31 or newer, and this system has ${libc#glibc }" ;;
    Darwin)
      os=darwin
      # A shell under Rosetta names the processor that it is shown
      [ "$(sysctl -n hw.optional.arm64 2> /dev/null)" != 1 ] || arch=arm64 ;;
    *) fail "there is no lith for $os: it runs on Linux and macOS" ;;
  esac
  case $arch in
    x86_64 | amd64) arch=amd64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) fail "there is no lith for the processor $arch" ;;
  esac
  [ "$os/$arch" != darwin/amd64 ] || fail "there is no lith for a Mac with an Intel processor"
}

# HTTPS only; a registry on this machine may be plain
get() {
  case $registry in
    http://127.0.0.1:* | http://localhost:*) curl -sSL --proto '=http,https' "$@" ;;
    *) curl -sSL --proto '=https' "$@" ;;
  esac
}

# Sets `bearer`: the registry says where it gives a token to anybody
token() {
  bearer=
  asked=$(get -o /dev/null -D - "$registry/manifests/$tag" | tr -d '\r' | sed -n 's/^[Ww][Ww][Ww]-[Aa]uthenticate: *Bearer *//p')
  [ -n "$asked" ] || return 0
  realm=$(printf '%s' "$asked" | sed -n 's/.*realm="\([^"]*\)".*/\1/p')
  service=$(printf '%s' "$asked" | sed -n 's/.*service="\([^"]*\)".*/\1/p')
  name=${registry#*://*/v2/}
  get -f -o "$temp/token" "$realm?service=$service&scope=repository:$name:pull" || fail "$realm gives no token"
  bearer=$(sed -n 's/.*"token": *"\([^"]*\)".*/\1/p' "$temp/token")
}

# fetch <path> <file> <digest, or nothing>. curl does not pass the token on to another host.
fetch() {
  get -f -o "$2" ${bearer:+-H "Authorization: Bearer $bearer"} \
    -H "Accept: application/vnd.oci.image.index.v1+json" -H "Accept: application/vnd.oci.image.manifest.v1+json" "$registry/$1" || fail "cannot fetch $registry/$1"
  [ -z "$3" ] || [ "sha256:$(sha256 "$2")" = "$3" ] || fail "$registry/$1 is not $3"
}

sha256() {
  if command -v sha256sum > /dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

# The digest of the descriptor in the file $2 whose platform or annotations begin with $1. The files are JSON without spaces.
digest_of() {
  tr '{' '\n' < "$2" | sed -n -e '/"digest":/h' -e "/^$(printf '%s' "$1" | sed 's|[/.]|\\&|g')/{" -e x -e 's/.*"digest":"\(sha256:[0-9a-f]*\)".*/\1/p' -e '}'
}

# Everything is read before anything runs
main "$@"
