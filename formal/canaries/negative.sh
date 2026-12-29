#!/usr/bin/env bash
# Run after the cold build (the control, with the audit of the unmodified sources). Each invocation deliberately returns nonzero.
# Inspect the diagnostic: a setup error is not a successful regression test.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
case "${1:-}" in
  checker_denotes_sound)
    # Reproduce the original audit-list deletion, leaving the theorem intact.
    sed -E "s/(LithFormal\.Subtype\.Sem\.)?$1,//" Audit.lean >"$tmp/Removed.lean"
    if cmp -s Audit.lean "$tmp/Removed.lean"; then echo "missing deletion anchor $1"; exit 2; fi
    lake env lean "$tmp/Removed.lean" ;;
  weaken)
    cp -R . "$tmp/formal"
    cd "$tmp/formal"
    # Keep all premises and the original proof, but permit a trivial alternative.
    sed -i '/^theorem binopRange_mul /{n;s/ := by$/ ∨ True := by\n  apply Or.inl/;}' \
      LithFormal/EngineValueOpt/BitAndOptRules.lean
    lake build --wfail LithFormal
    lake env lean Audit.lean ;;
  definition)
    # Keep every theorem statement identical. Weaken only the predicate
    # it references and inject the original proof into the left disjunct.
    cp -R . "$tmp/formal"
    cd "$tmp/formal"
    sed -i '/^def CalleeProven /{n;s/CallableValue b callableType (instA b i)$/(& ∨ True)/;}' \
      LithFormal/EngineMirCert/MirCertSpec.lean
    sed -i '/^private theorem calleeProvenOk_sound /,/^  intro hp$/ { /^  intro hp$/a\
  apply Or.inl
    }' LithFormal/EngineMirCert/MirCertChecker.lean
    lake build --wfail LithFormal
    lake env lean Audit.lean ;;
  throw)
    # Inject an exception on poison 3 only, after the valid control.
    mkdir -p "$tmp/formal/canaries"
    ln -s "$PWD/../packages" "$tmp/packages"
    sed '/return certifyFunc/i\  if (!valid) throw Error("injected certifier exception");' \
      canaries/cert-canaries.mjs >"$tmp/formal/canaries/cert-canaries.mjs"
    cd ..
    node --no-warnings --import ./packages/host-node/src/ts-loader.mjs "$tmp/formal/canaries/cert-canaries.mjs" ;;
  *) echo "expected checker_denotes_sound, weaken, definition or throw"; exit 2 ;;
esac
