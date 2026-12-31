//! The import graph of a program. The checker is the only module resolver.
use std::collections::{HashMap, HashSet};

use sha2::{Digest, Sha256};
use tsrs_ast::{self as ast, Kind, Node, SourceFile, Symbol, SymbolFlags};
use tsrs_checker::Checker;
use tsrs_compiler::Program;
use tsrs_core::{P, ScriptKind, json::{JsonMap, Value}, tspath};

use crate::wire::{n, object, s, texts};

pub fn hash_of(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}
/// The hash of the file on disk.
pub fn source_hash(file: P<SourceFile>) -> String {
    crate::macro_files::hash_on_disk(file.file_name(), hash_of(file.text()))
}

/// `declare module "S" { … }`
pub fn is_ambient_module(d: P<Node>) -> bool {
    d.kind() == Kind::ModuleDeclaration && d.name().is_some_and(|n| n.kind() == Kind::StringLiteral)
}

/// The file contributes declarations that the checker merges outside the file itself (the sources of `initialize_checker`).
fn is_ambient_file(f: P<SourceFile>) -> bool {
    !ast::is_external_or_common_js_module(f)
        || !f.module_augmentations().is_empty()
        || !f.pattern_ambient_modules().is_empty()
        || f.as_node().symbol().is_some() && f.global_exports().is_some_and(|g| !g.is_empty())
}

/// Every file reached from the roots (roots first, then breadth-first in the order of the imports) with its imports, each with
/// the file that the program resolved it to; and every file that others may depend on without an import. The caller decides which
/// files are modules.
pub fn module_graph(program: &'static Program, checker: &mut Checker, params: &Value) -> Value {
    let hash = |f: P<SourceFile>| ("sourceHash", s(source_hash(f)));
    let mut ambient: Vec<P<SourceFile>> = program.get_source_files().iter().copied().filter(|f| is_ambient_file(*f)).collect();
    ambient.sort_by(|a, b| a.file_name().cmp(b.file_name()));
    let ambient = ambient.into_iter().map(|f| object([("file", s(f.file_name())), hash(f)])).collect();

    let mut queue: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for root in texts(params, "roots") {
        let root = tspath::get_normalized_absolute_path(&root, program.get_current_directory());
        if seen.insert(root.clone()) {
            queue.push(root);
        }
    }
    if program.get_source_files().is_empty() {
        return object([("files", Value::Array(Vec::new())), ("ambientFiles", ambient_value(ambient))]);
    }
    let mut no_source = NoSource { c: checker, program, js: HashMap::new(), probes: Vec::new() };
    let mut files = Vec::new();
    let mut macros = HashSet::new();
    let mut i = 0;
    while i < queue.len() {
        let name = queue[i].clone();
        i += 1;
        let Some(file) = program.get_source_file(&name) else {
            files.push(object([("file", s(name)), ("found", Value::Bool(false)), ("sourceHash", s("")), ("imports", Value::Array(Vec::new()))]));
            continue;
        };
        let needs_js = no_source.requests(file);
        let mut imports = Vec::new();
        let mut follow = |target: &str| {
            if !target.is_empty() && seen.insert(target.to_string()) {
                queue.push(target.to_string());
            }
        };
        for &spec in file.imports() {
            let is_macro = is_macro_import(spec);
            let (row, target) = import_of(program, file, spec, needs_js.get(&spec), is_macro);
            if is_macro && !target.is_empty() {
                macros.insert(target.clone());
            }
            imports.push(row);
            follow(&target);
        }
        // The implicit edge of a JSX file to `<jsxImportSource>/jsx-runtime`
        if matches!(file.script_kind(), ScriptKind::TSX | ScriptKind::JSX)
            && let (_, Some(spec)) = program.get_jsx_runtime_import_specifier(file.path())
        {
            let target = target_of(program, file, spec);
            if !target.is_empty() && target != name {
                imports.push(object([("specifier", s(spec.text())), ("kind", s("import")), ("pos", n(0)), ("end", n(0)), ("target", s(target.clone()))]));
                follow(&target);
            }
        }
        let without_code = crate::macro_files::is_without_code(file);
        files.push(object([("file", s(name)), ("found", Value::Bool(true)), hash(file), ("withoutCode", Value::Bool(without_code)), ("imports", Value::Array(imports))]));
    }
    let mut macros: Vec<String> = macros.into_iter().collect();
    macros.sort();
    let macros = macros.into_iter().map(|name| {
        let mut exports: Vec<Value> = Vec::new();
        if let Some(symbol) = program.get_source_file(&name).and_then(|f| f.as_node().symbol()) {
            let mut names: Vec<String> = no_source.c.get_exports_of_module_exported(symbol).into_iter().filter(|e| e.flags().intersects(SymbolFlags::Value)).map(|e| e.name().to_string()).collect();
            names.sort();
            exports = names.into_iter().map(s).collect();
        }
        object([("file", s(name)), ("exports", Value::Array(exports))])
    }).collect();
    let mut out = JsonMap::new();
    out.insert("files", Value::Array(files));
    out.insert("macros", Value::Array(macros));
    if !no_source.probes.is_empty() {
        out.insert("probes", Value::Array(no_source.probes.into_iter().map(|(p, found)| object([("path", s(p)), ("found", Value::Bool(found))])).collect()));
    }
    out.insert("ambientFiles", ambient_value(ambient));
    Value::Object(out)
}

fn ambient_value(rows: Vec<Value>) -> Value {
    Value::Array(rows)
}

fn resolved(program: &Program, file: P<SourceFile>, spec: P<Node>) -> Option<&'static str> {
    program.get_resolved_module_from_module_specifier(file, spec).filter(|r| r.is_resolved()).map(|r| r.resolved_file_name)
}

/// The source file that the specifier resolved to, empty when it is not a file of the program.
fn target_of(program: &Program, file: P<SourceFile>, spec: P<Node>) -> String {
    resolved(program, file, spec).filter(|f| program.get_source_file(f).is_some()).unwrap_or("").to_string()
}

/// `import … from "spec" with { type: "macro" }`, or the same of an export: the file runs in the compiler.
fn is_macro_import(spec: P<Node>) -> bool {
    let Some(attributes) = spec.parent().and_then(|p| match p.kind() {
        Kind::ImportDeclaration => p.as_import_declaration().attributes(),
        Kind::ExportDeclaration => p.as_export_declaration().attributes(),
        _ => None,
    }) else {
        return false;
    };
    attributes.as_import_attributes().attributes().nodes().iter().any(|a| {
        let a = a.as_import_attribute();
        a.name().is_some_and(|n| n.text() == "type") && a.value().text() == "macro"
    })
}

fn import_of(program: &Program, file: P<SourceFile>, spec: P<Node>, no_source: Option<&String>, is_macro: bool) -> (Value, String) {
    let (mut kind, mut end, mut at) = ("import", spec.end(), spec.parent());
    if let Some(p) = at {
        let up = p.parent();
        match (p.kind(), up.map(|u| u.kind())) {
            (Kind::ExportDeclaration, _) => kind = "reexport",
            (Kind::CallExpression, _) => (kind, end) = ("dynamic", p.end()),
            (Kind::NewExpression, Some(Kind::NewExpression)) => (kind, end, at) = ("worker", up.unwrap().end(), up),
            (Kind::LiteralType, Some(Kind::ImportType)) => (kind, at) = ("dynamic", up),
            (Kind::ExternalModuleReference, Some(_)) => at = up,
            _ => {}
        }
    }
    let pos = at.map_or(0, |at| tsrs_scanner::get_token_pos_of_node(at, file, false));
    let target = target_of(program, file, spec);
    let mut row = JsonMap::new();
    row.insert("specifier", s(spec.text()));
    row.insert("kind", s(kind));
    row.insert("pos", n(i64::from(pos)));
    row.insert("end", n(end.source_offset().map_or(-1, i64::from)));
    row.insert("target", s(target.clone()));
    if is_macro {
        row.insert("macro", Value::Bool(true));
    }
    if let Some(f) = no_source {
        row.insert("noSource", s(f.clone()));
    }
    (Value::Object(row), target)
}

/// Looks for imports whose code is only JavaScript.
struct NoSource<'a> {
    c: &'a mut Checker,
    program: &'static Program,
    /// Declaration file → whether JavaScript stands behind it
    js: HashMap<P<Node>, bool>,
    /// File existence checks that affect the graph without adding an edge
    probes: Vec<(String, bool)>,
}

type Suspects = HashMap<P<Symbol>, P<Node>>;

impl NoSource<'_> {
    /// The module requests that need code there is no source for: specifier → the file that shows it, which is the JavaScript
    /// file it resolved to, or the declaration file (one of a package, or one with a JavaScript file beside it) that declares a
    /// value the file uses. An import without bindings runs the module, so it always needs the code. A binding used only as a
    /// type, and a re-export that nobody here uses, need none.
    fn requests(&mut self, file: P<SourceFile>) -> HashMap<P<Node>, String> {
        let mut out = HashMap::new();
        if file.is_declaration_file() {
            return out;
        }
        let (mut suspects, mut names): (Suspects, HashSet<&'static str>) = Default::default();
        for &spec in file.imports() {
            let Some(at) = spec.parent().filter(|p| p.kind() != Kind::LiteralType) else { continue };
            let mut clause = None;
            if at.kind() == Kind::ImportDeclaration {
                clause = at.import_clause();
                if clause.is_some_and(|c| c.as_import_clause().phase_modifier() == Kind::TypeKeyword) {
                    continue;
                }
            } else if ast::is_exclusively_type_only_import_or_export(at) {
                continue;
            }
            let target = resolved(self.program, file, spec);
            if let Some(t) = target.filter(|t| [".js", ".jsx", ".mjs", ".cjs"].iter().any(|e| tspath::file_extension_is(t, e))) {
                out.insert(spec, t.to_string());
                continue;
            }
            if at.kind() != Kind::ImportDeclaration && at.kind() != Kind::CallExpression {
                continue;
            }
            // Even an empty list after erasing the individual type specifiers evaluates the module.
            let mut bound = Vec::new();
            if let Some(clause) = clause {
                if clause.name().is_some() {
                    bound.push(clause);
                }
                match clause.as_import_clause().named_bindings() {
                    Some(b) if b.kind() == Kind::NamespaceImport => bound.push(b),
                    Some(b) => bound.extend(b.elements().iter().copied().filter(|e| !e.as_import_specifier().is_type_only())),
                    None => {}
                }
            }
            if !bound.is_empty() {
                for decl in bound {
                    if let Some(sym) = self.c.get_symbol_of_declaration_exported(decl)
                        && self.behind(Some(sym)).is_some()
                    {
                        suspects.insert(sym, spec);
                        names.insert(decl.name().unwrap().text());
                    }
                }
                continue;
            }
            if let Some(f) = target.and_then(|t| self.program.get_source_file(t))
                && f.is_declaration_file()
                && self.has_js(f)
            {
                out.insert(spec, f.file_name().to_string());
                continue;
            }
            if at.kind() == Kind::CallExpression {
                let sym = self.c.get_symbol_at_location_exported(spec);
                if let Some(f) = self.behind(sym) {
                    out.insert(spec, f);
                }
            }
        }
        if !suspects.is_empty() {
            file.as_node().for_each_child(&mut |n| self.reads(n, &suspects, &names, &mut out));
        }
        out
    }

    fn reads(&mut self, n: P<Node>, suspects: &Suspects, names: &HashSet<&'static str>, out: &mut HashMap<P<Node>, String>) -> bool {
        if n.kind() == Kind::Identifier
            && names.contains(n.text())
            && let Some(sym) = self.value_read(n)
            && let Some(&spec) = suspects.get(&sym)
            && !out.contains_key(&spec)
            && let Some(f) = self.read_from(n, sym)
        {
            out.insert(spec, f);
        }
        n.for_each_child(&mut |k| self.reads(k, suspects, names, out))
    }

    /// The symbol the identifier reads the value of; none in a type, a declaration name or an import / export list.
    fn value_read(&mut self, n: P<Node>) -> Option<P<Symbol>> {
        let p = n.parent()?;
        if p.kind() == Kind::ShorthandPropertyAssignment && p.name() == Some(n) {
            return self.c.get_shorthand_assignment_value_symbol(Some(p));
        }
        if p.kind() == Kind::PropertyAccessExpression && p.name() == Some(n) || !ast::is_expression_node(n) || ast::is_part_of_type_query(n) || ast::is_part_of_type_node(n) {
            return None;
        }
        self.c.get_symbol_at_location_exported(n)
    }

    /// The declaration file behind the value read at `n`: for `ns.x` only `x` counts.
    fn read_from(&mut self, n: P<Node>, sym: P<Symbol>) -> Option<String> {
        let p = n.parent()?;
        if p.kind() == Kind::PropertyAccessExpression && self.target(sym).flags().intersects(SymbolFlags::ValueModule) {
            let member = self.c.get_symbol_at_location_exported(p.name()?);
            return self.behind(member);
        }
        self.behind(Some(sym))
    }

    fn target(&mut self, sym: P<Symbol>) -> P<Symbol> {
        if sym.flags().intersects(SymbolFlags::Alias) { self.c.get_aliased_symbol(sym) } else { sym }
    }

    /// The declaration file that declares the value `sym` stands for, or a value of the module it stands for, when JavaScript
    /// is behind that file. A type and an enum (its members are inlined) need no code.
    fn behind(&mut self, sym: Option<P<Symbol>>) -> Option<String> {
        let sym = self.target(sym?);
        if !sym.flags().intersects(SymbolFlags::Value) || sym.flags().intersects(SymbolFlags::Enum) {
            return None;
        }
        let d = sym.value_declaration()?;
        if d.kind() == Kind::SourceFile || is_ambient_module(d) {
            for e in self.c.get_exports_of_module_exported(sym) {
                let t = self.target(e);
                if t.value_declaration().is_some_and(|d| d.kind() != Kind::SourceFile)
                    && let Some(f) = self.behind(Some(t))
                {
                    return Some(f);
                }
            }
            return None;
        }
        let f = ast::get_source_file_of_node(Some(d))?;
        if f.is_declaration_file() && self.has_js(f) { Some(f.file_name().to_string()) } else { None }
    }

    fn has_js(&mut self, f: P<SourceFile>) -> bool {
        if let Some(&has) = self.js.get(&f.as_node()) {
            return has;
        }
        let mut has = self.program.is_source_file_from_external_library(f);
        if !has {
            for (decl, js) in [(".d.ts", ".js"), (".d.mts", ".mjs"), (".d.cts", ".cjs")] {
                if let Some(stem) = f.file_name().strip_suffix(decl) {
                    let path = format!("{stem}{js}");
                    has = self.program.host().fs().file_exists(&path);
                    self.probes.push((path, has));
                    break;
                }
            }
        }
        self.js.insert(f.as_node(), has);
        has
    }
}
