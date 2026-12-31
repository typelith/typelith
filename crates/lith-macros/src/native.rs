//! Native exports. No wire encoding, no unsafe in the user expansion.
use crate::js;
use proc_macro::TokenStream;
use proc_macro2::TokenStream as Ts;
use quote::{format_ident, quote, ToTokens};
use syn::ext::IdentExt;
use syn::punctuated::Punctuated;
use syn::{FnArg, GenericArgument, ItemFn, Pat, PathArguments, ReturnType, Type};
// Splitting a system provider into a separate codegen crate must not change
// its module, class identities, or ABI symbol names.
pub(crate) fn export_package() -> String {
    match std::env::var("CARGO_PKG_NAME").as_deref() {
        Ok("lith-intl-rt" | "lith-bytes-rt" | "lith-crypto-rt") => "lith".into(),
        Ok(name) => name.into(),
        Err(_) => "app".into(),
    }
}

pub(crate) fn module_specifier(pkg: &str) -> String {
    if pkg == "lith" { "lith:internal:system".into() } else { format!("lith:native:{pkg}") }
}

/// Rust snake_case → TS camelCase (one rule for the native and Node backends: the d.ts is generated from the native manifest and both follow it)
pub(crate) fn camel(s: &str) -> String {
    let mut o = String::new();
    let mut up = false;
    for c in s.chars() {
        if c == '_' {
            up = !o.is_empty();
        } else if up {
            o.extend(c.to_uppercase());
            up = false;
        } else {
            o.push(c);
        }
    }
    o
}

fn error(node: impl quote::ToTokens, message: &str) -> syn::Error {
    syn::Error::new_spanned(node, format!("lith::export: {message}"))
}
pub(crate) fn path(ty: &Type) -> Option<&syn::PathSegment> {
    if let Type::Path(p) = ty {
        p.path.segments.last()
    } else {
        None
    }
}
pub(crate) fn argument(ty: &Type, index: usize) -> syn::Result<&Type> {
    if let Some(p) = path(ty) {
        if let PathArguments::AngleBracketed(args) = &p.arguments {
            if let Some(GenericArgument::Type(ty)) = args.args.iter().nth(index) {
                return Ok(ty);
            }
        }
    }
    Err(error(ty, "missing generic type argument"))
}
pub(crate) fn kind(ty: &Type) -> syn::Result<String> {
    if let Type::Tuple(t) = ty {
        if t.elems.is_empty() {
            return Ok("{\"kind\":\"void\"}".into());
        }
    }
    if let Type::Reference(r) = ty {
        return kind(&r.elem);
    }
    if let Type::Slice(t) = ty {
        if path(&t.elem).is_some_and(|p| p.ident == "u8") {
            return Ok("{\"kind\":\"bytes\"}".into());
        }
        // `&[u16]`: a TS string as UTF-16 code units (Utf16Arg)
        if path(&t.elem).is_some_and(|p| p.ident == "u16") {
            return Ok("{\"kind\":\"string\"}".into());
        }
    }
    let p = path(ty).ok_or_else(|| error(ty, "unsupported native boundary type"))?;
    let name = p.ident.to_string();
    match name.as_str() {
        "i64" | "u64" => Ok(format!("{{\"kind\":\"bigint\",\"repr\":{}}}", js(&name))),
        "f64" | "f32" | "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "isize"
        | "usize" => Ok(format!("{{\"kind\":\"number\",\"repr\":{}}}", js(&name))),
        "bool" => Ok("{\"kind\":\"bool\"}".into()),
        "str" | "String" => Ok("{\"kind\":\"string\"}".into()),
        "SharedBytes" => Ok(r#"{"kind":"shared_bytes"}"#.into()),
        "Bytes" => Ok("{\"kind\":\"bytes\"}".into()),
        "Any" => Ok("{\"kind\":\"any\"}".into()),
        "Opaque" => Ok("{\"kind\":\"opaque\"}".into()),
        "Pinned" | "SendPinned" => kind(argument(ty, 0)?),
        "Function" => {
            let args = argument(ty, 0)?;
            let args = if let Type::Tuple(tuple) = args {
                tuple
                    .elems
                    .iter()
                    .map(kind)
                    .collect::<syn::Result<Vec<_>>>()?
            } else {
                vec![kind(args)?]
            };
            Ok(format!(
                "{{\"kind\":\"function\",\"args\":[{}],\"result\":{}}}",
                args.join(","),
                kind(argument(ty, 1)?)?
            ))
        }
        "Port" => Ok(format!(
            "{{\"kind\":\"port\",\"value\":{}}}",
            kind(argument(ty, 0)?)?
        )),
        // lith::io stream boundary
        "Stream" => Ok(format!(
            "{{\"kind\":\"stream\",\"value\":{}}}",
            kind(argument(ty, 0)?)?
        )),
        "Sink" => Ok(format!(
            "{{\"kind\":\"sink\",\"value\":{}}}",
            kind(argument(ty, 0)?)?
        )),
        "Reader" if matches!(p.arguments, PathArguments::None) => Ok("{\"kind\":\"reader\"}".into()),
        "Writer" if matches!(p.arguments, PathArguments::None) => Ok("{\"kind\":\"writer\"}".into()),
        "Promise" => Ok(format!(
            "{{\"kind\":\"async\",\"value\":{}}}",
            kind(argument(ty, 0)?)?
        )),
        "Option" => Ok(format!(
            "{{\"kind\":\"option\",\"value\":{}}}",
            kind(argument(ty, 0)?)?
        )),
        "Vec" if path(argument(ty, 0)?).is_some_and(|p| p.ident == "u8") => {
            Ok("{\"kind\":\"bytes\"}".into())
        }
        "View" | "ViewMut" => {
            let element = path(argument(ty, 0)?).ok_or_else(|| error(ty, "view element must be a primitive"))?.ident.to_string();
            if !["i8", "u8", "i16", "u16", "i32", "u32", "f32", "f64"].contains(&element.as_str()) { return Err(error(ty, "unsupported view element")); }
            Ok(format!("{{\"kind\":\"view\",\"element\":{},\"mutable\":{}}}", js(&element), name == "ViewMut"))
        }
        "Vec" => Ok(format!("{{\"kind\":\"array\",\"value\":{}}}", kind(argument(ty, 0)?)?)),
        _ if matches!(p.arguments, PathArguments::None) => {
            Ok(format!("{{\"kind\":\"class\",\"name\":{}}}", js(&name)))
        }
        _ => Err(error(
            ty,
            "unsupported native boundary type; use an owned primitive or Pinned object",
        )),
    }
}
pub(crate) struct Method {
    pub class: String,
    pub name: String,
    pub display: Option<String>,
    pub is_static: bool,
    pub scoped_receiver: bool,
    pub constructor: bool,
    pub record_port: bool,
}
fn gen(mut f: ItemFn, options: ExportOptions) -> syn::Result<Ts> {
    let (fast, inlinable) = fast_attrs(&mut f.attrs)?;
    if fast {
        if options.record || options.intl.is_some() || options.package.is_some() {
            return Err(error(&f.sig, "#[lith::fast] exports take no arguments"));
        }
        let entry = gen_fast(&f.sig, None, false, inlinable)?;
        return Ok(quote!(#f #entry));
    }
    if inlinable {
        return Err(error(&f.sig, "#[lith::inlinable] on an export marks a #[lith::fast] one"));
    }
    gen_binding_in(f, None, options)
}
/// `#[export(...)]`'s arguments. `krate` and `package` override where the expansion's paths point and never change the manifest line or the
/// symbol (a test checks the override against the default). lith-core needs both: the unsafe seam hosts exports (lith:ffi) that call
/// `unsafe fn`s, and it cannot name `::lith`. A crate whose Cargo package name differs from its module prefix sets `package` alone.
pub(crate) struct ExportOptions {
    pub record: bool,
    /// The Intl data group the entry reads.
    pub intl: Option<String>,
    /// The path the expansion's `Managed`, `Any`, `ValueCodec`, `Error`, `Promise` and `__native` hang off (`::lith`).
    pub krate: Ts,
    /// The package naming the app module and the symbol (`CARGO_PKG_NAME`).
    pub package: Option<String>,
}
impl Default for ExportOptions {
    fn default() -> Self {
        Self { record: false, intl: None, krate: quote!(::lith), package: None }
    }
}
/// `intl`: the Intl data group the entry reads (`#[lith::export(intl = "plural")]`); the manifest row carries it as
/// `"intl"` and the compiler links the data package for the groups a program reaches.
pub(crate) fn gen_binding(f: ItemFn, method: Option<Method>, record: bool) -> syn::Result<Ts> {
    gen_binding_in(f, method, ExportOptions { record, ..ExportOptions::default() })
}
fn gen_binding_in(f: ItemFn, method: Option<Method>, options: ExportOptions) -> syn::Result<Ts> {
    let ExportOptions { record, intl, krate, package } = options;
    let mut rewritten = f.clone();
    let sig = &f.sig;
    let asynchronous = sig.asyncness.is_some();
    let record_port = method.as_ref().is_some_and(|m| m.record_port);
    let mut port_seen = false;
    let mut completion = false;
    if sig.unsafety.is_some()
        || sig.abi.is_some()
        || !sig.generics.params.is_empty()
        || sig.variadic.is_some()
    {
        return Err(error(sig, "export a safe, non-generic Rust function"));
    }
    let pkg = package.unwrap_or_else(crate::native::export_package);
    let suffix = method.as_ref().map_or_else(
        || sig.ident.unraw().to_string(),
        |m| format!("{}_{}", m.class, m.name),
    );
    let symbol = format!("lithapp_{}_{}", pkg.replace('-', "_"), suffix);
    let wrapper = format_ident!("__lith_native_{}", sig.ident);
    let name = &sig.ident;
    let mut params = Vec::new();
    // the Values the entry takes (a window argument takes three)
    let mut values = 0usize;
    let mut conversions = Vec::new();
    let mut arguments = Vec::new();
    // A `&[u8]` argument borrows the managed storage only when the callee cannot
    // reach the isolate (no Scope parameter) and runs before the entry returns.
    let mut borrows = Vec::new();
    let borrow_bytes = !asynchronous
        && !sig.inputs.iter().any(|input| {
            matches!(input, FnArg::Typed(p) if matches!(&*p.ty, Type::Reference(r) if path(&r.elem).is_some_and(|p| p.ident == "Scope")))
        });
    for (index, input) in sig.inputs.iter().enumerate() {
        let FnArg::Typed(param) = input else {
            return Err(error(input, "methods require #[lith::methods]"));
        };
        let Pat::Ident(pat) = &*param.pat else {
            return Err(error(param, "parameters must be named"));
        };
        let n = &pat.ident;
        let ty = &param.ty;
        if let Type::Reference(r) = &**ty {
            if path(&r.elem).is_some_and(|p| p.ident == "Scope") {
                if asynchronous {
                    return Err(error(ty, "async exports cannot borrow an isolate Scope"));
                }
                if r.mutability.is_none() {
                    return Err(error(ty, "Scope parameter must be &mut Scope"));
                }
                arguments.push(quote!(__scope));
                continue;
            }
        }
        if path(ty).is_some_and(|p| p.ident == "StaticCompletion") {
            if record_port || asynchronous || completion { return Err(error(ty, "unexpected completion")); }
            completion = true;
            arguments.push(quote!(__completion));
            continue;
        }
        if record_port && path(ty).is_some_and(|p| p.ident == "Port") {
            if port_seen || asynchronous || record { return Err(error(ty, "expected one synchronous record port")); }
            port_seen = true;
            let item = argument(ty, 0)?;
            let id = path(item).ok_or_else(|| error(item, "expected a record"))?;
            params.push(format!(r#"{{"name":{},"type":{{"kind":"port","value":{{"kind":"record","name":{}}}}}}}"#, js(&n.unraw().to_string()), js(&id.ident.to_string())));
            values += 1;
            conversions.push(quote! {
                let #n = __projection.port::<#item>(__values.next().expect("checked argc"))?;
            });
            arguments.push(quote!(#n));
            continue;
        }
        let k = kind(ty)?;
        // `bytes` and `view` arguments arrive as three Values: the runtime Bytes, the window's byte offset and its length
        // in elements (the compiler's native stub unwraps the ArrayBuffer / typed array through std)
        let window = k == "{\"kind\":\"bytes\"}" || k.starts_with("{\"kind\":\"view\"");
        values += if window { 3 } else { 1 };
        params.push(format!("{{\"name\":{},\"type\":{}}}", js(&n.unraw().to_string()), k));
        // A borrowed class method can use the entry scope's rooted argument.
        // The explicit owned receiver still gets a Pinned with a longer lifetime.
        if params.len() == 1 && method.as_ref().is_some_and(|m| m.scoped_receiver) {
            let class = argument(ty, 0)?;
            if let FnArg::Typed(parameter) = &mut rewritten.sig.inputs[index] {
                *parameter.ty = syn::parse_quote!(#krate::Managed<'_, #class>);
            }
            conversions.push(quote! {
                let #n = __values.next().expect("checked argc").downcast::<#class>()?;
            });
            arguments.push(quote!(#n));
            continue;
        }
        if window {
            let take = |width: usize| quote!(#krate::__native::BytesArg::from_args(&mut __values, #width)?);
            let (conversion, argument) = match &**ty {
                Type::Reference(r) if r.mutability.is_some() => return Err(error(ty, "borrowed native inputs must be immutable")),
                Type::Reference(_) if borrow_bytes => {
                    borrows.push(n);
                    (take(1), quote!(#n))
                },
                Type::Reference(_) => {
                    let w = take(1);
                    (quote!(#w.to_vec()?), quote!(#n.as_slice()))
                }
                _ => match path(ty).map(|p| p.ident.to_string()).as_deref() {
                    Some("Vec") => {
                        let w = take(1);
                        (quote!(#w.to_vec()?), quote!(#n))
                    }
                    Some("Pinned") => {
                        let w = take(1);
                        (quote!(#w.into_whole()?.pin()?), quote!(#n))
                    }
                    Some("SendPinned") => {
                        let w = take(1);
                        (quote!(#w.into_whole()?.pin()?.into_send()?), quote!(#n))
                    }
                    Some("View") | Some("ViewMut") => (quote!(<#ty>::from_args(&mut __values)?), quote!(#n)),
                    _ => return Err(error(ty, "unsupported byte argument; use &[u8], Vec<u8>, Pinned<Bytes> or View<T>")),
                },
            };
            conversions.push(quote! { let #n = #conversion; });
            arguments.push(argument);
            continue;
        }
        if let Type::Reference(r) = &**ty {
            if path(&r.elem).is_some_and(|p| p.ident == "Opaque") {
                if asynchronous || r.mutability.is_some() {
                    return Err(error(ty,"opaque references require a synchronous immutable argument; use get_mut with &mut Scope"));
                }
                let opaque = &r.elem;
                if let FnArg::Typed(parameter) = &mut rewritten.sig.inputs[index] {
                    *parameter.ty = syn::parse_quote!(&#krate::Managed<'_,#opaque>);
                }
                // The entry scope roots its arguments for the whole synchronous call, so the handle is borrowed
                // from that root (like a scoped class receiver); pinning it would take a GC pin lease per call.
                conversions.push(quote! {
                    let #n = __values.next().expect("checked argc").downcast::<#opaque>()?;
                });
                arguments.push(quote!(&#n));
                continue;
            }
        }
        if let Type::Reference(r) = &**ty {
            if path(&r.elem).is_some_and(|p| p.ident == "Any") {
                if asynchronous || r.mutability.is_some() {
                    return Err(error(ty, "&Any requires a synchronous immutable argument; use Pinned<Any> to keep it"));
                }
                if let FnArg::Typed(parameter) = &mut rewritten.sig.inputs[index] {
                    *parameter.ty = syn::parse_quote!(&#krate::Managed<'_, #krate::Any>);
                }
                // Borrowed from the entry's rooted argument, like &Opaque: no pin lease per call.
                conversions.push(quote! {
                    let #n = __values.next().expect("checked argc");
                });
                arguments.push(quote!(&#n));
                continue;
            }
        }
        let (owned, expression) = if let Type::Reference(r) = &**ty {
            if r.mutability.is_some() {
                return Err(error(ty, "borrowed native inputs must be immutable"));
            }
            if path(&r.elem).is_some_and(|p| p.ident == "str") {
                (quote!(::std::string::String), quote!(#n.as_str()))
            } else if path(&r.elem).is_some_and(|p| p.ident == "SharedBytes") {
                let ty = &r.elem;
                (quote!(#ty), quote!(&#n))
            } else if matches!(&*r.elem, Type::Slice(t) if path(&t.elem).is_some_and(|p| p.ident == "u16")) {
                // Filled in place in the entry frame: the inline buffer never moves.
                conversions.push(quote! {
                    let mut #n = #krate::__native::Utf16Arg::new();
                    #n.decode_into(__values.next().expect("checked argc"))?;
                });
                arguments.push(quote!(#n.units()));
                continue;
            } else {
                return Err(error(ty, "use Pinned<T> for managed object arguments"));
            }
        } else {
            (quote!(#ty), quote!(#n))
        };
        conversions.push(quote! {
            let #n = <#owned as #krate::ValueCodec>::decode(__values.next().expect("checked argc"))?;
        });
        arguments.push(expression);
    }
    let declared: Type = match &sig.output {
        ReturnType::Default => syn::parse_quote!(()),
        ReturnType::Type(_, t) => (**t).clone(),
    };
    let result = path(&declared).is_some_and(|p| p.ident == "Result");
    let output = if result {
        argument(&declared, 0)?.clone()
    } else {
        declared
    };
    if record_port && !port_seen { return Err(error(sig, "missing record port")); }
    // Explicit completion supplies the compiler callback to a synchronous
    // entry which borrows managed inputs before starting its future.
    let payload = if completion {
        if !path(&output).is_some_and(|p| p.ident == "Promise") {
            return Err(error(&output, "StaticCompletion requires a Promise result"));
        }
        argument(&output, 0)?
    } else { &output };
    let result_type = if record {
        let ty = path(payload).ok_or_else(|| error(payload, "expected a record result"))?;
        format!(r#"{{"kind":"record","name":{}}}"#, js(&ty.ident.to_string()))
    } else { kind(payload)? };
    let result_type = if asynchronous || completion {
        format!("{{\"kind\":\"async\",\"value\":{result_type}}}")
    } else {
        result_type
    };
    let count = values;
    if method.as_ref().is_some_and(|m| !m.is_static) {
        params.remove(0);
    }
    let invoke = if asynchronous {
        quote!(#name(#(#arguments),*).await)
    } else {
        quote!(#name(#(#arguments),*))
    };
    let call = if result {
        quote!(#invoke.map_err(#krate::Error::from))
    } else {
        quote!(Ok(#invoke))
    };
    let call = borrows.into_iter().rev().fold(call, |inner, n| {
        quote!(#n.with_read(&*__scope, |#n| #inner)?)
    });
    // RawBytes uses the same Uint8Array encoder as nested byte results.
    let raw_bytes = !asynchronous && result_type == "{\"kind\":\"bytes\"}";
    let call = if asynchronous {
        let start = if record { quote!(record) } else { quote!(scalar) };
        quote!(__completion.#start(__scope, async move { #call }))
    } else if raw_bytes {
        quote!((#call).map(#krate::__native::RawBytes))
    } else {
        call
    };
    let entry_result = if asynchronous {
        quote!(#krate::Promise<#output>)
    } else if raw_bytes {
        quote!(#krate::__native::RawBytes<#output>)
    } else {
        quote!(#output)
    };
    let display = method.as_ref().map_or_else(
        || name.unraw().to_string(),
        |m| m.display.clone().unwrap_or_else(|| m.name.clone()),
    );
    let extra = method.as_ref().map_or(String::new(), |m| {
        format!(
            ",\"class\":{},\"static\":{},\"constructor\":{}",
            js(&m.class),
            m.is_static,
            m.constructor
        )
    });
    let extra = match &intl {
        Some(group) => format!("{extra},\"intl\":{}", js(group)),
        None => extra,
    };
    let extra = if asynchronous || completion { format!(r#"{extra},"completion":true"#) } else { extra };
    let (entry, callback) = if record_port {
        (quote!(record_port_entry), quote!(|__projection|))
    } else if asynchronous || completion {
        (quote!(completion_entry), quote!(|__completion|))
    } else if record {
        (quote!(record_entry), quote!())
    } else {
        (quote!(entry), quote!())
    };
    let line = format!("{{\"k\":\"fn\",\"m\":{},\"rt\":1,\"abi\":\"status-out\",\"sym\":{},\"name\":{},\"params\":[{}],\"result\":{}{extra}}}\n", js(&module_specifier(&pkg)), js(&symbol), js(&camel(&display)), params.join(","), result_type);
    let (elf, macho, coff) = assembly(&line);
    Ok(quote! {
        #rewritten
        // `__values` borrows the caller's argument array lazily: nothing is collected,
        // and only conversions to Pinned/SendPinned take a pin lease.
        #krate::__native::#entry!(#wrapper, #symbol, #count, #entry_result, #callback |__scope, __values| {
            let mut __values = __values;
            #(#conversions)*
            #call
        });
        #krate::__native::manifest!(#elf, #macho, #coff);
    })
}
/// The scalar ABI's value types: what `#[lith::fast]` passes in C registers.
fn scalar(ty: &Type) -> bool {
    path(ty).is_some_and(|p| matches!(p.arguments, PathArguments::None) && ["i32", "u32", "i64", "f64", "bool"].contains(&p.ident.to_string().as_str()))
}
fn fast_kind(ty: &Type) -> syn::Result<String> {
    if path(ty).is_some_and(|p| matches!(p.arguments, PathArguments::None) && p.ident == "i64") {
        return Ok("{\"kind\":\"number\",\"repr\":\"i64\"}".into());
    }
    kind(ty)
}
/// Takes `#[lith::fast]` and `#[lith::inlinable]` off `attrs`: (fast, inlinable).
pub(crate) fn fast_attrs(attrs: &mut Vec<syn::Attribute>) -> syn::Result<(bool, bool)> {
    let (mut fast, mut inlinable, mut error) = (false, false, None);
    attrs.retain(|a| {
        let segments: Vec<String> = a.path().segments.iter().map(|s| s.ident.to_string()).collect();
        if segments.len() != 2 || segments[0] != "lith" || (segments[1] != "fast" && segments[1] != "inlinable") {
            return true;
        }
        if !matches!(a.meta, syn::Meta::Path(_)) {
            error = Some(error_at(a, "#[lith::fast] / #[lith::inlinable] take no arguments"));
        } else if segments[1] == "fast" {
            fast = true;
        } else {
            inlinable = true;
        }
        false
    });
    match error {
        Some(e) => Err(e),
        None => Ok((fast, inlinable)),
    }
}
fn error_at(node: impl quote::ToTokens, message: &str) -> syn::Error {
    error(node, message)
}
/// A `#[lith::fast]` function or method: the `"abi": "scalar"` manifest row and a C entry taking the receiver's data
/// pointer and the scalars in registers (lith-core `native_fast_entry!`; the compiler's side is emit/runtime/m5-native-app.ts).
/// No Value, no argument array, no Scope: the function must not re-enter TS or allocate managed objects. A `Result`
/// return's `Err` and a panic become the pending TS exception (lith-core `fast_failed`, a flag the caller checks).
/// `class` is `(type, name)` for a method; `receiver` says it takes `&self` / `&mut self`.
pub(crate) fn gen_fast(sig: &syn::Signature, class: Option<(&Type, &str)>, receiver: bool, inlinable: bool) -> syn::Result<Ts> {
    if sig.asyncness.is_some() || sig.unsafety.is_some() || sig.abi.is_some() || !sig.generics.params.is_empty() || sig.variadic.is_some() {
        return Err(error(sig, "#[lith::fast] wants a safe, synchronous, non-generic function"));
    }
    if receiver && class.is_none() {
        return Err(error(sig, "#[lith::fast] methods need #[lith::methods]"));
    }
    let mut names = Vec::new();
    let mut arguments = Vec::new();
    let mut types = Vec::new();
    let mut params = Vec::new();
    let mut borrows_bytes = false;
    for input in &sig.inputs {
        let FnArg::Typed(param) = input else { continue };
        let Pat::Ident(pat) = &*param.pat else {
            return Err(error(param, "parameters must be named"));
        };
        let ident = &pat.ident;
        if scalar(&param.ty) {
            types.push((*param.ty).clone());
            arguments.push(quote!(#ident));
        } else if matches!(&*param.ty, Type::Reference(r) if r.mutability.is_none() && matches!(&*r.elem, Type::Slice(_)))
            && kind(&param.ty)? == r#"{"kind":"bytes"}"# {
            borrows_bytes = true;
            types.push(syn::parse_quote!(::lith::__native::FastBytes));
            arguments.push(quote!(&#ident.slice()?));
        } else {
            return Err(error(&param.ty, "#[lith::fast] parameters are i32, u32, i64, f64, bool or &[u8]"));
        }
        params.push(format!("{{\"name\":{},\"type\":{}}}", js(&pat.ident.unraw().to_string()), fast_kind(&param.ty)?));
        names.push(pat.ident.clone());
    }
    // `Result<S, E>` (E: Into<lith::Error>): an `Err` is thrown to TS like a status-out entry's error
    let (ret, fallible): (Type, bool) = match &sig.output {
        ReturnType::Default => (syn::parse_quote!(()), false),
        ReturnType::Type(_, t) if scalar(t) => ((**t).clone(), false),
        ReturnType::Type(_, t) if path(t).is_some_and(|p| p.ident == "Result") => {
            let ok = argument(t, 0)?;
            let unit = matches!(ok, Type::Tuple(u) if u.elems.is_empty());
            if !unit && !scalar(ok) {
                return Err(error(t, "#[lith::fast] returns i32, u32, i64, f64, bool or nothing, optionally in a Result"));
            }
            (ok.clone(), true)
        }
        ReturnType::Type(_, t) => return Err(error(t, "#[lith::fast] returns i32, u32, i64, f64, bool or nothing, optionally in a Result")),
    };
    let pkg = crate::native::export_package();
    let name = &sig.ident;
    let plain = name.to_string().trim_start_matches("r#").to_string();
    let suffix = class.map_or_else(|| plain.clone(), |(_, c)| format!("{c}_{plain}"));
    let symbol = format!("lithapp_{}_{}", pkg.replace('-', "_"), suffix);
    let wrapper = format_ident!("__lith_fast_{}", suffix);
    let extra = class.map_or(String::new(), |(_, c)| format!(",\"class\":{},\"static\":{},\"constructor\":false", js(c), !receiver));
    let mut lines = format!(
        "{{\"k\":\"fn\",\"m\":{},\"rt\":1,\"abi\":\"scalar\",\"sym\":{},\"name\":{},\"params\":[{}],\"result\":{}{extra}}}\n",
        js(&module_specifier(&pkg)), js(&symbol), js(&camel(&plain)), params.join(","), fast_kind(&ret)?
    );
    if inlinable {
        lines.push_str(&format!("{{\"k\":\"inline\",\"sym\":{}}}\n", js(&symbol)));
    }
    let (elf, macho, coff) = assembly(&lines);
    // LLVM counts the shared-storage and invalid-window paths against the
    // inlining budget even when the hot path only borrows a slice.
    let inline = match (inlinable, borrows_bytes) {
        (true, true) => quote!(#[inline(always)]),
        (true, false) => quote!(#[inline]),
        _ => quote!(),
    };
    let call = match class {
        Some(_) if receiver => quote!(__value.#name(#(#arguments),*)),
        Some((ty, _)) => quote!(<#ty>::#name(#(#arguments),*)),
        None => quote!(#name(#(#arguments),*)),
    };
    let body = if fallible { quote!(#call.map_err(::core::convert::Into::into)) } else { quote!(Ok(#call)) };
    let entry = match class {
        Some((ty, _)) if receiver => quote! {
            ::lith::__native::fast_entry!(#inline #wrapper, #symbol, #ty, |__value| (#(#names: #types),*) -> #ret { #body });
        },
        _ => quote! {
            ::lith::__native::fast_entry!(#inline #wrapper, #symbol, (#(#names: #types),*) -> #ret { #body });
        },
    };
    Ok(quote! {
        #entry
        ::lith::__native::manifest!(#elf, #macho, #coff);
    })
}
/// The input of `native_entries!`.
pub(crate) struct Entries {
    prefix: String,
    functions: Vec<syn::ForeignItemFn>,
}
impl syn::parse::Parse for Entries {
    fn parse(input: syn::parse::ParseStream) -> syn::Result<Self> {
        let prefix: syn::MetaNameValue = input.parse()?;
        input.parse::<syn::Token![;]>()?;
        let prefix = match &prefix.value {
            syn::Expr::Lit(syn::ExprLit { lit: syn::Lit::Str(s), .. }) if prefix.path.is_ident("prefix") => s.value(),
            _ => return Err(error(&prefix, "prefix = \"…\"")),
        };
        let mut functions = Vec::new();
        while !input.is_empty() {
            functions.push(input.parse()?);
        }
        Ok(Self { prefix, functions })
    }
}
impl Entries {
    pub(crate) fn rows(&self) -> syn::Result<Vec<String>> {
        let module = js(&module_specifier(&export_package()));
        self.functions.iter().map(|f| {
            let fast = match &f.attrs[..] {
                [] => false,
                [a] if a.path().is_ident("fast") => true,
                [a, ..] => return Err(error(a, "expected #[fast]")),
            };
            let kind = if fast { fast_kind } else { kind };
            let params = f.sig.inputs.iter().map(|input| {
                let FnArg::Typed(param) = input else { return Err(error(input, "entries have no receiver")) };
                let Pat::Ident(name) = &*param.pat else { return Err(error(param, "parameters must be named")) };
                Ok(format!("{{\"name\":{},\"type\":{}}}", js(&name.ident.unraw().to_string()), kind(&param.ty)?))
            }).collect::<syn::Result<Vec<_>>>()?;
            let result = match &f.sig.output {
                ReturnType::Default => kind(&syn::parse_quote!(()))?,
                ReturnType::Type(_, ty) => kind(ty)?,
            };
            let name = f.sig.ident.unraw().to_string();
            let abi = if fast { "scalar" } else { "status-out" };
            Ok(format!(
                "{{\"k\":\"fn\",\"m\":{module},\"rt\":1,\"abi\":\"{abi}\",\"sym\":{},\"name\":{},\"params\":[{}],\"result\":{result}}}",
                js(&(self.prefix.clone() + &name)), js(&camel(&name)), params.join(",")
            ))
        }).collect()
    }
}
pub(crate) fn assembly(line: &str) -> (String, String, String) {
    let escaped = line
        .bytes()
        .map(|b| match b {
            b'"' => "\\\"".into(),
            b'\\' => "\\\\".into(),
            b'{' => "{{".into(),
            b'}' => "}}".into(),
            32..=126 => (b as char).to_string(),
            _ => format!("\\{b:03o}"),
        })
        .collect::<String>();
    crate::manifest_asm::sections(&escaped)
}
/// The export's arguments: `intl = "<group>"` (the Intl data group, a lowercase name); lith-core alone also gives
/// `krate = <path>` and `package = "<name>"` ([`ExportOptions`]).
fn export_args(attr: Ts) -> syn::Result<ExportOptions> {
    let mut options = ExportOptions::default();
    if attr.is_empty() {
        return Ok(options);
    }
    let args = syn::parse::Parser::parse2(Punctuated::<syn::MetaNameValue, syn::Token![,]>::parse_terminated, attr)?;
    for arg in args {
        let text = match &arg.value {
            syn::Expr::Lit(syn::ExprLit { lit: syn::Lit::Str(s), .. }) => Some(s.value()),
            _ => None,
        };
        if arg.path.is_ident("record") {
            let syn::Expr::Lit(syn::ExprLit { lit: syn::Lit::Bool(flag), .. }) = &arg.value else {
                return Err(error(&arg.value, "record = true"));
            };
            options.record = flag.value;
        } else if arg.path.is_ident("intl") {
            let Some(group) = text else { return Err(error(&arg.value, "intl = \"<group>\"")) };
            if group.is_empty() || !group.bytes().all(|b| b.is_ascii_lowercase()) {
                return Err(error(&arg.value, "an Intl data group is a lowercase name"));
            }
            options.intl = Some(group);
        } else if arg.path.is_ident("krate") {
            let syn::Expr::Path(path) = &arg.value else { return Err(error(&arg.value, "krate = <path>")) };
            options.krate = path.to_token_stream();
        } else if arg.path.is_ident("package") {
            let Some(name) = text else { return Err(error(&arg.value, "package = \"<name>\"")) };
            options.package = Some(name);
        } else {
            return Err(error(&arg, "the arguments are intl = \"<group>\" (and, in lith-core, krate / package)"));
        }
    }
    Ok(options)
}
pub(crate) fn export(attr: TokenStream, item: TokenStream) -> TokenStream {
    let options = match export_args(attr.into()) {
        Ok(options) => options,
        Err(e) => return e.to_compile_error().into(),
    };
    match syn::parse::<ItemFn>(item).and_then(|f| gen(f, options)) {
        Ok(tokens) => tokens.into(),
        Err(e) => e.to_compile_error().into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_entry_is_safe_glue_and_preserves_owned_signature() {
        let tokens = gen(syn::parse_quote!(
            pub fn add(a: u8, name: &str) -> Result<f64, String> {
                todo!()
            }
        ), ExportOptions::default())
        .unwrap()
        .to_string();
        assert!(tokens.contains("__native :: entry"));
        assert!(tokens.contains("ValueCodec"));
        assert!(tokens.contains("lithapp_"));
        assert!(!tokens.contains("unsafe"));
        assert!(!tokens.contains("lith_x_"));
    }
    #[test]
    fn a_raw_identifier_is_exported_under_its_own_name() {
        let tokens = gen(syn::parse_quote!(pub fn r#move(r#type: u32) {}), ExportOptions::default()).unwrap().to_string();
        assert!(!tokens.contains("\\\"r#") && !tokens.contains("_r#"), "{tokens}");
    }
    #[test]
    fn arguments_are_borrowed_from_the_entry_without_collecting() {
        // Arguments come from the kernel's lazy borrowed iterator; only an
        // owned Pinned parameter (which may outlive the call) takes a pin lease.
        let tokens = gen(syn::parse_quote!(
            pub fn f(scope: &mut lith::Scope<'_>, a: f64, o: &lith::Opaque<f64>, s: &[u16], p: lith::Pinned<lith::String>) -> f64 {
                todo!()
            }
        ), ExportOptions::default())
        .unwrap()
        .to_string();
        assert!(tokens.contains("let mut __values = __values ;"), "{tokens}");
        assert!(!tokens.contains("collect") && !tokens.contains("into_iter"), "{tokens}");
        assert_eq!(tokens.matches("__values . next ()").count(), 4, "{tokens}");
        assert!(tokens.contains("downcast :: < lith :: Opaque < f64 > >"), "{tokens}");
        assert!(tokens.contains("Utf16Arg :: new ()") && tokens.contains(". decode_into (__values . next ()"), "{tokens}");
        assert_eq!(tokens.matches("Pinned").count(), 2, "only the owned Pinned parameter (signature + decode): {tokens}");
    }
    #[test]
    fn shared_bytes_use_a_whole_value_and_support_arrays() {
        let tokens = gen(syn::parse_quote!(
            pub fn share(one: &lith::SharedBytes, many: Vec<lith::SharedBytes>) -> lith::SharedBytes {
                one.clone()
            }
        ), ExportOptions::default()).unwrap().to_string();
        assert_eq!(tokens.matches("__values . next ()").count(), 2);
        assert!(tokens.contains("shared_bytes") && tokens.contains("ValueCodec"));
        assert!(!tokens.contains("BytesArg") && !tokens.contains("RawBytes"));
        assert_eq!(kind(&syn::parse_quote!(Vec<lith::SharedBytes>)).unwrap(),
            r#"{"kind":"array","value":{"kind":"shared_bytes"}}"#);
        assert_eq!(kind(&syn::parse_quote!(u64)).unwrap(), r#"{"kind":"bigint","repr":"u64"}"#);
        assert_eq!(kind(&syn::parse_quote!(i64)).unwrap(), r#"{"kind":"bigint","repr":"i64"}"#);
        assert_eq!(fast_kind(&syn::parse_quote!(i64)).unwrap(), r#"{"kind":"number","repr":"i64"}"#);
    }
    #[test]
    fn fast_bytes_accepts_only_immutable_byte_slices() {
        let sig = syn::parse_quote!(fn crc(data: &[u8], initial: u32) -> u32);
        let tokens = gen_fast(&sig, None, false, true).unwrap().to_string();
        assert!(tokens.contains("FastBytes") && tokens.contains("data . slice () ?"), "{tokens}");
        for invalid in [syn::parse_quote!(fn f(data: &mut [u8]) -> u32), syn::parse_quote!(fn f(data: &[u16]) -> u32)] {
            let error = gen_fast(&invalid, None, false, true).unwrap_err().to_string();
            assert!(error.contains("#[lith::fast] parameters are"), "{error}");
        }
    }

    #[test]
    fn byte_slices_borrow_only_without_scope_access() {
        let borrowed = gen(syn::parse_quote!(
            pub fn f(v: &[u8]) -> Vec<u8> {
                todo!()
            }
        ), ExportOptions::default())
        .unwrap()
        .to_string();
        assert!(borrowed.contains("BytesArg :: from_args (& mut __values , 1usize)"), "{borrowed}");
        assert!(borrowed.contains("with_read (& * __scope , | v |") && !borrowed.contains(". slice ("), "{borrowed}");
        assert!(borrowed.contains("kind") && borrowed.contains("bytes"));
        // one window argument is three Values
        assert!(borrowed.contains(", 3usize ,"), "{borrowed}");
        assert!(borrowed.contains("RawBytes < Vec < u8 > >") && borrowed.contains("map (:: lith :: __native :: RawBytes)"), "{borrowed}");
        let view = gen(syn::parse_quote!(
            pub fn g(scope: &mut lith::Scope<'_>, a: f64, v: lith::View<u16>) -> f64 {
                todo!()
            }
        ), ExportOptions::default()).unwrap().to_string();
        assert!(view.contains("< lith :: View < u16 > > :: from_args (& mut __values)") && view.contains(", 4usize ,"), "{view}");
        for f in [
            syn::parse_quote!(
                pub fn f(scope: &mut lith::Scope<'_>, v: &[u8]) {}
            ),
            syn::parse_quote!(
                pub async fn f(v: &[u8]) {}
            ),
        ] {
            let copied = gen(f, ExportOptions::default()).unwrap().to_string();
            assert!(copied.contains("to_vec ()"), "{copied}");
            assert!(copied.contains("as_slice"));
        }
    }
    #[test]
    fn explicit_completion_is_hidden_and_requires_a_single_promise() {
        let tokens = gen(syn::parse_quote!(
            pub fn f(scope: &mut lith::Scope<'_>, x: u32, done: StaticCompletion) -> Result<Promise<u32>> {
                todo!()
            }
        ), ExportOptions::default()).unwrap().to_string();
        assert!(tokens.contains("completion_entry") && tokens.contains(", 1usize ,"), "{tokens}");
        for (invalid, reason) in [
            (syn::parse_quote!(pub fn f(done: StaticCompletion) -> u32 { todo!() }), "StaticCompletion requires a Promise result"),
            (syn::parse_quote!(pub fn f(a: StaticCompletion, b: StaticCompletion) -> Promise<u32> { todo!() }), "unexpected completion"),
            (syn::parse_quote!(pub async fn f(done: StaticCompletion) -> Promise<u32> { todo!() }), "unexpected completion"),
        ] {
            let error = gen(invalid, ExportOptions::default()).unwrap_err().to_string();
            assert!(error.contains(reason), "{error}");
        }
    }

    #[test]
    fn unsafe_generic_and_borrowed_async_are_diagnosed() {
        for (f, reason) in [
            (syn::parse_quote!(pub unsafe fn f() {}), "export a safe, non-generic Rust function"),
            (syn::parse_quote!(pub fn f<T>(v: T) {}), "export a safe, non-generic Rust function"),
            (syn::parse_quote!(pub async fn f(scope: &mut lith::Scope<'_>) {}), "async exports cannot borrow an isolate Scope"),
            (syn::parse_quote!(pub fn f(v: &mut [u8]) {}), "borrowed native inputs must be immutable"),
        ] {
            let error = gen(f, ExportOptions::default()).unwrap_err().to_string();
            assert!(error.contains(reason), "{error}");
        }
    }
    #[test]
    fn intl_group_goes_into_the_manifest_row() {
        // The row is embedded in the manifest section's assembly; the function's own name avoids both words.
        let f = || syn::parse_quote!(
            pub fn select(n: f64) -> String {
                todo!()
            }
        );
        let with = gen(f(), ExportOptions { intl: Some("plural".into()), ..ExportOptions::default() }).unwrap().to_string();
        assert!(with.contains("intl") && with.contains("plural"), "{with}");
        let without = gen(f(), ExportOptions::default()).unwrap().to_string();
        assert!(!without.contains("intl") && !without.contains("plural"), "{without}");
    }
    /// lith-core's override (`krate`, `package`) moves the expansion's paths only: the manifest line (module, symbol,
    /// kinds) is the default expansion's, byte for byte.
    #[test]
    fn crate_path_override_keeps_the_manifest_line() {
        let f = || -> ItemFn {
            syn::parse_quote!(
                pub fn ffi_read_bytes(scope: &mut Scope<'_>, low: u32, high: u32, length: f64) -> Result<Pinned<Any>> {
                    todo!()
                }
            )
        };
        let package = std::env::var("CARGO_PKG_NAME").unwrap();
        let default = gen(f(), ExportOptions::default()).unwrap().to_string();
        let moved = gen(f(), ExportOptions { krate: quote!(crate::kernel::export_glue), package: Some(package), record: false, intl: None }).unwrap().to_string();
        let asm = |t: &str| t.split("__native :: manifest !").skip(1).map(str::to_owned).collect::<Vec<_>>();
        assert!(!asm(&default).is_empty());
        assert_eq!(asm(&default), asm(&moved));
        assert!(default.contains(":: lith :: __native :: entry") && !moved.contains(":: lith ::"), "{moved}");
        assert!(moved.contains("crate :: kernel :: export_glue :: __native :: entry"), "{moved}");
        // the attribute parser: both overrides and intl, anything else refused
        let o = export_args(quote!(krate = crate::kernel::export_glue, package = "lith", intl = "plural")).unwrap();
        assert_eq!((o.package.as_deref(), o.intl.as_deref(), o.krate.to_string().as_str()), (Some("lith"), Some("plural"), "crate :: kernel :: export_glue"));
        assert!(export_args(quote!(other = "x")).err().unwrap().to_string().contains("the arguments are intl"));
    }
}
