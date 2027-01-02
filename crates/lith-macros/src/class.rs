//! Safe class declarations and method adapters. Layout operands are evaluated by
//! rustc for the target, never guessed by the proc-macro host.
use crate::{js, native};
use proc_macro::TokenStream;
use proc_macro2::TokenStream as Ts;
use quote::{format_ident, quote};
use syn::ext::IdentExt;
use syn::{Fields, FnArg, ImplItem, ItemImpl, ItemStruct, ReturnType, Type, Visibility};
fn err(node: impl quote::ToTokens, text: &str) -> syn::Error {
    syn::Error::new_spanned(node, format!("lith::class: {text}"))
}
fn attrs(attrs: &mut Vec<syn::Attribute>, expected: &str) -> syn::Result<bool> {
    let mut found = false;
    let mut error = None;
    attrs.retain(|a| {
        if !a.path().is_ident("lith") {
            return true;
        }
        match a.parse_args::<syn::Ident>() {
            Ok(v) if v == expected => found = true,
            _ => error = Some(err(a, "unsupported lith attribute")),
        }
        false
    });
    if let Some(error) = error {
        Err(error)
    } else {
        Ok(found)
    }
}
fn class_impl(mut item: ItemStruct) -> syn::Result<Ts> {
    if !item.generics.params.is_empty() {
        return Err(err(&item, "classes cannot be generic"));
    }
    let mut has_c = false;
    for attr in &item.attrs {
        if attr.path().is_ident("repr") {
            if attr.parse_args::<syn::Ident>().is_ok_and(|v| v == "C") {
                has_c = true;
            } else {
                return Err(err(attr, "only repr(C) is supported"));
            }
        }
    }
    if !has_c {
        return Err(err(&item, "add #[repr(C)]"));
    }
    let Fields::Named(fields) = &mut item.fields else {
        return Err(err(&item, "classes need named fields"));
    };
    let name = &item.ident;
    let package = crate::native::export_package();
    let module = native::module_specifier(&package);
    let qualified = format!("{module}.{name}");
    if !qualified.is_ascii() {
        return Err(err(name, "class and package names must be ASCII"));
    }
    let mut rows = Vec::new();
    let mut operands = Vec::new();
    let mut pins = Vec::new();
    let mut setters = Vec::new();
    for field in &mut fields.named {
        let field_name = field.ident.as_ref().unwrap();
        let readonly = attrs(&mut field.attrs, "readonly")?;
        let pinned = native::path(&field.ty).is_some_and(|p| p.ident == "Pinned");
        if pinned {
            pins.push(field_name.clone());
        }
        if !matches!(field.vis, Visibility::Public(_)) {
            continue;
        }
        let ty = &field.ty;
        let kind = native::kind(ty)?;
        let primitive = native::path(ty).is_some_and(|p| {
            matches!(
                p.ident.to_string().as_str(),
                "bool"
                    | "f64"
                    | "f32"
                    | "i8"
                    | "u8"
                    | "i16"
                    | "u16"
                    | "i32"
                    | "u32"
                    | "i64"
                    | "u64"
                    | "isize"
                    | "usize"
            )
        });
        if !primitive && !pinned {
            return Err(err(ty, "public fields must be numbers, bool, or Pinned<T>"));
        }
        let operand = format_ident!("offset_{}", rows.len());
        let marker = format!("%{operand}%");
        let mut extra = String::new();
        if pinned {
            extra.push_str(",\"storage\":\"pinned\"");
            if !readonly {
                let symbol = format!(
                    "lithapp_{}_{}_set_{}",
                    package.replace('-', "_"),
                    name,
                    field_name.unraw()
                );
                extra.push_str(&format!(",\"setter\":{}", js(&symbol)));
                let wrapper = format_ident!("__lith_{}_set_{}", name, field_name);
                setters.push(quote! {
                    ::lith::__native::entry!(#wrapper, #symbol, 2, (), |__scope, __values| {
                        // The receiver is a borrowed entry argument: no pin lease per write.
                        let mut __values = __values;
                        let __this = __values.next().unwrap().downcast::<#name>()?;
                        let __value = <#ty as ::lith::ValueCodec>::decode(__values.next().unwrap())?;
                        __this.with_mut(__scope, |__this| __this.#field_name = __value)?;
                        Ok(())
                    });
                });
            }
        }
        rows.push(format!(
            "{{\"name\":{},\"type\":{kind},\"offset\":{marker},\"readonly\":{readonly}{extra}}}",
            js(&field_name.unraw().to_string())
        ));
        operands.push(quote!(#operand = ::lith::__native::data_offset::<#name>() + ::core::mem::offset_of!(#name, #field_name)));
    }
    let line = format!("{{\"k\":\"class\",\"m\":{},\"rt\":1,\"name\":{},\"size\":%size%,\"align\":%align%,\"dataOffset\":%data%,\"fields\":[{}]}}\n", js(&module), js(&name.to_string()), rows.join(","));
    let (mut elf, mut macho, mut coff) = native::assembly(&line);
    for operand in ["size".to_string(), "align".to_string(), "data".to_string()]
        .into_iter()
        .chain((0..rows.len()).map(|i| format!("offset_{i}")))
    {
        elf = elf.replace(&format!("%{operand}%"), &format!("{{{operand}}}"));
        macho = macho.replace(&format!("%{operand}%"), &format!("{{{operand}}}"));
        coff = coff.replace(&format!("%{operand}%"), &format!("{{{operand}}}"));
    }
    Ok(quote! {
        #item
        ::lith::__native::class!(#name, #qualified, [#(#pins),*]);
        impl #name {
            pub fn into_managed<'h>(self, scope: &::lith::Scope<'h>) -> ::lith::Result<::lith::Managed<'h, Self>> { ::lith::__native::allocate(scope, self) }
        }
        #(#setters)*
        ::lith::__native::manifest!(#elf, #macho, #coff, size = ::lith::__native::size::<#name>(), align = ::lith::__native::align::<#name>(), data = ::lith::__native::data_offset::<#name>(), #(#operands),*);
    })
}
fn gated(cfg: &[syn::Attribute], tokens: Ts) -> syn::Result<Ts> {
    if cfg.is_empty() {
        return Ok(tokens);
    }
    let items = syn::parse2::<syn::File>(tokens)?.items;
    Ok(items.iter().map(|item| quote!(#(#cfg)* #item)).collect())
}

fn methods_impl(mut item: ItemImpl) -> syn::Result<Ts> {
    if item.trait_.is_some() || !item.generics.params.is_empty() {
        return Err(err(&item, "methods need a non-generic inherent impl"));
    }
    let class = &item.self_ty;
    let class_name = native::path(class)
        .ok_or_else(|| err(class, "expected a class name"))?
        .ident
        .to_string();
    let mut entries = Vec::new();
    for method in &mut item.items {
        let ImplItem::Fn(method) = method else {
            continue;
        };
        let mut record = false;
        let mut record_port = false;
        let mut constructor = false;
        let mut owned_receiver = false;
        let mut iterator = false;
        // `#[lith::fast]` / `#[lith::inlinable]`: the scalar ABI
        let (fast, inlinable) = native::fast_attrs(&mut method.attrs)?;
        let mut attr_error = None;
        method.attrs.retain(|a| {
            if !a.path().is_ident("lith") {
                return true;
            }
            match a.parse_args::<syn::Ident>().map(|v| v.to_string()) {
                Ok(v) if v == "record" => record = true,
                Ok(v) if v == "record_port" => record_port = true,
                Ok(v) if v == "constructor" => constructor = true,
                Ok(v) if v == "receiver" => owned_receiver = true,
                Ok(v) if v == "async_iterator" => iterator = true,
                _ => attr_error = Some(err(a, "unsupported method attribute")),
            }
            false
        });
        if let Some(error) = attr_error {
            return Err(error);
        }
        if !matches!(method.vis, Visibility::Public(_)) {
            if constructor {
                return Err(err(method, "constructors must be public"));
            }
            continue;
        }
        // every item made for the method exists only where the method does
        let cfg: Vec<syn::Attribute> = method.attrs.iter().filter(|a| a.path().is_ident("cfg")).cloned().collect();
        let sig = &method.sig;
        if sig.unsafety.is_some() || sig.abi.is_some() || !sig.generics.params.is_empty() {
            return Err(err(sig, "export a safe non-generic method"));
        }
        let receiver = sig.receiver();
        if owned_receiver && (receiver.is_some() || constructor || sig.asyncness.is_some()) {
            return Err(err(
                sig,
                "owned receiver must be a synchronous function taking Managed<Class> or Pinned<Class>",
            ));
        }
        if owned_receiver {
            let first = sig
                .inputs
                .first()
                .ok_or_else(|| err(sig, "missing owned receiver"))?;
            if !matches!(first, FnArg::Typed(p) if native::path(&p.ty).is_some_and(|t| t.ident == "Pinned" || t.ident == "Managed"))
            {
                return Err(err(first, "first parameter must be Managed<Class> or Pinned<Class>"));
            }
        }
        if let Some(receiver) = receiver {
            if receiver.reference.is_none() || sig.asyncness.is_some() || constructor {
                return Err(err(
                    sig,
                    "instance methods need synchronous &self or &mut self",
                ));
            }
        }
        if inlinable && !fast {
            return Err(err(sig, "#[lith::inlinable] marks a #[lith::fast] method"));
        }
        if fast {
            if constructor || owned_receiver || iterator {
                return Err(err(sig, "#[lith::fast] methods take &self, &mut self or no receiver"));
            }
            entries.push(gated(&cfg, native::gen_fast(sig, Some((&**class, class_name.as_str())), receiver.is_some(), inlinable)?)?);
            continue;
        }
        let name = &sig.ident;
        let free_name = format_ident!(
            "__lith_method_{}_{}",
            class_name,
            name.to_string().trim_start_matches("r#")
        );
        let mut params = Vec::new();
        let mut args = Vec::new();
        for input in &sig.inputs {
            if let FnArg::Typed(param) = input {
                if (receiver.is_some() || constructor)
                    && matches!(&*param.ty, Type::Reference(r) if native::path(&r.elem).is_some_and(|p| p.ident == "Scope"))
                {
                    return Err(err(
                        param,
                        "borrowed methods cannot receive an isolate Scope",
                    ));
                }
                params.push(param.clone());
                let syn::Pat::Ident(pat) = &*param.pat else {
                    return Err(err(param, "parameters must be named"));
                };
                args.push(pat.ident.clone());
            }
        }
        let result: Type = match &sig.output {
            ReturnType::Default => syn::parse_quote!(()),
            ReturnType::Type(_, t) => (**t).clone(),
        };
        let is_result = native::path(&result).is_some_and(|p| p.ident == "Result");
        let output = if is_result {
            native::argument(&result, 0)?.clone()
        } else {
            result.clone()
        };
        let method_call = if receiver.is_some() {
            quote!(__value.#name(#(#args),*))
        } else {
            quote!(<#class>::#name(#(#args),*))
        };
        let mut free: syn::ItemFn = if constructor {
            if !native::path(&output)
                .is_some_and(|p| p.ident == "Self" || p.ident == class_name)
            {
                return Err(err(sig, "constructor must return Self or Result<Self>"));
            }
            let call = if is_result {
                quote!(#method_call.map_err(::lith::Error::from)?)
            } else {
                method_call
            };
            syn::parse_quote! { fn #free_name(__scope: &mut ::lith::Scope<'_>, #(#params),*) -> ::lith::Result<::lith::Pinned<#class>> { let value = #call; value.into_managed(__scope)?.pin() } }
        } else if receiver.is_some() {
            let with = if receiver.unwrap().mutability.is_some() {
                format_ident!("with_mut")
            } else {
                format_ident!("with")
            };
            let call = if is_result {
                quote!(__this.#with(__scope, |__value| #method_call)?.map_err(::lith::Error::from))
            } else {
                quote!(__this.#with(__scope, |__value| #method_call))
            };
            syn::parse_quote! { fn #free_name(__scope: &mut ::lith::Scope<'_>, __this: ::lith::Pinned<#class>, #(#params),*) -> ::lith::Result<#output> { #call } }
        } else {
            let asyncness = sig.asyncness;
            let call = if asyncness.is_some() {
                quote!(#method_call.await)
            } else {
                method_call
            };
            syn::parse_quote! { #asyncness fn #free_name(#(#params),*) -> #result { #call } }
        };
        free.attrs.push(syn::parse_quote!(#[allow(non_snake_case)]));
        entries.push(gated(&cfg, native::gen_binding(
            free,
            Some(native::Method {
                class: class_name.clone(),
                name: name.to_string().trim_start_matches("r#").into(),
                display: if iterator {
                    Some("[Symbol.asyncIterator]".into())
                } else {
                    None
                },
                is_static: receiver.is_none() && !owned_receiver,
                scoped_receiver: receiver.is_some(),
                constructor, record_port,
            }),
            record,
        )?)?);
    }
    Ok(quote! { #item #(#entries)* })
}
fn expand<T: syn::parse::Parse>(
    attr: TokenStream,
    item: TokenStream,
    f: fn(T) -> syn::Result<Ts>,
) -> TokenStream {
    if !attr.is_empty() {
        return err(Ts::from(attr), "attribute takes no arguments")
            .to_compile_error()
            .into();
    }
    match syn::parse(item).and_then(f) {
        Ok(tokens) => tokens.into(),
        Err(error) => error.to_compile_error().into(),
    }
}
pub fn class(attr: TokenStream, item: TokenStream) -> TokenStream {
    expand(attr, item, class_impl)
}
pub fn methods(attr: TokenStream, item: TokenStream) -> TokenStream {
    expand(attr, item, methods_impl)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn class_uses_target_offsets_and_safe_setters() {
        let output = class_impl(syn::parse_quote!(
            #[repr(C)]
            pub struct Counter {
                pub n: u32,
                #[lith(readonly)]
                pub active: bool,
                pub text: lith::Pinned<lith::String>,
                private: String,
            }
        ))
        .unwrap()
        .to_string();
        assert!(output.contains("offset_of"));
        assert!(output.contains("set_text"));
        assert!(!output.contains("unsafe"));
        // The setter's receiver is borrowed from the entry, not pinned per write.
        assert!(output.contains("__values . next () . unwrap () . downcast :: < Counter > ()"), "{output}");
        assert!(!output.contains("Pinned < Counter >"), "{output}");
    }
    #[test]
    fn raw_identifiers_lose_their_prefix_and_a_methods_cfg_covers_what_is_made_for_it() {
        let class = class_impl(syn::parse_quote!(#[repr(C)] pub struct Raw { pub r#type: u32 })).unwrap().to_string();
        assert!(!class.contains("\"r#type") && class.contains("\"type\\"), "{class}");
        let methods = methods_impl(syn::parse_quote!(impl Fs { #[cfg(target_os = "android")] pub fn only(&self) {} })).unwrap().to_string();
        // the method itself, and each item of its entry
        let gates = methods.matches("# [cfg (target_os = \"android\")]").count();
        assert!(gates > 1, "{methods}");
    }
    #[test]
    fn unsupported_public_storage_is_rejected() {
        let error = class_impl(syn::parse_quote!(
            #[repr(C)]
            pub struct Bad {
                pub text: String,
            }
        ))
        .unwrap_err();
        assert_eq!(error.to_string(), "lith::class: public fields must be numbers, bool, or Pinned<T>");
    }
    #[test]
    fn scope_is_allowed_on_static_methods_but_not_inside_a_receiver_borrow() {
        methods_impl(syn::parse_quote!(impl Fs {
            pub fn open(scope: &mut Scope<'_>, name: String) -> Result<()> { Ok(()) }
        })).unwrap();
        let err = methods_impl(syn::parse_quote!(impl Fs {
            pub fn open(&self, scope: &mut Scope<'_>) {}
        })).unwrap_err();
        assert!(err.to_string().contains("borrowed methods"));
    }

    #[test]
    fn constructors_and_methods_emit_direct_entries() {
        let output=methods_impl(syn::parse_quote!(impl Counter { #[lith(constructor)] pub fn new(n:u32)->Self { Self{n} } pub fn bump(&mut self,n:u32)->u32 { self.n+=n;self.n } })).unwrap().to_string();
        assert!(output.contains("Counter_bump"));
        assert!(output.contains("with_mut"));
        assert!(!output.contains("unsafe"));
    }
    /// A `#[lith::fast]` method is a C entry over the receiver's data pointer, with an
    /// `"abi":"scalar"` manifest row (and an `inline` row when `#[lith::inlinable]`), no Value adapter and no unsafe.
    #[test]
    fn fast_methods_emit_scalar_entries() {
        let output = methods_impl(syn::parse_quote!(impl Counter {
            #[lith::fast]
            #[lith::inlinable]
            pub fn bump(&mut self, n: i32, on: bool) -> u32 { self.n += n as u32; self.n }
            #[lith::fast]
            pub fn mix(a: f64, t: f64) -> f64 { a * t }
            pub fn slow(&self) -> f64 { 0.0 }
        }))
        .unwrap()
        .to_string();
        assert!(output.contains("fast_entry ! (# [inline] __lith_fast_Counter_bump"), "{output}");
        assert!(output.contains("Counter , | __value | (n : i32 , on : bool) -> u32 { Ok (__value . bump (n , on)) }"), "{output}");
        assert!(output.contains("__lith_fast_Counter_mix , \"lithapp_"), "{output}");
        assert!(output.contains("< Counter > :: mix (a , t)"), "{output}");
        // a Result method's Err goes to TS through the entry's failure path
        let fallible = methods_impl(syn::parse_quote!(impl Counter {
            #[lith::fast]
            pub fn checked(&mut self, k: f64) -> Result<i32, String> { Ok(k as i32) }
        }))
        .unwrap()
        .to_string();
        assert!(fallible.contains("-> i32 { __value . checked (k) . map_err (:: core :: convert :: Into :: into) }"), "{fallible}");
        // Every format carries both scalar entries and the single inline row.
        for section in [".lith_manifest", "__LITH,__manifest", ".lith_m,"] {
            let templates: Vec<_> = output.split(".pushsection ")
                .filter(|part| part.starts_with(section))
                .map(|part| part.split_once(".popsection").unwrap().0)
                .collect();
            assert_eq!(templates.len(), 3, "{section}: {output}");
            assert_eq!(templates.iter().filter(|t| t.contains("scalar")).count(), 2, "{section}: {output}");
            assert_eq!(templates.iter().filter(|t| t.contains("inline")).count(), 1, "{section}: {output}");
        }
        assert_eq!(output.matches("scalar").count(), 6, "{output}");
        // bump: #[inline] and its manifest `inline` row; mix has neither
        assert_eq!(output.matches("inline").count(), 4, "{output}");
        assert!(output.contains("Counter_slow") && output.contains("status-out"), "{output}");
        assert_eq!(output.matches("fast_entry").count(), 2, "{output}");
        assert!(!output.contains("unsafe"), "{output}");
        // the attributes are consumed: none is left on the methods
        assert!(!output.contains("lith :: fast") && !output.contains("lith :: inlinable"), "{output}");
    }
    #[test]
    fn fast_methods_reject_values_and_error_channels() {
        for (item, reason) in [
            (syn::parse_quote!(impl C { #[lith::fast] pub fn f(&self, s: String) {} }), "#[lith::fast] parameters are"),
            (syn::parse_quote!(impl C { #[lith::fast] pub fn f(&self) -> Result<String, String> { Ok(String::new()) } }), "#[lith::fast] returns"),
            (syn::parse_quote!(impl C { #[lith::fast] pub fn f(&self, x: f32) {} }), "#[lith::fast] parameters are"),
            (syn::parse_quote!(impl C { #[lith::inlinable] pub fn f(&self) {} }), "#[lith::inlinable] marks a #[lith::fast] method"),
            (syn::parse_quote!(impl C { #[lith::fast] #[lith(constructor)] pub fn new() -> Self { C } }), "#[lith::fast] methods take"),
        ] {
            let error = methods_impl(item).unwrap_err().to_string();
            assert!(error.contains(reason), "{error}");
        }
    }
}
