use std::collections::HashSet;

use anchor_lang::solana_program::{instruction::Instruction, pubkey::Pubkey};
use program_clients::squads::accounts::Multisig;
use program_clients::squads::types::Permissions;

pub(crate) fn validate_vault_ixs_expected_signer(
    vault_ixs: &[Instruction],
    vault: Pubkey,
) -> Result<(), String> {
    if vault_ixs.is_empty() {
        return Err(format!("no instructions for vault {vault} to execute"));
    }
    let is_vault_a_signer = vault_ixs.iter().any(|ix| {
        ix.accounts
            .iter()
            .any(|meta| meta.is_signer && meta.pubkey == vault)
    });
    if !is_vault_a_signer {
        return Err(format!(
            "vault {vault} is not a signer in any of the vault instructions"
        ));
    }
    Ok(())
}

pub(crate) fn validate_squad_signers(
    multisig_data: &Multisig,
    signers: &[Pubkey],
) -> Result<(Pubkey, Pubkey), String> {
    let (first, last) = validate_signers_count(signers, multisig_data.threshold)?;
    validate_signers_uniqueness_and_membership(multisig_data, signers)?;
    validate_signers_permissions(multisig_data, signers, first, last)?;
    Ok((first, last))
}

fn validate_signers_count(signers: &[Pubkey], threshold: u16) -> Result<(Pubkey, Pubkey), String> {
    let (Some(&first), Some(&last)) = (signers.first(), signers.last()) else {
        return Err("no signers provided".to_string());
    };
    let signer_count = signers.len();
    if signer_count < threshold as usize {
        return Err(format!(
            "{signer_count} signers cannot meet the squad's threshold of {threshold}",
        ));
    }
    Ok((first, last))
}

fn validate_signers_uniqueness_and_membership(
    multisig_data: &Multisig,
    signers: &[Pubkey],
) -> Result<(), String> {
    let mut seen = HashSet::new();
    for &key in signers {
        if !seen.insert(key) {
            return Err(format!("{key} appears more than once in signers"));
        }
        if multisig_data.member(key).is_none() {
            return Err(format!("{key} is not a member of the squad"));
        }
    }
    Ok(())
}

fn validate_signers_permissions(
    multisig_data: &Multisig,
    signers: &[Pubkey],
    first: Pubkey,
    last: Pubkey,
) -> Result<(), String> {
    if !multisig_data
        .member(first)
        .is_some_and(|member| member.permissions.has(Permissions::INITIATE))
    {
        return Err(format!("{first} is the first signer but cannot propose"));
    }
    if !multisig_data
        .member(last)
        .is_some_and(|member| member.permissions.has(Permissions::EXECUTE))
    {
        return Err(format!("{last} is the last signer but cannot execute"));
    }
    if let Some(non_voter) = signers.iter().find(|&&signer| {
        multisig_data
            .member(signer)
            .is_some_and(|member| !member.permissions.has(Permissions::VOTE))
    }) {
        return Err(format!("{non_voter} cannot vote"));
    }
    Ok(())
}

pub(crate) fn validate_parent_multisig(
    parent_multisig_data: &Multisig,
    child_vault: Pubkey,
) -> Result<(), String> {
    if parent_multisig_data.threshold != 1 {
        return Err("parent squad of a nested operation must have threshold 1".to_string());
    }
    if parent_multisig_data.time_lock != 0 {
        return Err("parent squad of a nested operation must not have a time lock".to_string());
    }
    let is_child_vault_member = parent_multisig_data
        .members
        .iter()
        .any(|member| member.key == child_vault);
    if !is_child_vault_member {
        return Err(format!(
            "child vault {child_vault} is not a member of the parent squad"
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use anchor_lang::solana_program::instruction::AccountMeta;
    use program_clients::squads::types::Member;

    use super::*;

    /// A multisig holding exactly these members at this threshold. The other fields
    /// are inert except `time_lock`, which only `validate_parent_multisig` reads.
    fn multisig_of(members: &[(Pubkey, Permissions)], threshold: u16) -> Multisig {
        Multisig {
            create_key: Pubkey::new_unique(),
            config_authority: Pubkey::new_unique(),
            threshold,
            time_lock: 0,
            transaction_index: 0,
            stale_transaction_index: 0,
            rent_collector: None,
            bump: 255,
            members: members
                .iter()
                .map(|&(key, permissions)| Member { key, permissions })
                .collect(),
        }
    }

    fn instruction_with(accounts: Vec<AccountMeta>) -> Instruction {
        Instruction {
            program_id: Pubkey::new_unique(),
            accounts,
            data: vec![],
        }
    }

    #[test]
    fn vault_ixs_signed_by_the_vault_pass() {
        let vault = Pubkey::new_unique();
        let ixs = [
            instruction_with(vec![AccountMeta::new(Pubkey::new_unique(), false)]),
            instruction_with(vec![AccountMeta::new(vault, true)]),
        ];
        validate_vault_ixs_expected_signer(&ixs, vault).expect("vault signs the second ix");
    }

    #[test]
    fn no_vault_ixs_are_refused() {
        let error =
            validate_vault_ixs_expected_signer(&[], Pubkey::new_unique()).expect_err("refused");
        assert!(error.contains("no instructions"), "{error}");
    }

    #[test]
    fn vault_ixs_that_only_reference_the_vault_unsigned_are_refused() {
        let vault = Pubkey::new_unique();
        let ixs = [instruction_with(vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(Pubkey::new_unique(), true),
        ])];
        let error = validate_vault_ixs_expected_signer(&ixs, vault).expect_err("refused");
        assert!(error.contains("not a signer"), "{error}");
    }

    #[test]
    fn signers_meeting_the_threshold_return_the_proposer_and_executor() {
        let (proposer, voter, executor) = (
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
        );
        let multisig = multisig_of(
            &[
                (proposer, Permissions::INITIATE | Permissions::VOTE),
                (voter, Permissions::VOTE),
                (executor, Permissions::VOTE | Permissions::EXECUTE),
            ],
            3,
        );
        let roles = validate_squad_signers(&multisig, &[proposer, voter, executor])
            .expect("every signer holds its role's permissions");
        assert_eq!(roles, (proposer, executor));
    }

    #[test]
    fn a_lone_signer_both_proposes_and_executes() {
        let signer = Pubkey::new_unique();
        let multisig = multisig_of(&[(signer, Permissions::ALL)], 1);
        let roles = validate_squad_signers(&multisig, &[signer]).expect("accepted");
        assert_eq!(roles, (signer, signer));
    }

    #[test]
    fn signers_may_be_a_subset_of_the_members() {
        let (proposer, executor) = (Pubkey::new_unique(), Pubkey::new_unique());
        let multisig = multisig_of(
            &[
                (proposer, Permissions::ALL),
                (Pubkey::new_unique(), Permissions::ALL),
                (executor, Permissions::ALL),
            ],
            2,
        );
        validate_squad_signers(&multisig, &[proposer, executor])
            .expect("two of three members meet a threshold of two");
    }

    #[test]
    fn too_few_signers_for_the_threshold_are_refused() {
        let signer = Pubkey::new_unique();
        let multisig = multisig_of(
            &[
                (signer, Permissions::ALL),
                (Pubkey::new_unique(), Permissions::ALL),
            ],
            2,
        );
        let error = validate_squad_signers(&multisig, &[signer]).expect_err("refused");
        assert!(error.contains("threshold of 2"), "{error}");
    }

    #[test]
    fn a_repeated_signer_is_refused() {
        let signer = Pubkey::new_unique();
        let multisig = multisig_of(
            &[
                (signer, Permissions::ALL),
                (Pubkey::new_unique(), Permissions::ALL),
            ],
            2,
        );
        let error = validate_squad_signers(&multisig, &[signer, signer]).expect_err("refused");
        assert!(error.contains("more than once"), "{error}");
    }

    #[test]
    fn a_signer_outside_the_squad_is_refused() {
        let (member, outsider) = (Pubkey::new_unique(), Pubkey::new_unique());
        let multisig = multisig_of(&[(member, Permissions::ALL)], 1);
        let error = validate_squad_signers(&multisig, &[member, outsider]).expect_err("refused");
        assert!(
            error.contains(&format!("{outsider} is not a member")),
            "{error}"
        );
    }

    #[test]
    fn a_first_signer_without_initiate_is_refused() {
        let (proposer, executor) = (Pubkey::new_unique(), Pubkey::new_unique());
        let multisig = multisig_of(
            &[
                (proposer, Permissions::VOTE | Permissions::EXECUTE),
                (executor, Permissions::ALL),
            ],
            2,
        );
        let error = validate_squad_signers(&multisig, &[proposer, executor]).expect_err("refused");
        assert!(error.contains("cannot propose"), "{error}");
    }

    #[test]
    fn a_last_signer_without_execute_is_refused() {
        let (proposer, executor) = (Pubkey::new_unique(), Pubkey::new_unique());
        let multisig = multisig_of(
            &[
                (proposer, Permissions::ALL),
                (executor, Permissions::INITIATE | Permissions::VOTE),
            ],
            2,
        );
        let error = validate_squad_signers(&multisig, &[proposer, executor]).expect_err("refused");
        assert!(error.contains("cannot execute"), "{error}");
    }

    #[test]
    fn a_middle_signer_without_vote_is_refused() {
        let (proposer, middle, executor) = (
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
        );
        let multisig = multisig_of(
            &[
                (proposer, Permissions::ALL),
                (middle, Permissions::INITIATE | Permissions::EXECUTE),
                (executor, Permissions::ALL),
            ],
            3,
        );
        let error =
            validate_squad_signers(&multisig, &[proposer, middle, executor]).expect_err("refused");
        assert!(error.contains(&format!("{middle} cannot vote")), "{error}");
    }

    #[test]
    fn a_parent_with_threshold_one_no_time_lock_and_the_child_vault_passes() {
        let child_vault = Pubkey::new_unique();
        let parent = multisig_of(
            &[
                (child_vault, Permissions::ALL),
                (Pubkey::new_unique(), Permissions::ALL),
            ],
            1,
        );
        validate_parent_multisig(&parent, child_vault).expect("accepted");
    }

    #[test]
    fn a_parent_with_a_threshold_above_one_is_refused() {
        let child_vault = Pubkey::new_unique();
        let parent = multisig_of(
            &[
                (child_vault, Permissions::ALL),
                (Pubkey::new_unique(), Permissions::ALL),
            ],
            2,
        );
        let error = validate_parent_multisig(&parent, child_vault).expect_err("refused");
        assert!(error.contains("threshold 1"), "{error}");
    }

    #[test]
    fn a_parent_with_a_time_lock_is_refused() {
        let child_vault = Pubkey::new_unique();
        let mut parent = multisig_of(&[(child_vault, Permissions::ALL)], 1);
        parent.time_lock = 60;
        let error = validate_parent_multisig(&parent, child_vault).expect_err("refused");
        assert!(error.contains("time lock"), "{error}");
    }

    #[test]
    fn a_parent_without_the_child_vault_is_refused() {
        let child_vault = Pubkey::new_unique();
        let parent = multisig_of(&[(Pubkey::new_unique(), Permissions::ALL)], 1);
        let error = validate_parent_multisig(&parent, child_vault).expect_err("refused");
        assert!(
            error.contains("not a member of the parent squad"),
            "{error}"
        );
    }
}
