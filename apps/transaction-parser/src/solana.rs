//! Stable native program identities shared by decoding and schema matching.
pub(crate) const SYSTEM_PROGRAM_ID: &str = "11111111111111111111111111111111";
pub(crate) const COMPUTE_BUDGET_PROGRAM_ID: &str = "ComputeBudget111111111111111111111111111111";
pub(crate) const TOKEN_PROGRAM_ID: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
pub(crate) const TOKEN_2022_PROGRAM_ID: &str = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
pub(crate) const ASSOCIATED_TOKEN_PROGRAM_ID: &str = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

pub(crate) fn known_program(address: &str) -> Option<&'static str> {
    match address {
        SYSTEM_PROGRAM_ID => Some("System Program"),
        COMPUTE_BUDGET_PROGRAM_ID => Some("Compute Budget Program"),
        TOKEN_PROGRAM_ID => Some("SPL Token Program"),
        TOKEN_2022_PROGRAM_ID => Some("Token-2022 Program"),
        ASSOCIATED_TOKEN_PROGRAM_ID => Some("Associated Token Program"),
        "Ed25519SigVerify111111111111111111111111111" => Some("Ed25519 Signature Verification"),
        "KeccakSecp256k11111111111111111111111111111" => Some("Secp256k1 Signature Verification"),
        "Secp256r1SigVerify1111111111111111111111111" => Some("Secp256r1 Signature Verification"),
        "AddressLookupTab1e1111111111111111111111111" => Some("Address Lookup Table Program"),
        "BPFLoaderUpgradeab1e11111111111111111111111" => Some("Upgradeable BPF Loader"),
        "BPFLoader2111111111111111111111111111111111" => Some("BPF Loader"),
        "BPFLoader1111111111111111111111111111111111" => Some("Legacy BPF Loader"),
        "LoaderV411111111111111111111111111111111111" => Some("Loader v4"),
        "NativeLoader1111111111111111111111111111111" => Some("Native Loader"),
        "Stake11111111111111111111111111111111111111" => Some("Stake Program"),
        "Vote111111111111111111111111111111111111111" => Some("Vote Program"),
        "Config1111111111111111111111111111111111111" => Some("Config Program"),
        "Feature111111111111111111111111111111111111" => Some("Feature Program"),
        "ZkTokenProof1111111111111111111111111111111" => Some("ZK Token Proof Program"),
        "ZkE1Gama1Proof11111111111111111111111111111" => Some("ZK ElGamal Proof Program"),
        "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" => Some("Memo Program"),
        "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo" => Some("Legacy Memo Program"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognizes_canonical_solana_program_ids() {
        assert_eq!(known_program(TOKEN_PROGRAM_ID), Some("SPL Token Program"));
        assert_eq!(
            known_program(TOKEN_2022_PROGRAM_ID),
            Some("Token-2022 Program")
        );
        assert_eq!(
            known_program(ASSOCIATED_TOKEN_PROGRAM_ID),
            Some("Associated Token Program")
        );
    }
}
