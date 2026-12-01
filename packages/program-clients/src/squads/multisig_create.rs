//! `multisig_create_v2` — creates a new Squads multisig.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{InstructionData, ToAccountMetas};

use super::{multisig_pda, program_config_pda, squads_multisig, PROGRAM_ID};

#[derive(Debug, Clone, Copy)]
pub struct MultisigCreateRequest {
    /// Signs and pays for the accounts this creates, and becomes the
    /// multisig's sole member until a later `config_transaction` changes
    /// membership.
    pub creator: Pubkey,
    /// An ephemeral signer that seeds the multisig's PDA, required only to
    /// stop someone else from front-running the address with their own
    /// `create_key`. It holds no role once this instruction lands.
    pub create_key: Pubkey,
    /// Where the creation fee goes — the `treasury` field of the program's
    /// `ProgramConfig` account (see [`super::program_config_pda`]). On-chain
    /// state, not a PDA, so it cannot be derived here and must be read first.
    pub treasury: Pubkey,
}

pub fn multisig_create_v2(
    request: &MultisigCreateRequest,
    args: squads_multisig::types::MultisigCreateArgsV2,
) -> Instruction {
    let accounts = squads_multisig::client::accounts::MultisigCreateV2 {
        program_config: program_config_pda(),
        treasury: request.treasury,
        multisig: multisig_pda(request.create_key),
        create_key: request.create_key,
        creator: request.creator,
        system_program: anchor_lang::system_program::ID,
    };
    let args = squads_multisig::client::args::MultisigCreateV2 { args };
    Instruction {
        program_id: PROGRAM_ID,
        accounts: accounts.to_account_metas(None),
        data: args.data(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use squads_multisig::types::Permissions;

    fn request() -> MultisigCreateRequest {
        MultisigCreateRequest {
            creator: Pubkey::new_unique(),
            create_key: Pubkey::new_unique(),
            treasury: Pubkey::new_unique(),
        }
    }

    fn args(creator: Pubkey) -> squads_multisig::types::MultisigCreateArgsV2 {
        squads_multisig::types::MultisigCreateArgsV2 {
            config_authority: None,
            threshold: 1,
            members: vec![squads_multisig::types::Member {
                key: creator,
                permissions: Permissions::ALL,
            }],
            time_lock: 0,
            rent_collector: None,
            memo: None,
        }
    }

    /// The instruction targets the deployed program with the right
    /// discriminator, not whatever the legacy IDL happened to say.
    #[test]
    fn uses_the_deployed_program_and_discriminator() {
        use sha2::{Digest, Sha256};

        let request = request();
        let instruction = multisig_create_v2(&request, args(request.creator));

        assert_eq!(instruction.program_id, PROGRAM_ID);
        let expected = Sha256::digest("global:multisig_create_v2".as_bytes());
        assert_eq!(instruction.data[..8], expected[..8]);
    }

    /// The accounts each carry the role the program expects — a writable/signer
    /// flag in the wrong place is rejected by the runtime, not the compiler.
    #[test]
    fn account_roles_match_the_program() {
        let request = request();
        let instruction = multisig_create_v2(&request, args(request.creator));

        let find = |pubkey: Pubkey| {
            instruction
                .accounts
                .iter()
                .find(|account| account.pubkey == pubkey)
                .unwrap_or_else(|| panic!("{pubkey} present in the account list"))
        };

        let creator = find(request.creator);
        assert!(creator.is_signer, "creator signs to pay and to authorize");
        assert!(creator.is_writable, "creator is debited the creation fee");

        let create_key = find(request.create_key);
        assert!(create_key.is_signer, "create_key proves it isn't front-run");
        assert!(
            !create_key.is_writable,
            "create_key holds no funds or state"
        );

        let treasury = find(request.treasury);
        assert!(treasury.is_writable, "the creation fee lands here");

        let multisig = find(multisig_pda(request.create_key));
        assert!(
            multisig.is_writable,
            "multisig account is created by this instruction"
        );

        let program_config = find(program_config_pda());
        assert!(
            !program_config.is_writable,
            "reading the config's treasury does not modify it"
        );
    }

    /// A different `create_key` seeds a different multisig, so two calls never
    /// collide on the same account.
    #[test]
    fn a_different_create_key_targets_a_different_multisig() {
        let first = request();
        let second = MultisigCreateRequest {
            create_key: Pubkey::new_unique(),
            ..first
        };

        let multisig_a = multisig_pda(first.create_key);
        let multisig_b = multisig_pda(second.create_key);
        assert_ne!(multisig_a, multisig_b);
    }

    /// `args` is carried into the instruction verbatim — a caller passing a
    /// different threshold or membership must see it land unchanged.
    #[test]
    fn args_are_carried_verbatim() {
        let request = request();
        let args = squads_multisig::types::MultisigCreateArgsV2 {
            config_authority: Some(Pubkey::new_unique()),
            threshold: 2,
            members: vec![
                squads_multisig::types::Member {
                    key: request.creator,
                    permissions: Permissions::INITIATE,
                },
                squads_multisig::types::Member {
                    key: Pubkey::new_unique(),
                    permissions: Permissions::VOTE | Permissions::EXECUTE,
                },
            ],
            time_lock: 3600,
            rent_collector: Some(Pubkey::new_unique()),
            memo: Some("test memo".to_string()),
        };

        let instruction = multisig_create_v2(&request, args.clone());
        let decoded = <squads_multisig::client::args::MultisigCreateV2 as anchor_lang::AnchorDeserialize>::try_from_slice(
            &instruction.data[8..],
        )
        .expect("args decode")
        .args;

        // `MultisigCreateArgsV2` has no `PartialEq` (it's generated from the
        // vendored IDL), so compare field by field.
        assert_eq!(decoded.config_authority, args.config_authority);
        assert_eq!(decoded.threshold, args.threshold);
        assert_eq!(decoded.members.len(), args.members.len());
        for (decoded, expected) in decoded.members.iter().zip(&args.members) {
            assert_eq!(decoded.key, expected.key);
            assert_eq!(decoded.permissions, expected.permissions);
        }
        assert_eq!(decoded.time_lock, args.time_lock);
        assert_eq!(decoded.rent_collector, args.rent_collector);
        assert_eq!(decoded.memo, args.memo);
    }
}
