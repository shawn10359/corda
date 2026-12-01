use anchor_lang::prelude::*;

use crate::constants::{BPS_DENOMINATOR, PRICE_PRECISION};
use crate::errors::VaultError;
use crate::state::Vault;

// =============================================================================
// Settlement result structs
// =============================================================================

/// All amounts needed to execute a redemption settlement.
pub struct RedemptionSettlement {
    pub vtoken_price: u64,
    pub gross_stablecoin: u64,
    pub investor_payout: u64,
    pub exit_fee: u64,
}

/// All amounts needed to execute an investment settlement.
pub struct InvestmentSettlement {
    pub vtoken_price: u64,
    pub investor_vtokens: u64,
    pub fee_profit: u64,
}

/// Per-proposal amounts from a sealed batch redemption snapshot.
pub struct ProportionalPayout {
    pub investor_payout: u64,
    pub exit_fee_share: u64,
}

/// Per-proposal amounts from a sealed batch deposit snapshot.
pub struct ProportionalDeposit {
    pub investor_vtokens: u64,
    pub entry_fee_share: u64,
}

// =============================================================================
// Event payload builders
// =============================================================================

use crate::events::{InvestmentSettledPayload, RedemptionSettledPayload};

impl InvestmentSettlement {
    pub fn to_investment_settled(
        &self,
        vault: Pubkey,
        investor: Pubkey,
        proposal_id: u64,
        stablecoin_amount: u64,
        timestamp: i64,
    ) -> InvestmentSettledPayload {
        InvestmentSettledPayload {
            vault,
            investor,
            proposal_id,
            stablecoin_amount,
            vtokens_minted: self.investor_vtokens,
            vtoken_price: self.vtoken_price,
            fee_profit: self.fee_profit,
            timestamp,
        }
    }
}

impl RedemptionSettlement {
    pub fn to_redemption_settled(
        &self,
        vault: Pubkey,
        investor: Pubkey,
        proposal_id: u64,
        vtokens_burned: u64,
        timestamp: i64,
    ) -> RedemptionSettledPayload {
        RedemptionSettledPayload {
            vault,
            investor,
            proposal_id,
            vtokens_burned,
            stablecoin_paid: self.investor_payout,
            vtoken_price: self.vtoken_price,
            exit_fee: self.exit_fee,
            timestamp,
        }
    }
}

// =============================================================================
// Pricing
// =============================================================================

impl Vault {
    /// Convert stablecoin to vTokens: amount * PRICE_PRECISION / vtoken_price
    pub fn stablecoin_to_vtokens(stablecoin_amount: u64, vtoken_price: u64) -> Result<u64> {
        let vtokens = (stablecoin_amount as u128)
            .checked_mul(PRICE_PRECISION as u128)
            .ok_or(VaultError::MathOverflow)?
            .checked_div(vtoken_price as u128)
            .ok_or(VaultError::MathOverflow)?;
        u64::try_from(vtokens).map_err(|_| VaultError::MathOverflow.into())
    }

    /// Convert vTokens to stablecoin: amount * vtoken_price / PRICE_PRECISION
    pub fn vtokens_to_stablecoin(vtoken_amount: u64, vtoken_price: u64) -> Result<u64> {
        let stablecoin = (vtoken_amount as u128)
            .checked_mul(vtoken_price as u128)
            .ok_or(VaultError::MathOverflow)?
            .checked_div(PRICE_PRECISION as u128)
            .ok_or(VaultError::MathOverflow)?;
        u64::try_from(stablecoin).map_err(|_| VaultError::MathOverflow.into())
    }

    /// Implied vToken price from a settlement where the caller specified the
    /// vtoken allocation directly: `price = stablecoin_net × PRICE_PRECISION / vtokens`.
    /// Emitted in events and frozen on `DepositSnapshot` so off-chain observers
    /// can see what allocation was used.
    pub fn derive_vtoken_price(stablecoin_net: u64, vtokens: u64) -> Result<u64> {
        require!(vtokens > 0, VaultError::MathOverflow);
        let price = (stablecoin_net as u128)
            .checked_mul(PRICE_PRECISION as u128)
            .ok_or(VaultError::MathOverflow)?
            .checked_div(vtokens as u128)
            .ok_or(VaultError::MathOverflow)?;
        u64::try_from(price).map_err(|_| VaultError::MathOverflow.into())
    }

    /// Fail if `implied_price` falls outside the vault's configured tolerance
    /// band around `oracle_price`. Bound is `|implied - oracle| / oracle ≤
    /// price_tolerance_bps / BPS_DENOMINATOR`.
    pub fn check_price_tolerance(&self, implied_price: u64, oracle_price: u64) -> Result<()> {
        require!(oracle_price > 0, VaultError::InvalidNav);
        let diff = implied_price.abs_diff(oracle_price);
        // `diff * BPS_DENOMINATOR <= oracle_price * price_tolerance_bps` —
        // avoids a division by computing both sides at u128 precision.
        let lhs = (diff as u128)
            .checked_mul(BPS_DENOMINATOR as u128)
            .ok_or(VaultError::MathOverflow)?;
        let rhs = (oracle_price as u128)
            .checked_mul(self.price_tolerance_bps as u128)
            .ok_or(VaultError::MathOverflow)?;
        require!(lhs <= rhs, VaultError::PriceOutOfTolerance);
        Ok(())
    }

    // =========================================================================
    // Fee computation
    // =========================================================================

    /// Entry fee: returns (investor_net_stablecoin, entry_fee).
    /// entry_fee = deposit * entry_fee_bps / 10000
    /// investor_net = deposit - entry_fee
    pub fn compute_entry_fee(&self, deposit_amount: u64) -> Result<(u64, u64)> {
        let entry_fee_bps = self.entry_fee_bps as u64;
        let entry_fee = deposit_amount
            .checked_mul(entry_fee_bps)
            .ok_or(VaultError::MathOverflow)?
            / BPS_DENOMINATOR;
        let investor_net = deposit_amount
            .checked_sub(entry_fee)
            .ok_or(VaultError::MathOverflow)?;
        Ok((investor_net, entry_fee))
    }

    /// Exit fee: returns (net_stablecoin, exit_fee).
    pub fn compute_exit_fee(&self, gross_stablecoin: u64) -> Result<(u64, u64)> {
        let exit_fee_bps = self.exit_fee_bps as u64;
        let exit_fee = gross_stablecoin
            .checked_mul(exit_fee_bps)
            .ok_or(VaultError::MathOverflow)?
            / BPS_DENOMINATOR;
        let net_stablecoin = gross_stablecoin
            .checked_sub(exit_fee)
            .ok_or(VaultError::MathOverflow)?;
        Ok((net_stablecoin, exit_fee))
    }

    // =========================================================================
    // Settlement computation
    // =========================================================================

    /// Computes all amounts needed for a redemption settlement at the provided
    /// vToken price. Pure computation — no mutation. Match-based flows pass a
    /// sealed snapshot price to override the live oracle price.
    pub fn compute_redemption_settlement(
        &self,
        vtoken_amount: u64,
        vtoken_price: u64,
    ) -> Result<RedemptionSettlement> {
        let gross_stablecoin = Self::vtokens_to_stablecoin(vtoken_amount, vtoken_price)?;
        let (investor_payout, exit_fee) = self.compute_exit_fee(gross_stablecoin)?;

        Ok(RedemptionSettlement {
            vtoken_price,
            gross_stablecoin,
            investor_payout,
            exit_fee,
        })
    }

    /// Computes all amounts needed for an investment settlement at the provided
    /// vToken price. Pure computation — no mutation. Match-based flows pass a
    /// sealed snapshot price to override the live oracle price.
    pub fn compute_investment_settlement(
        &self,
        stablecoin_amount: u64,
        vtoken_price: u64,
    ) -> Result<InvestmentSettlement> {
        let (investor_net, entry_fee) = self.compute_entry_fee(stablecoin_amount)?;
        let investor_vtokens = Self::stablecoin_to_vtokens(investor_net, vtoken_price)?;

        Ok(InvestmentSettlement {
            vtoken_price,
            investor_vtokens,
            fee_profit: entry_fee,
        })
    }

    /// Computes one proposal's proportional share from batch totals.
    /// Used by settle_from_snapshot to distribute sealed snapshot amounts.
    pub fn compute_proportional_payout(
        &self,
        total_stablecoin_payout: u64,
        total_exit_fee: u64,
        total_vtokens: u64,
        proposal_vtokens: u64,
    ) -> Result<ProportionalPayout> {
        let share_num = proposal_vtokens as u128;
        let share_den = total_vtokens as u128;
        require!(share_den > 0, VaultError::MathOverflow);

        let investor_payout = (total_stablecoin_payout as u128)
            .checked_mul(share_num)
            .ok_or(VaultError::MathOverflow)?
            .checked_div(share_den)
            .ok_or(VaultError::MathOverflow)? as u64;

        let exit_fee_share = (total_exit_fee as u128)
            .checked_mul(share_num)
            .ok_or(VaultError::MathOverflow)?
            .checked_div(share_den)
            .ok_or(VaultError::MathOverflow)? as u64;

        Ok(ProportionalPayout {
            investor_payout,
            exit_fee_share,
        })
    }

    /// Computes one proposal's proportional share from batch deposit totals.
    /// Used by settle_from_deposit_snapshot to distribute sealed snapshot amounts.
    pub fn compute_proportional_deposit(
        &self,
        total_vtokens_to_mint: u64,
        total_entry_fee: u64,
        total_stablecoin: u64,
        proposal_stablecoin: u64,
    ) -> Result<ProportionalDeposit> {
        let share_num = proposal_stablecoin as u128;
        let share_den = total_stablecoin as u128;
        require!(share_den > 0, VaultError::MathOverflow);

        let investor_vtokens = (total_vtokens_to_mint as u128)
            .checked_mul(share_num)
            .ok_or(VaultError::MathOverflow)?
            .checked_div(share_den)
            .ok_or(VaultError::MathOverflow)? as u64;

        let entry_fee_share = (total_entry_fee as u128)
            .checked_mul(share_num)
            .ok_or(VaultError::MathOverflow)?
            .checked_div(share_den)
            .ok_or(VaultError::MathOverflow)? as u64;

        Ok(ProportionalDeposit {
            investor_vtokens,
            entry_fee_share,
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::vault_operations::prices::{update_test_stablecoin_price, update_test_vtoken_price};

    use super::*;

    fn make_vault() -> Vault {
        update_test_vtoken_price(PRICE_PRECISION); // $1.00
        update_test_stablecoin_price(PRICE_PRECISION);
        Vault {
            vault_id: 1,
            pending_deposit_stablecoin: 0,
            pending_offramped_stablecoin: 0,
            vtoken_to_redeem: 0,
            min_investment: 0,
            last_inbound_at: 0,
            last_inbound_volume_stablecoin: 0,
            last_outbound_at: 0,
            last_outbound_volume_stablecoin: 0,
            outstanding_inbound_volume_stablecoin: 0,
            outstanding_inbound_tx_count: 0,
            outstanding_outbound_volume_stablecoin: 0,
            outstanding_outbound_tx_count: 0,
            _reserved_u64: [0u64; 16],
            entry_fee_bps: 200,         // 2%
            exit_fee_bps: 200,          // 2%
            price_tolerance_bps: 5_000, // 50% — loose so unit tests don't trip
            _reserved_u16: [0u16; 7],
            bump: 0,
            deposits_paused: 0,
            redemptions_paused: 0,
            emergency_stop: 0,
            _reserved_flags: [0u8; 16],
            authority: Pubkey::default(),
            compliance_authority: Pubkey::default(),
            stablecoin_mint: Pubkey::default(),
            vtoken_mint: Pubkey::default(),
            stablecoin_vault: Pubkey::default(),
            vtoken_vault: Pubkey::default(),
            fee_recipient: Pubkey::default(),
            offramp_destination: Pubkey::default(),
            vtoken_oracle_wrapper_config: Pubkey::default(),
            vtoken_price_feed: Pubkey::default(),
            stablecoin_oracle_wrapper_config: Pubkey::default(),
            stablecoin_price_feed: Pubkey::default(),
            _reserved_pubkeys: [Pubkey::default(); 7],
            _reserved: [0u8; 272],
        }
    }

    // ---- conversions ----

    #[test]
    fn stablecoin_to_vtokens_at_one_dollar() {
        let vtokens = Vault::stablecoin_to_vtokens(100_000_000, 1_000_000).unwrap();
        assert_eq!(vtokens, 100_000_000);
    }

    #[test]
    fn stablecoin_to_vtokens_at_two_dollars() {
        let vtokens = Vault::stablecoin_to_vtokens(100_000_000, 2_000_000).unwrap();
        assert_eq!(vtokens, 50_000_000);
    }

    #[test]
    fn vtokens_to_stablecoin_at_one_dollar() {
        let stablecoin = Vault::vtokens_to_stablecoin(100_000_000, 1_000_000).unwrap();
        assert_eq!(stablecoin, 100_000_000);
    }

    #[test]
    fn vtokens_to_stablecoin_at_two_dollars() {
        let stablecoin = Vault::vtokens_to_stablecoin(100_000_000, 2_000_000).unwrap();
        assert_eq!(stablecoin, 200_000_000);
    }

    #[test]
    fn conversion_roundtrip() {
        let price = 1_500_000;
        let stablecoin = 100_000_000;
        let vtokens = Vault::stablecoin_to_vtokens(stablecoin, price).unwrap();
        let back = Vault::vtokens_to_stablecoin(vtokens, price).unwrap();
        assert!((back as i64 - stablecoin as i64).unsigned_abs() <= 1);
    }

    // ---- compute_entry_fee ----

    #[test]
    fn entry_fee_basic() {
        let vault = make_vault();
        let (investor_net, entry_fee) = vault.compute_entry_fee(100_000_000).unwrap();
        assert_eq!(entry_fee, 2_000_000);
        assert_eq!(investor_net, 98_000_000);
    }

    #[test]
    fn entry_fee_zero_bps() {
        let mut vault = make_vault();
        vault.entry_fee_bps = 0;
        let (investor_net, entry_fee) = vault.compute_entry_fee(100_000_000).unwrap();
        assert_eq!(investor_net, 100_000_000);
        assert_eq!(entry_fee, 0);
    }

    // ---- compute_exit_fee ----

    #[test]
    fn exit_fee_basic() {
        let vault = make_vault();
        let (net, fee) = vault.compute_exit_fee(100_000_000).unwrap();
        assert_eq!(fee, 2_000_000);
        assert_eq!(net, 98_000_000);
    }

    #[test]
    fn exit_fee_zero_bps() {
        let mut vault = make_vault();
        vault.exit_fee_bps = 0;
        let (net, fee) = vault.compute_exit_fee(100_000_000).unwrap();
        assert_eq!(fee, 0);
        assert_eq!(net, 100_000_000);
    }

    #[test]
    fn exit_fee_max_bps() {
        let mut vault = make_vault();
        vault.exit_fee_bps = 1000;
        let (net, fee) = vault.compute_exit_fee(100_000_000).unwrap();
        assert_eq!(fee, 10_000_000);
        assert_eq!(net, 90_000_000);
    }

    // ---- compute_redemption_settlement ----

    #[test]
    fn redemption_settlement_basic() {
        let vault = make_vault();
        let s = vault
            .compute_redemption_settlement(100_000_000, 1_500_000)
            .unwrap();

        assert_eq!(s.vtoken_price, 1_500_000);
        assert_eq!(s.gross_stablecoin, 150_000_000);
        assert_eq!(s.exit_fee, 3_000_000);
        assert_eq!(s.investor_payout, 147_000_000);
    }

    #[test]
    fn redemption_settlement_at_one_dollar() {
        let vault = make_vault();
        let s = vault
            .compute_redemption_settlement(100_000_000, 1_000_000)
            .unwrap();

        assert_eq!(s.vtoken_price, 1_000_000);
        assert_eq!(s.gross_stablecoin, 100_000_000);
        assert_eq!(s.exit_fee, 2_000_000);
        assert_eq!(s.investor_payout, 98_000_000);
    }

    #[test]
    fn redemption_settlement_zero_exit_fee() {
        let mut vault = make_vault();
        vault.exit_fee_bps = 0;
        let s = vault
            .compute_redemption_settlement(100_000_000, 1_000_000)
            .unwrap();

        assert_eq!(s.exit_fee, 0);
        assert_eq!(s.investor_payout, s.gross_stablecoin);
    }

    // ---- compute_investment_settlement ----

    #[test]
    fn investment_settlement_basic() {
        let vault = make_vault();
        let s = vault
            .compute_investment_settlement(100_000_000, 1_000_000)
            .unwrap();

        assert!(s.investor_vtokens > 0);
        assert_eq!(s.fee_profit, 2_000_000); // 2% of $100
    }

    #[test]
    fn investment_settlement_uses_admin_price() {
        let vault = make_vault();
        let s = vault
            .compute_investment_settlement(100_000_000, 2_000_000)
            .unwrap();

        assert_eq!(s.vtoken_price, 2_000_000);
        assert_eq!(s.investor_vtokens, 49_000_000);
    }

    // ---- compute_proportional_payout ----

    #[test]
    fn proportional_payout_half_share() {
        let vault = make_vault();
        let pp = vault
            .compute_proportional_payout(100_000_000, 10_000_000, 1_000_000_000, 500_000_000)
            .unwrap();

        assert_eq!(pp.investor_payout, 50_000_000);
        assert_eq!(pp.exit_fee_share, 5_000_000);
    }

    #[test]
    fn proportional_payout_full_share() {
        let vault = make_vault();
        let pp = vault
            .compute_proportional_payout(100_000_000, 10_000_000, 1_000_000_000, 1_000_000_000)
            .unwrap();

        assert_eq!(pp.investor_payout, 100_000_000);
        assert_eq!(pp.exit_fee_share, 10_000_000);
    }

    // ---- netting ----

    #[test]
    fn netting_full_entry_fee_realized() {
        let vault = make_vault();
        let s = vault
            .compute_investment_settlement(50_000_000, 1_500_000)
            .unwrap();

        assert_eq!(s.fee_profit, 1_000_000);
        assert_eq!(s.investor_vtokens, 32_666_666);
        assert_eq!(s.vtoken_price, 1_500_000);
    }

    #[test]
    fn netting_zero_entry_fee() {
        let mut vault = make_vault();
        vault.entry_fee_bps = 0;
        let s = vault
            .compute_investment_settlement(50_000_000, 1_500_000)
            .unwrap();

        assert_eq!(s.fee_profit, 0);
        assert_eq!(s.investor_vtokens, 33_333_333);
    }
}
