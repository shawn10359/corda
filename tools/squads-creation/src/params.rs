use anchor_lang::prelude::Pubkey;
use solana_keypair::Keypair;

use crate::leaves::Leaves;

const HOUR_IN_S: u32 = 60 * 60;
const WEEK_IN_S: u32 = 7 * 24 * HOUR_IN_S;

pub struct SquadParams<M> {
    pub name: String,
    pub is_config_authority: bool,
    pub threshold: u16,
    pub members: Vec<M>,
    pub time_lock: u32,
    pub create_key: Keypair,
}
type FlatSquadParams = SquadParams<Pubkey>;
type NestedSquadParams = SquadParams<usize>;

pub struct AllSquadsParams {
    pub flat: Vec<FlatSquadParams>,
    pub nested: Vec<NestedSquadParams>,
}

impl AllSquadsParams {
    pub fn from_leaves(leaves: Leaves) -> Self {
        let dr_keys = leaves.dr_keys();
        let dr_threshold = dr_keys.len().min(3) as u16;
        AllSquadsParams {
            flat: vec![
                // Disaster Recovery Squad - members are all hardware wallets
                // Quorum 3 of N (N of N when fewer than 3 DR keys are given)
                // Is the config authority of every other squad
                // Has no config authority of its own
                // Has no time lock
                FlatSquadParams {
                    name: "Disaster Recovery Squad".to_string(),
                    is_config_authority: true,
                    threshold: dr_threshold,
                    members: dr_keys,
                    time_lock: 0,
                    create_key: Keypair::new(),
                },
                // DFNS RBAC Admin Squad
                // Quorum 1 of 1
                // 1 week time lock
                FlatSquadParams {
                    name: "DFNS RBAC Admin Squad".to_string(),
                    is_config_authority: false,
                    threshold: 1,
                    members: vec![*leaves.dfns_rbac_admin],
                    time_lock: WEEK_IN_S,
                    create_key: Keypair::new(),
                },
                // DFNS Upgrade Authority Squad
                // Quorum 1 of 1
                // 1 week time lock
                FlatSquadParams {
                    name: "DFNS Upgrade Authority Squad".to_string(),
                    is_config_authority: false,
                    threshold: 1,
                    members: vec![*leaves.dfns_upgrade_auth],
                    time_lock: WEEK_IN_S,
                    create_key: Keypair::new(),
                },
                // DFNS Vault Init Authority Squad
                // Quorum 1 of 1
                // 1 hour time lock
                FlatSquadParams {
                    name: "DFNS Vault Init Authority Squad".to_string(),
                    is_config_authority: false,
                    threshold: 1,
                    members: vec![*leaves.dfns_vault_init_auth],
                    time_lock: HOUR_IN_S,
                    create_key: Keypair::new(),
                },
                // DFNS Operators Squad (Slow)
                // Quorum 1 of 1
                // 72 hour time lock
                FlatSquadParams {
                    name: "DFNS Operators Squad (Slow)".to_string(),
                    is_config_authority: false,
                    threshold: 1,
                    members: vec![*leaves.dfns_operators],
                    time_lock: 72 * HOUR_IN_S,
                    create_key: Keypair::new(),
                },
                // DFNS Operators Squad (Medium)
                // Quorum 1 of 1
                // 24 hour time lock
                FlatSquadParams {
                    name: "DFNS Operators Squad (Medium)".to_string(),
                    is_config_authority: false,
                    threshold: 1,
                    members: vec![*leaves.dfns_operators],
                    time_lock: 24 * HOUR_IN_S,
                    create_key: Keypair::new(),
                },
                // DFNS Operators Squad (Fast)
                // Quorum 1 of 1
                // 1 hour time lock
                FlatSquadParams {
                    name: "DFNS Operators Squad (Fast)".to_string(),
                    is_config_authority: false,
                    threshold: 1,
                    members: vec![*leaves.dfns_operators],
                    time_lock: HOUR_IN_S,
                    create_key: Keypair::new(),
                },
            ],
            nested: vec![
                // RBAC Admin Parent Squad
                // Members: Disaster Recovery Squad and DFNS RBAC Admin Squad
                // No time lock
                NestedSquadParams {
                    name: "RBAC Admin Parent Squad".to_string(),
                    is_config_authority: false,
                    threshold: 1,
                    members: vec![0, 1],
                    time_lock: 0,
                    create_key: Keypair::new(),
                },
                // Upgrade Authority Parent Squad
                // Members: Disaster Recovery Squad and DFNS Upgrade Authority Squad
                // No time lock
                NestedSquadParams {
                    name: "Upgrade Authority Parent Squad".to_string(),
                    is_config_authority: false,
                    threshold: 1,
                    members: vec![0, 2],
                    time_lock: 0,
                    create_key: Keypair::new(),
                },
                // Vault Init Authority Parent Squad
                // Members: Disaster Recovery Squad and DFNS Vault Init Authority Squad
                // No time lock
                NestedSquadParams {
                    name: "Vault Init Authority Parent Squad".to_string(),
                    is_config_authority: false,
                    threshold: 1,
                    members: vec![0, 3],
                    time_lock: 0,
                    create_key: Keypair::new(),
                },
            ],
        }
    }
}
