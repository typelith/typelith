# Sourced from check.sh with $tmp owned by the caller. An isolated copy of every file that the stamp, the consumer
# bindings and the differential read, so a mutation there never touches the checkout. Leaves the shell in its formal/.
mkdir -p "$tmp"/tree/tools/{gates,lib} "$tmp"/tree/packages/compiler "$tmp"/tree/crates/lith-abi/src \
  "$tmp"/tree/crates/lith-runtime/src/{gc,isolate}
cd "$tmp/tree"
cp "$here/../tools/gates/unsafe-boundary.mjs" tools/gates/
cp "$here"/../tools/gates/{lex-strip,surface}.mjs tools/gates/
cp "$here/../tools/lib/typescript.mjs" tools/lib/
# consumers.mjs `refinements` anchors 
cp "$here/../crates/lith-runtime/src/isolate/units.rs" crates/lith-runtime/src/isolate/
cp "$here"/../crates/lith-runtime/src/gc/{mod,collect,count,graph,solver}.rs crates/lith-runtime/src/gc/
ln -s "$here/../node_modules" node_modules
# Cross-package links (e.g. bindgen-runtime) lose their targets in this isolated copy.
cp -RL "$here/../packages/compiler/src" packages/compiler/
diff -qr "$here/../packages/compiler/src" packages/compiler/src
cp "$here/../packages/compiler/package.json" packages/compiler/
# The macros of the library call proven functions too. They have to find the compiler of this copy, not that of the checkout.
mkdir -p packages/std/node_modules/@typelith
cp -RL "$here/../packages/std/macros" packages/std/
cp "$here/../packages/std/package.json" packages/std/
ln -s ../../../compiler packages/std/node_modules/@typelith/compiler
copy "$PWD/formal"
cd formal
