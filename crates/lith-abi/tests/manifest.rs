// The light gate can project the checkout without building liblith or running Cargo.
#[test]
fn checkout_copies_match_build_script() {
    let abi = include_str!(concat!(env!("OUT_DIR"), "/abi.json"));
    let hash = include_str!(concat!(env!("OUT_DIR"), "/layout-hash.gen.ts"));
    assert!(
        abi == include_str!("../abi.gen.json")
            && hash == include_str!("../../../packages/compiler/src/driver/toolchain/layout-hash.gen.ts"),
        "stale ABI copies; run: cp {0}/abi.json crates/lith-abi/abi.gen.json && \
         cp {0}/layout-hash.gen.ts packages/compiler/src/driver/toolchain/layout-hash.gen.ts",
        env!("OUT_DIR")
    );
}
