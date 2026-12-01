//! The squads file `squads-creation` writes, such as `deployment/squads/mainnet-prod.json`, listing
//! each squad it created.

use std::fs;
use std::path::Path;

use anchor_lang::prelude::Pubkey;
use derive_more::{Deref, From};
use serde::{Deserialize, Serialize};
use serde_with::{serde_as, DisplayFromStr};
use solana_common::json::{self, Base58Pubkey};
use solana_signature::Signature;

#[serde_as]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SquadsFileEntry {
    pub name: String,
    pub create_key: Base58Pubkey,
    pub multisig: Base58Pubkey,
    /// The multisig's vault 0, which is the address the squad acts as on chain.
    pub vault: Base58Pubkey,
    /// The transaction that created the multisig.
    #[serde_as(as = "DisplayFromStr")]
    pub create_signature: Signature,
}

#[derive(Debug, Clone, Default, From, Deref, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SquadsFile(Vec<SquadsFileEntry>);

impl SquadsFile {
    pub fn read(path: &Path) -> Result<Self, String> {
        let text = fs::read_to_string(path)
            .map_err(|error| format!("read {}: {error}", path.display()))?;
        json::from_str(&text).map_err(|error| format!("parse {}: {error}", path.display()))
    }

    pub fn write(&self, path: &Path) -> Result<(), String> {
        let json = serde_json::to_string_pretty(self)
            .map_err(|error| format!("serialize the squads file: {error}"))?;
        fs::write(path, json).map_err(|error| format!("write {}: {error}", path.display()))
    }

    pub fn by_name(&self, name: &str) -> Option<&SquadsFileEntry> {
        self.iter().find(|squad| squad.name == name)
    }

    pub fn by_multisig(&self, multisig: Pubkey) -> Option<&SquadsFileEntry> {
        self.iter().find(|squad| *squad.multisig == multisig)
    }
}

#[cfg(test)]
mod tests {
    use anchor_lang::prelude::pubkey;

    use super::*;

    #[test]
    fn reads_the_mainnet_prod_squads_file() {
        let path =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../deployment/squads/mainnet-prod.json");
        let squads_file = SquadsFile::read(&path).unwrap();
        let squad = squads_file.by_name("DFNS RBAC Admin Squad").unwrap();
        assert_eq!(
            *squad.multisig,
            pubkey!("63LMVz8ht3gJnEmzRL6TRAJV7QSbACb2xjk2uNPiAzQA")
        );
        assert_eq!(
            *squad.vault,
            pubkey!("3VMSpWqmtcuCWrenPnQB2AG5ePV85SV8Dy3zqsKWmGko")
        );
    }
}
