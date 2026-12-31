//! The native module of the compiled front end. A node, type, symbol or signature is the 32-bit offset of its object in the arena of
//! the checker (units of 8 bytes, 0 for none); the arena is at a constant address, so reading a field through one is an add and a load.
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{Arc, atomic::{AtomicU32, Ordering}};

use rustc_hash::FxHashMap;
use tsrs_api::session::SnapshotData;
use tsrs_ast::{self as ast, Diagnostic, Kind, ModifierFlags, Node, SourceFile, Symbol};
use tsrs_checker::*;
use tsrs_compiler::Program;
use tsrs_core::{P, arena::{Region, RegionScope}, ScriptTarget, context::Context, json::Value};
use tsrs_diagnostics::Category;
use tsrs_transformers::jsxtransforms as jsx;
use tsrs_project::Handle;

use crate::{Checker as Session, graph, wire};

/// A checker of one program and the region of what it allocates
pub struct Owned {
    checker: Box<Checker>,
    region: Region,
    program: &'static Program,
}
// SAFETY: one thread at a time holds it; between two it is in the pool of the session.
unsafe impl Send for Owned {}
impl Owned {
    /// Frees the checker while its program is alive. When something that lives as long as the program refers to its region, both go with the
    /// data that this program shares with those made from it by later edits.
    fn free(self) {
        if self.region.escaped() {
            let shared = std::ptr::from_ref(&**self.program).cast::<()>() as usize;
            let owner = Region::containing(shared).expect("the files of a program have a region");
            owner.on_free(Box::new(move || drop(self)));
        }
    }
}
/// Snapshot, project, and whether it is for the modules of std. Those know the classes of std that are those of the library; the relations
/// of such a checker are never lent to a module of a program.
type Of = (u32, u32, bool);
/// The idle checkers. The pool has as many as there were threads at work at once.
pub type Pool = HashMap<Of, Vec<Owned>>;

/// A checker that one thread holds, with the last list that it answered. The snapshot stays alive as long.
pub struct Held {
    checker: Box<Checker>,
    list: Vec<u32>,
    texts: Vec<String>,
    pushed: Vec<u32>,
    /// The answers of `known_type` and `known_symbol` by node
    types: FxHashMap<u32, Option<P<Type>>>,
    symbols: FxHashMap<u32, Option<P<Symbol>>>,
    program: &'static Program,
    file: P<SourceFile>,
    of: Of,
    session: Arc<Session>,
    scope: RegionScope,
    region: Region,
    data: Arc<SnapshotData>,
}

/// SAFETY of every use: the front end passes on only what it got from this module, in the type it got it as (its handles are
/// branded), and reads nothing after `leave` or the release of the snapshot.
#[inline(always)]
fn p<T>(v: u32) -> P<T> {
    unsafe { P::from_bits((v as usize) << 3) }
}
#[inline(always)]
fn h<T>(p: P<T>) -> u32 {
    (p.to_bits() >> 3) as u32
}
fn held(x: f64) -> &'static mut Held {
    unsafe { &mut *(x as usize as *mut Held) }
}
#[inline]
fn cx(x: f64) -> &'static mut Checker {
    &mut held(x).checker
}
/// The open sessions by their number. A number is never given out again: other processes and threads keep what they know of a session by it.
static SESSIONS: parking_lot::Mutex<Vec<(u32, Arc<Session>)>> = parking_lot::Mutex::new(Vec::new());

fn session_of(number: u32) -> Result<Arc<Session>, String> {
    let open = SESSIONS.lock();
    open.iter().find(|(n, _)| *n == number).map(|(_, s)| s.clone()).ok_or_else(|| format!("no session {number}"))
}
fn out<T: 'static>(x: f64, l: impl AsRef<[P<T>]>) -> u32 {
    let l = l.as_ref();
    let list = &mut held(x).list;
    list.clear();
    list.extend(l.iter().map(|p| h(*p)));
    l.len() as u32
}

trait Word {
    fn word(self) -> u32;
}
impl<T> Word for P<T> {
    #[inline(always)]
    fn word(self) -> u32 {
        h(self)
    }
}
impl<T> Word for Option<P<T>> {
    #[inline(always)]
    fn word(self) -> u32 {
        self.map_or(0, h)
    }
}
macro_rules! word { ($($t:ty),*) => { $(impl Word for $t { #[inline(always)] fn word(self) -> u32 { self as u32 } })* } }
word!(bool, u8, u16, u32, usize, Kind);

fn kind_of(k: u32) -> Kind {
    assert!(k < Kind::Count as u32);
    // SAFETY: Kind is repr(i16) with contiguous discriminants from 0 to Count.
    unsafe { std::mem::transmute(k as i16) }
}
fn signature_kind(k: u32) -> SignatureKind {
    if k == 0 { SignatureKind::Call } else { SignatureKind::Construct }
}
/// The value of a string, number or bigint literal type as JavaScript writes it.
fn literal_value(t: P<Type>) -> String {
    match t.as_literal_type().value() {
        Some(LiteralValue::String(s)) => s.to_string(),
        Some(LiteralValue::Number(n)) => n.to_string(),
        Some(LiteralValue::Boolean(b)) => b.to_string(),
        Some(LiteralValue::BigInt(b)) => b.to_string(),
        None => String::new(),
    }
}

thread_local! {
    /// The panics since `take_panic`, on this thread
    static PANICS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}
/// The front end reports a panic of the checker with what is noted here, where an exception has no place for it.
fn note_panics() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let before = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |panic| {
            before(panic);
            let place = panic.location().map_or_else(String::new, |l| format!(" ({}:{})", l.file(), l.line()));
            let text = panic.payload_as_str().unwrap_or("panic").to_string() + &place;
            // A thread that ends has no list any more.
            let _ = PANICS.try_with(|p| p.borrow_mut().push(text));
        }));
    });
}
/// What panicked on this thread since the last call: "" for nothing.
#[lith::export]
pub fn take_panic() -> String {
    PANICS.take().join("; ")
}
/// For the tests of what follows a panic: the next work on the file with this name panics, once, after the checker has begun.
#[lith::export]
pub fn panic_at(file: &str) {
    *PANIC_AT.lock() = Some(file.to_string());
}
static PANIC_AT: parking_lot::Mutex<Option<String>> = parking_lot::Mutex::new(None);

#[lith::export]
pub fn open(cwd: &str, macro_program: bool) -> u32 {
    static LAST: AtomicU32 = AtomicU32::new(0);
    note_panics();
    let number = LAST.fetch_add(1, Ordering::Relaxed) + 1;
    let session = Arc::new(Session::new(cwd, macro_program));
    SESSIONS.lock().push((number, session));
    number
}
#[lith::export]
pub fn request(session: u32, method: &str, params: &str) -> Result<String, String> {
    session_of(session)?.request(method, params)
}
/// Ends a session. No thread holds a checker of it.
#[lith::export]
pub fn close(session: u32) -> Result<(), String> {
    let ended = session_of(session)?;
    SESSIONS.lock().retain(|(n, _)| *n != session);
    let idle = std::mem::take(&mut *ended.pool.lock());
    idle.into_values().flatten().for_each(Owned::free);
    Ok(())
}
impl Session {
    fn program(&self, snapshot: u32, project: u32) -> Result<(Arc<SnapshotData>, &'static Program), String> {
        let data = self.session.snapshot_data(u64::from(snapshot)).map_err(|e| e.to_string())?;
        let program = data.get_program(Handle(u64::from(project))).map_err(|e| e.to_string())?;
        Ok((data, program))
    }
    /// Is the file one of the std directory of the toolchain, and there one of the library? Module keys and package names do not count.
    fn std_role(&self, root: &str, file: &str) -> Option<bool> {
        let real = self.fs.realpath(file);
        let path = real.strip_prefix(root.trim_end_matches('/'))?.strip_prefix('/')?;
        Some(path.starts_with("lib/"))
    }
    /// An idle checker, or a new one
    fn take(&self, program: &'static Program, of: Of, root: &str) -> Owned {
        if let Some(idle) = self.pool.lock().get_mut(&of).and_then(Vec::pop) {
            return idle;
        }
        // Not a scratch region: what escapes one goes to the arena of the thread, which lives as long as the process.
        let region = Region::new(1 << 20);
        let scope = region.enter();
        let mut checker = new_checker(program);
        if of.2 {
            let (mut std, mut lib) = (Vec::new(), Vec::new());
            for &file in program.source_files() {
                match self.std_role(root, file.file_name()) {
                    Some(true) => lib.push(file),
                    Some(false) => std.push(file),
                    None => {}
                }
            }
            checker.lith_set_std_class_aliases(&std, &lib);
        }
        drop(scope);
        Owned { checker, region, program }
    }
    /// The caller keeps the snapshot alive. A checker of a released one is freed.
    fn give_back(&self, of: Of, checker: Owned) {
        let mut pool = self.pool.lock();
        if self.session.snapshot_data(u64::from(of.0)).is_ok() {
            pool.entry(of).or_default().push(checker);
        } else {
            drop(pool);
            checker.free();
        }
    }
    /// The graph asks a checker too; the first module gets it after.
    pub(crate) fn graph(&self, params: &Value) -> Result<Value, String> {
        let (snapshot, project) = (wire::number(params, "snapshot")? as u32, wire::number(params, "project")? as u32);
        let (_data, program) = self.program(snapshot, project)?;
        let of = (snapshot, project, false);
        let mut owned = self.take(program, of, "");
        let scope = owned.region.enter();
        let graph = graph::module_graph(program, &mut owned.checker, params);
        drop(scope);
        self.give_back(of, owned);
        Ok(graph)
    }
    /// The checkers refer to the program of their snapshot, so they go before it. A snapshot that was handed out twice stays.
    pub(crate) fn release(&self, params: &str, id: u32) -> Result<String, String> {
        let _data = self.session.snapshot_data(u64::from(id)).map_err(|e| e.to_string())?;
        let answer = self.forward("release", params)?;
        if self.session.snapshot_data(u64::from(id)).is_err() {
            let idle: Vec<_> = self.pool.lock().extract_if(|of, _| of.0 == id).collect();
            idle.into_iter().flat_map(|(_, l)| l).for_each(Owned::free);
        }
        Ok(answer)
    }
}

/// A checker for `file` that no other thread uses until `leave` or `discard`, on the same thread.
#[lith::export]
pub fn enter(session: u32, snapshot: u32, project: u32, file: &str, std_root: &str) -> Result<f64, String> {
    let session = session_of(session)?;
    let (data, program) = session.program(snapshot, project)?;
    let file = program.get_source_file(file).ok_or_else(|| format!("source file not found: {file}"))?;
    let of = (snapshot, project, !std_root.is_empty() && session.std_role(std_root, file.file_name()) == Some(false));
    let Owned { checker, region, .. } = session.take(program, of, std_root);
    let held = Held {
        checker, list: Vec::new(), texts: Vec::new(), pushed: Vec::new(), types: FxHashMap::default(), symbols: FxHashMap::default(),
        program, file, of, session, scope: region.enter(), region, data,
    };
    Ok(Box::into_raw(Box::new(held)) as usize as f64)
}
#[lith::export]
pub fn leave(x: f64) {
    let (owned, of, session, _data) = unheld(x);
    session.give_back(of, owned);
}
/// `leave` after an exception: a panic may have left the checker in the middle of something, so nobody gets it again.
#[lith::export]
pub fn discard(x: f64) {
    let (owned, _, _, _data) = unheld(x);
    owned.free();
}
/// The snapshot has to live until the checker is given back or freed.
fn unheld(x: f64) -> (Owned, Of, Arc<Session>, Arc<SnapshotData>) {
    let Held { checker, scope, region, program, of, session, data, .. } = *unsafe { Box::from_raw(x as usize as *mut Held) };
    drop(scope);
    (Owned { checker, region, program }, of, session, data)
}
/// The SHA-256 of the text that the program has of a file.
#[lith::export]
pub fn source_hash(file: u32) -> String {
    graph::source_hash(p::<Node>(file).as_source_file_p())
}
#[lith::export]
pub fn source_file(session: u32, snapshot: u32, project: u32, file: &str) -> u32 {
    let Ok((_, program)) = session_of(session).and_then(|s| s.program(snapshot, project)) else { return 0 };
    program.get_source_file(file).map_or(0, |f| h(f.as_node()))
}
/// The errors of the TypeScript checker in the module: the count; 3 words each (position, end, code) with `out_at`, the text with
/// `diagnostic_text`. `syntax`: those of the parser only.
#[lith::export]
pub fn diagnostics(x: f64, syntax: bool) -> u32 {
    let Held { program, file, .. } = *held(x);
    let ctx = Context::background();
    if !syntax {
        let mut at = PANIC_AT.lock();
        if at.as_deref() == Some(file.file_name()) {
            *at = None;
            drop(at);
            panic!("a panic for a test");
        }
    }
    let mut found: Vec<P<Diagnostic>> = Vec::new();
    let mut unsuppressed = "";
    if syntax {
        found = program.get_syntactic_diagnostics(&ctx, Some(file));
    } else {
        found.extend(file.bind_diagnostics().iter().filter(|d| is_early_error(file, d)));
        let errors = cx(x).get_diagnostics_exported(&ctx, file);
        if !errors.is_empty() && (file.text().contains("@ts-ignore") || file.text().contains("@ts-expect-error")) {
            unsuppressed = " (Lith checks this file without TypeScript error suppressions)";
        }
        found.extend(errors.iter().filter(|d| d.category() == Category::Error));
    }
    let h = held(x);
    h.list.clear();
    h.texts.clear();
    for d in &found {
        h.list.extend([d.pos().unwrap_or(0), d.end().unwrap_or(0), d.code() as u32]);
        let mut text = String::new();
        chain(*d, &mut text);
        // Not for what the binder found: it was never suppressed.
        if !file.bind_diagnostics().contains(d) {
            text.push_str(unsuppressed);
        }
        h.texts.push(text);
    }
    found.len() as u32
}
#[lith::export]
pub fn diagnostic_text(x: f64, i: u32) -> String {
    held(x).texts[i as usize].clone()
}
fn chain(d: P<Diagnostic>, out: &mut String) {
    if !out.is_empty() {
        out.push(' ');
    }
    out.push_str(&d.localize());
    d.message_chain().iter().for_each(|c| chain(*c, out));
}
/// Only the early errors of strict mode: other checks of the binder forbid valid JavaScript (TS2300 for a repeated computed accessor).
fn is_early_error(file: P<SourceFile>, d: &P<Diagnostic>) -> bool {
    match d.code() {
        // eval / arguments; with, delete; reserved words of strict mode; a second let, const or class of one name in a scope
        1100 | 1210 | 1215 | 1101 | 1102 | 1212..=1214 | 2451 => true,
        2300 => ast::is_part_of_parameter_declaration(ast::get_node_at_position(file, d.pos().unwrap_or(0), false)),
        _ => false,
    }
}
/// The byte offsets of the lines of a file, 4 bytes each.
#[lith::export]
pub fn line_starts(file: u32) -> Vec<u8> {
    p::<Node>(file).as_source_file().ecma_line_map().iter().flat_map(|w| w.to_le_bytes()).collect()
}
/// The file of the program that a specifier of the module resolved to, 0 for none.
#[lith::export]
pub fn resolved_file(x: f64, specifier: u32) -> u32 {
    let Held { program, file, .. } = *held(x);
    let found = program.get_resolved_module_from_module_specifier(file, p(specifier)).filter(|r| r.is_resolved());
    found.and_then(|r| program.get_source_file(r.resolved_file_name)).map_or(0, |f| h(f.as_node()))
}
#[lith::export]
#[lith::fast]
pub fn out_at(x: f64, i: u32) -> u32 {
    held(x).list[i as usize]
}
/// A node and those below it in preorder, 4 words each: handle, kind, index of the parent, index after the subtree.
#[lith::export]
pub fn tree(file: u32) -> Vec<u8> {
    fn go(n: P<Node>, parent: u32, w: &mut Vec<u32>) {
        let at = w.len();
        w.extend([h(n), n.kind() as u32, parent, 0]);
        n.for_each_child(&mut |c| {
            go(c, (at / 4) as u32, w);
            false
        });
        w[at + 3] = (w.len() / 4) as u32;
    }
    let mut w = Vec::with_capacity(1 << 14);
    go(p(file), 0, &mut w);
    // SAFETY: initialized words are bytes; every target is little-endian.
    unsafe { std::slice::from_raw_parts(w.as_ptr().cast::<u8>(), w.len() * 4) }.to_vec()
}
/// The first node that lies below more than `levels` others, or inside more than `literals` array and object literals; 0 for none. Without
/// recursion, since everything that comes after recurses. The access that a call goes through (`a.b()`) is one level with the call.
#[lith::export]
pub fn too_deep(file: u32, levels: u32, literals: u32) -> u32 {
    let mut todo = vec![(p::<Node>(file), 0u32, 0u32)];
    let mut found = None;
    while let Some((n, level, literal)) = todo.pop() {
        let kind = n.kind();
        let literal = literal + u32::from(matches!(kind, Kind::ArrayLiteralExpression | Kind::ObjectLiteralExpression));
        if level > levels || literal > literals {
            found = Some(n);
            break;
        }
        let at = todo.len();
        n.for_each_child(&mut |c| {
            let callee = matches!(c.kind(), Kind::PropertyAccessExpression | Kind::ElementAccessExpression) && kind == Kind::CallExpression && n.expression() == Some(c);
            todo.push((c, level + u32::from(!callee), literal));
            false
        });
        // The first child is looked at first: the place that is named is the first in the text.
        todo[at..].reverse();
    }
    found.map_or(0, h)
}
/// The children of a node; the count, read with `out_at`.
#[lith::export]
#[lith::fast]
pub fn children(x: f64, n: u32) -> u32 {
    let list = &mut held(x).list;
    list.clear();
    p::<Node>(n).for_each_child(&mut |c| {
        list.push(h(c));
        false
    });
    list.len() as u32
}
/// The part of the text of a file from byte `from` to byte `to`.
#[lith::export]
pub fn source_slice(file: u32, from: u32, to: u32) -> String {
    let text = p::<Node>(file).as_source_file().text();
    text[from as usize..text.floor_char_boundary(to as usize)].to_string()
}
/// The type arguments of a call and the constraints they have to satisfy: [incomplete, count, arguments…, bounds…].
#[lith::export]
#[lith::fast]
pub fn instantiation(x: f64, call: u32, signature: u32) -> u32 {
    let c = cx(x);
    let call: P<Node> = p(call);
    let explicit: Vec<P<Type>> = call.type_arguments().iter().map(|n| c.get_type_from_type_node_exported(*n)).collect();
    let signature: P<Signature> = p(signature);
    let r = c.lith_signature_type_arguments(Some(signature), &explicit);
    let list = &mut held(x).list;
    list.clear();
    list.extend([u32::from(r.incomplete), r.arguments.len() as u32]);
    list.extend(r.arguments.iter().map(|t| h(*t)));
    list.extend(r.bounds.iter().map(|t| t.word()));
    list.len() as u32
}
/// The first complaint of the scanner about a regular expression literal; "" when it is valid.
#[lith::export]
pub fn regexp_error(literal: &str) -> String {
    let mut s = tsrs_scanner::Scanner::new();
    s.set_script_target(ScriptTarget::ES_NEXT);
    s.set_on_error(true);
    s.set_text(tsrs_core::alloc_str(literal));
    if !matches!(s.scan(), Kind::SlashToken | Kind::SlashEqualsToken) {
        return "invalid regular expression".to_string();
    }
    s.re_scan_slash_token(true);
    match s.take_errors().first() {
        Some(e) => e.message.format(&e.args.iter().map(|a| a as &dyn std::fmt::Display).collect::<Vec<_>>()),
        None if s.token_end() as usize != literal.len() => "unterminated regular expression".to_string(),
        None => String::new(),
    }
}
include!("api.gen.rs");
fn module_specifier(n: P<Node>) -> Option<P<Node>> {
    match n.kind() {
        Kind::ImportDeclaration => Some(n.as_import_declaration().module_specifier()),
        Kind::ExportDeclaration => n.as_export_declaration().module_specifier(),
        _ => None,
    }
}
/// The name by which the other module knows what an import / export specifier names.
fn property_name_or_name(n: P<Node>) -> Option<P<Node>> {
    match n.kind() {
        Kind::ImportSpecifier => n.as_import_specifier().property_name().or(n.name()),
        Kind::ExportSpecifier => n.as_export_specifier().property_name().or(n.name()),
        _ => n.name(),
    }
}
/// The name of a syntax kind, as the parser has it: "GetAccessor".
#[lith::export]
pub fn kind_name(k: u32) -> String {
    format!("{:?}", kind_of(k))
}
/// The value of a number literal type.
#[lith::export]
#[lith::fast]
pub fn literal_number(t: u32) -> f64 {
    match p::<Type>(t).as_literal_type().value() {
        Some(LiteralValue::Number(n)) => n.0,
        _ => f64::NAN,
    }
}
/// What the constant value of an enum member is: 0 none, 1 a number, 2 a string.
#[lith::export]
#[lith::fast]
pub fn constant_kind(x: f64, n: u32) -> u32 {
    match cx(x).get_constant_value(p(n)) {
        Some(LiteralValue::Number(_)) => 1,
        Some(LiteralValue::String(_)) => 2,
        _ => 0,
    }
}
#[lith::export]
#[lith::fast]
pub fn constant_number(x: f64, n: u32) -> f64 {
    match cx(x).get_constant_value(p(n)) {
        Some(LiteralValue::Number(n)) => n.0,
        _ => f64::NAN,
    }
}
#[lith::export]
pub fn constant_text(x: f64, n: u32) -> String {
    match cx(x).get_constant_value(p(n)) {
        Some(LiteralValue::String(s)) => s.to_string(),
        _ => String::new(),
    }
}
/// `l && r`, `l || r`, `l ?? r` for operands of these types: the type of the result with both edges live, read with `out_at`; and as bits
/// whether the left one admits a truthy (1), a falsy (2) and a non-nullish value (4), and whether the type is wider than the checker's (8).
#[lith::export]
#[lith::fast]
pub fn logical_facts(x: f64, op: u32, left: u32, right: u32) -> u32 {
    let f = cx(x).lith_logical_facts(kind_of(op), p(left), p(right));
    out(x, [f.result]);
    u32::from(f.truthy) | u32::from(f.falsy) << 1 | u32::from(f.non_nullish) << 2 | u32::from(f.widened) << 3
}
/// One more word for `literal_elements` or `literal_members`.
#[lith::export]
#[lith::fast]
pub fn push(x: f64, handle: u32) {
    held(x).pushed.push(handle);
}
fn pushed_pairs(x: f64) -> Vec<(u32, P<Type>)> {
    let words = std::mem::take(&mut held(x).pushed);
    words.chunks_exact(2).map(|pair| (pair[0], p(pair[1]))).collect()
}
/// The type of an array literal like `like` whose elements can have more types. Pushed for each: its place and the type.
#[lith::export]
#[lith::fast]
pub fn literal_elements(x: f64, like: u32) -> u32 {
    let more: Vec<_> = pushed_pairs(x).into_iter().map(|(place, t)| (place as usize, t)).collect();
    h(cx(x).lith_literal_elements(p(like), &more))
}
/// The signature of a call that takes in what its arguments and the object `on` (0 for none) can hold; 0 when that adds nothing. Pushed for each argument, or value of a JSX attribute: its node and the type, that of its result for a function expression.
#[lith::export]
#[lith::fast]
pub fn widened_call(x: f64, call: u32, on: u32) -> u32 {
    let held: Vec<_> = pushed_pairs(x).into_iter().map(|(argument, t)| (p(argument), t)).collect();
    cx(x).lith_widened_call(p(call), (on != 0).then(|| p(on)), &held).word()
}
/// The type of an object literal like `like` whose properties can have more types. Pushed for each: the property of `like`, 0 for a
/// computed key, and the type.
#[lith::export]
#[lith::fast]
pub fn literal_members(x: f64, like: u32) -> u32 {
    let more: Vec<_> = pushed_pairs(x).into_iter().map(|(of, t)| ((of != 0).then(|| p(of)), t)).collect();
    h(cx(x).lith_literal_members(p(like), &more))
}
/// The value of a numeric literal as the scanner reads it.
#[lith::export]
#[lith::fast]
pub fn numeric_value(n: u32) -> f64 {
    tsrs_core::jsnum::from_string(p::<Node>(n).text()).0
}
/// The text of a template part between its delimiters as it is written, with the line terminators that the specification gives it.
#[lith::export]
pub fn template_raw(n: u32, file: u32) -> String {
    let n: P<Node> = p(n);
    let raw = template_part(n).0;
    if !raw.is_empty() {
        return raw.to_string();
    }
    let text = tsrs_scanner::get_source_text_of_node_from_source_file(ast::get_source_file_of_node(Some(p(file))).unwrap(), n, false);
    let tail = if matches!(n.kind(), Kind::TemplateHead | Kind::TemplateMiddle) { 2 } else { 1 };
    if text.len() < 1 + tail { String::new() } else { text[1..text.len() - tail].replace("\r\n", "\n").replace('\r', "\n") }
}
#[lith::export]
#[lith::fast]
pub fn postfix_operand(n: u32) -> u32 {
    h(p::<Node>(n).as_postfix_unary_expression().operand())
}
#[lith::export]
#[lith::fast]
pub fn postfix_operator(n: u32) -> u32 {
    p::<Node>(n).as_postfix_unary_expression().operator() as u32
}
fn super_call(n: P<Node>) -> bool {
    n.kind() == Kind::CallExpression && n.expression().is_some_and(|e| e.kind() == Kind::SuperKeyword)
}
/// The variance of the type parameters of a class or an interface: the count, read with `out_at`.
#[lith::export]
#[lith::fast]
pub fn variances(x: f64, declared: u32) -> u32 {
    let codes = cx(x).lith_type_param_variances(p(declared));
    let list = &mut held(x).list;
    *list = codes;
    list.len() as u32
}
/// The jsx-runtime module that the module imports without writing it, 0 for none.
#[lith::export]
pub fn jsx_runtime(x: f64) -> u32 {
    let Held { program, file, .. } = *held(x);
    program.get_jsx_runtime_import_specifier(file.path()).1.map_or(0, |s| resolved_file(x, h(s)))
}
/// What a module exports under a name.
#[lith::export]
pub fn module_member(x: f64, file: u32, name: &str) -> u32 {
    let c = cx(x);
    match c.get_symbol_of_declaration_exported(p(file)) {
        Some(module) => c.try_get_member_in_module_exports(name, module).word(),
        None => 0,
    }
}
#[lith::export]
pub fn namespaced_name(n: u32) -> String {
    let n = p::<Node>(n).as_jsx_namespaced_name();
    format!("{}:{}", n.namespace().text(), n.name().text())
}
#[lith::export]
pub fn is_intrinsic_jsx(name: &str) -> bool {
    tsrs_scanner::is_intrinsic_jsx_name(name)
}
/// The text of a child after the whitespace rule of the react-jsx transform; "" when nothing is left.
#[lith::export]
pub fn jsx_child_text(n: u32) -> String {
    let t = p::<Node>(n).as_jsx_text();
    if t.contains_only_trivia_white_spaces() { String::new() } else { jsx::fixup_whitespace_and_decode_entities(t.text()) }
}
#[lith::export]
pub fn jsx_attribute_text(text: &str) -> String {
    jsx::decode_entities(text)
}
/// The raw text of a part of a template, and whether it has an escape that is no valid one.
fn template_part(n: P<Node>) -> (&'static str, bool) {
    let (raw, flags) = match n.kind() {
        Kind::NoSubstitutionTemplateLiteral => ("", n.as_no_substitution_template_literal().template_flags()),
        Kind::TemplateHead => (n.as_template_head().raw_text(), n.as_template_head().template_flags()),
        Kind::TemplateMiddle => (n.as_template_middle().raw_text(), n.as_template_middle().template_flags()),
        _ => (n.as_template_tail().raw_text(), n.as_template_tail().template_flags()),
    };
    (raw, flags.intersects(ast::TokenFlags::ContainsInvalidEscape))
}
/// The part of a file between two offsets without blanks and comments.
#[lith::export]
pub fn bare_text(file: u32, from: u32, to: u32) -> String {
    let text = p::<Node>(file).as_source_file().text();
    let (bytes, mut out) = (text.as_bytes(), Vec::new());
    let mut at = tsrs_scanner::skip_trivia(text, from);
    while at < to {
        out.push(bytes[at as usize]);
        at = tsrs_scanner::skip_trivia(text, at + 1);
    }
    String::from_utf8_lossy(&out).into_owned()
}
#[lith::export]
#[lith::fast]
pub fn literal_of(n: u32) -> u32 {
    h(p::<Node>(n).as_literal_type_node().literal())
}
/// The type arguments of the alias that names a type: the count, read with `out_at`.
#[lith::export]
#[lith::fast]
pub fn alias_arguments(x: f64, t: u32) -> u32 {
    p::<Type>(t).alias().map_or(0, |a| out(x, a.type_arguments()))
}
/// What a type that waits for a type parameter is made of: 0 for any other type; else its node and its types, read with `out_at`, and its
/// texts, read with `deferred_texts`.
#[lith::export]
#[lith::fast]
pub fn deferred_parts(x: f64, t: u32) -> u32 {
    let d = cx(x).lith_deferred_parts(p(t));
    let Some(parts) = d.parts else { return 0 };
    let h = held(x);
    h.list.clear();
    h.list.push(d.node.word());
    h.list.extend(parts.iter().map(|t| t.word()));
    h.texts = d.texts.iter().map(|t| format!("{}:{t}", t.len())).collect();
    h.list.len() as u32
}
#[lith::export]
pub fn deferred_texts(x: f64) -> String {
    held(x).texts.concat()
}
/// The type predicate of a signature: 0 for none; else its kind, the parameter plus 1 (0 for `this`) and its type, read with `out_at`.
#[lith::export]
#[lith::fast]
pub fn predicate(x: f64, s: u32) -> u32 {
    let Some(t) = cx(x).get_type_predicate_of_signature_exported(p(s)) else { return 0 };
    let list = &mut held(x).list;
    list.clear();
    list.extend([t.kind() as u32, t.parameter_index().map_or(0, |i| i as u32 + 1), t.type_().word()]);
    3
}
fn loop_initializer(n: P<Node>) -> Option<P<Node>> {
    if n.kind() == Kind::ForStatement { n.as_for_statement().initializer() } else { Some(n.as_for_in_or_of_statement().initializer()) }
}
/// The type of an expression. The rules, the places and the writer each ask for it, and the checker works a name out anew every time.
fn known_type(x: f64, n: P<Node>) -> Option<P<Type>> {
    if let Some(t) = held(x).types.get(&h(n)) {
        return *t;
    }
    let t = cx(x).get_type_at_location(n).into();
    held(x).types.insert(h(n), t);
    t
}
fn known_symbol(x: f64, n: P<Node>) -> Option<P<Symbol>> {
    if let Some(s) = held(x).symbols.get(&h(n)) {
        return *s;
    }
    let s = cx(x).get_symbol_at_location_exported(n);
    held(x).symbols.insert(h(n), s);
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use tsrs_core::json;

    /// Opens a project, checks its file and closes it, as the front end does.
    fn session(dir: &str) {
        let ask = |s, method, params: String| json::unmarshal(&request(s, method, &params).unwrap()).unwrap();
        let s = open(dir, false);
        let config = ask(s, "lithConfig", format!(r#"{{"file":"{dir}/tsconfig.json","libDir":"{dir}","defaultLibs":["lib.d.ts"]}}"#));
        let mut roots = wire::texts(&config, "libFiles");
        assert!(!roots.is_empty());
        roots.push(format!("{dir}/main.ts"));
        let made = ask(s, "createSnapshot", format!(r#"{{"createPrograms":[{{"rootFiles":{roots:?},"compilerOptions":{{"noLib":true}}}}]}}"#));
        let snapshot = wire::number(&made, "snapshot").unwrap() as u32;
        let Some(Value::Array(projects)) = wire::get(&made, "projects") else { panic!("no project") };
        let project = wire::number(&projects[0], "handle").unwrap() as u32;
        let checker = enter(s, snapshot, project, &format!("{dir}/main.ts"), "").unwrap();
        assert_eq!(diagnostics(checker, false), 1, "the wrong type in main.ts");
        leave(checker);
        request(s, "release", &format!(r#"{{"snapshot":{snapshot}}}"#)).unwrap();
        close(s).unwrap();
    }

    /// The arena of a thread is never freed, and it hands out its places one after the other. tsrs keeps the options of a project
    /// there, about 1.5 KB; a tree of a file would be far more.
    #[test]
    fn a_closed_session_leaves_only_its_options_in_the_arena_of_the_thread() {
        let dir = std::env::temp_dir().join(format!("lith-checker-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("tsconfig.json"), r#"{ "compilerOptions": { "strict": true }, "files": ["main.ts"] }"#).unwrap();
        let known = ["Array<T>", "Boolean", "Function", "IArguments", "Number", "Object", "RegExp", "String"].map(String::from);
        let lib: String = known.into_iter().chain((0..2000).map(|i| format!("Other{i}"))).map(|name| format!("interface {name} {{ member: string }}\n")).collect();
        std::fs::write(dir.join("lib.d.ts"), lib).unwrap();
        std::fs::write(dir.join("main.ts"), "export const x: number = \"1\";\n").unwrap();
        let next_place = || P::new(0u64).addr();
        session(dir.to_str().unwrap()); // what lives as long as the process is made once
        let before = next_place();
        for _ in 0..3 {
            session(dir.to_str().unwrap());
        }
        let left = next_place().abs_diff(before);
        assert!(left < 3 * 4096, "{left} bytes");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
