//! Reading a program's state from the upgradeable loader.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::bpf_loader_upgradeable::{self, UpgradeableLoaderState};
use solana_rpc_client::rpc_client::RpcClient;

use crate::{read_account, Error, Result};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProgramState {
    /// Nothing at the address.
    Absent,
    /// Closed. The program account stays behind; only its ProgramData is removed.
    Closed,
    Deployed(DeployedProgram),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeployedProgram {
    pub id: Pubkey,
    pub program_data: Pubkey,
    /// `None` for an immutable program.
    pub authority: Option<Pubkey>,
    /// SOL in the ProgramData account, which closing the program returns.
    pub rent: u64,
}

/// The state of the program at `id`. An address that isn't a program is an error, not `Absent`.
pub fn read(client: &RpcClient, id: Pubkey) -> Result<ProgramState> {
    let Some(account) = read_account(client, &id)? else {
        return Ok(ProgramState::Absent);
    };
    let program_data = match bincode::deserialize(&account.data) {
        Ok(UpgradeableLoaderState::Program {
            programdata_address,
        }) if account.owner == bpf_loader_upgradeable::ID => programdata_address,
        _ => {
            return Err(Error::invalid(format!(
                "{id} is not a program (owner {})",
                account.owner
            )))
        }
    };
    let Some(data_account) = read_account(client, &program_data)? else {
        return Ok(ProgramState::Closed);
    };
    Ok(ProgramState::Deployed(DeployedProgram {
        id,
        program_data,
        authority: authority_in(&program_data, &data_account.data)?,
        rent: data_account.lamports,
    }))
}

/// Who can upgrade `id`, or `None` if it's immutable. A closed or missing program is an error.
pub fn upgrade_authority(client: &RpcClient, id: Pubkey) -> Result<Option<Pubkey>> {
    match read(client, id)? {
        ProgramState::Deployed(program) => Ok(program.authority),
        ProgramState::Closed => Err(Error::invalid(format!("{id} has been closed"))),
        ProgramState::Absent => Err(Error::invalid(format!("no program is deployed at {id}"))),
    }
}

fn authority_in(program_data: &Pubkey, data: &[u8]) -> Result<Option<Pubkey>> {
    // Decode only the metadata at the start; the program's bytes follow it.
    let metadata = data
        .get(..UpgradeableLoaderState::size_of_programdata_metadata())
        .ok_or_else(|| Error::invalid(format!("{program_data} is too short to be ProgramData")))?;
    match bincode::deserialize(metadata) {
        Ok(UpgradeableLoaderState::ProgramData {
            upgrade_authority_address,
            ..
        }) => Ok(upgrade_authority_address),
        _ => Err(Error::invalid(format!("{program_data} is not ProgramData"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authority_is_read_from_the_metadata_prefix_only() {
        let authority = Pubkey::new_unique();
        let mut data = bincode::serialize(&UpgradeableLoaderState::ProgramData {
            slot: 7,
            upgrade_authority_address: Some(authority),
        })
        .unwrap();
        data.resize(UpgradeableLoaderState::size_of_programdata_metadata(), 0);
        data.extend_from_slice(&[0xAA; 64]);

        assert_eq!(
            authority_in(&Pubkey::new_unique(), &data).unwrap(),
            Some(authority)
        );
    }

    #[test]
    fn an_account_too_short_for_program_data_is_an_error() {
        assert!(authority_in(&Pubkey::new_unique(), &[3, 0, 0]).is_err());
    }
}
