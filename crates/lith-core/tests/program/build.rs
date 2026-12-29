fn main() {
    let allocator = "../../../lith-runtime/allocator";
    println!("cargo:rerun-if-changed={allocator}/system.c");
    println!("cargo:rerun-if-changed={allocator}/lithalloc.h");
    cc::Build::new().link_lib_modifier("+whole-archive").file(format!("{allocator}/system.c")).compile("lithalloc");
    println!("cargo:rerun-if-changed=embed_host.c");
    println!("cargo:rerun-if-changed=../../../lith/include/lith_embed.h");
    cc::Build::new().file("embed_host.c").include("../../../lith/include").compile("lith_embed_host");
}
