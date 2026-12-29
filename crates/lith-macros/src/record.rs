//! RecordOut is an aligned sequence of C scalars. Optional tags precede
//! alignment padding. Managed carriers are rooted until publication.
use crate::{js, native::{argument, assembly, camel, path}};
use proc_macro2::TokenStream;
use quote::quote;
use syn::ItemStruct;

pub fn expand(item: ItemStruct, class: bool, source: Option<String>) -> syn::Result<TokenStream> {
    let name = &item.ident;
    if !item.generics.params.is_empty() || item.fields.is_empty() {
        return Err(syn::Error::new_spanned(name, "expected a nonempty monomorphic record"));
    }
    let mut fields = Vec::new();
    let mut writes = Vec::new();
    let mut end = 0usize;
    let mut align = 1;
    let mut names = std::collections::HashSet::new();
    for field in &item.fields {
        let id = field.ident.as_ref().ok_or_else(|| syn::Error::new_spanned(field, "expected a named field"))?;
        let key = camel(id.to_string().trim_start_matches("r#"));
        if !names.insert(key.clone()) {
            return Err(syn::Error::new_spanned(field, "duplicate record key"));
        }
        let optional = path(&field.ty).is_some_and(|p| p.ident == "Option");
        let ty = if optional { argument(&field.ty, 0)? } else { &field.ty };
        let kind = path(ty).map(|p| p.ident.to_string()).unwrap_or_default();
        let (kind, width, encode) = match kind.as_str() {
            "bool" => ("bool", 1, quote!([u8::from(value)])),
            "u32" => ("u32", 4, quote!(value.to_ne_bytes())),
            "i64" => ("i64", 8, quote!(out.integer(value)?)),
            "f64" => ("f64", 8, quote!(value.to_ne_bytes())),
            "String" => ("LithString", 8, quote!(out.string(value)?)),
            "OwnedBytes" => ("OwnedBytes", 8, quote!(out.bytes(value)?)),
            _ => return Err(syn::Error::new_spanned(ty, "unsupported record field")),
        };
        let tag = end;
        let offset = (end + usize::from(optional)).next_multiple_of(width);
        end = offset + width;
        align = align.max(width);
        let ownership = if matches!(kind, "OwnedBytes" | "LithString") { "consume_linear" } else { "borrow" };
        fields.push(format!(r#"{{"name":{},"kind":"{kind}","size":{width},"align":{width},"offset":{offset},"optional":{optional},"ownership":"{ownership}"}}"#, js(&key)));
        let store = quote! {
            let value: #ty = value;
            let data = #encode;
            out.store(#offset, data);
        };
        writes.push(if optional {
            quote! { if let Some(value) = self.#id { #store out.store(#tag, [1]); } }
        } else {
            quote! { { let value = self.#id; #store } }
        });
    }
    let size = end.next_multiple_of(align);
    let pkg = crate::native::export_package();
    let projection = if class { "class" } else { "object" };
    let target = source.map(|m| format!(r#","source":{}"#, js(&m))).unwrap_or_default();
    let row = format!(r#"{{"k":"record","rt":1,"m":{},"name":{},"projection":"{projection}"{target},"size":{size},"align":{align},"fields":[{}]}}
"#, js(&crate::native::module_specifier(&pkg)), js(&name.to_string()), fields.join(","));
    let (elf, macho, coff) = assembly(&row);
    Ok(quote! {
        #item
        impl ::lith::__native::Record for #name {
            const SIZE: usize = #size;
            fn write(self, out: &mut ::lith::__native::RecordOut<'_, '_>) -> ::lith::Result<()> {
                #(#writes)*
                Ok(())
            }
        }
        ::lith::__native::manifest!(#elf, #macho, #coff);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aligned_optional_carriers_and_duplicate_keys() {
        let row = expand(syn::parse_quote! {
            struct Stats { ok: bool, file_name: Option<String>, len: u32 }
        }, true, None).unwrap().to_string();
        assert!(row.contains("fileName") && row.contains("LithString") && row.contains("consume_linear"));
        assert!(row.contains("store (1usize , [1])") && row.contains("store (8usize , data)"));
        assert!(row.contains("SIZE : usize = 24usize"));
        // A name that is a keyword in Rust has its own name in TS.
        let row = expand(syn::parse_quote!(struct Kind { r#type: f64 }), true, None).unwrap().to_string();
        assert!(!row.contains("\"r#type") && row.contains("\"type\\"), "{row}");
        for (item, reason) in [
            (syn::parse_quote!(struct Empty {}), "expected a nonempty monomorphic record"),
            (syn::parse_quote!(struct Duplicate { file_name: bool, fileName: bool }), "duplicate record key"),
            (syn::parse_quote!(struct Borrowed { name: &'static str }), "unsupported record field"),
            (syn::parse_quote!(struct Nested { item: Option<Option<u32>> }), "unsupported record field"),
        ] {
            let error = expand(item, false, None).unwrap_err().to_string();
            assert_eq!(error, reason);
        }
    }
}
