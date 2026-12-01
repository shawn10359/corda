use super::error::ContractError;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde::{Deserialize, Serialize};
use solana_common::json::{Base58Pubkey, LosslessU64};
use solana_transaction::Transaction;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WalletRequest {
    pub wallet_address: Base58Pubkey,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PauseResumeRequest {
    pub wallet_address: Base58Pubkey,
    pub deposits: bool,
    pub redemptions: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateVaultConfigRequest {
    pub wallet_address: Base58Pubkey,
    pub compliance_authority: Option<Base58Pubkey>,
    pub min_investment: Option<LosslessU64>,
    pub entry_fee_bps: Option<u16>,
    pub exit_fee_bps: Option<u16>,
    pub price_tolerance_bps: Option<u16>,
    pub fee_recipient: Option<Base58Pubkey>,
    #[serde(alias = "offboardDestination")]
    pub offramp_destination: Option<Base58Pubkey>,
    pub oracle_wrapper: Option<OracleWrapperUpdateRequest>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleWrapperUpdateRequest {
    pub oracle_wrapper_config: Base58Pubkey,
    pub price_feed: Base58Pubkey,
    pub asset_type: OracleAssetType,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OracleAssetType {
    VToken,
    Stablecoin,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSnapshotRequest {
    pub wallet_address: Base58Pubkey,
    pub snapshot_id: LosslessU64,
    /// When present, the backend creates, populates, and seals the snapshot in
    /// one transaction. Omitted for the standalone create operation.
    pub proposal_addresses: Option<Vec<Base58Pubkey>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotAccountRequest {
    pub wallet_address: Base58Pubkey,
    pub snapshot_address: Base58Pubkey,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettleDepositSnapshotRequest {
    pub wallet_address: Base58Pubkey,
    pub snapshot_address: Base58Pubkey,
    pub proposal_address: Base58Pubkey,
    pub investor_address: Option<Base58Pubkey>,
    pub investor_vtoken_account: Option<Base58Pubkey>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettleRedemptionSnapshotRequest {
    pub wallet_address: Base58Pubkey,
    pub snapshot_address: Base58Pubkey,
    pub proposal_address: Base58Pubkey,
    pub investor_address: Option<Base58Pubkey>,
    pub investor_usdc_account: Option<Base58Pubkey>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendAddToVtokenWhitelistRequest {
    pub owner_address: Base58Pubkey,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposalAccountRequest {
    pub wallet_address: Base58Pubkey,
    pub proposal_address: Base58Pubkey,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposalBatchAccountRequest {
    pub wallet_address: Base58Pubkey,
    pub proposal_addresses: Vec<Base58Pubkey>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectInvestmentRequest {
    pub wallet_address: Base58Pubkey,
    pub proposal_address: Base58Pubkey,
    pub investor_address: Base58Pubkey,
    pub investor_usdc_account: Base58Pubkey,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettleInvestmentRequest {
    pub wallet_address: Base58Pubkey,
    pub proposal_address: Base58Pubkey,
    pub investor_address: Option<Base58Pubkey>,
    pub investor_vtoken_account: Option<Base58Pubkey>,
    pub investor_vtokens: Option<LosslessU64>,
    pub deposit_snapshot_address: Option<Base58Pubkey>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettleRedemptionRequest {
    pub wallet_address: Base58Pubkey,
    pub proposal_address: Base58Pubkey,
    pub investor_address: Option<Base58Pubkey>,
    pub investor_usdc_account: Option<Base58Pubkey>,
    pub gross_stablecoin: Option<LosslessU64>,
    pub redemption_snapshot_address: Option<Base58Pubkey>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelRedemptionProposalRequest {
    pub wallet_address: Base58Pubkey,
    pub proposal_address: Base58Pubkey,
    pub investor_address: Base58Pubkey,
    pub investor_vtoken_account: Base58Pubkey,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OffsetDepositRedemptionRequest {
    pub wallet_address: Base58Pubkey,
    pub deposit_proposal_address: Base58Pubkey,
    pub redemption_proposal_address: Base58Pubkey,
    pub depositor_address: Base58Pubkey,
    pub redeemer_address: Base58Pubkey,
    pub depositor_vtoken_account: Base58Pubkey,
    pub redeemer_usdc_account: Base58Pubkey,
    pub stablecoin_amount: LosslessU64,
    pub deposit_snapshot_address: Option<Base58Pubkey>,
    pub redemption_snapshot_address: Option<Base58Pubkey>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendRemoveFromVtokenWhitelistRequest {
    pub owner_address: Base58Pubkey,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VtokenAccountRequest {
    pub wallet_address: Base58Pubkey,
    pub target_vtoken_account: Base58Pubkey,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddToSnapshotRequest {
    pub wallet_address: Base58Pubkey,
    pub snapshot_address: Base58Pubkey,
    pub proposal_addresses: Vec<Base58Pubkey>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetDepositSnapshotTotalsRequest {
    pub wallet_address: Base58Pubkey,
    pub snapshot_address: Base58Pubkey,
    pub total_vtokens_to_mint: LosslessU64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetRedemptionSnapshotTotalsRequest {
    pub wallet_address: Base58Pubkey,
    pub snapshot_address: Base58Pubkey,
    pub total_gross_stablecoin: LosslessU64,
}

/// A built, unsubmitted transaction as the contract layer passes it around.
///
/// Holds the `Transaction`, not bytes: the builders, the signer and the nonce
/// co-signer all work on it directly, and nothing here needs a wire format.
/// Encoding happens once, where it crosses the REST boundary — see
/// [`PreparedCuratorTransactionResponse`].
#[derive(Debug)]
pub struct PreparedCuratorTransaction {
    /// A transaction the backend submits itself before handing this one back.
    ///
    /// Idempotent associated token account creation, split out when a multisig
    /// cannot carry the protocol payer's signature at execution, or when adding
    /// a priority fee would push a settlement over the transaction size limit.
    /// Only the protocol payer signs this prerequisite; the main transaction
    /// retains the operation and any durable nonce. If the operation never runs,
    /// the prerequisite has only created an empty account and paid its fees/rent.
    pub prerequisite: Option<Transaction>,
    /// The deadline signed into the proxy instructions, if this is a proxy transaction.
    pub expires_at: Option<i64>,
    pub action: String,
    pub label: String,
    pub description: String,
    pub transaction: Transaction,
    pub steps: Vec<PreparedCuratorTransactionStep>,
}

#[derive(Debug)]
pub struct PreparedCuratorTransactionStep {
    pub label: String,
    pub description: String,
    pub transaction: Transaction,
}

/// [`PreparedCuratorTransaction`] as the HTTP routes return it: the transaction
/// base64-encoded for a browser wallet or a custodian to sign.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedCuratorTransactionResponse {
    pub action: String,
    pub label: String,
    pub description: String,
    pub transaction: String,
    pub steps: Vec<PreparedCuratorTransactionStepResponse>,
    /// Where to find the proposal this transaction opens, when the instruction is
    /// routed through a multisig. `None` for every other signer.
    ///
    /// Without this the caller signs a proposal it cannot afterwards identify: the
    /// index is the multisig's own counter, read while preparing and otherwise not
    /// recoverable except by decoding the transaction it was just handed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub squads_proposal: Option<SquadsProposalRef>,
    /// Whether the vault reads the oracle while executing this transaction, and
    /// so whether the caller must refresh the price feed before submitting.
    ///
    /// Set from the route's instruction rather than the request, so a caller
    /// cannot opt out of a refresh the on-chain handler is going to require.
    pub price_sensitive: bool,
    /// When this transaction stops being landable, in unix seconds on the chain's
    /// clock — the `expires_at` its instructions carry.
    ///
    /// A durable-nonce transaction has no blockhash expiry, so a caller that has
    /// given up waiting cannot tell a slow confirmation from a dead one without
    /// this. `None` for a transaction that carries no proxy instruction.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
}

/// Everything needed to find a Squads proposal again and report its stage.
///
/// The multisig and the transaction index derive every account involved, so those
/// two are the handle — the proposal address is included because the caller should
/// not have to re-derive a PDA to ask about it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SquadsProposalRef {
    pub multisig: Base58Pubkey,
    pub vault_index: u8,
    pub transaction_index: LosslessU64,
    pub proposal: Base58Pubkey,
    /// Approvals this proposal needs, captured now. A later config change to the
    /// multisig must not rewrite what this one required.
    pub threshold: u16,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedCuratorTransactionStepResponse {
    pub label: String,
    pub description: String,
    pub transaction: String,
}

/// base64 bincode — the encoding a browser wallet and a custodian both expect.
fn encode_transaction(transaction: &Transaction) -> Result<String, ContractError> {
    bincode::serialize(transaction)
        .map(|bytes| BASE64.encode(bytes))
        .map_err(|error| ContractError::from(format!("serialize prepared transaction: {error}")))
}

impl PreparedCuratorTransactionResponse {
    /// Stamp the route's price sensitivity onto an encoded response.
    pub fn with_price_sensitivity(mut self, price_sensitive: bool) -> Self {
        self.price_sensitive = price_sensitive;
        self
    }

    /// Attach where the proposal lives, for a multisig-routed instruction.
    pub fn with_squads_proposal(mut self, proposal: Option<SquadsProposalRef>) -> Self {
        self.squads_proposal = proposal;
        self
    }
}

impl TryFrom<PreparedCuratorTransaction> for PreparedCuratorTransactionResponse {
    type Error = ContractError;

    fn try_from(prepared: PreparedCuratorTransaction) -> Result<Self, Self::Error> {
        Ok(Self {
            // Attached by the route, which is where the multisig context lives.
            squads_proposal: None,
            expires_at: prepared.expires_at,
            action: prepared.action,
            label: prepared.label,
            description: prepared.description,
            transaction: encode_transaction(&prepared.transaction)?,
            steps: prepared
                .steps
                .into_iter()
                .map(|step| {
                    Ok(PreparedCuratorTransactionStepResponse {
                        label: step.label,
                        description: step.description,
                        transaction: encode_transaction(&step.transaction)?,
                    })
                })
                .collect::<Result<Vec<_>, ContractError>>()?,
            price_sensitive: false,
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedCuratorTransaction {
    pub action: String,
    pub label: String,
    pub description: String,
    pub signature: String,
    pub signer: Base58Pubkey,
}

impl UpdateVaultConfigRequest {
    pub(super) fn has_patch(&self) -> bool {
        self.compliance_authority.is_some()
            || self.min_investment.is_some()
            || self.entry_fee_bps.is_some()
            || self.exit_fee_bps.is_some()
            || self.price_tolerance_bps.is_some()
            || self.fee_recipient.is_some()
            || self.offramp_destination.is_some()
            || self.oracle_wrapper.is_some()
    }
}
