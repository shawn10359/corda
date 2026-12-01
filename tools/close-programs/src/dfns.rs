//! Closes programs whose upgrade authority is a DFNS wallet.
//!
//! A DFNS approval can take much longer than a blockhash stays valid, so the transaction uses a
//! durable nonce instead. `--payer` creates the nonce account, is its authority, and pays the
//! fees.
//!
//! The transaction is simulated first, then sent to DFNS to sign. When DFNS returns the
//! signature, the tool checks it, adds the payer's signature and sends the transaction. Once the
//! transaction lands or the request is rejected, the nonce account's SOL goes back to the payer.
//!
//! DFNS keeps the request's transaction. If a run stops while waiting, running it again with
//! `--resume <signature-id>` picks the request up. The tool only sends it if it's exactly the
//! transaction it would have asked for itself.

use std::thread::sleep;
use std::time::Duration;

use anchor_lang::prelude::Pubkey;
use dfns_client::{
    BlockchainKind, DfnsClient, SignatureRequest, SignatureRequestBody, SignatureStatus, Wallet,
};
use solana_common::{format_sol, nonce};
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::{Message, Transaction};
use tx_sender::SendTxParams;

use crate::chain::{self, Deployed};
use crate::error::{Error, Result};
use crate::list;
use crate::transaction::{
    blockhash_message, ensure_fits, nonce_message, nonce_of, programs_closed_by, CloseParams, Nonce,
};

const POLL_INTERVAL: Duration = Duration::from_secs(10);
const SEND_ATTEMPTS: u32 = 3;
const NONCE_SEND_ATTEMPTS: u32 = 5;
const SEND_BACKOFF: Duration = Duration::from_secs(2);

pub struct DfnsCloser<'a> {
    pub rpc: &'a RpcClient,
    pub dfns: DfnsClient,
    pub payer: &'a Keypair,
    pub recipient: Pubkey,
    pub compute_unit_price: u64,
}

/// The programs `wallet` holds, closed in one transaction.
struct Batch<'a> {
    wallet: &'a Wallet,
    programs: &'a [&'a Deployed],
    params: CloseParams,
}

/// A signature request the run is waiting on.
struct InFlight {
    request_id: String,
    key_id: String,
    authority: Pubkey,
    message: Message,
    nonce: Nonce,
    programs: Vec<Pubkey>,
    status: SignatureStatus,
}

impl DfnsCloser<'_> {
    /// Close `programs` in one transaction, or with `resume` pick up the request an earlier run
    /// made for them. The programs must all share one upgrade authority and fit in one
    /// transaction. `gone` are the ids the chain shows as closed or never deployed.
    ///
    /// Returns false if a dry run's simulation fails. After a real run, the caller reads the
    /// programs back to see what closed.
    pub async fn close(
        &self,
        programs: &[&Deployed],
        gone: &[Pubkey],
        resume: Option<&str>,
        dry_run: bool,
    ) -> Result<bool> {
        let wallets = self.dfns.list_wallets().await?;
        let in_flight = match resume {
            Some(request_id) => {
                let resumed = find_request(&self.dfns, &wallets, request_id).await?;
                self.resume(resumed, programs, gone)?
            }
            None => {
                let batch = self.batch(&wallets, programs)?;
                if dry_run {
                    return Ok(self.simulate(&batch));
                }
                let request = self.request(&batch).await?;
                println!(
                    "  signature request {id} asks {wallet} to close {ids}; if this run stops, run it again with --resume {id}",
                    id = request.request_id,
                    wallet = describe(batch.wallet),
                    ids = ids(programs),
                );
                Some(request)
            }
        };
        if let Some(mut in_flight) = in_flight {
            while !self.advance(&mut in_flight).await {
                tokio::time::sleep(POLL_INTERVAL).await;
            }
        }
        Ok(true)
    }

    /// The transaction closing `programs`, signed by the one wallet that holds them all.
    fn batch<'a>(&self, wallets: &'a [Wallet], programs: &'a [&'a Deployed]) -> Result<Batch<'a>> {
        let authority = sole_authority(programs)?;
        let wallet = wallet_at(wallets, &authority).ok_or_else(|| {
            Error::invalid(format!(
                "no wallet in the DFNS organization is {authority}, which holds {}",
                ids(programs)
            ))
        })?;
        let params = self.params(authority);
        ensure_fits(programs, &params)?;
        Ok(Batch {
            wallet,
            programs,
            params,
        })
    }

    fn simulate(&self, batch: &Batch) -> bool {
        match chain::simulate(self.rpc, &blockhash_message(batch.programs, &batch.params)) {
            Ok(()) => {
                println!(
                    "  would ask {} to close {}",
                    describe(batch.wallet),
                    ids(batch.programs)
                );
                true
            }
            Err(e) => {
                println!("  closing {} would fail: {e}", ids(batch.programs));
                false
            }
        }
    }

    fn params(&self, authority: Pubkey) -> CloseParams {
        CloseParams {
            authority,
            recipient: self.recipient,
            payer: self.payer.pubkey(),
            compute_unit_price: self.compute_unit_price,
        }
    }

    /// Pick up a request from an earlier run. Returns `None` if its transaction already landed,
    /// which is only when every program it closes is gone. Otherwise it must be the transaction
    /// this run would ask for. A refused request keeps its nonce, since it may still be approved.
    fn resume(
        &self,
        resumed: Resumed,
        programs: &[&Deployed],
        gone: &[Pubkey],
    ) -> Result<Option<InFlight>> {
        let Resumed {
            key_id,
            request,
            message,
            nonce,
            programs: named,
        } = resumed;
        if named.iter().all(|id| gone.contains(id)) {
            println!(
                "  signature request {} already landed; its programs are closed",
                request.id
            );
            self.withdraw_nonce(&nonce);
            return Ok(None);
        }
        let refuse = || {
            Error::invalid(format!(
                "--resume {}: its transaction is not the close of {} to {} this run would ask for",
                request.id,
                ids(programs),
                self.recipient
            ))
        };
        let first = programs.first().ok_or_else(refuse)?;
        let authority = first.authority.expect("callers pass mutable programs only");
        // Matching messages mean matching programs, payer, recipient, authority and fee.
        if nonce_message(programs, &self.params(authority), nonce) != message {
            return Err(refuse());
        }
        println!(
            "  resuming signature request {} to close {}",
            request.id,
            ids(programs)
        );
        Ok(Some(InFlight {
            request_id: request.id,
            key_id,
            authority,
            message,
            nonce,
            programs: named,
            status: request.status,
        }))
    }

    async fn request(&self, batch: &Batch<'_>) -> Result<InFlight> {
        let Batch {
            wallet,
            programs,
            params,
        } = batch;
        chain::simulate(self.rpc, &blockhash_message(programs, params))?;
        let nonce = self.create_nonce()?;
        let message = nonce_message(programs, params, nonce);
        let body = SignatureRequestBody::from_message(message.clone())
            .map_err(|e| Error::invalid(e.to_string()))?;
        let request = match self
            .dfns
            .generate_signature(&wallet.signing_key.id, &body)
            .await
        {
            Ok(request) => request,
            Err(e) => {
                self.withdraw_nonce(&nonce);
                return Err(e.into());
            }
        };
        Ok(InFlight {
            request_id: request.id,
            key_id: wallet.signing_key.id.clone(),
            authority: params.authority,
            message,
            nonce,
            programs: programs.iter().map(|program| program.id).collect(),
            status: request.status,
        })
    }

    /// Check on `request`, and finish it once DFNS is done with it. Returns true when there's
    /// nothing left to wait for.
    async fn advance(&self, in_flight: &mut InFlight) -> bool {
        let request = match self
            .dfns
            .get_signature(&in_flight.key_id, &in_flight.request_id)
            .await
        {
            Ok(request) => request,
            Err(e) if e.is_transient() => {
                println!(
                    "  could not check {}, trying again: {e}",
                    in_flight.request_id
                );
                return false;
            }
            // Leave the nonce alone, so the request can still be sent once this is fixed.
            Err(e) => {
                println!(
                    "  could not check {}: {e}; once that is fixed, run again with --resume {}",
                    in_flight.request_id, in_flight.request_id
                );
                return true;
            }
        };
        if request.status != in_flight.status {
            println!("  signature request {}: {:?}", request.id, request.status);
            in_flight.status = request.status;
        }
        if request.status.is_in_progress() {
            return false;
        }
        if self.finish(in_flight, &request) {
            self.withdraw_nonce(&in_flight.nonce);
        }
        true
    }

    /// Send a signed request's transaction, or say why there's nothing to send. Returns whether
    /// the nonce can be emptied, which is only safe once nothing can land on it.
    fn finish(&self, in_flight: &InFlight, request: &SignatureRequest) -> bool {
        if !matches!(
            request.status,
            SignatureStatus::Signed | SignatureStatus::Confirmed
        ) {
            println!(
                "  signature request {} was not signed: {}",
                request.id,
                request.reason.as_deref().unwrap_or("no reason given")
            );
            return true;
        }
        let transaction = match self.assemble(in_flight, request) {
            Ok(transaction) => transaction,
            Err(e) => {
                println!("  signature request {} is unusable: {e}", request.id);
                return true;
            }
        };
        match self.send(in_flight, &transaction) {
            Ok(()) => true,
            // The nonce hasn't been used, so a later `--resume` can still send it.
            Err(e) => {
                println!("  {e}");
                false
            }
        }
    }

    /// The transaction DFNS signed, checked against the one requested and then signed by the
    /// payer.
    fn assemble(&self, in_flight: &InFlight, request: &SignatureRequest) -> Result<Transaction> {
        let signed = request
            .signed_transaction()
            .map_err(|e| Error::invalid(e.to_string()))?;
        if signed.message != in_flight.message {
            return Err(Error::invalid(
                "DFNS signed a different message than the one requested",
            ));
        }
        let position = signed
            .get_signing_keypair_positions(&[in_flight.authority])
            .map_err(|e| Error::invalid(format!("read the transaction's signers: {e}")))?[0]
            .ok_or_else(|| {
                Error::invalid("the upgrade authority is not among the transaction's signers")
            })?;
        let signature = signed.signatures[position];
        if !signature.verify(in_flight.authority.as_ref(), &in_flight.message.serialize()) {
            return Err(Error::invalid(format!(
                "DFNS's signature does not verify against {}",
                in_flight.authority
            )));
        }

        let mut transaction = Transaction::new_unsigned(in_flight.message.clone());
        transaction
            .try_partial_sign(&[self.payer], in_flight.message.recent_blockhash)
            .map_err(|e| Error::invalid(format!("sign as the payer: {e}")))?;
        transaction.signatures[position] = signature;
        Ok(transaction)
    }

    fn send(&self, in_flight: &InFlight, transaction: &Transaction) -> Result<()> {
        for attempt in 1..=SEND_ATTEMPTS {
            match self.rpc.send_and_confirm_transaction(transaction) {
                Ok(landed) => {
                    println!("  landed {landed}");
                    return Ok(());
                }
                Err(e) => {
                    println!(
                        "  send attempt {attempt}/{SEND_ATTEMPTS} failed: {}",
                        tx_sender::redact_urls(&e)
                    );
                    // A moved nonce means the transaction was used up, so resending can't help.
                    if self.nonce_value(&in_flight.nonce.account)? != Some(in_flight.nonce.value) {
                        return Ok(());
                    }
                    sleep(SEND_BACKOFF);
                }
            }
        }
        Err(Error::invalid(format!(
            "{} did not land; its nonce is unused, so a rerun with --resume {} can send it again",
            list(in_flight.programs.iter().copied()),
            in_flight.request_id
        )))
    }

    fn create_nonce(&self) -> Result<Nonce> {
        let account = nonce::create(
            self.rpc,
            self.payer,
            self.payer.pubkey(),
            self.send_params(),
        )?;
        let value = self.nonce_value(&account)?.ok_or_else(|| {
            Error::invalid(format!(
                "nonce account {account} is gone just after creating it"
            ))
        })?;
        Ok(Nonce { account, value })
    }

    /// The current value of the payer's nonce at `account`, or `None` if the account is gone.
    fn nonce_value(&self, account: &Pubkey) -> Result<Option<solana_transaction::Hash>> {
        match chain::retrying(|| nonce::read(self.rpc, *account))? {
            None => Ok(None),
            Some(nonce) if nonce.authority == self.payer.pubkey() => Ok(Some(nonce.value)),
            Some(nonce) => Err(Error::invalid(format!(
                "nonce account {account} answers to {}, not the payer",
                nonce.authority
            ))),
        }
    }

    /// Send a nonce account's SOL back to the payer. If that fails, it's reported but doesn't
    /// fail the run.
    fn withdraw_nonce(&self, nonce: &Nonce) {
        match nonce::withdraw(self.rpc, self.payer, nonce.account, self.send_params()) {
            // The account was already gone.
            Ok(0) => {}
            Ok(lamports) => println!(
                "  returned {} SOL from nonce account {}",
                format_sol(lamports),
                nonce.account
            ),
            Err(e) => println!(
                "  nonce account {} was not emptied ({e}); `solana withdraw-from-nonce-account` with --payer as the authority recovers it",
                nonce.account
            ),
        }
    }

    fn send_params(&self) -> SendTxParams {
        SendTxParams {
            max_attempts: NONCE_SEND_ATTEMPTS,
            retry_backoff: SEND_BACKOFF,
            compute_unit_price: Some(self.compute_unit_price),
        }
    }
}

/// A request from an earlier run, decoded.
struct Resumed {
    /// The key the request was made to. DFNS needs it to look the request up.
    key_id: String,
    request: SignatureRequest,
    message: Message,
    nonce: Nonce,
    /// Every program its transaction closes, whether open or not.
    programs: Vec<Pubkey>,
}

/// Find the request `request_id` and the key it was made to. DFNS only finds a request through
/// its key, so this tries the key of each wallet in the organization.
async fn find_request(dfns: &DfnsClient, wallets: &[Wallet], request_id: &str) -> Result<Resumed> {
    for wallet in wallets {
        match dfns.get_signature(&wallet.signing_key.id, request_id).await {
            Ok(request) => return decode(wallet.signing_key.id.clone(), request),
            Err(e) if e.is_not_found() => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(Error::invalid(format!(
        "--resume {request_id}: no key in this DFNS organization has that signature request"
    )))
}

fn decode(key_id: String, request: SignatureRequest) -> Result<Resumed> {
    let SignatureRequestBody::Transaction {
        blockchain_kind: BlockchainKind::Solana,
        transaction,
    } = &request.request_body;
    let transaction: Transaction = bincode::deserialize(transaction).map_err(|e| {
        Error::invalid(format!(
            "--resume {}: its transaction does not decode: {e}",
            request.id
        ))
    })?;
    let nonce = nonce_of(&transaction).ok_or_else(|| {
        Error::invalid(format!(
            "--resume {}: its transaction does not run on a durable nonce",
            request.id
        ))
    })?;
    let message = transaction.message;
    let programs = programs_closed_by(&message);
    if programs.is_empty() {
        return Err(Error::invalid(format!(
            "--resume {}: its transaction closes no program",
            request.id
        )));
    }
    Ok(Resumed {
        key_id,
        request,
        message,
        nonce,
        programs,
    })
}

/// The upgrade authority all of `programs` share, since one wallet signs the whole transaction.
fn sole_authority(programs: &[&Deployed]) -> Result<Pubkey> {
    let mut authorities = programs.iter().map(|program| {
        program
            .authority
            .expect("callers pass mutable programs only")
    });
    let first = authorities
        .next()
        .expect("callers pass at least one program");
    if authorities.all(|authority| authority == first) {
        Ok(first)
    } else {
        Err(Error::invalid(
            "the programs must all share one upgrade authority",
        ))
    }
}

fn ids(programs: &[&Deployed]) -> String {
    list(programs.iter().map(|program| program.id))
}

fn wallet_at<'a>(wallets: &'a [Wallet], address: &Pubkey) -> Option<&'a Wallet> {
    let address = address.to_string();
    wallets
        .iter()
        .find(|wallet| wallet.address.as_deref() == Some(address.as_str()))
}

fn describe(wallet: &Wallet) -> String {
    match &wallet.name {
        Some(name) => format!("DFNS wallet {} ({name})", wallet.id),
        None => format!("DFNS wallet {}", wallet.id),
    }
}

#[cfg(test)]
mod tests {
    use anchor_lang::solana_program::bpf_loader_upgradeable;
    use solana_common::program::DeployedProgram;

    use super::*;

    fn deployed(id: Pubkey) -> Deployed {
        Deployed {
            program: DeployedProgram {
                id,
                program_data: bpf_loader_upgradeable::get_program_data_address(&id),
                authority: Some(Pubkey::new_unique()),
                rent: 1,
            },
            idl: None,
        }
    }

    #[test]
    fn programs_with_different_authorities_are_refused() {
        let (a, b) = (
            deployed(Pubkey::new_unique()),
            deployed(Pubkey::new_unique()),
        );
        assert!(sole_authority(&[&a, &b]).is_err());
        assert_eq!(sole_authority(&[&a, &a]).unwrap(), a.authority.unwrap());
    }
}
