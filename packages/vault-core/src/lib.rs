use anchor_lang::prelude::*;

declare_id!("EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa");

pub mod attestation;
pub mod constants;
pub mod errors;
pub mod events;
pub mod state;
mod vault_operations;

pub use vault_operations::{InvestmentSettlement, RedemptionSettlement};
