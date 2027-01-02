// For the build script of a native module that is written in C: the manifest rows of its entries, read from the C file. With LITH_MANIFEST
// include/native-module.h makes the preprocessor write, for each entry,
//
//   LITH_ROW <fast|export> <result> <name> (<type> <name>, …) LITH_ROW_END <symbol> ;
#[path = "manifest_asm.rs"]
mod manifest_asm;

/// How a type of native-module.h stands in the manifest: as lith-macros writes the Rust type that it is.
fn kind(ty: &str) -> &'static str {
    match ty {
        "void" => r#"{"kind":"void"}"#,
        "number" => r#"{"kind":"number","repr":"f64"}"#,
        "boolean" => r#"{"kind":"bool"}"#,
        "string" => r#"{"kind":"string"}"#,
        "bytes" => r#"{"kind":"bytes"}"#,
        "optional_string" => r#"{"kind":"option","value":{"kind":"string"}}"#,
        "callback" => r#"{"kind":"function","args":[{"kind":"number","repr":"f64"}],"result":{"kind":"void"}}"#,
        _ => panic!("no type of a native module: {ty}"),
    }
}

fn camel(name: &str) -> String {
    let mut words = name.split('_');
    let first = words.next().unwrap().to_string();
    words.fold(first, |text, word| text + word[..1].to_uppercase().as_str() + &word[1..])
}

fn row(module: &str, text: &str) -> String {
    let (entry, symbol) = text.split_once("LITH_ROW_END").expect("LITH_ROW without its end");
    let symbol = symbol.split_once(';').expect("a row ends in `;`").0.trim();
    let (head, params) = entry.trim().strip_suffix(')').and_then(|e| e.split_once('(')).expect("a row has parameters");
    let [abi, result, name] = head.split_whitespace().collect::<Vec<_>>()[..] else { panic!("not a row: {head}") };
    let abi = if abi == "fast" { "scalar" } else { "status-out" };
    let params = params.split(',').map(|param| {
        let (ty, name) = param.trim().split_once(char::is_whitespace).expect("a parameter has a type and a name");
        format!(r#"{{"name":"{}","type":{}}}"#, camel(name.trim()), kind(ty))
    }).collect::<Vec<_>>().join(",");
    assert!(abi != "scalar" || !params.contains(r#""kind":"bytes""#), "{name}: bytes are for LITH_EXPORT");
    format!(
        r#"{{"k":"fn","m":"{module}","rt":1,"abi":"{abi}","sym":"{symbol}","name":"{}","params":[{}],"result":{}}}"#,
        camel(name), params, kind(result)
    )
}

/// The Rust source that puts the rows into the manifest section. `module` is `lith:native:<crate>`, which `native_module!` gives its public name. `preprocessed` is what the preprocessor writes with LITH_MANIFEST.
pub fn source(module: &str, preprocessed: &str) -> String {
    // Without the lines that name the file and the line
    let text: String = preprocessed.lines().filter(|line| !line.starts_with('#')).flat_map(|line| [line, " "]).collect();
    let rows: Vec<String> = text.split("LITH_ROW ").skip(1).map(|text| row(module, text)).collect();
    assert!(!rows.is_empty(), "the C file has no entries");
    // The text of `asm!`: braces are doubled
    let line: String = rows.join("\n").chars().map(|c| match c {
        '"' => "\\\"".into(),
        '{' => "{{".into(),
        '}' => "}}".into(),
        '\n' => "\\n".into(),
        c => { assert!((' '..='~').contains(&c) && c != '\\'); c.to_string() }
    }).chain(["\\n".into()]).collect::<Vec<String>>().concat();
    let (elf, macho, coff) = manifest_asm::sections(&line);
    format!("::lith::__native::manifest!({elf:?}, {macho:?}, {coff:?});\n")
}
