pub mod get_price;
pub mod initialize;
pub mod update_chainlink_price_cache;
// Local-mode instructions are gated at their `#[program]` entrypoints (see lib.rs),
// which excludes them from the production binary's dispatch table and the IDL. The
// module itself is NOT `#[cfg]`-gated: Anchor's `idl-build` references every
// instruction's account/arg types even for cfg'd-out entrypoints, so gating the
// types breaks `anchor build`. The handlers are unreachable without an entrypoint.
pub mod local_mode;
