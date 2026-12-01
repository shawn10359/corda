//! The keys a deployment needs, where each one is stored, and what the pipeline
//! is told about it.
//!
//! A role's Secret name and the entry inside it are part of the contract with
//! the services that mount them, so they are fixed here rather than configured.
//! The address key is what the published ConfigMap calls the role, and is how
//! the initialize phase finds an address for a key it never reads.

use anchor_lang::prelude::Pubkey;
use solana_keypair::{Keypair, Signer};

use crate::cluster::Cluster;
use crate::error::{Error, Result};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// Signs `initialize_vault` and pays for everything the initialize phase
    /// creates. Ephemeral by default — swept and, when the deployment names a
    /// lasting holder, deleted at the end of the run.
    InitAuthority,
    /// The only key the vault accepts deposit attestations from; mounted by
    /// investor-gateway.
    ComplianceAuthority,
    /// Signs the two vToken whitelist instructions; mounted by curator-backend. The KYC webhook
    /// submits them unattended, so there is no operator to carry them to a custody wallet.
    VtokenWhitelistSigner,
    /// The one key the running services pay transaction fees and account rent
    /// from; mounted by both backends. The initialize phase records it as the
    /// vault's rent destination, so what it fronts comes back to it.
    ProtocolPayer,
    /// Grants and revokes rbac permissions. This is used after deployment and so is deleted. The
    /// key itself is imported in from the build agent where it's archived it needs to be used to
    /// sign the rotation to a Squad.
    RbacAdmin,
    /// Advances the durable nonce behind every custody-signed instruction and
    /// every investor deposit and redemption; mounted by both backends. Deliberately not a custody address: whoever
    /// holds this can invalidate a pending custody approval by advancing its
    /// nonce, but cannot authorize anything, because the proxy still requires
    /// the custody signature.
    NonceAuthority,
    VtokenWrapperAdmin,
    StablecoinWrapperAdmin,
    /// A vToken mint keypair the deploy supplies, such as a vanity address. Deleted once the
    /// mint exists.
    VtokenMint,
}

impl Role {
    /// Every role the keygen phase provisions. All of them, every run: a key this
    /// phase can create but not read is one an operator has to delete to rotate,
    /// so there is nothing for a caller to choose.
    pub const PERSISTENT: [Role; 7] = [
        Role::InitAuthority,
        Role::ComplianceAuthority,
        Role::VtokenWhitelistSigner,
        Role::ProtocolPayer,
        Role::NonceAuthority,
        Role::VtokenWrapperAdmin,
        Role::StablecoinWrapperAdmin,
    ];

    pub const fn secret(self) -> &'static str {
        match self {
            Role::InitAuthority => "init-authority",
            Role::ComplianceAuthority => "investor-gateway-signer",
            Role::VtokenWhitelistSigner => "vtoken-whitelist-signer",
            Role::ProtocolPayer => "protocol-payer",
            Role::RbacAdmin => "rbac-admin",
            Role::NonceAuthority => "curator-backend-nonce-authority",
            Role::VtokenWrapperAdmin => "vtoken-wrapper-admin",
            Role::StablecoinWrapperAdmin => "stablecoin-wrapper-admin",
            Role::VtokenMint => "vtoken-mint",
        }
    }

    /// The entry inside the Secret. `investor-gateway` and `curator-backend`
    /// mount these paths by name.
    pub const fn entry(self) -> &'static str {
        match self {
            Role::InitAuthority => "init-authority.json",
            Role::ComplianceAuthority => "compliance-authority.json",
            Role::VtokenWhitelistSigner => "vtoken-whitelist-signer.json",
            Role::ProtocolPayer => "payer.json",
            Role::RbacAdmin => "rbac-admin.json",
            Role::NonceAuthority => "nonce-authority.json",
            Role::VtokenWrapperAdmin => "vtoken-wrapper-admin.json",
            Role::StablecoinWrapperAdmin => "stablecoin-wrapper-admin.json",
            Role::VtokenMint => "vtoken-mint.json",
        }
    }

    pub fn address_key(self) -> String {
        self.entry().trim_end_matches(".json").to_owned()
    }
}

/// What provisioning one role did.
pub enum Provisioned {
    Created(Pubkey),
    /// The Secret was already there. Its contents stay unread — the keygen
    /// ServiceAccount cannot read a keypair Secret, deliberately — so the
    /// address has to come from the addresses ConfigMap of the run that created
    /// it.
    Kept,
}

/// Generate `role`'s key and store it, or leave an existing one alone.
pub fn provision(cluster: &Cluster, role: Role) -> Result<Provisioned> {
    let keypair = Keypair::new();
    let created = cluster.create_secret(role.secret(), role.entry(), encode(&keypair))?;
    if created {
        Ok(Provisioned::Created(keypair.pubkey()))
    } else {
        Ok(Provisioned::Kept)
    }
}

pub fn read(cluster: &Cluster, role: Role) -> Result<Keypair> {
    let stored = cluster.read_secret(role.secret(), role.entry())?;
    decode(&stored).map_err(|e| {
        Error::precondition(format!(
            "secret {}/{} is not a keypair: {e}",
            role.secret(),
            role.entry()
        ))
    })
}

/// A keypair in the JSON byte-array form `solana-keygen` writes, which is what
/// every consumer of these Secrets expects to mount.
pub fn encode(keypair: &Keypair) -> Vec<u8> {
    serde_json::to_vec(&keypair.to_bytes().to_vec()).expect("64 bytes serialize")
}

pub fn decode(bytes: &[u8]) -> std::result::Result<Keypair, String> {
    let numbers: Vec<u8> = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    Keypair::try_from(numbers.as_slice()).map_err(|e| e.to_string())
}

/// The deploy authority, as `solana-keygen` wrote it onto the agent's disk. The
/// Secrets this module writes go through [`encode`] and [`decode`] instead, since
/// those are bytes rather than a path.
pub fn read_from_file(path: &std::path::Path) -> Result<Keypair> {
    solana_keypair::read_keypair_file(path)
        .map_err(|e| Error::precondition(format!("read keypair {}: {e}", path.display())))
}
