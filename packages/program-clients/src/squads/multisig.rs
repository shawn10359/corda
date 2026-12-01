use std::ops::BitOr;

use super::squads_multisig;
use anchor_lang::prelude::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use squads_multisig::accounts::{Multisig, ProgramConfig};
use squads_multisig::types::Permissions;

impl Multisig {
    /// Decode a multisig account's data.
    pub fn decode(data: &[u8]) -> Result<Self, String> {
        use anchor_lang::AccountDeserialize;
        Self::try_deserialize(&mut &data[..])
            .map_err(|error| format!("not a Squads multisig: {error}"))
    }

    /// Read and decode the multisig account at `multisig`.
    pub fn fetch(client: &RpcClient, multisig: Pubkey) -> Result<Self, String> {
        let account = client
            .get_account(&multisig)
            .map_err(|e| format!("read multisig {multisig}: {e}"))?;
        Self::decode(&account.data).map_err(|e| format!("{multisig} {e}"))
    }

    /// The member holding `key`.
    pub fn member(&self, key: Pubkey) -> Option<&squads_multisig::types::Member> {
        self.members.iter().find(|member| member.key == key)
    }

    /// Why `proposer` cannot open a proposal here, or `Ok` when it can.
    pub fn check_can_propose(&self, proposer: Pubkey) -> Result<(), String> {
        let Some(member) = self.member(proposer) else {
            return Err(format!("{proposer} is not a member"));
        };
        if !member.permissions.has(Permissions::INITIATE) {
            return Err(format!(
                "{proposer} is a member but cannot propose (permission mask {:#010b}); it needs \
                 the Initiate permission",
                member.permissions.mask
            ));
        }
        Ok(())
    }
}

impl ProgramConfig {
    /// Decode the program's `ProgramConfig` account data.
    pub fn decode(data: &[u8]) -> Result<Self, String> {
        use anchor_lang::AccountDeserialize;
        Self::try_deserialize(&mut &data[..])
            .map_err(|error| format!("not a Squads ProgramConfig: {error}"))
    }
}

/// The bits are those of the `Permission` enum in the program's source, which the IDL leaves out
/// because no instruction or account uses it.
impl Permissions {
    /// May create proposals.
    pub const INITIATE: Permissions = Permissions { mask: 1 << 0 };
    /// May approve or reject them.
    pub const VOTE: Permissions = Permissions { mask: 1 << 1 };
    /// May execute one that reached its threshold.
    pub const EXECUTE: Permissions = Permissions { mask: 1 << 2 };
    pub const ALL: Permissions = Permissions {
        mask: Self::INITIATE.mask | Self::VOTE.mask | Self::EXECUTE.mask,
    };

    /// Whether every permission in `other` is held.
    pub fn has(&self, other: Permissions) -> bool {
        self.mask & other.mask == other.mask
    }
}

impl PartialEq for Permissions {
    fn eq(&self, other: &Permissions) -> bool {
        self.mask == other.mask
    }
}

impl Eq for Permissions {}

impl BitOr for Permissions {
    type Output = Permissions;

    fn bitor(self, other: Permissions) -> Permissions {
        Permissions {
            mask: self.mask | other.mask,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A multisig holding exactly these members. Every other field is inert here — only
    /// `members` is read by what these tests exercise.
    fn multisig_of(members: &[(Pubkey, Permissions)]) -> Multisig {
        Multisig {
            create_key: Pubkey::new_unique(),
            config_authority: Pubkey::new_unique(),
            threshold: 2,
            time_lock: 0,
            transaction_index: 0,
            stale_transaction_index: 0,
            rent_collector: None,
            bump: 255,
            members: members
                .iter()
                .map(|&(key, permissions)| squads_multisig::types::Member { key, permissions })
                .collect(),
        }
    }

    #[test]
    fn has_requires_every_permission_asked_for() {
        let vote_execute = Permissions::VOTE | Permissions::EXECUTE;
        assert!(vote_execute.has(Permissions::VOTE));
        assert!(vote_execute.has(Permissions::EXECUTE));
        assert!(!vote_execute.has(Permissions::INITIATE));
        assert!(!vote_execute.has(Permissions::ALL));
        assert!(Permissions::ALL.has(Permissions::INITIATE | vote_execute));
    }

    #[test]
    fn a_proposer_outside_the_multisig_is_refused() {
        let stranger = Pubkey::new_unique();
        let multisig = multisig_of(&[(Pubkey::new_unique(), Permissions::INITIATE)]);
        let error = multisig.check_can_propose(stranger).expect_err("refused");
        assert!(error.contains("not a member"), "{error}");
        assert!(multisig.member(stranger).is_none());
    }

    #[test]
    fn a_member_without_initiate_is_refused() {
        let voter = Pubkey::new_unique();
        let multisig = multisig_of(&[(voter, Permissions::VOTE | Permissions::EXECUTE)]);
        let error = multisig.check_can_propose(voter).expect_err("refused");
        assert!(error.contains("cannot propose"), "{error}");
        assert!(
            error.contains("Initiate"),
            "the fix should be named: {error}"
        );
    }

    #[test]
    fn initiate_alone_is_enough_to_propose() {
        let proposer = Pubkey::new_unique();
        let multisig = multisig_of(&[(proposer, Permissions::INITIATE)]);
        assert!(multisig.check_can_propose(proposer).is_ok());
    }

    #[test]
    fn refuses_data_that_is_not_a_multisig_account() {
        let error = Multisig::decode(&[0u8; 64]).expect_err("refused");
        assert!(error.contains("not a Squads multisig"), "{error}");
    }
}
