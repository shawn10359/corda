use anchor_lang::solana_program::{instruction::Instruction, pubkey::Pubkey};

#[derive(Debug, Clone)]
pub struct NamedSquad {
    pub name: String,
    pub key: Pubkey,
}

#[derive(Debug, Clone)]
pub struct NamedInstruction {
    /// The program's name, e.g. `RBAC`.
    pub program: String,
    /// The instruction's name, e.g. `set_vault_authority_admin`.
    pub name: String,
    pub ix: Instruction,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignerKind {
    Hardware,
    DFNS,
}

#[derive(Debug, Clone)]
pub struct NamedSigner {
    pub name: String,
    pub key: Pubkey,
    pub kind: SignerKind,
}

#[derive(Debug, Clone)]
pub struct SquadOperation {
    // If child squad exists, this is the parent squad
    pub squads: Squads,
    pub vault_ixs: Vec<NamedInstruction>,
    pub signers: Vec<NamedSigner>,
}

#[derive(Debug, Clone)]
pub struct ExecuteOnlyOperation {
    pub squad: NamedSquad,
    pub transaction_index: u64,
    pub executor: NamedSigner,
}

#[derive(Debug, Clone)]
pub enum Squads {
    SingleSquad(NamedSquad),
    NestedSquads {
        parent_squad: NamedSquad,
        child_squad: NamedSquad,
    },
}
