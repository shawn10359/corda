//! The JSON provides the leaf node pubkeys (DR and DFNS keys) for the Squads governance tree creation.

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use anchor_lang::prelude::Pubkey;
use serde::Deserialize;
use solana_common::json::{self, Base58Pubkey};

#[derive(Debug, Deserialize)]
pub struct Leaves {
    #[serde(rename = "DR_1")]
    pub dr_key_1: Base58Pubkey,

    #[serde(rename = "DR_2")]
    pub dr_key_2: Base58Pubkey,

    #[serde(rename = "DR_3", default)]
    pub dr_key_3: Option<Base58Pubkey>,

    #[serde(rename = "DR_4", default)]
    pub dr_key_4: Option<Base58Pubkey>,

    #[serde(rename = "DR_5", default)]
    pub dr_key_5: Option<Base58Pubkey>,

    #[serde(rename = "DR_6", default)]
    pub dr_key_6: Option<Base58Pubkey>,

    #[serde(rename = "DFNS_RBAC_ADMIN")]
    pub dfns_rbac_admin: Base58Pubkey,

    #[serde(rename = "DFNS_UPGRADE_AUTHORITY")]
    pub dfns_upgrade_auth: Base58Pubkey,

    #[serde(rename = "DFNS_VAULT_INIT_AUTHORITY")]
    pub dfns_vault_init_auth: Base58Pubkey,

    #[serde(rename = "DFNS_OPERATORS")]
    pub dfns_operators: Base58Pubkey,
}

#[derive(Debug, thiserror::Error)]
pub enum LeavesError {
    #[error("could not read {path}: {source}")]
    Read {
        path: String,
        #[source]
        source: std::io::Error,
    },
    #[error("{path} is not valid config JSON: {source}")]
    Parse {
        path: String,
        #[source]
        source: json::Error,
    },
    #[error(
        "{path}: {key} appears more than once — every address in this config \
         must be distinct"
    )]
    NotDistinct { path: String, key: Pubkey },
}

impl Leaves {
    pub fn dr_keys(&self) -> Vec<Pubkey> {
        [self.dr_key_1, self.dr_key_2]
            .into_iter()
            .chain(
                [self.dr_key_3, self.dr_key_4, self.dr_key_5, self.dr_key_6]
                    .into_iter()
                    .flatten(),
            )
            .map(|key| *key)
            .collect()
    }

    pub fn load(path: &Path) -> Result<Self, LeavesError> {
        let text = fs::read_to_string(path).map_err(|source| LeavesError::Read {
            path: path.display().to_string(),
            source,
        })?;
        let leaves: Leaves = json::from_str(&text).map_err(|source| LeavesError::Parse {
            path: path.display().to_string(),
            source,
        })?;
        leaves.check_distinct(path)?;
        Ok(leaves)
    }

    fn check_distinct(&self, path: &Path) -> Result<(), LeavesError> {
        let keys = self.dr_keys().into_iter().chain([
            *self.dfns_rbac_admin,
            *self.dfns_upgrade_auth,
            *self.dfns_vault_init_auth,
            *self.dfns_operators,
        ]);
        let mut seen = HashSet::new();
        for key in keys {
            if !seen.insert(key) {
                return Err(LeavesError::NotDistinct {
                    path: path.display().to_string(),
                    key,
                });
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    const DR_1: &str = "SysvarC1ock11111111111111111111111111111111";
    const DR_2: &str = "So11111111111111111111111111111111111111112";
    const DR_3: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
    const DR_4: &str = "NativeLoader1111111111111111111111111111111";
    const DR_5: &str = "BPFLoaderUpgradeab1e11111111111111111111111";
    const DR_6: &str = "Feature111111111111111111111111111111111111";
    const RBAC_ADMIN: &str = "ComputeBudget111111111111111111111111111111";
    const UPGRADE_AUTH: &str = "Vote111111111111111111111111111111111111111";
    const VAULT_INIT_AUTH: &str = "Stake11111111111111111111111111111111111111";
    const OPERATORS: &str = "Config1111111111111111111111111111111111111";

    /// All ten leaves distinct except `dr_1`, so a caller can pass a
    /// duplicate to exercise [`LeavesError::NotDistinct`].
    fn leaves_json(dr_1: &str) -> String {
        format!(
            r#"{{
                "DR_1": "{dr_1}",
                "DR_2": "{DR_2}",
                "DR_3": "{DR_3}",
                "DR_4": "{DR_4}",
                "DR_5": "{DR_5}",
                "DR_6": "{DR_6}",
                "DFNS_RBAC_ADMIN": "{RBAC_ADMIN}",
                "DFNS_UPGRADE_AUTHORITY": "{UPGRADE_AUTH}",
                "DFNS_VAULT_INIT_AUTHORITY": "{VAULT_INIT_AUTH}",
                "DFNS_OPERATORS": "{OPERATORS}"
            }}"#
        )
    }

    fn write_leaves(dir: &Path, json: &str) -> PathBuf {
        let path = dir.join("leaves.json");
        fs::write(&path, json).expect("write leaves.json");
        path
    }

    #[test]
    fn loads_distinct_keys() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write_leaves(dir.path(), &leaves_json(DR_1));

        let leaves = Leaves::load(&path).expect("valid leaves file");

        assert_eq!(leaves.dr_key_1, DR_1.parse().unwrap());
        assert_eq!(leaves.dr_key_2, DR_2.parse().unwrap());
        assert_eq!(leaves.dr_key_3, Some(DR_3.parse().unwrap()));
        assert_eq!(leaves.dr_key_4, Some(DR_4.parse().unwrap()));
        assert_eq!(leaves.dr_key_5, Some(DR_5.parse().unwrap()));
        assert_eq!(leaves.dr_key_6, Some(DR_6.parse().unwrap()));
        assert_eq!(leaves.dfns_rbac_admin, RBAC_ADMIN.parse().unwrap());
        assert_eq!(leaves.dfns_upgrade_auth, UPGRADE_AUTH.parse().unwrap());
        assert_eq!(
            leaves.dfns_vault_init_auth,
            VAULT_INIT_AUTH.parse().unwrap()
        );
        assert_eq!(leaves.dfns_operators, OPERATORS.parse().unwrap());
    }

    #[test]
    fn dr_3_to_6_are_optional() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write_leaves(
            dir.path(),
            &format!(
                r#"{{
                    "DR_1": "{DR_1}",
                    "DR_2": "{DR_2}",
                    "DR_4": "{DR_4}",
                    "DFNS_RBAC_ADMIN": "{RBAC_ADMIN}",
                    "DFNS_UPGRADE_AUTHORITY": "{UPGRADE_AUTH}",
                    "DFNS_VAULT_INIT_AUTHORITY": "{VAULT_INIT_AUTH}",
                    "DFNS_OPERATORS": "{OPERATORS}"
                }}"#
            ),
        );

        let leaves = Leaves::load(&path).expect("valid leaves file");

        assert_eq!(leaves.dr_key_3, None);
        assert_eq!(leaves.dr_key_5, None);
        assert_eq!(leaves.dr_key_6, None);
        assert_eq!(
            leaves.dr_keys(),
            vec![
                DR_1.parse().unwrap(),
                DR_2.parse().unwrap(),
                DR_4.parse().unwrap()
            ]
        );
    }

    #[test]
    fn rejects_duplicate_keys() {
        let dir = tempfile::tempdir().expect("tempdir");
        // dr_1 duplicates OPERATORS, so every other leaf stays distinct.
        let path = write_leaves(dir.path(), &leaves_json(OPERATORS));

        let err = Leaves::load(&path).expect_err("duplicate address must be rejected");

        assert!(matches!(err, LeavesError::NotDistinct { .. }), "{err}");
    }

    #[test]
    fn rejects_invalid_pubkey() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = write_leaves(dir.path(), &leaves_json("not-a-pubkey"));

        let err = Leaves::load(&path).expect_err("malformed pubkey must be rejected");

        assert!(matches!(err, LeavesError::Parse { .. }), "{err}");
    }

    #[test]
    fn rejects_missing_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("does-not-exist.json");

        let err = Leaves::load(&path).expect_err("missing file must be rejected");

        assert!(matches!(err, LeavesError::Read { .. }), "{err}");
    }
}
