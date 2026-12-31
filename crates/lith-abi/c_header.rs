// lith.h: the ABI for a native module that is written in C. Constants, field offsets and entries come from the same tables as for
// Rust; include/native-module.h, the part that is C, is appended.
use super::abi;
use super::manifest::Entry;

/// The C type of a parameter or result, None for one that is passed by value and has no C declaration.
fn c_type(ty: &str) -> Option<String> {
    let ty = ty.replace(' ', "");
    Some(match ty.as_str() {
        "()" => "void".into(),
        "bool" => "bool".into(),
        "u8" | "i8" | "u16" | "i16" | "u32" | "i32" | "u64" | "i64" => {
            format!("{}int{}_t", if ty.starts_with('u') { "u" } else { "" }, &ty[1..])
        }
        "usize" => "size_t".into(),
        "f32" => "float".into(),
        "f64" => "double".into(),
        "Value" => "LithValue".into(),
        "Status" | "TypeId" => "uint32_t".into(),
        "*constu8" => "const uint8_t *".into(),
        "*mutu8" => "uint8_t *".into(),
        "*constu16" => "const uint16_t *".into(),
        "*mutu16" => "uint16_t *".into(),
        "*constValue" => "const LithValue *".into(),
        "*mutValue" => "LithValue *".into(),
        "TeardownHook" => "LithTeardownHook".into(),
        _ if ty.starts_with("*const") => "const void *".into(),
        _ if ty.starts_with("*mut") || ty.starts_with("ObjectPtr<") => "void *".into(),
        _ => return None,
    })
}

/// Parameter names in the ABI that are words of C.
const C_WORDS: [&str; 2] = ["signed", "float"];

fn declaration(e: &Entry) -> Option<String> {
    let args = e.args.iter().map(|a| Some(format!("{} {}{}", c_type(a.ty)?, a.name, if C_WORDS.contains(&a.name) { "_" } else { "" }))).collect::<Option<Vec<_>>>()?;
    let args = if args.is_empty() { "void".into() } else { args.join(", ") };
    Some(format!("extern {} {}({args});\n", c_type(e.result)?, e.symbol))
}

pub fn generate(hash: u64) -> String {
    let mut text = format!(
        "// Written by lith-abi/build.rs. The ABI of Lith for native modules in C.\n#pragma once\n\
         #include <stdbool.h>\n#include <stddef.h>\n#include <stdint.h>\n#include <string.h>\n\n\
         #define LITH_LAYOUT_HASH \"{hash:016x}\"\ntypedef uint64_t LithValue;\ntypedef void (*LithTeardownHook)(uint64_t isolate);\n\n"
    );
    for (name, value) in [
        ("VAL_NULL", abi::VAL_NULL),
        ("VAL_UNDEFINED", abi::VAL_UNDEFINED),
        ("VAL_FALSE", abi::VAL_FALSE),
        ("VAL_TRUE", abi::VAL_TRUE),
        ("VAL_EXCEPTION", abi::VAL_EXCEPTION),
        ("VAL_HOLE", abi::VAL_HOLE),
    ] {
        text += &format!("#define LITH_{name} ((LithValue){}u)\n", value.0);
    }
    text += &format!("#define LITH_DOUBLE_OFFSET ((LithValue){}u)\n", abi::DOUBLE_OFFSET);
    text += &format!("#define LITH_STATUS_OK {}u\n#define LITH_STATUS_EXCEPTION {}u\n\n", abi::STATUS_OK.0, abi::STATUS_EXCEPTION.0);
    text += "// The offset of each field: LITH_FIELD(uint32_t, string, StringHeader, length)\n";
    text += "#define LITH_FIELD(T, object, type, field) (*(T *)((uint8_t *)(object) + LITH_OFFSET_##type##_##field))\n";
    for (name, _, _, fields, _) in abi::ABI_LAYOUTS {
        for (field, offset) in fields.iter() {
            text += &format!("#define LITH_OFFSET_{name}_{field} {offset}\n");
        }
    }
    text += "\n#ifdef __cplusplus\nextern \"C\" {\n#endif\n";
    text.extend(abi::ENTRIES.iter().filter_map(declaration));
    text += "#ifdef __cplusplus\n}\n#endif\n\n";
    text + include_str!("include/native-module.h")
}
