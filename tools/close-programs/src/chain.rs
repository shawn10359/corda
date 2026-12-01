//! Reads from the chain. A failed read is retried and then reported, never treated as a missing
//! account, since that would leave a program's rent behind.

use anchor_lang::prelude::Pubkey;
use derive_more::Deref;
use solana_account::Account;
pub use solana_common::program::ProgramState;
use solana_common::program::{self, DeployedProgram};
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::Message;
use std::thread;
use std::time::Duration;
use thread::sleep;

use crate::error::Result;

/// The Program Metadata program, where anchor keeps a program's IDL.
pub const PROGRAM_METADATA_ID: Pubkey =
    Pubkey::from_str_const("ProgM6JCCvbYkfKqJYHePx4xxSUSqJp7rh8Lyv7nk7S");

const READ_ATTEMPTS: u32 = 3;
const READ_BACKOFF: Duration = Duration::from_secs(2);

/// An open program, and the IDL account that has to be closed with it.
#[derive(Debug, Clone, PartialEq, Eq, Deref)]
pub struct Deployed {
    #[deref]
    pub program: DeployedProgram,
    /// The program's IDL account, if it has one.
    pub idl: Option<Idl>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Idl {
    pub address: Pubkey,
    pub rent: u64,
}

impl Deployed {
    /// Everything closing this program returns, IDL included.
    pub fn total_rent(&self) -> u64 {
        self.program.rent + self.idl.map_or(0, |idl| idl.rent)
    }
}

/// Where anchor writes a program's IDL: a PDA of the program and the seed `idl`, zero-padded to 16
/// bytes.
pub fn idl_address(program: &Pubkey) -> Pubkey {
    let mut seed = [0u8; 16];
    seed[..3].copy_from_slice(b"idl");
    Pubkey::find_program_address(&[program.as_ref(), &seed], &PROGRAM_METADATA_ID).0
}

pub fn read_program(client: &RpcClient, id: Pubkey) -> Result<ProgramState> {
    retrying(|| program::read(client, id))
}

/// `program` with its IDL account, if it has one.
pub fn with_idl(client: &RpcClient, program: DeployedProgram) -> Result<Deployed> {
    let address = idl_address(&program.id);
    let idl = read_account(client, &address)?
        .filter(|account| account.owner == PROGRAM_METADATA_ID)
        .map(|account| Idl {
            address,
            rent: account.lamports,
        });
    Ok(Deployed { program, idl })
}

pub fn read_account(client: &RpcClient, address: &Pubkey) -> Result<Option<Account>> {
    retrying(|| solana_common::read_account(client, address))
}

pub fn balance(client: &RpcClient, address: &Pubkey) -> Result<u64> {
    retrying(|| solana_common::balance(client, address))
}

/// `solana_common::simulate`, retried when the request itself fails.
pub fn simulate(client: &RpcClient, message: &Message) -> Result<()> {
    retrying(|| solana_common::simulate(client, message))
}

/// Run `read`, retrying a failed request a few times so one rate-limited reply doesn't decide the
/// outcome. Any other error would come back the same every time, so it's returned at once.
pub fn retrying<T>(mut read: impl FnMut() -> solana_common::Result<T>) -> Result<T> {
    let mut attempt = 1;
    loop {
        match read() {
            Ok(value) => return Ok(value),
            Err(solana_common::Error::Rpc(_)) if attempt < READ_ATTEMPTS => {
                attempt += 1;
                sleep(READ_BACKOFF);
            }
            Err(e) => return Err(e.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idl_address_matches_what_anchor_wrote_on_mainnet() {
        let program = Pubkey::from_str_const("CA5xUgpsYSVT9uGdfSc4M7MYmY4Jfp9sF4ZdEWX3hB3w");
        assert_eq!(
            idl_address(&program),
            Pubkey::from_str_const("C162vWixeumyxT5VPiJBU3CMs3nYgwGAfM4PJCqH8mLA")
        );
    }
}
