#!/usr/bin/env bash
# snixembed, the StatusNotifierWatcher and host that the tray test runs against, built from source into <directory>: Ubuntu 24.04
# has no package of it. ISC licence; a tool of the test, nothing ships it. Needs curl, make, valac, libgtk-3-dev and
# libdbusmenu-gtk3-dev.
#
#   bash tools/ci/snixembed.sh <directory>
set -euo pipefail
to=${1:?usage: bash tools/ci/snixembed.sh <directory>}
commit=6025cc7257d3f8cc245a538b8e2c4d117d9e4bed # release 0.3.3
sum=91d73fccdd33a286b1b705ceb2c8ca20dbb7614615bb078c1904af520fc1bfd3
work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT
curl -fsSL --retry 3 -o "$work/src.tar.gz" "https://git.sr.ht/~steef/snixembed/archive/$commit.tar.gz"
echo "$sum  $work/src.tar.gz" | sha256sum -c -
mkdir "$work/src"
tar -xzf "$work/src.tar.gz" -C "$work/src" --strip-components=1
make -C "$work/src"
install -Dm755 "$work/src/snixembed" "$to/bin/snixembed"
