//! The project configuration. The checker is the only reader of tsconfig.json: JSONC, the extends chain, `${configDir}`,
//! files / include / exclude.
use std::collections::BTreeSet;

use tsrs_ast::{self as ast, Diagnostic, Kind, Node, SourceFile, SourceFileParseOptions};
use tsrs_core::{P, ScriptKind, arena::Region, json::{JsonMap, Value}, tspath};
use tsrs_diagnostics::Category;
use tsrs_tsoptions::ParseConfigHost;
use tsrs_vfs::FS;

use crate::wire::{n, object, s, strings, text, texts};

struct Host<'a> {
    fs: &'a dyn FS,
    cwd: &'a str,
}
impl ParseConfigHost for Host<'_> {
    fn fs(&self) -> &dyn FS {
        self.fs
    }
    fn get_current_directory(&self) -> &str {
        self.cwd
    }
}

/// The text of a diagnostic with its chain.
pub fn message(d: P<Diagnostic>) -> String {
    fn chain(links: &[P<Diagnostic>], out: &mut String) {
        for c in links {
            out.push(' ');
            out.push_str(&c.localize());
            chain(c.message_chain(), out);
        }
    }
    let mut out = d.localize();
    chain(d.message_chain(), &mut out);
    out
}

pub fn project_config(fs: &dyn FS, cwd: &str, params: &Value) -> Value {
    // The trees of the configuration and of the library files end here: the arena of the thread would keep them for good.
    let region = Region::new(1 << 20);
    let _scope = region.enter();
    let lib_dir = text(params, "libDir").unwrap_or("");
    let mut libs = texts(params, "defaultLibs");
    let mut out = JsonMap::new();
    let (mut names, mut errors, mut spans) = (Vec::new(), Vec::new(), JsonMap::new());
    let file = text(params, "file").map(|f| tspath::get_normalized_absolute_path(f, cwd));
    out.insert("configFile", s(file.clone().unwrap_or_default()));
    if let Some(file) = file {
        let mut files = vec![file.clone()];
        let (parsed, mut diags) = tsrs_tsoptions::get_parsed_command_line_of_config_file(&file, None, None, &Host { fs, cwd }, None);
        if let Some(parsed) = parsed {
            let options = parsed.compiler_options();
            if let Some(lib) = options.as_ref().and_then(|o| o.lib.clone()) {
                libs = lib;
            }
            diags.extend(parsed.get_config_file_parsing_diagnostics());
            names = parsed.file_names().to_vec();
            if let Some(o) = options {
                out.insert("options", tsrs_tsoptions::gojson::compiler_options_to_go_json(&o));
            }
            if let Some(config) = &parsed.config_file {
                config_spans(config.source_file, &mut spans);
                files.extend(parsed.extended_source_files());
            }
        }
        out.insert("configFiles", strings(files));
        for d in diags.into_iter().filter(|d| d.category() == Category::Error) {
            errors.push(object([
                ("code", s(format!("TS{}", d.code()))),
                ("message", s(message(d))),
                ("file", s(d.file().map_or(file.clone(), |f| f.file_name().to_string()))),
                ("pos", n(d.pos().map_or(-1, i64::from))),
                ("end", n(d.end().map_or(-1, i64::from))),
            ]));
        }
    }
    out.insert("fileNames", strings(names));
    out.insert("errors", Value::Array(errors));
    out.insert("spans", Value::Object(spans));
    out.insert("libFiles", strings(lib_closure(fs, lib_dir, &libs)));
    Value::Object(out)
}

/// The existing files `lib_dir`/<value> for the lib values, with every file that their `/// <reference path>` directives
/// reach; sorted, so that the order of global declarations does not depend on the order of the option.
fn lib_closure(fs: &dyn FS, lib_dir: &str, libs: &[String]) -> BTreeSet<String> {
    let mut seen = BTreeSet::new();
    if lib_dir.is_empty() {
        return seen;
    }
    let mut todo: Vec<String> = libs.iter().map(|l| tspath::get_normalized_absolute_path(l, lib_dir)).collect();
    while let Some(f) = todo.pop() {
        if seen.contains(&f) {
            continue;
        }
        let Some(text) = fs.read_file(&f) else { continue };
        let options = SourceFileParseOptions { file_name: f.clone(), path: tspath::to_path(&f, "", true), external_module_indicator_options: Default::default() };
        let file = tsrs_parser::parse_source_file(options, &text, ScriptKind::TS);
        let dir = tspath::get_directory_path(&f);
        todo.extend(file.referenced_files().iter().map(|r| tspath::get_normalized_absolute_path(&r.file_name, &dir)));
        seen.insert(f);
    }
    seen
}

/// Where "extends", "compilerOptions" and "compilerOptions.<option>" stand, for diagnostics about the configuration.
fn config_spans(file: P<SourceFile>, out: &mut JsonMap) {
    let Some(&first) = file.statements().nodes().first() else { return };
    let root = if first.kind() == Kind::ExpressionStatement { first.expression() } else { Some(first) };
    walk(file, root, "", out);
    fn walk(file: P<SourceFile>, of: Option<P<Node>>, prefix: &str, out: &mut JsonMap) {
        let Some(of) = of.filter(|o| o.kind() == Kind::ObjectLiteralExpression) else { return };
        for &p in of.properties() {
            let Some(name) = p.name().filter(|n| p.kind() == Kind::PropertyAssignment && ast::is_string_literal(*n)) else { continue };
            let key = format!("{prefix}{}", name.text());
            if out.get(&key).is_none() {
                let pos = tsrs_scanner::get_token_pos_of_node(name, file, false);
                out.insert(key, Value::Array(vec![n(i64::from(pos)), n(name.end().source_offset().map_or(-1, i64::from))]));
            }
            if prefix.is_empty() && name.text() == "compilerOptions" {
                walk(file, p.initializer(), "compilerOptions.", out);
            }
        }
    }
}
