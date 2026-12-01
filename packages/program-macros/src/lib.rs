//! Compile-time helpers for Anchor programs.

use proc_macro::TokenStream;
use proc_macro2::{TokenStream as TokenStream2, TokenTree};
use quote::quote;
use syn::{parse2, Item, ItemMod, LitInt, Visibility};

/// Require every `pub fn` in the annotated `pub mod` to declare an explicit
/// 1-byte instruction discriminator via `#[instruction(discriminator = N)]`,
/// and emit `pub const MAX_INSTRUCTION_DISCRIMINATOR: u8` alongside the
/// unchanged module.
///
/// Apply as the outermost attribute on the program module so the original
/// `#[instruction(...)]` tokens are visible before Anchor's own `#[program]`
/// macro runs.
///
/// Fails compilation if a `pub fn` is missing the attribute, the
/// `discriminator =` field is absent, the discriminator is not a `u8`
/// integer literal (e.g. byte string, slice literal, value > 255), or the
/// module declares no instructions at all.
#[proc_macro_attribute]
pub fn require_compact_discriminators(_attr: TokenStream, item: TokenStream) -> TokenStream {
    require_compact_discriminators_impl(item.into()).into()
}

fn require_compact_discriminators_impl(item: TokenStream2) -> TokenStream2 {
    let module: ItemMod = match parse2(item) {
        Ok(m) => m,
        Err(e) => return e.to_compile_error(),
    };

    let discs = match collect_discriminators(&module) {
        Ok(d) => d,
        Err(e) => return e.to_compile_error(),
    };
    let Some(max) = discs.into_iter().max() else {
        return syn::Error::new_spanned(
            &module.ident,
            format!(
                "`{}` has no instructions; require_compact_discriminators only makes sense on a non-empty program module",
                module.ident
            ),
        )
        .to_compile_error();
    };

    quote! {
        #module
        pub const MAX_INSTRUCTION_DISCRIMINATOR: u8 = #max;
    }
}

fn collect_discriminators(module: &ItemMod) -> syn::Result<Vec<u8>> {
    let items = module
        .content
        .as_ref()
        .map(|(_, items)| items.iter())
        .into_iter()
        .flatten();
    let mut discs = Vec::new();

    for item in items {
        let func = match item {
            Item::Fn(f) if matches!(f.vis, Visibility::Public(_)) => f,
            _ => continue,
        };

        let attr = func
            .attrs
            .iter()
            .find(|a| a.path().is_ident("instruction"))
            .ok_or_else(|| {
                syn::Error::new_spanned(
                    &func.sig.ident,
                    format!(
                        "`{}` is missing #[instruction(discriminator = ...)] — all ix must have an explicit 1-byte discriminator",
                        func.sig.ident
                    ),
                )
            })?;

        let disc = extract_discriminator(attr)?.ok_or_else(|| {
            syn::Error::new_spanned(
                attr,
                format!(
                    "`{}` has #[instruction(...)] but no `discriminator = N` — required for the 1-byte discriminator convention",
                    func.sig.ident
                ),
            )
        })?;
        discs.push(disc);
    }

    Ok(discs)
}

/// Walk the raw token stream of an `#[instruction(...)]` attribute looking
/// for `discriminator = N` where N is a u8 integer literal. Tolerant of
/// Anchor's mixed argument syntax: parameter declarations like `name: Type`
/// can sit alongside override fields in the same attribute.
fn extract_discriminator(attr: &syn::Attribute) -> syn::Result<Option<u8>> {
    let syn::Meta::List(list) = &attr.meta else {
        return Ok(None);
    };

    let mut iter = list.tokens.clone().into_iter().peekable();
    while let Some(tt) = iter.next() {
        let TokenTree::Ident(ident) = &tt else {
            continue;
        };
        if ident != "discriminator" {
            continue;
        }

        // Disambiguate `discriminator = N` (override field) from
        // `discriminator: T` (a parameter declaration that happens to use the
        // name `discriminator`). Only `=` is the field we care about; `:` is
        // a parameter and we let the outer loop sweep past it.
        let Some(TokenTree::Punct(p)) = iter.peek() else {
            continue;
        };
        if p.as_char() != '=' {
            continue;
        }
        iter.next(); // consume `=`

        let value = iter.next().ok_or_else(|| {
            syn::Error::new(
                ident.span(),
                "expected u8 integer literal after `discriminator =`",
            )
        })?;
        let TokenTree::Literal(lit) = &value else {
            return Err(syn::Error::new_spanned(
                value,
                "discriminator must be a u8 integer literal",
            ));
        };

        let lit_str = lit.to_string();
        let parsed: LitInt = syn::parse_str(&lit_str).map_err(|_| {
            syn::Error::new(
                lit.span(),
                format!("discriminator must be a u8 integer literal, got `{lit_str}`"),
            )
        })?;
        let n = parsed.base10_parse::<u8>().map_err(|e| {
            syn::Error::new(
                lit.span(),
                format!("discriminator out of range for u8: {e}"),
            )
        })?;
        return Ok(Some(n));
    }

    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn expand(input: TokenStream2) -> String {
        require_compact_discriminators_impl(input).to_string()
    }

    fn assert_contains(haystack: &str, needle: &str) {
        assert!(
            haystack.contains(needle),
            "expected `{needle}` in:\n{haystack}",
        );
    }

    #[test]
    fn emits_original_module_then_max_const() {
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction(discriminator = 0)]
                pub fn first() -> Result<()> { Ok(()) }

                #[instruction(discriminator = 30)]
                pub fn last() -> Result<()> { Ok(()) }

                #[instruction(discriminator = 12)]
                pub fn middle() -> Result<()> { Ok(()) }
            }
        };
        let expected = quote! {
            #[program]
            pub mod program {
                #[instruction(discriminator = 0)]
                pub fn first() -> Result<()> { Ok(()) }

                #[instruction(discriminator = 30)]
                pub fn last() -> Result<()> { Ok(()) }

                #[instruction(discriminator = 12)]
                pub fn middle() -> Result<()> { Ok(()) }
            }
            pub const MAX_INSTRUCTION_DISCRIMINATOR: u8 = 30u8;
        };
        assert_eq!(expand(input), expected.to_string());
    }

    #[test]
    fn ignores_private_functions() {
        // Private fns don't count even when annotated with a higher discriminator.
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction(discriminator = 5)]
                pub fn pub_ix() -> Result<()> { Ok(()) }

                fn private_helper() {}

                #[instruction(discriminator = 99)]
                fn private_with_disc() {}
            }
        };
        assert_contains(&expand(input), "MAX_INSTRUCTION_DISCRIMINATOR : u8 = 5u8");
    }

    #[test]
    fn ignores_non_function_items() {
        let input = quote! {
            #[program]
            pub mod program {
                use std::collections::HashMap;
                pub struct SomeStruct;
                pub const FOO: u8 = 42;
                pub type Alias = u64;

                #[instruction(discriminator = 7)]
                pub fn the_only_ix() -> Result<()> { Ok(()) }
            }
        };
        assert_contains(&expand(input), "MAX_INSTRUCTION_DISCRIMINATOR : u8 = 7u8");
    }

    #[test]
    fn errors_on_empty_module() {
        let input = quote! { #[program] pub mod empty_program {} };
        let output = expand(input);
        assert_contains(&output, "compile_error");
        assert_contains(&output, "no instructions");
    }

    #[test]
    fn errors_on_module_with_no_pub_fn_instructions() {
        let input = quote! {
            #[program]
            pub mod program {
                pub struct Foo;
                pub const BAR: u8 = 1;
                fn private_helper() {}
            }
        };
        let output = expand(input);
        assert_contains(&output, "compile_error");
        assert_contains(&output, "no instructions");
    }

    #[test]
    fn parses_mixed_instruction_args() {
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction(amount: u64, discriminator = 12, foo: Pubkey)]
                pub fn with_extras() -> Result<()> { Ok(()) }
            }
        };
        assert_contains(&expand(input), "MAX_INSTRUCTION_DISCRIMINATOR : u8 = 12u8");
    }

    #[test]
    fn errors_on_pub_fn_without_instruction_attr() {
        let input = quote! {
            #[program]
            pub mod program {
                pub fn no_attr() -> Result<()> { Ok(()) }
            }
        };
        let output = expand(input);
        assert_contains(&output, "compile_error");
        assert_contains(&output, "no_attr");
        assert_contains(&output, "missing #[instruction");
    }

    #[test]
    fn errors_on_malformed_discriminator_attribute() {
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction(discriminator: 12)]
                pub fn malformed_disc() -> Result<()> { Ok(()) }
            }
        };
        let output = expand(input);
        assert_contains(&output, "compile_error");
        assert_contains(&output, "malformed_disc");
        assert_contains(&output, "no `discriminator");
    }

    #[test]
    fn errors_on_instruction_without_discriminator() {
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction(some_param: u64)]
                pub fn no_disc() -> Result<()> { Ok(()) }
            }
        };
        let output = expand(input);
        assert_contains(&output, "compile_error");
        assert_contains(&output, "no_disc");
        assert_contains(&output, "no `discriminator");
    }

    #[test]
    fn errors_on_path_only_instruction_attribute() {
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction]
                pub fn no_disc() -> Result<()> { Ok(()) }
            }
        };
        let output = expand(input);
        assert_contains(&output, "compile_error");
        assert_contains(&output, "no_disc");
        assert_contains(&output, "no `discriminator");
    }

    #[test]
    fn errors_on_discriminator_too_large_for_u8() {
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction(discriminator = 256)]
                pub fn too_big() -> Result<()> { Ok(()) }
            }
        };
        let output = expand(input);
        assert_contains(&output, "compile_error");
        assert!(
            output.to_lowercase().contains("too large") || output.contains("u8"),
            "output = {output}",
        );
    }

    #[test]
    fn errors_on_discriminator_byte_string() {
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction(discriminator = b"hi")]
                pub fn byte_str() -> Result<()> { Ok(()) }
            }
        };
        assert_contains(&expand(input), "compile_error");
    }

    #[test]
    fn errors_on_discriminator_slice_literal() {
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction(discriminator = [1, 2, 3])]
                pub fn slice_disc() -> Result<()> { Ok(()) }
            }
        };
        assert_contains(&expand(input), "compile_error");
    }

    #[test]
    fn errors_on_discriminator_path_constant() {
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction(discriminator = SOME_CONST)]
                pub fn const_disc() -> Result<()> { Ok(()) }
            }
        };
        assert_contains(&expand(input), "compile_error");
    }

    #[test]
    fn errors_on_negative_discriminator() {
        let input = quote! {
            #[program]
            pub mod program {
                #[instruction(discriminator = -1)]
                pub fn neg_disc() -> Result<()> { Ok(()) }
            }
        };
        assert_contains(&expand(input), "compile_error");
    }
}
