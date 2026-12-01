//! Durable-nonce accounts for the instructions a custody wallet signs, and for investors' deposits
//! and redemptions.
//!
//! One account per instruction, never one per custody wallet. A nonce account
//! holds a single value, so two transactions built against the same account are
//! not queued behind one another: whichever lands first invalidates the other,
//! which then has to be rebuilt *and re-approved*. Sharing an account across two
//! instructions therefore guarantees one wasted approval whenever both are in
//! flight, which for an asynchronous multi-approver flow is the normal case.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::pubkey::MAX_SEED_LEN;
use anchor_lang::solana_program::{system_instruction, system_program};
use sha2::{Digest, Sha256};
use solana_keypair::{Keypair, Signer};
use solana_nonce::{state::State as NonceState, versions::Versions as NonceVersions};
use solana_rpc_client::nonblocking::rpc_client::RpcClient as AsyncRpcClient;
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::{Hash, Transaction};
use tx_sender::{add_priority_fee_to_ixs, send_tx_with_retries, SendTxParams};

use crate::{read_account, Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NonceAccount {
    pub authority: Pubkey,
    pub value: Hash,
}

/// Create a durable-nonce account authorized by `authority`, funded by `funder`,
/// and report its address.
///
/// The account's own keypair is generated here and dropped: it signs its creation
/// and is never needed again, because every later operation on a nonce account —
/// advance, withdraw, re-authorize — is the authority's to sign. So there is
/// nothing to store, and the address is the only thing worth keeping.
pub fn create(
    client: &RpcClient,
    funder: &Keypair,
    authority: Pubkey,
    params: SendTxParams,
) -> Result<Pubkey> {
    let lamports = client
        .get_minimum_balance_for_rent_exemption(NonceState::size())
        .map_err(|e| Error::rpc("read the rent of a nonce account", e))?;
    let account = Keypair::new();
    let sent = send_tx_with_retries(
        client,
        funder,
        &system_instruction::create_nonce_account(
            &funder.pubkey(),
            &account.pubkey(),
            &authority,
            lamports,
        ),
        &[funder, &account],
        params,
        Some("create nonce"),
    );
    // Check the chain, not the send result: if the creation landed but its confirmation was lost,
    // every retry fails with "already in use".
    match read(client, account.pubkey())? {
        Some(created) if created.authority == authority => Ok(account.pubkey()),
        Some(created) => Err(Error::invalid(format!(
            "nonce account {} was created answering to {}, not {authority}",
            account.pubkey(),
            created.authority
        ))),
        None => Err(Error::Rpc(format!(
            "create a nonce account: {}",
            sent.err()
                .map_or_else(|| "it is not on chain".to_owned(), |e| e.to_string())
        ))),
    }
}

/// Send everything `account` holds back to `authority`, closing it, and report
/// the lamports moved.
///
/// Closing the account also stops any transaction signed against it from
/// landing later. Withdrawing from a non-existent nonce account does not error.
/// It just returns 0 lamports.
pub fn withdraw(
    client: &RpcClient,
    authority: &Keypair,
    account: Pubkey,
    params: SendTxParams,
) -> Result<u64> {
    let Some(raw) = read_account(client, &account)? else {
        return Ok(0);
    };
    let instruction = system_instruction::withdraw_nonce_account(
        &account,
        &authority.pubkey(),
        &authority.pubkey(),
        raw.lamports,
    );
    let sent = send_tx_with_retries(
        client,
        authority,
        &[instruction],
        &[authority],
        params,
        Some("withdraw nonce"),
    );
    // Check the chain, not the send result: if the withdrawal landed but its confirmation was
    // lost, every retry fails because the account is gone.
    if let Err(e) = sent {
        if read_account(client, &account)?.is_some() {
            return Err(Error::Rpc(format!("withdraw nonce account {account}: {e}")));
        }
    }
    Ok(raw.lamports)
}

/// A seed for [`create_with_seed_idempotent`]: SHA-256 over `tag`, the nonce `authority` and
/// `parts`, in hex cut to the length a seed allows. The tag keeps one service's accounts apart
/// from another's on a shared funder. Hashing the authority means a new authority gets new
/// accounts, so rotating it needs no cleanup first, and the previous accounts stay behind until
/// the old key withdraws them.
pub fn seed(tag: &[u8], authority: &Pubkey, parts: &[&[u8]]) -> String {
    let mut digest = Sha256::new().chain_update(tag).chain_update(authority);
    for part in parts {
        digest.update(part);
    }
    let mut seed = hex::encode(digest.finalize());
    seed.truncate(MAX_SEED_LEN);
    seed
}

/// The nonce account [`create_with_seed_idempotent`] makes for `base` and `seed`
pub fn address_with_seed(base: Pubkey, seed: &str) -> Result<Pubkey> {
    Pubkey::create_with_seed(&base, seed, &system_program::ID)
        .map_err(|e| Error::invalid(format!("derive a nonce account from seed {seed:?}: {e}")))
}

/// A nonce account [`create_with_seed_idempotent`] found or created.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SeededNonceAccount {
    pub address: Pubkey,
    pub account: NonceAccount,
    /// Whether this call created the account. False when it already existed, including when
    /// this call's creation landed but its confirmation was lost.
    pub created: bool,
}

/// Make sure a durable-nonce account authorized by `authority` is at
/// [`address_with_seed`]`(funder, seed)`, creating it if there is none. `funder` pays for the
/// creation and, as the address's base, signs it.
///
/// Safe to call concurrently for the same seed: a call whose creation loses to another's
/// finds the winner's account when it reads the chain afterwards.
pub fn create_with_seed_idempotent(
    client: &RpcClient,
    funder: &Keypair,
    seed: &str,
    authority: Pubkey,
    params: SendTxParams,
) -> Result<SeededNonceAccount> {
    let address = address_with_seed(funder.pubkey(), seed)?;
    if let Some(existing) = read(client, address)? {
        return seeded(address, authority, existing, false);
    }

    let lamports = client
        .get_minimum_balance_for_rent_exemption(NonceState::size())
        .map_err(|e| Error::rpc("read the rent of a nonce account", e))?;
    let sent = send_tx_with_retries(
        client,
        funder,
        &create_with_seed_ixs(funder, address, seed, authority, lamports),
        &[funder],
        params,
        Some("create nonce"),
    );
    // Check the chain, not the send result: if the creation landed but its confirmation was lost,
    // every retry fails with "already in use".
    let found = read(client, address)?;
    created_or_found(address, authority, found, sent.map_err(|e| e.to_string()))
}

/// [`create_with_seed_idempotent`] for an async caller. It makes one attempt: a creation whose
/// confirmation is lost still shows up on the re-read that follows it, and any other failure is
/// the caller's to retry.
pub async fn create_with_seed_idempotent_async(
    client: &AsyncRpcClient,
    funder: &Keypair,
    seed: &str,
    authority: Pubkey,
    compute_unit_price: Option<u64>,
) -> Result<SeededNonceAccount> {
    let address = address_with_seed(funder.pubkey(), seed)?;
    if let Some(existing) = read_async(client, address).await? {
        return seeded(address, authority, existing, false);
    }

    let lamports = client
        .get_minimum_balance_for_rent_exemption(NonceState::size())
        .await
        .map_err(|e| Error::rpc("read the rent of a nonce account", e))?;
    let instructions = add_priority_fee_to_ixs(
        &create_with_seed_ixs(funder, address, seed, authority, lamports),
        compute_unit_price,
    )
    .into_owned();
    let blockhash = client
        .get_latest_blockhash()
        .await
        .map_err(|e| Error::rpc("read a blockhash to create a nonce account", e))?;
    let transaction = Transaction::new_signed_with_payer(
        &instructions,
        Some(&funder.pubkey()),
        &[funder],
        blockhash,
    );
    let sent = client.send_and_confirm_transaction(&transaction).await;
    // Check the chain, not the send result, as above.
    let found = read_async(client, address).await?;
    created_or_found(
        address,
        authority,
        found,
        sent.map_err(tx_sender::redact_urls),
    )
}

fn create_with_seed_ixs(
    funder: &Keypair,
    address: Pubkey,
    seed: &str,
    authority: Pubkey,
    lamports: u64,
) -> Vec<anchor_lang::solana_program::instruction::Instruction> {
    system_instruction::create_nonce_account_with_seed(
        &funder.pubkey(),
        &address,
        &funder.pubkey(),
        seed,
        &authority,
        lamports,
    )
}

/// What a creation attempt left at `address`, read back after `sent`.
fn created_or_found<E>(
    address: Pubkey,
    authority: Pubkey,
    found: Option<NonceAccount>,
    sent: std::result::Result<E, String>,
) -> Result<SeededNonceAccount> {
    match found {
        Some(account) => seeded(address, authority, account, sent.is_ok()),
        None => Err(Error::Rpc(format!(
            "create nonce account {address}: {}",
            sent.err()
                .unwrap_or_else(|| "it is not on chain".to_owned())
        ))),
    }
}

fn seeded(
    address: Pubkey,
    authority: Pubkey,
    account: NonceAccount,
    created: bool,
) -> Result<SeededNonceAccount> {
    if account.authority == authority {
        Ok(SeededNonceAccount {
            address,
            account,
            created,
        })
    } else {
        Err(Error::invalid(format!(
            "nonce account {address} answers to {}, not {authority}",
            account.authority
        )))
    }
}

/// The authority and value of an initialized nonce account, or `None` when no account is
/// there.
///
/// An account that exists but is not an initialized nonce account is an error
/// rather than a `None`: re-creating over it is impossible, so a caller treating
/// it as absent would loop on the same failure instead of naming it.
pub fn read(client: &RpcClient, account: Pubkey) -> Result<Option<NonceAccount>> {
    read_account(client, &account)?
        .map(|raw| parse(account, &raw.data))
        .transpose()
}

/// [`read`] for an async caller.
pub async fn read_async(client: &AsyncRpcClient, account: Pubkey) -> Result<Option<NonceAccount>> {
    client
        .get_account_with_commitment(&account, client.commitment())
        .await
        .map_err(|e| Error::rpc(format!("read {account}"), e))?
        .value
        .map(|raw| parse(account, &raw.data))
        .transpose()
}

fn parse(account: Pubkey, data: &[u8]) -> Result<NonceAccount> {
    let versions: NonceVersions = bincode::deserialize(data)
        .map_err(|e| Error::invalid(format!("account {account} is not a nonce account: {e}")))?;
    match versions.state() {
        NonceState::Initialized(data) => Ok(NonceAccount {
            authority: data.authority,
            value: data.blockhash(),
        }),
        NonceState::Uninitialized => Err(Error::invalid(format!(
            "nonce account {account} exists but was never initialized"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_fits_and_changes_with_the_authority_and_every_part() {
        let authority = Pubkey::new_unique();
        let part = Pubkey::new_unique();
        let seed = seed(b"tag", &authority, &[part.as_ref()]);
        assert_eq!(seed.len(), MAX_SEED_LEN);
        assert!(address_with_seed(Pubkey::new_unique(), &seed).is_ok());
        assert_ne!(
            seed,
            super::seed(b"tag", &Pubkey::new_unique(), &[part.as_ref()])
        );
        assert_ne!(
            seed,
            super::seed(b"tag", &authority, &[Pubkey::new_unique().as_ref()])
        );
        assert_ne!(seed, super::seed(b"other", &authority, &[part.as_ref()]));
    }
}
