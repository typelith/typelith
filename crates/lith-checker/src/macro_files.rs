//! What a program sees of a macro file: the types of its macros and nothing of their code.
//!
//! A macro file exports constants `export const m = defineMacro<Signature>(…)`. It runs in the compiler, on the SDK of the compiler, which a
//! program that calls `m` need not have; and to check the code of the macros of the standard library with every program would cost time.
//! So the file system gives such a file as `export const m: Signature = null!`, with every other statement blank except types and
//! `import type`. Lines, and the columns of the signatures, stay. The program that is made of the macros gets the code, with
//! one signature for all macros: a class that a signature names would be compiled into the macro program. The library calls some of them there.
use std::{collections::{HashMap, HashSet}, sync::Arc, time::SystemTime};

use parking_lot::Mutex;
use tsrs_ast::{self as ast, Kind, ModifierFlags, Node, SourceFile, SourceFileParseOptions};
use tsrs_core::{P, ScriptKind, TextPos};
use tsrs_vfs::{Entries, FS, FileInfo, listingvfs::DirectoryListing};

use crate::graph::hash_of;

const SDK: [&str; 2] = ["@typelith/compiler/macro-sdk", "@typelith/compiler/hir"];

/// For a file and the hash of what was shown of it: the hash of the file, and whether its code was left out.
static SHOWN: Mutex<Option<HashMap<(String, String), (String, bool)>>> = Mutex::new(None);

fn shown(file: &str, hash: &str) -> Option<(String, bool)> {
    SHOWN.lock().as_ref()?.get(&(file.to_string(), hash.to_string())).cloned()
}

/// The hash of the file behind the text that the program has.
pub fn hash_on_disk(file: &str, hash: String) -> String {
    shown(file, &hash).map_or(hash, |(real, _)| real)
}

/// Whether the program has only the types of this macro file.
pub fn is_without_code(file: P<SourceFile>) -> bool {
    shown(file.file_name(), &hash_of(file.text())).is_some_and(|(_, without_code)| without_code)
}

pub struct MacroFiles {
    pub fs: Arc<dyn FS>,
    /// The program is made of macros
    pub with_code: bool,
}

macro_rules! forward {
    ($(fn $name:ident($($arg:ident: $ty:ty),*) -> $out:ty;)*) => { $(fn $name(&self, $($arg: $ty),*) -> $out { self.fs.$name($($arg),*) })* };
}

impl FS for MacroFiles {
    fn read_file(&self, path: &str) -> Option<String> {
        let text = self.fs.read_file(path)?;
        // Only spares the parse: what counts is the import that `signatures` looks for
        if !text.contains("defineMacro") || !(path.ends_with(".ts") || path.ends_with(".tsx")) || path.ends_with(".d.ts") {
            return Some(text);
        }
        let Some(shown) = (if self.with_code { code(path, &text) } else { signatures(path, &text) }) else { return Some(text) };
        SHOWN.lock().get_or_insert_default().insert((path.to_string(), hash_of(&shown)), (hash_of(&text), !self.with_code));
        Some(shown)
    }
    forward! {
        fn use_case_sensitive_file_names() -> bool;
        fn file_exists(path: &str) -> bool;
        fn write_file(path: &str, data: &str) -> Result<(), String>;
        fn append_file(path: &str, data: &str) -> Result<(), String>;
        fn remove(path: &str) -> Result<(), String>;
        fn chtimes(path: &str, a_time: SystemTime, m_time: SystemTime) -> Result<(), String>;
        fn directory_exists(path: &str) -> bool;
        fn get_accessible_entries(path: &str) -> Entries;
        fn stat(path: &str) -> Option<FileInfo>;
        fn realpath(path: &str) -> String;
        fn realpath_in(real_directory: &dyn Fn() -> String, name: &str) -> Option<String>;
        fn list_directory(path: &str, limit: usize) -> DirectoryListing;
    }
}

/// The local names of `defineMacro` and `defineFinalize`, imported from the SDK.
fn definers(file: P<SourceFile>) -> Option<(&'static str, Option<&'static str>)> {
    let imported: Vec<P<Node>> = file.statements().nodes().iter().filter(|s| s.kind() == Kind::ImportDeclaration).map(|s| s.as_import_declaration())
        .filter(|i| SDK.contains(&i.module_specifier().text()))
        .filter_map(|i| i.import_clause()?.as_import_clause().named_bindings()).filter(|b| b.kind() == Kind::NamedImports)
        .flat_map(|b| b.as_named_imports().elements().nodes().to_vec()).collect();
    let local = |of: &str| imported.iter().find_map(|e| {
        let name = e.name()?;
        (e.property_name().unwrap_or(name).text() == of).then(|| name.text())
    });
    Some((local("defineMacro")?, local("defineFinalize")))
}

fn offset(at: TextPos) -> usize {
    at.source_offset().expect("a parsed node has a place") as usize
}

fn blank(text: &str, into: &mut String) {
    into.extend(text.bytes().map(|b| if b == b'\n' || b == b'\r' { b as char } else { ' ' }));
}

/// The names in a text; more than those that refer to something, which only keeps more.
fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$')).filter(|w| !w.is_empty())
}

/// A statement that declares or imports types: the names, and the text of an import that also had values, which then are types only.
fn types_of(statement: P<Node>) -> Option<(Vec<&'static str>, Option<String>)> {
    match statement.kind() {
        Kind::InterfaceDeclaration | Kind::TypeAliasDeclaration => Some((vec![statement.name()?.text()], None)),
        Kind::ImportDeclaration => {
            let import = statement.as_import_declaration();
            let (clause, specifier) = (import.import_clause()?, import.module_specifier().text());
            let mut names: Vec<_> = clause.name().map(|n| n.text()).into_iter().collect();
            let bindings = clause.as_import_clause().named_bindings();
            let listed = bindings.filter(|b| b.kind() == Kind::NamedImports).map(|b| b.as_named_imports().elements().nodes());
            match listed {
                Some(all) => names.extend(all.iter().filter_map(|e| e.name()).map(|n| n.text())),
                None => names.extend(bindings.and_then(|b| b.name()).map(|n| n.text())),
            }
            // The program need not have the SDK
            if SDK.contains(&specifier) {
                return None;
            }
            if clause.is_type_only() {
                return Some((names, None));
            }
            // A type of `import d, { a }` would need two imports
            let list: Vec<_> = listed.filter(|_| clause.name().is_none())?.iter()
                .filter_map(|e| Some(format!("{} as {}", e.property_name().or(e.name())?.text(), e.name()?.text()))).collect();
            Some((names, Some(format!("import type {{ {} }} from {specifier:?};", list.join(", ")))))
        }
        _ => None,
    }
}

struct Macro {
    /// The end of its name, and of its initializer
    name: usize,
    end: usize,
    /// None for `finalize`
    signature: Option<(usize, usize)>,
}

/// `name = defineMacro<Signature>(…)` or `name = defineFinalize(…)`
fn macro_of(declaration: P<Node>, (define, finalize): (&str, Option<&str>)) -> Option<Macro> {
    let call = declaration.initializer()?;
    if call.kind() != Kind::CallExpression || declaration.type_node().is_some() {
        return None;
    }
    let callee = call.expression().filter(|c| c.kind() == Kind::Identifier)?;
    let signature = match call.type_arguments() {
        [signature] if callee.text() == define => Some((offset(signature.pos()), offset(signature.end()))),
        [] if Some(callee.text()) == finalize => None,
        _ => return None,
    };
    Some(Macro { name: offset(declaration.name()?.end()), end: offset(call.end()), signature })
}

fn parse(path: &str, text: &str) -> P<SourceFile> {
    let options = SourceFileParseOptions { file_name: path.into(), path: path.to_string().into(), external_module_indicator_options: Default::default() };
    tsrs_parser::parse_source_file(options, text, if path.ends_with(".tsx") { ScriptKind::TSX } else { ScriptKind::TS })
}

/// The macros that a statement exports.
fn macros_of(statement: P<Node>, define: (&str, Option<&str>)) -> Vec<Macro> {
    if statement.kind() != Kind::VariableStatement || !ast::has_syntactic_modifier(statement, ModifierFlags::Export) {
        return Vec::new();
    }
    let list = statement.as_variable_statement().declaration_list();
    list.as_variable_declaration_list().declarations().nodes().iter().filter_map(|d| macro_of(*d, define)).collect()
}

/// The text without the signatures, None for a file that defines no macro.
fn code(path: &str, text: &str) -> Option<String> {
    let region = tsrs_core::arena::Region::new(1 << 16);
    let _scope = region.enter();
    let file = parse(path, text);
    let define = definers(file)?;
    let (mut out, mut at) = (String::with_capacity(text.len()), 0);
    for (from, to) in file.statements().nodes().iter().flat_map(|s| macros_of(*s, define)).filter_map(|m| m.signature) {
        // The lines stay, so the name takes two bytes that are on one; `<A>` has no room for it
        let room = |i: &usize| text.is_char_boundary(*i) && text.is_char_boundary(i + 2) && !text[*i..i + 2].contains(['\n', '\r']);
        if let Some(i) = (from..to - 1).find(room) {
            out.push_str(&text[at..from]);
            blank(&text[from..i], &mut out);
            out.push_str("$_");
            blank(&text[i + 2..to], &mut out);
            at = to;
        }
    }
    out.push_str(&text[at..]);
    out.push_str("\ntype $_ = { (...args: readonly unknown[]): never; <A, B = 0, C = 0, D = 0, E = 0, F = 0, G = 0, H = 0>(...args: readonly unknown[]): never };\n");
    Some(out)
}

/// The text without code, None for a file that defines no macro.
fn signatures(path: &str, text: &str) -> Option<String> {
    let region = tsrs_core::arena::Region::new(1 << 16);
    let _scope = region.enter();
    let file = parse(path, text);
    let define = definers(file)?;
    let place = |n: P<Node>| (offset(n.pos()), offset(n.end()));
    let (mut types, mut macros, mut used) = (Vec::new(), Vec::new(), HashSet::new());
    for &statement in file.statements().nodes() {
        let (from, to) = place(statement);
        let exported = ast::has_syntactic_modifier(statement, ModifierFlags::Export);
        if let Some((names, instead)) = types_of(statement) {
            if exported {
                used.extend(names.iter().copied());
            }
            types.push((from, to, names, instead));
        } else {
            let found = macros_of(statement, define);
            used.extend(found.iter().filter_map(|m| m.signature).flat_map(|(from, to)| words(&text[from..to])));
            if !found.is_empty() {
                macros.push((from, to, found, None));
            }
        }
    }
    // Types that a signature needs, and those that these need. The code has its own, of the SDK for example.
    let mut kept = Vec::new();
    while let Some(i) = types.iter().position(|(_, _, names, _)| names.iter().any(|n| used.contains(n))) {
        let (from, to, _, instead) = types.swap_remove(i);
        used.extend(words(&text[from..to]));
        kept.push((from, to, Vec::new(), instead));
    }
    kept.extend(macros);
    kept.sort_by_key(|(from, ..)| *from);

    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for (from, to, macros, instead) in kept {
        blank(&text[at..from], &mut out);
        at = from;
        if let Some(import) = instead {
            out.extend(text[from..to].chars().filter(|c| *c == '\n'));
            out.push_str(&import);
            at = to;
        }
        for m in macros {
            out.push_str(&text[at..m.name]);
            let mut rest = m.name;
            if let Some((from, to)) = m.signature {
                out.push(':');
                blank(&text[m.name + 1..from], &mut out);
                out.push_str(&text[from..to]);
                rest = to;
            }
            out.push_str("=null!");
            let end = (rest + "=null!".len()..m.end).find(|i| text.is_char_boundary(*i)).unwrap_or(m.end);
            // Lines that this took the place of
            out.extend(text[rest..end].chars().filter(|c| *c == '\n'));
            blank(&text[end..m.end], &mut out);
            at = m.end;
        }
        out.push_str(&text[at..to]);
        at = to;
    }
    blank(&text[at..], &mut out);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::{code, signatures};

    #[test]
    fn keeps_the_signatures_where_they_are() {
        let text = r#"import { defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; import { defineFinalize } from "@typelith/compiler/macro-sdk";
import type { Used } from "./used.ts";
import type { Unused } from "./unused.ts";
import type { NodeId } from "@typelith/compiler/macro-sdk";
import { value, type Mixed as Other } from "./mixed.ts";
interface Options { readonly of: Used; readonly other: Other }
export interface Shown { /* a NodeId */ readonly at: number }
const helper = (ctx: TirMacroContext): Unused => ctx;
/** é */
export const m = defineMacro<<T>(text: string, o: Options) => T>(ctx => {
  helper(ctx);
});
export const finalize = defineFinalize(() => {});
export const other = 1;
"#;
        let shown = signatures("/a.ts", text).unwrap();
        assert_eq!(shown.matches('\n').count(), text.matches('\n').count());
        let lines: Vec<&str> = shown.lines().map(str::trim_end).filter(|l| !l.is_empty()).collect();
        assert_eq!(lines, [
            r#"import type { Used } from "./used.ts";"#,
            r#"import type { value as value, Mixed as Other } from "./mixed.ts";"#,
            "interface Options { readonly of: Used; readonly other: Other }",
            "export interface Shown { /* a NodeId */ readonly at: number }",
            "/** é */",
            "export const m:              <T>(text: string, o: Options) => T=null!",
            "  ;",
            "export const finalize=null!                     ;",
        ]);
        let column = |t: &str| t.lines().nth(9).unwrap().find("<T>(text");
        assert_eq!(column(&shown), column(text));
        assert_eq!(signatures("/b.ts", "export const a = 1;\n"), None);
        let run = code("/a.ts", text).unwrap();
        assert_eq!(run, text.replace("<<T>(text: string, o: Options) => T>", "<$_                                >") + "\ntype $_ = { (...args: readonly unknown[]): never; <A, B = 0, C = 0, D = 0, E = 0, F = 0, G = 0, H = 0>(...args: readonly unknown[]): never };\n");
        let text = "import { defineMacro } from \"@typelith/compiler/macro-sdk\";\nexport const m = defineMacro<\n\t() => {\n}>(() => {});\n";
        assert_eq!(code("/c.ts", text).unwrap().split("\ntype $_").next().unwrap(), text.replace("\t() => {\n}", "$_      \n "));
    }
}
