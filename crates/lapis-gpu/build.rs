// Compiles the handwritten GLSL (shaders/vulkan/*.glsl) to SPIR-V at build time (each backend has its own shaders).
// Each file splits its vertex and fragment stages with the VERTEX / FRAGMENT macros, with common.glsl prepended. The compiler is glslang (the reference compiler);
// its C++ source is built offline with glslang-sys, so glslc / glslangValidator need not be installed.
// Output: $OUT_DIR/<name>.vert.spv and <name>.frag.spv, include_bytes! by src/vulkan/mod.rs.

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if cfg!(feature = "metal") && std::env::var("CARGO_CFG_TARGET_VENDOR").as_deref() == Ok("apple") {
        println!("cargo:rerun-if-changed=native");
        let target = std::env::var("TARGET").unwrap();
        let triple = match target.as_str() {
            "aarch64-apple-ios" => "arm64-apple-ios17.0",
            "aarch64-apple-ios-sim" => "arm64-apple-ios17.0-simulator",
            "aarch64-apple-darwin" => "arm64-apple-macosx14.0",
            "x86_64-apple-darwin" => "x86_64-apple-macosx14.0",
            _ => &target,
        };
        cc::Build::new().compiler("clang").flag("-target").flag(triple).file("native/metal.m")
            .flag("-std=c11").flag("-fobjc-arc").flag("-fblocks")
            .flag_if_supported("-fno-objc-msgsend-class-selector-stubs")
            .compile("lapis_metal");
        for framework in ["Foundation", "Metal", "QuartzCore", "CoreGraphics"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rustc-link-lib=objc");
    }
    #[cfg(feature = "vulkan")]
    vulkan::compile();
}

#[cfg(feature = "vulkan")]
mod vulkan {
    use glslang::{Compiler, CompilerOptions, ShaderInput, ShaderSource, ShaderStage, SpirvVersion, Target, VulkanVersion};
    use std::path::PathBuf;

    pub const KINDS: &[&str] = &["quad", "shadow", "mono", "poly", "composite", "path_sprite", "path_cov"];

    pub fn compile() {
        let dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("shaders/vulkan");
        let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
        println!("cargo:rerun-if-changed=shaders/vulkan");
        let common = std::fs::read_to_string(dir.join("common.glsl")).expect("common.glsl");
        let compiler = Compiler::acquire().expect("glslang");
        let opts = CompilerOptions {
            target: Target::Vulkan { version: VulkanVersion::Vulkan1_1, spirv_version: SpirvVersion::SPIRV1_3 },
            ..CompilerOptions::default()
        };
        for kind in KINDS {
            let path = dir.join(format!("{kind}.glsl"));
            println!("cargo:rerun-if-changed={}", path.display());
            let body = std::fs::read_to_string(&path).expect("shader");
            for (stage, def, ext) in [(ShaderStage::Vertex, "VERTEX", "vert"), (ShaderStage::Fragment, "FRAGMENT", "frag")] {
                // #line makes errors point into the right file (source string 1 = common.glsl, 2 = <name>.glsl)
                let src = format!("#version 450\n#define {def} 1\n#line 1 1\n{common}\n#line 1 2\n{body}");
                let source = ShaderSource::from(src);
                let input = ShaderInput::new(&source, stage, &opts, None::<&[(&str, Option<&str>)]>, None).expect("shader input");
                let shader = match compiler.create_shader(input) {
                    Ok(s) => s,
                    Err(e) => panic!("{kind}.{ext} (source string 1 = common.glsl, 2 = {kind}.glsl): {e:?}"),
                };
                let words = shader.compile().unwrap_or_else(|e| panic!("{kind}.{ext}: {e:?}"));
                let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).collect();
                std::fs::write(out.join(format!("{kind}.{ext}.spv")), bytes).unwrap();
            }
        }
    }
}
