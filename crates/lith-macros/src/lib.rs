//! The manifest is a section of the object file that the linker leaves out of the program: `.lith_manifest` on ELF (SHF_EXCLUDE), `__LITH,__manifest` on Mach-O (debug attribute,
//! dropped by ld64). Its content is UTF-8 JSON lines, which the compiler extracts from the members of liblith.a and merges into the manifest. No files are written and nothing relies on proc-macro side effects:
//! the manifest travels with the object file, so a prebuilt .a describes itself.

#[path = "../../lith-abi/manifest_asm.rs"]
mod manifest_asm;

use proc_macro::TokenStream;
use proc_macro2::TokenStream as Ts;
use quote::{quote, ToTokens};
use syn::parse::{Parse, ParseStream};
use syn::punctuated::Punctuated;
use syn::{
    parse_macro_input, Expr, ItemFn, ItemStruct, Lit, LitStr, Token,
};

mod class;
mod native;

#[proc_macro_attribute]
pub fn class(attr: TokenStream, item: TokenStream) -> TokenStream {
    class::class(attr, item)
}
#[proc_macro_attribute]
pub fn methods(attr: TokenStream, item: TokenStream) -> TokenStream {
    class::methods(attr, item)
}

/// Declare the public specifier and npm owner of this crate's native entries.
/// Each export is expanded independently. The archive joins them by their stable
/// crate identity, without depending on expansion order or proc-macro globals.
#[proc_macro]
pub fn native_module(input: TokenStream) -> TokenStream {
    let args = parse_macro_input!(input with Punctuated::<syn::MetaNameValue, Token![,]>::parse_terminated);
    let (mut name, mut owner) = (None, None);
    for arg in args {
        let slot = if arg.path.is_ident("name") { &mut name }
            else if arg.path.is_ident("owner") { &mut owner }
            else { return err(arg, "expected name or owner") };
        let Expr::Lit(syn::ExprLit { lit: Lit::Str(value), .. }) = &arg.value else {
            return err(arg, "expected a string literal");
        };
        if slot.replace(value.value()).is_some() { return err(arg, "duplicate module option"); }
    }
    let Some(name) = name else { return err(Ts::new(), "native_module requires name") };
    if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
        return err(Ts::new(), "invalid native module name");
    }
    let source = native::module_specifier(&std::env::var("CARGO_PKG_NAME").unwrap());
    let module = format!("lith:native:{name}");
    let owner = owner.as_deref().unwrap_or(&name);
    asm(&[format!(r#"{{"k":"module","m":{},"owner":{},"source":{}}}"#, js(&module), js(owner), js(&source))]).into()
}

/// `native_entries! { prefix = "symbol_"; fn name(a: f64) -> f64; … }`: entries of this module that are not written in Rust.
/// Each is the symbol `<prefix><name>` with the convention of an export, or of a `#[lith::fast]` one after `#[fast]`
/// (`native_entry!` and `native_fast_entry!` of lith-core), which nobody checks. For the modules of the toolchain.
#[doc(hidden)]
#[proc_macro]
pub fn native_entries(input: TokenStream) -> TokenStream {
    let entries = parse_macro_input!(input as native::Entries);
    entries.rows().map_or_else(|e| e.to_compile_error(), |rows| asm(&rows)).into()
}

/// JSON string literal
fn js(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    o.push('"');
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

/// The same section and escaping as native export rows.
pub(crate) fn asm(lines: &[String]) -> Ts {
    let (elf, macho, coff) = native::assembly(&(lines.join("\n") + "\n"));
    quote! {
        #[cfg(not(any(target_os = "macos", target_os = "ios", windows)))]
        ::core::arch::global_asm!(#elf);
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        ::core::arch::global_asm!(#macho);
        #[cfg(windows)]
        ::core::arch::global_asm!(#coff);
    }
}

fn err(span: impl ToTokens, msg: &str) -> TokenStream {
    syn::Error::new_spanned(span, msg).to_compile_error().into()
}

/// `#[inlinable]`: a runtime fast path function. The compiler takes its body from the bitcode embedded in this member of `liblith.a` (linkage
/// `available_externally`) and can inline it when optimizing with the program; calls not inlined resolve to the machine code of the same compilation in the `.a`.
///
/// Accepts only `extern "C" fn` with `#[no_mangle]` (or `#[unsafe(no_mangle)]`): the compiler matches the definition in the `.a` by C symbol name. Expansion =
/// the function plus `#[inline]` (not added if it already has `#[inline]` / `#[inline(always)]`: `#[inline]` makes rustc export the private items it references too, so every reference in the extracted body
/// has a definition in the `.a`) plus the manifest line `{"k":"inline","sym":"<name>"}` (by which the compiler picks functions when reading the .a and takes bodies from the member's bitcode).
#[proc_macro_attribute]
pub fn inlinable(attr: TokenStream, item: TokenStream) -> TokenStream {
    if !attr.is_empty() {
        return err(Ts::from(attr), "#[inlinable] takes no arguments");
    }
    let f = parse_macro_input!(item as ItemFn);
    let no_mangle = f.attrs.iter().any(|a| {
        a.path().is_ident("no_mangle")
            || (a.path().is_ident("unsafe") && a.to_token_stream().to_string().contains("no_mangle"))
    });
    if !no_mangle {
        return err(&f.sig.ident, "#[inlinable] wants a #[no_mangle] function (the compiler matches it to the archive by its C name)");
    }
    let c_abi = f.sig.abi.as_ref().and_then(|a| a.name.as_ref()).is_some_and(|n| n.value() == "C");
    if !c_abi {
        return err(&f.sig.ident, "#[inlinable] wants an extern \"C\" function");
    }
    let inline = if f.attrs.iter().any(|a| a.path().is_ident("inline")) { quote! {} } else { quote! { #[allow(unused_attributes)] #[inline] } };
    let row = asm(&[format!("{{\"k\":\"inline\",\"sym\":{}}}", js(&f.sig.ident.to_string()))]);
    quote! {
        #inline
        #f
        #row
    }
    .into()
}

/// `manifest!("JSON line", …)`: written into the manifest as is (kinds such as `abi`).
#[proc_macro]
pub fn manifest(input: TokenStream) -> TokenStream {
    let lits = parse_macro_input!(input with Punctuated::<LitStr, Token![,]>::parse_terminated);
    let lines: Vec<String> = lits.iter().map(|l| l.value()).collect();
    asm(&lines).into()
}

/// `manifest_abi!("name", CONST)`: puts `{"k":"abi","name":name,"v":value of the constant}` into the manifest. The value is substituted at compile time by a `const` operand of `global_asm!`
/// (for constants that are generated rather than literal, e.g. lapis's `wire::WIRE_VERSION`).
#[proc_macro]
pub fn manifest_abi(input: TokenStream) -> TokenStream {
    struct Args {
        name: LitStr,
        value: Expr,
    }
    impl Parse for Args {
        fn parse(input: ParseStream) -> syn::Result<Self> {
            let name: LitStr = input.parse()?;
            input.parse::<Token![,]>()?;
            let value: Expr = input.parse()?;
            let _ = input.parse::<Option<Token![,]>>()?;
            Ok(Args { name, value })
        }
    }
    let Args { name, value } = parse_macro_input!(input as Args);
    if name.value().chars().any(|c| matches!(c, '"' | '\\' | '{' | '}') || c.is_control()) {
        return syn::Error::new(name.span(), "a manifest name holds no quote, backslash, brace or control character").to_compile_error().into();
    }
    // As asm(): quotes in the line are escaped as \" for .ascii, { } are written {{ }} of the template, the value position is {v}
    let line = format!(
        "{{{{\\\"k\\\":\\\"abi\\\",\\\"name\\\":\\\"{}\\\",\\\"v\\\":{{v}}}}}}\\n",
        name.value()
    );
    let (elf, macho, coff) = manifest_asm::sections(&line);
    quote! {
        #[cfg(not(any(target_os = "macos", target_os = "ios", windows)))]
        ::core::arch::global_asm!(#elf, v = const #value);
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        ::core::arch::global_asm!(#macho, v = const #value);
        #[cfg(windows)]
        ::core::arch::global_asm!(#coff, v = const #value);
    }
    .into()
}
/// Native entry, selected by lith's rt feature without affecting other users of
/// this proc-macro crate in the same Cargo dependency graph.
#[proc_macro_attribute]
pub fn export_native(attr: TokenStream, item: TokenStream) -> TokenStream {
    native::export(attr, item)
}

mod record;
/// A plain result object, or a nominal class with #[lith::record(class)].
#[proc_macro_attribute]
pub fn record(attr: TokenStream, item: TokenStream) -> TokenStream {
    let class = !attr.is_empty();
    let source = if class && attr.to_string() != "class" {
        let option = parse_macro_input!(attr as syn::MetaNameValue);
        match option.value {
            Expr::Lit(syn::ExprLit { lit: Lit::Str(module), .. }) if option.path.is_ident("class") => Some(module.value()),
            _ => return syn::Error::new_spanned(option.path, "expected class = \"lith:module\"").to_compile_error().into(),
        }
    } else { None };
    record::expand(parse_macro_input!(item as ItemStruct), class, source)
        .unwrap_or_else(syn::Error::into_compile_error).into()
}
