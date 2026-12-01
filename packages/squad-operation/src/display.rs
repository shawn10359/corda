use std::collections::HashSet;
use std::fmt::Display;

use anchor_lang::solana_program::instruction::{
    BorrowedAccountMeta, BorrowedInstruction, Instruction,
};
use anchor_lang::solana_program::pubkey::Pubkey;
use anchor_lang::{AnchorDeserialize, Discriminator};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use dfns_client::SignatureStatus;
use program_clients::squads;
use program_clients::squads::accounts::Multisig;
use program_clients::squads::squads_multisig::client::args;
use sha2::{Digest, Sha256};
use solana_message::{v1::CachedMessage, SanitizedMessage, VersionedMessage};
use solana_sdk_ids::{compute_budget, system_program};
use solana_signature::Signature;
use solana_transaction::{versioned::VersionedTransaction, Hash};

use crate::types::{NamedInstruction, NamedSigner, NamedSquad};

struct KnownInstruction {
    program: &'static str,
    program_id: Pubkey,
    discriminator: &'static [u8],
    name: &'static str,
    accounts: &'static [&'static str],
    /// Details worth showing from the data after the discriminator.
    details: fn(&[u8]) -> Option<String>,
}

impl KnownInstruction {
    fn matches(&self, ix: &BorrowedInstruction) -> bool {
        *ix.program_id == self.program_id && ix.data.starts_with(self.discriminator)
    }
}

const KNOWN_INSTRUCTIONS: [KnownInstruction; 8] = [
    KnownInstruction {
        program: "System Program",
        program_id: system_program::ID,
        // `SystemInstruction::AdvanceNonceAccount`, variant 4 as a little-endian u32.
        discriminator: &[4, 0, 0, 0],
        name: "AdvanceNonceAccount",
        accounts: &[
            "nonce account",
            "RecentBlockhashes sysvar",
            "nonce authority",
        ],
        details: |_| None,
    },
    KnownInstruction {
        program: "Compute Budget Program",
        program_id: compute_budget::ID,
        discriminator: &[2],
        name: "SetComputeUnitLimit",
        accounts: &[],
        details: |args| {
            let limit = u32::from_le_bytes(args.try_into().ok()?);
            Some(format!("{limit} compute units"))
        },
    },
    KnownInstruction {
        program: "Compute Budget Program",
        program_id: compute_budget::ID,
        discriminator: &[3],
        name: "SetComputeUnitPrice",
        accounts: &[],
        details: |args| {
            let price = u64::from_le_bytes(args.try_into().ok()?);
            Some(format!("{price} micro-lamports per compute unit"))
        },
    },
    KnownInstruction {
        program: "Squads v4",
        program_id: squads::PROGRAM_ID,
        discriminator: args::VaultTransactionCreate::DISCRIMINATOR,
        name: "vault_transaction_create",
        accounts: &[
            "multisig",
            "transaction",
            "creator",
            "rent_payer",
            "system_program",
        ],
        details: |args| {
            let create = args::VaultTransactionCreate::try_from_slice(args).ok()?;
            Some(format!(
                "vault index {}, {} byte transaction message",
                create.args.vault_index,
                create.args.transaction_message.len()
            ))
        },
    },
    KnownInstruction {
        program: "Squads v4",
        program_id: squads::PROGRAM_ID,
        discriminator: args::ProposalCreate::DISCRIMINATOR,
        name: "proposal_create",
        accounts: &[
            "multisig",
            "proposal",
            "creator",
            "rent_payer",
            "system_program",
        ],
        details: |args| {
            let create = args::ProposalCreate::try_from_slice(args).ok()?;
            Some(format!(
                "transaction index {}",
                create.args.transaction_index
            ))
        },
    },
    KnownInstruction {
        program: "Squads v4",
        program_id: squads::PROGRAM_ID,
        discriminator: args::ProposalApprove::DISCRIMINATOR,
        name: "proposal_approve",
        accounts: &["multisig", "member", "proposal"],
        details: |_| None,
    },
    KnownInstruction {
        program: "Squads v4",
        program_id: squads::PROGRAM_ID,
        discriminator: args::VaultTransactionExecute::DISCRIMINATOR,
        name: "vault_transaction_execute",
        accounts: &["multisig", "proposal", "transaction", "member"],
        details: |_| None,
    },
    KnownInstruction {
        program: "Squads v4",
        program_id: squads::PROGRAM_ID,
        discriminator: args::VaultTransactionAccountsClose::DISCRIMINATOR,
        name: "vault_transaction_accounts_close",
        accounts: &[
            "multisig",
            "proposal",
            "transaction",
            "rent_collector",
            "system_program",
        ],
        details: |_| None,
    },
];

pub fn print_nonce_ready(nonce_account: Pubkey) {
    println!("squad-operation: using nonce account {nonce_account}");
}

pub fn print_nonce_withdrawn(nonce_account: Pubkey, lamports: u64) {
    println!(
        "squad-operation: returned {} SOL from nonce account {nonce_account}",
        solana_common::format_sol(lamports)
    );
}

pub fn print_nonce_not_withdrawn(nonce_account: Pubkey, error: impl Display) {
    eprintln!(
        "squad-operation: nonce account {nonce_account} was not emptied ({error}); \
         `solana withdraw-from-nonce-account` with the relevant nonce authority recovers it"
    );
}

pub fn print_approve_on_device(signer_name: &str) {
    println!("squad-operation: approve the transaction on {signer_name}'s device...");
}

pub fn print_dfns_signature_requested(signer_name: &str, request_id: &str) {
    println!("squad-operation: requested {signer_name}'s DFNS signature: {request_id}");
}

pub fn print_dfns_status(request_id: &str, status: SignatureStatus) {
    println!("squad-operation: DFNS request {request_id}: {status:?}");
}

pub fn print_dfns_check_failed(request_id: &str, error: impl Display) {
    eprintln!("squad-operation: could not check DFNS request {request_id}, trying again: {error}");
}

pub fn print_execute_dropped(squad: &NamedSquad, multisig_data: &Multisig, executor: &NamedSigner) {
    let next_transaction_index = multisig_data.transaction_index + 1;
    let rent_collector = multisig_data
        .rent_collector
        .map_or("none".to_string(), |rent_collector| {
            rent_collector.to_string()
        });
    println!(
        "squad-operation: not sending {}'s execute transaction: squad {} has a {}s time lock, \
         so execute the proposal once that has passed since its last approval, with:\n  \
         Multisig: {}\n  \
         Vault index: 0\n  \
         Vault transaction index: {next_transaction_index}\n  \
         Vault transaction: {}\n  \
         Proposal: {}\n  \
         Executor: {} ({})\n  \
         Rent collector: {rent_collector}",
        executor.name,
        squad.name,
        multisig_data.time_lock,
        squad.key,
        squads::transaction_pda(squad.key, next_transaction_index),
        squads::proposal_pda(squad.key, next_transaction_index),
        executor.name,
        executor.key,
    );
}

pub fn print_transaction_details(
    transaction: &VersionedTransaction,
    payer: Pubkey,
    named_vault_ixs: &[NamedInstruction],
) {
    let message = &transaction.message;
    let message_bytes = message.serialize();
    let title = format!(
        "Transaction: {} instructions, {} byte message",
        message.instructions().len(),
        message_bytes.len()
    );
    println!("squad-operation:");
    let rule = "=".repeat(title.len() + 8);
    println!("\n{rule}\n=== {title} ===\n{rule}");

    print_payer(message.static_account_keys().first(), payer);
    print_compute_budget(message);

    let sanitized = sanitize(message);
    let instructions = sanitized
        .as_ref()
        .map(SanitizedMessage::decompile_instructions);
    match &instructions {
        Ok(instructions) => print_advance_nonce_ix(instructions, message.recent_blockhash()),
        Err(e) => {
            println!("WARNING: the message is malformed, so its instructions can't be shown: {e}")
        }
    }

    println!("\n\nSigners:");
    print_signers(transaction, payer);

    if let Ok(instructions) = &instructions {
        println!("\n\nInstructions:");
        print_ixs(instructions, "  ", payer, named_vault_ixs);
    }

    println!(
        "\n\nMessage to sign ({} bytes):\n  Base64: {}\n  \
         Message hash (SHA-256, base58): {}\n  \
         A Ledger blind signing this transaction shows this message hash. Check it matches \
         before approving.",
        message_bytes.len(),
        BASE64.encode(&message_bytes),
        bs58::encode(Sha256::digest(&message_bytes)).into_string(),
    );
}

fn print_payer(payer: Option<&Pubkey>, expected: Pubkey) {
    match payer {
        Some(&payer) if payer == expected => {
            println!("Fee payer: {payer} (matches expected)")
        }
        Some(payer) => {
            println!("WARNING: fee payer {payer} is not the expected payer {expected}")
        }
        None => println!("WARNING: the message has no fee payer; expected {expected}"),
    }
}

fn print_advance_nonce_ix(instructions: &[BorrowedInstruction], blockhash: &Hash) {
    match instructions.first().filter(|ix| {
        KNOWN_INSTRUCTIONS
            .iter()
            .any(|known| known.name == "AdvanceNonceAccount" && known.matches(ix))
    }) {
        Some(advance_nonce) => match (
            advance_nonce.accounts.first(),
            advance_nonce.accounts.get(2),
        ) {
            (Some(nonce_account), Some(nonce_authority)) => println!(
                "Durable nonce: value {blockhash} from nonce account {}, advanced by {}",
                nonce_account.pubkey, nonce_authority.pubkey
            ),
            _ => println!(
                "WARNING: the first instruction advances a nonce but has {} accounts instead of \
                 3, so the nonce account and authority can't be shown",
                advance_nonce.accounts.len()
            ),
        },
        None => println!(
            "WARNING: the first instruction doesn't advance a nonce, so this isn't a durable \
             nonce transaction"
        ),
    }
}

fn sanitize(message: &VersionedMessage) -> Result<SanitizedMessage, String> {
    match message {
        VersionedMessage::V1(message) => Ok(SanitizedMessage::V1(CachedMessage::new(
            message.clone(),
            &HashSet::new(),
        ))),
        VersionedMessage::Legacy(message) => {
            SanitizedMessage::try_from_legacy_message(message.clone(), &HashSet::new())
                .map_err(|e| e.to_string())
        }
        VersionedMessage::V0(_) => Err("a v0 message's lookup tables can't be read here".into()),
    }
}

fn print_compute_budget(message: &VersionedMessage) {
    let VersionedMessage::V1(message) = message else {
        return;
    };
    let config = &message.config;
    let show = |value: Option<String>| value.unwrap_or_else(|| "not set".to_string());
    println!(
        "Compute budget: limit {}, priority fee {}, loaded accounts data limit {}",
        show(
            config
                .compute_unit_limit
                .map(|limit| format!("{limit} units"))
        ),
        show(config.priority_fee.map(|fee| format!("{fee} lamports"))),
        show(
            config
                .loaded_accounts_data_size_limit
                .map(|limit| format!("{limit} bytes"))
        ),
    );
}

fn print_signers(transaction: &VersionedTransaction, payer: Pubkey) {
    for (number, (key, signature)) in transaction
        .message
        .static_account_keys()
        .iter()
        .zip(&transaction.signatures)
        .enumerate()
    {
        let status = if *signature == Signature::default() {
            "not yet signed"
        } else {
            "signed"
        };
        let payer_text = if *key == payer { " (payer)" } else { "" };
        println!("  {}. {key}{payer_text} - {status}", number + 1);
    }
}

fn print_ixs(
    instructions: &[BorrowedInstruction],
    indent: &str,
    payer: Pubkey,
    named_vault_ixs: &[NamedInstruction],
) {
    for (number, ix) in instructions.iter().enumerate() {
        let number = number + 1;
        match named_vault_ixs
            .iter()
            .find(|named_vault_ix| is_same_ix(ix, &named_vault_ix.ix))
        {
            Some(named_vault_ix) => print_named_vault_ix(number, ix, named_vault_ix, indent, payer),
            None => print_ix(number, ix, indent, payer, named_vault_ixs),
        }
    }
}

fn print_named_vault_ix(
    number: usize,
    ix: &BorrowedInstruction,
    named_vault_ix: &NamedInstruction,
    indent: &str,
    payer: Pubkey,
) {
    let heading = format!("{}: {}", named_vault_ix.program, named_vault_ix.name);
    print_ix_summary(number, &heading, ix, Vec::new(), indent, payer);
}

fn print_ix(
    number: usize,
    ix: &BorrowedInstruction,
    indent: &str,
    payer: Pubkey,
    named_vault_ixs: &[NamedInstruction],
) {
    let (heading, account_names) = resolve_ix_details(ix);
    print_ix_summary(number, &heading, ix, account_names, indent, payer);
    if let Some(create) = squads_args::<args::VaultTransactionCreate>(ix) {
        print_vault_ixs(ix, create, indent, payer, named_vault_ixs);
    }
}

fn print_ix_summary(
    number: usize,
    heading: &str,
    ix: &BorrowedInstruction,
    account_names: Vec<&str>,
    indent: &str,
    payer: Pubkey,
) {
    println!("{indent}{number}. {heading}");
    println!("{indent}   Program: {}", ix.program_id);

    println!("{indent}   Accounts:");
    print_accounts_for_ix(ix, &account_names, indent, payer);

    println!(
        "{indent}   Data ({} bytes): {}",
        ix.data.len(),
        hex::encode(ix.data)
    );
    if let Some(text) = printable_text(ix.data) {
        println!("{indent}   Data as text: {text}");
    }
}

fn squads_args<T: AnchorDeserialize + Discriminator>(ix: &BorrowedInstruction) -> Option<T> {
    if *ix.program_id != squads::PROGRAM_ID {
        return None;
    }
    let args = ix.data.strip_prefix(T::DISCRIMINATOR)?;
    T::try_from_slice(args).ok()
}

fn print_accounts_for_ix(
    ix: &BorrowedInstruction,
    account_names: &[&str],
    indent: &str,
    payer: Pubkey,
) {
    for (index, account) in ix.accounts.iter().enumerate() {
        let flags = match (account.is_signer, account.is_writable) {
            (true, true) => "[signer, writable]",
            (true, false) => "[signer]",
            (false, true) => "[writable]",
            (false, false) => "[readonly]",
        };
        let role = account_names
            .get(index)
            .map_or(String::new(), |name| format!("{name}: "));
        let payer_text = if *account.pubkey == payer {
            " (payer)"
        } else {
            ""
        };
        println!(
            "{indent}     - {flags} {role}{}{}",
            account.pubkey, payer_text
        );
    }
}

fn printable_text(data: &[u8]) -> Option<&str> {
    let text = std::str::from_utf8(data).ok()?;
    (!text.is_empty() && !text.chars().any(char::is_control)).then_some(text)
}

fn print_vault_ixs(
    ix: &BorrowedInstruction,
    create: args::VaultTransactionCreate,
    indent: &str,
    payer: Pubkey,
    named_vault_ixs: &[NamedInstruction],
) {
    let Some(multisig) = ix.accounts.first().map(|account| *account.pubkey) else {
        println!(
            "{indent}   WARNING: this vault_transaction_create has no multisig account, \
             so the vault it proposes for can't be shown"
        );
        return;
    };
    let vault = squads::vault_pda(multisig, create.args.vault_index);
    match squads::decode_transaction_message(&create.args.transaction_message)
        .and_then(|message| message.instructions())
    {
        Ok(inner) => {
            println!("{indent}   Proposes that vault {vault} of multisig {multisig} runs:");
            let inner: Vec<BorrowedInstruction> = inner.iter().map(borrow_ix).collect();
            print_ixs(&inner, &format!("{indent}     "), payer, named_vault_ixs);
        }
        Err(e) => {
            println!("{indent}   WARNING: could not decode the proposed transaction message: {e}")
        }
    }
}

fn borrow_ix(ix: &Instruction) -> BorrowedInstruction<'_> {
    BorrowedInstruction {
        program_id: &ix.program_id,
        accounts: ix
            .accounts
            .iter()
            .map(|meta| BorrowedAccountMeta {
                pubkey: &meta.pubkey,
                is_signer: meta.is_signer,
                is_writable: meta.is_writable,
            })
            .collect(),
        data: &ix.data,
    }
}

fn resolve_ix_details(ix: &BorrowedInstruction) -> (String, Vec<&'static str>) {
    let Some(known) = KNOWN_INSTRUCTIONS.iter().find(|known| known.matches(ix)) else {
        return (
            format!("Instruction for program {}, not decoded", ix.program_id),
            Vec::new(),
        );
    };
    let details = (known.details)(&ix.data[known.discriminator.len()..])
        .map_or(String::new(), |details| format!(" ({details})"));
    let mut account_names = known.accounts.to_vec();
    // `vault_transaction_execute` passes the proposed instructions' accounts
    // after its own, but they aren't part of the IDL, so we add them here as
    // "cpi account".
    account_names.resize(ix.accounts.len().max(account_names.len()), "cpi account");
    (
        format!("{}: {}{details}", known.program, known.name),
        account_names,
    )
}

fn is_same_ix(ix: &BorrowedInstruction, expected: &Instruction) -> bool {
    *ix.program_id == expected.program_id
        && ix.data == expected.data.as_slice()
        && ix
            .accounts
            .iter()
            .map(|account| account.pubkey)
            .eq(expected.accounts.iter().map(|account| &account.pubkey))
}
