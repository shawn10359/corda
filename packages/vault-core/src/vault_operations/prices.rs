use anchor_lang::prelude::{AccountInfo, CpiContext, Pubkey};
use oracle_wrapper::cpi::accounts::GetPrice;

use crate::{constants::PRICE_PRECISION, errors::VaultError, state::Vault};

#[cfg(test)]
static mut TEST_VTOKEN_PRICE: u64 = PRICE_PRECISION;

#[cfg(test)]
static mut TEST_STABLECOIN_PRICE: u64 = PRICE_PRECISION;

#[cfg(test)]
pub fn update_test_vtoken_price(price: u64) {
    unsafe {
        TEST_VTOKEN_PRICE = price;
    }
}

#[cfg(test)]
pub fn update_test_stablecoin_price(price: u64) {
    unsafe {
        TEST_STABLECOIN_PRICE = price;
    }
}

impl Vault {
    pub fn get_vtoken_price<'c: 'info, 'info>(
        &self,
        remaining_accounts: &'c [AccountInfo<'info>],
    ) -> Result<u64, VaultError> {
        if self.vtoken_oracle_wrapper_config == Pubkey::default() {
            #[cfg(test)]
            if cfg!(test) {
                unsafe {
                    return Ok(TEST_VTOKEN_PRICE);
                }
            }
            return Err(VaultError::PriceOracleNotConfigured);
        }
        self.query_oracle_wrapper(
            &self.vtoken_oracle_wrapper_config,
            &self.vtoken_price_feed,
            remaining_accounts,
        )
    }

    pub fn get_stablecoin_price<'c: 'info, 'info>(
        &self,
        remaining_accounts: &'c [AccountInfo<'info>],
    ) -> Result<u64, VaultError> {
        if self.stablecoin_oracle_wrapper_config == Pubkey::default() {
            #[cfg(test)]
            if cfg!(test) {
                unsafe {
                    return Ok(TEST_STABLECOIN_PRICE);
                }
            }
            return Err(VaultError::PriceOracleNotConfigured);
        }

        self.query_oracle_wrapper(
            &self.stablecoin_oracle_wrapper_config,
            &self.stablecoin_price_feed,
            remaining_accounts,
        )
    }

    pub fn get_vtoken_price_in_stablecoin<'c: 'info, 'info>(
        &self,
        remaining_accounts: &'c [AccountInfo<'info>],
    ) -> Result<u64, VaultError> {
        self.get_vtoken_price(remaining_accounts)?
            .checked_mul(PRICE_PRECISION)
            .ok_or(VaultError::MathOverflow)?
            .checked_div(self.get_stablecoin_price(remaining_accounts)?)
            .ok_or(VaultError::MathOverflow)
    }

    fn query_oracle_wrapper<'c: 'info, 'info>(
        &self,
        oracle_wrapper_config_key: &Pubkey,
        feed_key: &Pubkey,
        remaining_accounts: &'c [AccountInfo<'info>],
    ) -> Result<u64, VaultError> {
        let oracle_wrapper = find_account(remaining_accounts, &oracle_wrapper::ID)?;
        let oracle_wrapper_config = find_account(remaining_accounts, oracle_wrapper_config_key)?;
        let feed_pda = find_account(remaining_accounts, feed_key)?;

        let cpi_context = CpiContext::new(
            *oracle_wrapper.key,
            GetPrice {
                wrapper_config: oracle_wrapper_config.clone(),
                price_feed: feed_pda.clone(),
            },
        );

        let price = oracle_wrapper::cpi::fetch_price(cpi_context)
            .map_err(|_| VaultError::PriceOracleFailure)?
            .get();

        Ok(price)
    }
}

fn find_account<'info>(
    remaining_accounts: &'info [AccountInfo<'info>],
    target: &Pubkey,
) -> Result<&'info AccountInfo<'info>, VaultError> {
    for account in remaining_accounts {
        if account.key == target {
            return Ok(account);
        }
    }
    Err(VaultError::PriceOracleAccountMissing)
}

#[cfg(test)]
mod tests {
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

    #[test]
    pub fn test_find_account() {
        let key = Pubkey::new_unique();
        let key2 = Pubkey::new_unique();
        let key3 = Pubkey::new_unique();
        let owner = Pubkey::new_unique();
        let mut data = *b"123@";
        let mut data2 = *b"123@";
        let mut lamports: u64 = 123;
        let mut lamports2: u64 = 123;
        let remaining_accounts = vec![
            AccountInfo::new(&key2, false, false, &mut lamports, &mut data, &owner, false),
            AccountInfo::new(
                &key,
                false,
                false,
                &mut lamports2,
                &mut data2,
                &owner,
                false,
            ),
        ];

        let result = find_account(&remaining_accounts, &key);

        assert!(result.is_ok());
        assert_eq!(result.unwrap().key, &key);

        let error = find_account(&remaining_accounts, &key3);
        assert!(error.is_err());
    }

    #[test]
    pub fn check_vtoken_price_calc() {
        let vault = make_vault();
        let remaining_accounts = Vec::<AccountInfo>::new();

        assert_eq!(
            vault
                .get_vtoken_price(&remaining_accounts)
                .expect("Calculation failed"),
            1_000_000
        );
        assert_eq!(
            vault
                .get_vtoken_price_in_stablecoin(&remaining_accounts)
                .expect("Calculation failed"),
            1_000_000
        );

        update_test_stablecoin_price(2_000_000);
        assert_eq!(
            vault
                .get_vtoken_price(&remaining_accounts)
                .expect("Calculation failed"),
            1_000_000
        );
        assert_eq!(
            vault
                .get_vtoken_price_in_stablecoin(&remaining_accounts)
                .expect("Calculation failed"),
            500_000
        );

        update_test_stablecoin_price(PRICE_PRECISION);
    }
}
