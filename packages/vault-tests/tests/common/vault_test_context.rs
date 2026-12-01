use super::{protocol_config_pda, vault, ProtocolConfig};
use anchor_lang::solana_program::bpf_loader_upgradeable;
use anchor_lang::{system_program, AnchorSerialize, Discriminator};
use derive_more::{Deref, DerefMut};
use rstest::fixture;
use test_support::oracle_wrapper::*;
use test_support::oracle_wrapper::{oracle_wrapper_pda, price_feed_pda};
use test_support::svm::Account;
use test_support::svm::{AnchorContext, Keypair, Program, Pubkey, Signer};
// initialize_local_mode only exists in the `local-mode` build's interface, which
// is the one the embedded .so is built with.
use test_support::oracle_wrapper_local as oracle_local;

static VAULT_SO: &[u8] = test_support::include_so!("vault");
static ORACLE_WRAPPER_SO: &[u8] = test_support::include_so!("oracle_wrapper");

#[derive(Deref, DerefMut)]
pub struct VaultTestContext(AnchorContext);

impl VaultTestContext {
    /// Mint a fresh keypair funded with 1 SOL.
    pub fn new_funded_keypair(&mut self) -> Keypair {
        self.funded_keypair(1_000_000_000)
    }

    /// Inject the singleton `ProtocolConfig` with `init_authority` pinned,
    /// returning its PDA. Each LiteSVM instance is isolated, so seed it directly
    /// rather than routing through the upgrade-authority-gated
    /// `initialize_protocol_config`.
    pub fn write_protocol_config(&mut self, init_authority: Pubkey) -> Pubkey {
        let (config_pda, bump) = protocol_config_pda();
        let cfg = ProtocolConfig {
            init_authority,
            bump,
        };
        let mut data = ProtocolConfig::DISCRIMINATOR.to_vec();
        cfg.serialize(&mut data).unwrap();
        let lamports = self.svm.minimum_balance_for_rent_exemption(data.len());
        self.svm
            .set_account(
                config_pda,
                Account {
                    lamports,
                    data,
                    owner: vault::ID,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
        config_pda
    }

    /// Pin the vault program's on-chain upgrade authority. `AnchorContext::new`
    /// deploys upgradeably but hardcodes the authority to `None`;
    /// `initialize_protocol_config` gates on it, so tests set a real one by
    /// patching the `ProgramData` account in place.
    pub fn set_upgrade_authority(&mut self, authority: Pubkey) {
        let (program_data, _) =
            Pubkey::find_program_address(&[vault::ID.as_ref()], &bpf_loader_upgradeable::ID);
        let mut account = self
            .svm
            .get_account(&program_data)
            .expect("program_data account exists");
        // `UpgradeableLoaderState::ProgramData` metadata layout: [enum tag: u32]
        // [slot: u64][option tag: u8][authority: Pubkey], then the ELF. Flip the
        // option to `Some(authority)` in place, leaving the ELF tail untouched.
        const AUTHORITY_OPTION_OFFSET: usize = 4 + 8;
        account.data[AUTHORITY_OPTION_OFFSET] = 1;
        account.data[AUTHORITY_OPTION_OFFSET + 1..AUTHORITY_OPTION_OFFSET + 1 + 32]
            .copy_from_slice(authority.as_ref());
        self.svm.set_account(program_data, account).unwrap();
    }
}

#[fixture]
pub fn ctx() -> VaultTestContext {
    VaultTestContext(AnchorContext::new(&[
        (vault::ID, VAULT_SO),
        (oracle_wrapper::ID, ORACLE_WRAPPER_SO),
    ]))
}

pub fn setup_oracle_wrapper(
    ctx: &mut VaultTestContext,
    oracle_id: u64,
    oracle_wrapper_admin: &Keypair,
) -> (Pubkey, Pubkey) {
    let oracle_wrapper_pda = oracle_wrapper_pda(oracle_id);
    let price_feed_pda = price_feed_pda(oracle_id);

    ctx.execute_instruction(
        Program::new(oracle_wrapper::ID)
            .accounts(oracle_local::client::accounts::InitializeLocalMode {
                oracle_wrapper: oracle_wrapper_pda,
                payer: oracle_wrapper_admin.pubkey(),
                admin: oracle_wrapper_admin.pubkey(),
                price_feed: price_feed_pda,
                system_program: system_program::ID,
            })
            .args(oracle_local::client::args::InitializeLocalMode {
                params: oracle_local::types::OracleWrapperLocalParams {
                    oracle_wrapper_id: oracle_id,
                    staleness_threshold_seconds: 3600,
                },
            })
            .instruction(),
        &[&oracle_wrapper_admin],
    )
    .assert_success();

    return (oracle_wrapper_pda, price_feed_pda);
}
