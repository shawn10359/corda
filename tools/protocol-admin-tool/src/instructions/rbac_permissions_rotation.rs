use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::pubkey::Pubkey;
use anchor_lang::{Discriminator, InstructionData, ToAccountMetas};
use clap::Args;
use program_clients::rbac;
use program_clients::vault::client::args as vault_args;
use solana_rpc_client::rpc_client::RpcClient;
use squad_operation::types::{NamedInstruction, SquadOperation, Squads};
use squads_file::SquadsFile;

use crate::{
    chain::read_vault_authority, dfns_squad::dfns_child_squad_solo_member, named_squad,
    ProtocolAdminOperation,
};

const PARENT_SQUAD_NAME: &str = "RBAC Admin Parent Squad";
const CHILD_SQUAD_NAME: &str = "DFNS RBAC Admin Squad";

#[derive(Debug, Args)]
pub struct RbacPermissionsRotationArgs {
    /// The rbac program deployed to the target cluster. Each environment has its own.
    #[arg(long, value_name = "PUBKEY")]
    rbac_program: Pubkey,

    /// The vault whose rbac permission table is updated.
    #[arg(long, value_name = "PUBKEY")]
    vault: Pubkey,

    #[command(flatten)]
    permissions: PermissionFlags,
}

/// One optional flag per RBAC vault instruction permission
macro_rules! permission_flags {
    ($($name:ident: $args:ident),* $(,)?) => {
        #[derive(Debug, Args)]
        #[group(required = true, multiple = true)]
        struct PermissionFlags {
            $(
                #[arg(
                    long,
                    value_name = "PUBKEY",
                    help = concat!("New authority for `vault::", stringify!($name), "`")
                )]
                $name: Option<Pubkey>,
            )*
        }

        impl PermissionFlags {
            /// For each permission to set, provides the vault instruction's name and discriminator, and
            /// the new authority.
            fn updates(&self) -> Vec<(&'static str, u8, Pubkey)> {
                [$((stringify!($name), vault_args::$args::DISCRIMINATOR[0], self.$name)),*]
                    .into_iter()
                    .filter_map(|(name, discriminator, new_authority)| {
                        new_authority.map(|new_authority| (name, discriminator, new_authority))
                    })
                    .collect()
            }
        }
    };
}

permission_flags! {
    add_to_deposit_snapshot: AddToDepositSnapshot,
    add_to_redemption_snapshot: AddToRedemptionSnapshot,
    add_to_vtoken_whitelist: AddToVtokenWhitelist,
    cancel_redemption_proposal: CancelRedemptionProposal,
    create_deposit_snapshot: CreateDepositSnapshot,
    create_redemption_snapshot: CreateRedemptionSnapshot,
    discard_deposit_snapshot: DiscardDepositSnapshot,
    discard_redemption_snapshot: DiscardRedemptionSnapshot,
    engage_emergency_stop: EngageEmergencyStop,
    finalize_deposit_snapshot: FinalizeDepositSnapshot,
    finalize_redemption_snapshot: FinalizeRedemptionSnapshot,
    freeze_vtoken_account: FreezeVtokenAccount,
    lift_emergency_stop: LiftEmergencyStop,
    offset_deposit_redemption: OffsetDepositRedemption,
    pause: Pause,
    reject_investment: RejectInvestment,
    remove_from_vtoken_whitelist: RemoveFromVtokenWhitelist,
    resume: Resume,
    seal_deposit_snapshot: SealDepositSnapshot,
    seal_snapshot: SealSnapshot,
    set_deposit_snapshot_totals: SetDepositSnapshotTotals,
    set_redemption_snapshot_totals: SetRedemptionSnapshotTotals,
    settle_from_deposit_snapshot: SettleFromDepositSnapshot,
    settle_from_snapshot: SettleFromSnapshot,
    settle_investment: SettleInvestment,
    settle_redemption: SettleRedemption,
    thaw_vtoken_account: ThawVtokenAccount,
    transfer_to_tokenizer: TransferToTokenizer,
    update_vault_config: UpdateVaultConfig,
}

pub fn operation(
    args: &RbacPermissionsRotationArgs,
    squads_file: &SquadsFile,
    rpc_client: &RpcClient,
) -> Result<ProtocolAdminOperation, String> {
    let parent = squads_file.by_name(PARENT_SQUAD_NAME).unwrap();
    let child = squads_file.by_name(CHILD_SQUAD_NAME).unwrap();
    let vault_authority = rbac::vault_authority_pda(args.rbac_program, args.vault);
    let current = read_vault_authority(rpc_client, args.rbac_program, vault_authority)?;
    if current.admin != *parent.vault {
        return Err(format!(
            "vault {}'s rbac admin is {}, not {PARENT_SQUAD_NAME}'s vault {}",
            args.vault, current.admin, parent.vault
        ));
    }
    let vault_ixs = args
        .permissions
        .updates()
        .into_iter()
        .map(|(name, discriminator, new_authority)| {
            println!(
                "{name}: {} -> {new_authority}",
                current.granted_authority(discriminator)
            );
            NamedInstruction {
                program: "RBAC".to_owned(),
                name: format!("set_vault_ix_permission ({name})"),
                ix: set_vault_ix_permission_ix(
                    args.rbac_program,
                    vault_authority,
                    *parent.vault,
                    discriminator,
                    new_authority,
                ),
            }
        })
        .collect();
    let signer = dfns_child_squad_solo_member(rpc_client, child)?;
    Ok(SquadOperation {
        squads: Squads::NestedSquads {
            parent_squad: named_squad(parent),
            child_squad: named_squad(child),
        },
        vault_ixs,
        signers: vec![signer],
    }
    .into())
}

fn set_vault_ix_permission_ix(
    rbac_program: Pubkey,
    vault_authority: Pubkey,
    admin: Pubkey,
    vault_ix_discriminator: u8,
    authority: Pubkey,
) -> Instruction {
    Instruction {
        program_id: rbac_program,
        accounts: rbac::client::accounts::SetVaultIxPermission {
            vault_authority,
            admin,
        }
        .to_account_metas(None),
        data: rbac::client::args::SetVaultIxPermission {
            vault_ix_discriminator,
            authority,
        }
        .data(),
    }
}
