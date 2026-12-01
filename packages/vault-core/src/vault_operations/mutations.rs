use anchor_lang::prelude::*;

use crate::errors::VaultError;
use crate::state::Vault;

impl Vault {
    // ================================================================
    // Outstanding async-flow counters
    // ================================================================

    pub fn record_last_inbound(&mut self, now: i64, stablecoin_amount: u64) {
        self.last_inbound_at = now;
        self.last_inbound_volume_stablecoin = stablecoin_amount;
    }

    pub fn record_last_outbound(&mut self, now: i64, stablecoin_amount: u64) {
        self.last_outbound_at = now;
        self.last_outbound_volume_stablecoin = stablecoin_amount;
    }

    pub fn open_outstanding_inbound(&mut self, stablecoin_amount: u64) -> Result<()> {
        self.outstanding_inbound_volume_stablecoin = self
            .outstanding_inbound_volume_stablecoin
            .checked_add(stablecoin_amount)
            .ok_or(VaultError::MathOverflow)?;
        self.outstanding_inbound_tx_count = self
            .outstanding_inbound_tx_count
            .checked_add(1)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    pub fn close_outstanding_inbound(&mut self, stablecoin_amount: u64) -> Result<()> {
        self.outstanding_inbound_volume_stablecoin = self
            .outstanding_inbound_volume_stablecoin
            .checked_sub(stablecoin_amount)
            .ok_or(VaultError::MathOverflow)?;
        self.outstanding_inbound_tx_count = self
            .outstanding_inbound_tx_count
            .checked_sub(1)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    /// Reduce outstanding inbound volume without decrementing the transaction count.
    /// Used for partial netting where the proposal remains open.
    pub fn reduce_outstanding_inbound_volume(&mut self, stablecoin_amount: u64) -> Result<()> {
        self.outstanding_inbound_volume_stablecoin = self
            .outstanding_inbound_volume_stablecoin
            .checked_sub(stablecoin_amount)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    pub fn open_outstanding_outbound(&mut self, stablecoin_amount: u64) -> Result<()> {
        self.outstanding_outbound_volume_stablecoin = self
            .outstanding_outbound_volume_stablecoin
            .checked_add(stablecoin_amount)
            .ok_or(VaultError::MathOverflow)?;
        self.outstanding_outbound_tx_count = self
            .outstanding_outbound_tx_count
            .checked_add(1)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    pub fn close_outstanding_outbound(&mut self, stablecoin_amount: u64) -> Result<()> {
        self.outstanding_outbound_volume_stablecoin = self
            .outstanding_outbound_volume_stablecoin
            .checked_sub(stablecoin_amount)
            .ok_or(VaultError::MathOverflow)?;
        self.outstanding_outbound_tx_count = self
            .outstanding_outbound_tx_count
            .checked_sub(1)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    // ================================================================
    // Checked state mutations
    // ================================================================

    pub fn add_pending_deposit(&mut self, amount: u64) -> Result<()> {
        self.pending_deposit_stablecoin = self
            .pending_deposit_stablecoin
            .checked_add(amount)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    pub fn sub_pending_deposit(&mut self, amount: u64) -> Result<()> {
        self.pending_deposit_stablecoin = self
            .pending_deposit_stablecoin
            .checked_sub(amount)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    pub fn add_pending_offramped(&mut self, amount: u64) -> Result<()> {
        self.pending_offramped_stablecoin = self
            .pending_offramped_stablecoin
            .checked_add(amount)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    pub fn sub_pending_offramped(&mut self, amount: u64) -> Result<()> {
        self.pending_offramped_stablecoin = self
            .pending_offramped_stablecoin
            .checked_sub(amount)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    pub fn add_vtoken_to_redeem(&mut self, amount: u64) -> Result<()> {
        self.vtoken_to_redeem = self
            .vtoken_to_redeem
            .checked_add(amount)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    pub fn sub_vtoken_to_redeem(&mut self, amount: u64) -> Result<()> {
        self.vtoken_to_redeem = self
            .vtoken_to_redeem
            .checked_sub(amount)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::{
        constants::PRICE_PRECISION,
        vault_operations::prices::{update_test_stablecoin_price, update_test_vtoken_price},
    };

    use super::*;

    fn make_vault() -> Vault {
        update_test_vtoken_price(PRICE_PRECISION);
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
            entry_fee_bps: 200,
            exit_fee_bps: 200,
            price_tolerance_bps: 5_000,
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

    // ---- checked mutations ----

    #[test]
    fn add_sub_pending_deposit() {
        let mut vault = make_vault();
        vault.add_pending_deposit(100).unwrap();
        assert_eq!(vault.pending_deposit_stablecoin, 100);
        vault.sub_pending_deposit(60).unwrap();
        assert_eq!(vault.pending_deposit_stablecoin, 40);
    }

    #[test]
    fn sub_pending_deposit_underflow_errors() {
        let mut vault = make_vault();
        assert!(vault.sub_pending_deposit(1).is_err());
    }

    #[test]
    fn add_sub_vtoken_to_redeem() {
        let mut vault = make_vault();
        vault.add_vtoken_to_redeem(1000).unwrap();
        assert_eq!(vault.vtoken_to_redeem, 1000);
        vault.sub_vtoken_to_redeem(1000).unwrap();
        assert_eq!(vault.vtoken_to_redeem, 0);
    }

    #[test]
    fn add_sub_pending_offramped() {
        let mut vault = make_vault();
        vault.add_pending_offramped(250).unwrap();
        assert_eq!(vault.pending_offramped_stablecoin, 250);
        vault.sub_pending_offramped(250).unwrap();
        assert_eq!(vault.pending_offramped_stablecoin, 0);
    }

    #[test]
    fn record_last_inbound_updates_markers() {
        let mut vault = make_vault();
        vault.record_last_inbound(100, 50_000_000);
        assert_eq!(vault.last_inbound_at, 100);
        assert_eq!(vault.last_inbound_volume_stablecoin, 50_000_000);
    }

    #[test]
    fn record_last_outbound_updates_markers() {
        let mut vault = make_vault();
        vault.record_last_outbound(200, 25_000_000);
        assert_eq!(vault.last_outbound_at, 200);
        assert_eq!(vault.last_outbound_volume_stablecoin, 25_000_000);
    }

    #[test]
    fn outstanding_inbound_open_close() {
        let mut vault = make_vault();
        vault.open_outstanding_inbound(100_000_000).unwrap();
        vault.open_outstanding_inbound(200_000_000).unwrap();
        assert_eq!(vault.outstanding_inbound_volume_stablecoin, 300_000_000);
        assert_eq!(vault.outstanding_inbound_tx_count, 2);

        vault.close_outstanding_inbound(100_000_000).unwrap();
        assert_eq!(vault.outstanding_inbound_volume_stablecoin, 200_000_000);
        assert_eq!(vault.outstanding_inbound_tx_count, 1);
    }

    // ---- netting: reduce_outstanding_inbound_volume ----

    #[test]
    fn reduce_outstanding_volume_only() {
        let mut vault = make_vault();
        vault.open_outstanding_inbound(100_000_000).unwrap();
        assert_eq!(vault.outstanding_inbound_volume_stablecoin, 100_000_000);
        assert_eq!(vault.outstanding_inbound_tx_count, 1);

        // Partial net: volume decreases, tx count stays
        vault.reduce_outstanding_inbound_volume(40_000_000).unwrap();
        assert_eq!(vault.outstanding_inbound_volume_stablecoin, 60_000_000);
        assert_eq!(vault.outstanding_inbound_tx_count, 1); // unchanged
    }

    #[test]
    fn reduce_outstanding_volume_then_close() {
        let mut vault = make_vault();
        vault.open_outstanding_inbound(100_000_000).unwrap();

        // Partial net
        vault.reduce_outstanding_inbound_volume(60_000_000).unwrap();
        assert_eq!(vault.outstanding_inbound_volume_stablecoin, 40_000_000);
        assert_eq!(vault.outstanding_inbound_tx_count, 1);

        // Settle remaining via close (decrements both)
        vault.close_outstanding_inbound(40_000_000).unwrap();
        assert_eq!(vault.outstanding_inbound_volume_stablecoin, 0);
        assert_eq!(vault.outstanding_inbound_tx_count, 0);
    }

    #[test]
    fn reduce_outstanding_volume_underflow_errors() {
        let mut vault = make_vault();
        vault.open_outstanding_inbound(50_000_000).unwrap();
        assert!(vault.reduce_outstanding_inbound_volume(60_000_000).is_err());
    }

    #[test]
    fn netting_lifecycle_pending_deposit_tracking() {
        let mut vault = make_vault();
        // Simulate deposit creation
        vault.add_pending_deposit(100_000_000).unwrap();
        vault.open_outstanding_inbound(100_000_000).unwrap();

        // Partial net of 40
        vault.sub_pending_deposit(40_000_000).unwrap();
        vault.reduce_outstanding_inbound_volume(40_000_000).unwrap();
        assert_eq!(vault.pending_deposit_stablecoin, 60_000_000);
        assert_eq!(vault.outstanding_inbound_volume_stablecoin, 60_000_000);
        assert_eq!(vault.outstanding_inbound_tx_count, 1);

        // offramp remaining 60
        vault.sub_pending_deposit(60_000_000).unwrap();
        vault.add_pending_offramped(60_000_000).unwrap();

        // Settle remaining 60
        vault.sub_pending_offramped(60_000_000).unwrap();
        vault.close_outstanding_inbound(60_000_000).unwrap();
        assert_eq!(vault.pending_deposit_stablecoin, 0);
        assert_eq!(vault.pending_offramped_stablecoin, 0);
        assert_eq!(vault.outstanding_inbound_volume_stablecoin, 0);
        assert_eq!(vault.outstanding_inbound_tx_count, 0);
    }
}
