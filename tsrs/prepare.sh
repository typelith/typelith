#!/usr/bin/env bash
# The TypeScript checker that crates/lith-checker links: tsrs at a pinned commit with our patch, in out/tsrs.
#
#   tsrs/prepare.sh           makes out/tsrs, or does nothing when it is there. Changes in it that the patch does not have are never dropped
#   tsrs/prepare.sh --save    writes the changes made in out/tsrs into tsrs/typelith.patch
#
# LITH_TSRS_REPO names another repository to fetch the commit from, for example a local clone.
set -euo pipefail
cd "$(dirname "$0")/.."

commit=f9f15b26005586ed23f0f0f0064a990d43c2dfa9   # oxc-project/tsrs, after 7.1.0

src=out/tsrs stamp=out/tsrs.stamp patch=tsrs/typelith.patch
want() { echo "$commit $(git hash-object --no-filters $patch)"; }
# What is in out/tsrs now, new files included
tree() { git -C $src add -A && git -C $src write-tree; }

mkdir -p out
if command -v flock >/dev/null; then exec 9>out/tsrs.lock; flock 9; fi

if [ -d $src ]; then
  # Without a repository of its own, git would answer for this one
  [ -e $src/.git ] || { echo "prepare.sh: $src is no git checkout: delete it" >&2; exit 1; }
  now=$(tree)
  if [ "${1:-}" = --save ]; then
    if git -C $src ls-files | grep '\.rej$' >&2; then echo "prepare.sh: resolve these and delete them first" >&2; exit 1; fi
    git -C $src diff --cached --abbrev=7 $commit > $patch
    echo "$(want) $now" > $stamp
    exit 0
  fi
  have=$(cat $stamp 2>/dev/null || true)
  [ "$have" = "$(want) $now" ] && exit 0
  if [ "${have##* }" != "$now" ]; then
    echo "prepare.sh: $src has changes that $patch does not have. Keep them with tsrs/prepare.sh --save, or delete $src" >&2
    exit 1
  fi
elif [ "${1:-}" = --save ]; then
  echo "prepare.sh: there is no $src" >&2; exit 1
fi

new="out/tsrs.new.$$"
trap 'rm -rf "${new:?}"' EXIT
mkdir "$new"
git -C "$new" init -q
git -C "$new" config core.autocrlf false
git -C "$new" fetch -q --depth 1 "${LITH_TSRS_REPO:-https://github.com/oxc-project/tsrs}" "$commit"
git -C "$new" checkout -q FETCH_HEAD
applied=yes
git -C "$new" apply "$PWD/$patch" 2>/dev/null || { applied=; git -C "$new" apply --reject "$PWD/$patch" || true; }
rm -f $stamp
rm -rf ${src:?}
mv "$new" $src
if [ -z "$applied" ]; then
  echo "prepare.sh: the patch does not fit $commit. Resolve the *.rej files in $src, delete them and run tsrs/prepare.sh --save" >&2
  exit 1
fi
echo "$(want) $(tree)" > $stamp
