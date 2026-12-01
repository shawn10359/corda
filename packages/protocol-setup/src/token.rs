//! The mints and token accounts a vault is initialized against.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::program_pack::Pack;
use anchor_spl::metadata::mpl_token_metadata;
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use spl_associated_token_account::{
    get_associated_token_address, instruction::create_associated_token_account_idempotent,
};
use spl_token::instruction::{set_authority, AuthorityType};

use crate::rpc::send;
use crate::{Result, SetupError};
use solana_common::account_exists;

pub const STABLECOIN_DECIMALS: u8 = 6;

/// The metadata account associated with a legacy SPL mint.
pub fn metadata_address(mint: Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[b"metadata", mpl_token_metadata::ID.as_ref(), mint.as_ref()],
        &mpl_token_metadata::ID,
    )
    .0
}

/// What a mint's Metaplex metadata account is created with.
pub struct Metadata<'a> {
    pub name: &'a str,
    pub symbol: &'a str,
    pub uri: &'a str,
    /// Who may change any of the above afterwards.
    pub update_authority: Pubkey,
}

/// Create the vault's vToken mint, with both its authorities left on `vault`, and the
/// vault's own ATA for it, all in one transaction. Returns the ATA address.
pub fn create_vtoken_mint_and_ata(
    client: &RpcClient,
    mint: &Keypair,
    authority: &Keypair,
    vault: Pubkey,
    metadata: Option<Metadata<'_>>,
    payer: &Keypair,
) -> Result<Pubkey> {
    let rent = client
        .get_minimum_balance_for_rent_exemption(spl_token::state::Mint::LEN)
        .map_err(|e| SetupError::Rpc(format!("{e:?}")))?;
    let instructions = vtoken_mint_instructions(
        mint.pubkey(),
        authority.pubkey(),
        vault,
        metadata,
        payer.pubkey(),
        rent,
    )?;
    send(client, &instructions, payer, &[mint, authority])?;
    Ok(get_associated_token_address(&vault, &mint.pubkey()))
}

/// Everything [`create_vtoken_mint_and_ata`] sends, which has to fit in the one transaction.
/// The authority rotation occurs after the metaplex account creation because Metaplex requires
/// the mint authority to match the transaction signer.
fn vtoken_mint_instructions(
    mint: Pubkey,
    authority: Pubkey,
    vault: Pubkey,
    metadata: Option<Metadata<'_>>,
    payer: Pubkey,
    rent: u64,
) -> Result<Vec<Instruction>> {
    let mut instructions = vec![
        anchor_lang::solana_program::system_instruction::create_account(
            &payer,
            &mint,
            rent,
            spl_token::state::Mint::LEN as u64,
            &spl_token::ID,
        ),
        spl_token::instruction::initialize_mint2(
            &spl_token::ID,
            &mint,
            &authority,
            Some(&authority),
            STABLECOIN_DECIMALS,
        )
        .map_err(|e| SetupError::Precondition(format!("build initialize_mint2: {e}")))?,
    ];
    if let Some(metadata) = metadata {
        instructions.push(create_metadata(mint, authority, payer, metadata)?);
    }
    for authority_type in [AuthorityType::MintTokens, AuthorityType::FreezeAccount] {
        instructions.push(
            set_authority(
                &spl_token::ID,
                &mint,
                Some(&vault),
                authority_type,
                &authority,
                &[],
            )
            .map_err(|e| SetupError::Precondition(format!("build set_authority: {e}")))?,
        );
    }
    // Last, so it is created against a mint the instructions above have finished with.
    instructions.push(create_associated_token_account_idempotent(
        &payer,
        &vault,
        &mint,
        &spl_token::ID,
    ));
    Ok(instructions)
}

/// Metaplex metadata for a legacy SPL mint. The lengths are checked here rather than
/// left to the program, which reports them as a failed transaction.
fn create_metadata(
    mint: Pubkey,
    mint_authority: Pubkey,
    payer: Pubkey,
    metadata: Metadata<'_>,
) -> Result<Instruction> {
    for (field, value, maximum) in [
        ("name", metadata.name, mpl_token_metadata::MAX_NAME_LENGTH),
        (
            "symbol",
            metadata.symbol,
            mpl_token_metadata::MAX_SYMBOL_LENGTH,
        ),
        ("uri", metadata.uri, mpl_token_metadata::MAX_URI_LENGTH),
    ] {
        if value.len() > maximum {
            return Err(SetupError::Precondition(format!(
                "token metadata {field} is {} bytes, maximum is {maximum}",
                value.len(),
            )));
        }
    }
    Ok(mpl_token_metadata::instructions::CreateMetadataAccountV3 {
        metadata: metadata_address(mint),
        mint,
        mint_authority,
        payer,
        update_authority: (metadata.update_authority, false),
        system_program: anchor_lang::solana_program::system_program::ID,
        rent: None,
    }
    .instruction(
        mpl_token_metadata::instructions::CreateMetadataAccountV3InstructionArgs {
            data: mpl_token_metadata::types::DataV2 {
                name: metadata.name.to_owned(),
                symbol: metadata.symbol.to_owned(),
                uri: metadata.uri.to_owned(),
                seller_fee_basis_points: 0,
                creators: None,
                collection: None,
                uses: None,
            },
            is_mutable: true,
            collection_details: None,
        },
    ))
}

/// The associated token account for `owner`, created if absent. Works for a PDA
/// owner — the vault's own token accounts are owned by an off-curve address the
/// associated-token program accepts.
pub fn ensure_associated_token_account(
    client: &RpcClient,
    mint: Pubkey,
    owner: Pubkey,
    payer: &Keypair,
) -> Result<Pubkey> {
    let address = get_associated_token_address(&owner, &mint);
    if account_exists(client, address)? {
        return Ok(address);
    }
    let ix =
        create_associated_token_account_idempotent(&payer.pubkey(), &owner, &mint, &spl_token::ID);
    send(client, &[ix], payer, &[])?;
    Ok(address)
}

#[cfg(test)]
mod tests {
    use solana_hash::Hash;
    use solana_packet::PACKET_DATA_SIZE;
    use solana_transaction::Transaction;

    use super::*;

    #[test]
    fn the_longest_metadata_the_fields_allow_still_fits_in_one_transaction() {
        let mint = Keypair::new();
        let authority = Keypair::new();
        let payer = Keypair::new();
        let name = "n".repeat(mpl_token_metadata::MAX_NAME_LENGTH);
        let symbol = "s".repeat(mpl_token_metadata::MAX_SYMBOL_LENGTH);
        let uri = "u".repeat(mpl_token_metadata::MAX_URI_LENGTH);

        let instructions = vtoken_mint_instructions(
            mint.pubkey(),
            authority.pubkey(),
            Pubkey::new_unique(),
            Some(Metadata {
                name: &name,
                symbol: &symbol,
                uri: &uri,
                update_authority: Pubkey::new_unique(),
            }),
            payer.pubkey(),
            u64::MAX,
        )
        .expect("build the instructions");
        let transaction = Transaction::new_signed_with_payer(
            &tx_sender::add_priority_fee_to_ixs(
                &instructions,
                Some(tx_sender::DEFAULT_COMPUTE_UNIT_PRICE),
            ),
            Some(&payer.pubkey()),
            &[&payer, &mint, &authority],
            Hash::default(),
        );

        let size = bincode::serialize(&transaction)
            .expect("serialize the transaction")
            .len();
        assert!(
            size <= PACKET_DATA_SIZE,
            "the vToken mint is {size} bytes, over the {PACKET_DATA_SIZE} a transaction carries",
        );
    }
}
